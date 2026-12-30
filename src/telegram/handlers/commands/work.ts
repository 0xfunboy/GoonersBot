import type { CompanionTask, TaskScope } from '../../../companion/tasks/contracts.js';
import type { CommandResponse } from '../../../domain/types.js';
import type { HandlerInput, CommandSpec, CallbackSpec } from '../types.js';
import { Priority } from '../types.js';

type Action = 'info' | 'pause' | 'resume' | 'cancel';

const labels = {
  it: {
    heading: 'I tuoi lavori recenti',
    empty: 'Nessun lavoro recente in questa conversazione.',
    info: 'Dettagli',
    pause: 'Pausa',
    resume: 'Riprendi',
    cancel: 'Annulla',
    changed: 'Il lavoro è cambiato o non è disponibile. Aggiorna con /lavori.',
    paused: 'Lavoro in pausa.',
    resumed: 'Lavoro rimesso in coda.',
    cancelled: 'Lavoro annullato.',
    uncertain: 'Invio da verificare. Non verrà ripetuto automaticamente.',
    partial: 'Consegna parziale',
    question: 'Rispondi alla domanda originale.',
    attempts: 'Tentativi',
  },
  en: {
    heading: 'Your recent tasks',
    empty: 'No recent tasks in this conversation.',
    info: 'Details',
    pause: 'Pause',
    resume: 'Resume',
    cancel: 'Cancel',
    changed: 'Task changed or unavailable. Refresh with /tasks.',
    paused: 'Task paused.',
    resumed: 'Task queued again.',
    cancelled: 'Task cancelled.',
    uncertain: 'Delivery needs verification. Automatic retries are disabled.',
    partial: 'Partial delivery',
    question: 'Reply to the original question.',
    attempts: 'Attempts',
  },
  es: {
    heading: 'Tus tareas recientes',
    empty: 'No hay tareas recientes en esta conversación.',
    info: 'Detalles',
    pause: 'Pausar',
    resume: 'Reanudar',
    cancel: 'Cancelar',
    changed: 'Tarea modificada o no disponible. Actualiza con /lavori.',
    paused: 'Tarea en pausa.',
    resumed: 'Tarea de nuevo en cola.',
    cancelled: 'Tarea cancelada.',
    uncertain: 'Envío pendiente de verificación. No se repetirá automáticamente.',
    partial: 'Entrega parcial',
    question: 'Responde a la pregunta original.',
    attempts: 'Intentos',
  },
};
type Labels = typeof labels.it;
async function language({ services, context }: HandlerInput): Promise<Labels> {
  const language = (await services.getLanguage(context.chatId)).toLowerCase();
  return language.startsWith('en')
    ? labels.en
    : language.startsWith('es') || language.startsWith('sp')
      ? labels.es
      : labels.it;
}
function scope({ person, context }: HandlerInput): TaskScope {
  return {
    actorTelegramId: person.telegramId,
    chatId: context.chatId,
    ...(context.threadId !== undefined ? { threadId: context.threadId } : {}),
  };
}
function allowed(task: CompanionTask): Action[] {
  if (
    ['completed', 'cancelled', 'delivery_unknown'].includes(task.status) ||
    task.effects.some((e) => e.status === 'pending')
  )
    return ['info'];
  if (task.payload['pending']) return ['info', 'cancel'];
  if (
    ['failed', 'partial', 'waiting_for_user', 'waiting_for_access', 'retry_scheduled'].includes(
      task.status,
    )
  )
    return ['info', 'resume', 'cancel'];
  if (task.status === 'waiting_for_schedule') return ['info', 'cancel'];
  return ['info', 'pause', 'cancel'];
}
function state(task: CompanionTask, t: Labels) {
  if (task.status === 'delivery_unknown') return t.uncertain;
  if (task.payload['pending'] && task.status === 'waiting_for_user') return t.question;
  if (task.status === 'partial') {
    const receipts = (task.result as { receipts?: { status: string }[] } | undefined)?.receipts;
    return (
      t.partial +
      (receipts?.length
        ? ' · ' + receipts.filter((r) => r.status === 'delivered').length + '/' + receipts.length
        : '')
    );
  }
  return task.status;
}
const response = (rawText: string): CommandResponse => ({
  rawText,
  textFormat: 'plain',
  ephemeralMs: 30_000,
});

export const workCommand: CommandSpec = {
  command: 'lavori',
  aliases: ['tasks'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle(input) {
    const t = await language(input);
    const tasks = await input.services.companionWork.tasks.listVisible(scope(input), 8);
    if (!tasks.length) return response(t.empty);
    return {
      rawText: [
        t.heading,
        ...tasks.map(
          (task, i) =>
            `${i + 1}. ${task.contract.goal.replace(/\s+/gu, ' ').slice(0, 100)} · ${state(task, t)} · #${task.id.slice(0, 8)}`,
        ),
      ].join('\n'),
      textFormat: 'plain',
      customInlineKeyboard: tasks.map((task, i) =>
        allowed(task)
          .map((action) => ({
            text: `${i + 1} · ${t[action]}`,
            callback_data: `task_${action}|${task.id}|${task.version}`,
          }))
          .filter((button) => Buffer.byteLength(button.callback_data) <= 64),
      ),
    };
  },
};

function callback(action: Action): CallbackSpec {
  return {
    action: 'task_' + action,
    permissions: ['allowed_user', 'not_banned'],
    needsTermsAccepted: true,
    async handle(input) {
      const t = await language(input);
      const [id, revision] = input.args;
      const expectedVersion = Number(revision);
      // Old buttons are safe for inspection, never for a write on a newer revision.
      if (!id || (action !== 'info' && !Number.isSafeInteger(expectedVersion)))
        return response(t.changed);
      const target = scope(input);
      const tasks = input.services.companionWork.tasks;
      const task = await tasks.getVisible(id, target);
      if (
        !task ||
        (revision !== undefined && expectedVersion !== task.version) ||
        !allowed(task).includes(action)
      )
        return response(t.changed);
      if (action === 'info')
        return response(
          [
            task.contract.goal.slice(0, 180),
            state(task, t),
            t.attempts + ' ' + task.attempts,
            Math.max(0, Math.round((Date.now() - new Date(task.createdAt).getTime()) / 1000)) +
              ' s',
          ].join('\n'),
        );
      const updated = await tasks.control({ taskId: id, scope: target, expectedVersion, action });
      if (!updated) return response(t.changed);
      return response(
        action === 'resume' ? t.resumed : action === 'cancel' ? t.cancelled : t.paused,
      );
    },
  };
}

export const workCallbacks = (['info', 'cancel', 'pause', 'resume'] as const).map(callback);
