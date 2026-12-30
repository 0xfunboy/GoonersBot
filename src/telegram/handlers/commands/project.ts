import type { CommandResponse } from '../../../domain/types.js';
import { type ProjectOperation, referenceKinds } from '../../../storage/repositories/projects.js';
import { Priority, type CommandSpec, type HandlerInput } from '../types.js';

const labels = {
  it: {
    message: 'messaggio',
    file: 'file',
    source: 'fonte',
    reminder: 'promemoria',
    result: 'risultato',
    invalid: 'Usa /help progetto. Titolo da 1 a 100 caratteri, durata da 1 a 90 giorni.',
    denied: 'Progetto non disponibile. Controlla il consenso e la sessione privata.',
    changed: 'Il progetto è cambiato. Aggiorna con /progetto.',
    exists: 'Hai già un progetto qui. Usa /progetto rinomina Titolo.',
    empty: 'Crea il tuo progetto con /progetto crea Titolo.',
    missing: 'Riferimento assente o scaduto.',
    full: 'Hai raggiunto 50 riferimenti. Rimuovine uno con /progetto rimuovi ID.',
    deleted: 'Progetto eliminato. I messaggi originali restano nella chat.',
    reply:
      'Rispondi a un messaggio tuo o del bot in questo topic. Per i risultati e i promemoria scegli una risposta del bot.',
    saved: 'Salvato',
    removed: 'Riferimento rimosso',
    expires: 'Scade',
    noMatches: 'Nessun riferimento trovato.',
  },
  en: {
    message: 'message',
    file: 'file',
    source: 'source',
    reminder: 'reminder',
    result: 'result',
    invalid: 'See /help project. Use a title of 1–100 characters and an expiry of 1–90 days.',
    denied: 'Project unavailable. Check consent and private session settings.',
    changed: 'Project changed. Refresh with /project.',
    exists: 'You already have a project here. Use /project rename Title.',
    empty: 'Create a project with /project new Title.',
    missing: 'Reference missing or expired.',
    full: 'Limit of 50 references reached. Use /project remove ID.',
    deleted: 'Project deleted. Original messages remain in the chat.',
    reply:
      'Reply to your own message or the bot in this topic. Choose a bot response for results and reminders.',
    saved: 'Saved',
    removed: 'Reference removed',
    expires: 'Expires',
    noMatches: 'No references found.',
  },
  es: {
    message: 'mensaje',
    file: 'archivo',
    source: 'fuente',
    reminder: 'recordatorio',
    result: 'resultado',
    invalid: 'Consulta /help proyecto. Título de 1 a 100 caracteres y plazo de 1 a 90 días.',
    denied: 'Proyecto no disponible. Revisa el consentimiento y la sesión privada.',
    changed: 'El proyecto ha cambiado. Actualiza con /proyecto.',
    exists: 'Ya tienes un proyecto aquí. Usa /proyecto renombrar Título.',
    empty: 'Crea tu proyecto con /proyecto crear Título.',
    missing: 'Referencia ausente o caducada.',
    full: 'Límite de 50 referencias alcanzado. Usa /proyecto quitar ID.',
    deleted: 'Proyecto eliminado. Los mensajes originales siguen en el chat.',
    reply:
      'Responde a un mensaje tuyo o del bot en este tema. Elige una respuesta del bot para resultados y recordatorios.',
    saved: 'Guardado',
    removed: 'Referencia eliminada',
    expires: 'Caduca',
    noMatches: 'No se encontraron referencias.',
  },
};
const kindOf = (s: string) =>
  referenceKinds.find((kind) => Object.values(labels).some((t) => t[kind] === s));
const response = (rawText: string): CommandResponse => ({
  rawText,
  textFormat: 'plain',
  ephemeralMs: 60_000,
});
const date = (value: Date) => value.toISOString().slice(0, 10);

function parse({
  context,
  message,
  args,
  person,
}: HandlerInput): ProjectOperation | 'invalid' | 'reply' {
  const cmd = args[0]?.toLowerCase() ?? '';
  const rest = args.slice(1).join(' ').trim();
  if (['', 'lista', 'list'].includes(cmd) && !rest) return { action: 'list' };
  if (['cerca', 'find', 'search', 'buscar'].includes(cmd) && rest)
    return { action: 'list', query: kindOf(rest.toLowerCase()) ?? rest };
  if (['crea', 'new', 'create', 'crear'].includes(cmd) && rest)
    return { action: 'create', title: rest };
  if (['rinomina', 'rename', 'renombrar'].includes(cmd) && rest)
    return { action: 'rename', title: rest };
  if (['elimina', 'delete', 'eliminar'].includes(cmd) && !rest) return { action: 'delete' };
  const messageId = context.repliedToMessageId;
  if (['rimuovi', 'remove', 'quitar'].includes(cmd)) {
    if (/^#?[1-9]\d*$/u.test(rest))
      return { action: 'remove', messageId: Number(rest.replace('#', '')) };
    if (!rest && messageId) return { action: 'remove', messageId };
    return 'invalid';
  }
  if (!['aggiungi', 'add', 'añadir', 'anadir'].includes(cmd)) return 'invalid';
  // The Telegram adapter supplies reply metadata only within the same chat and topic.
  if (
    !messageId ||
    message.repliedMediaForwarded ||
    (!context.isReplyToBot && context.repliedToTelegramId !== person.telegramId)
  )
    return 'reply';
  const params = args.slice(1).map((s) => s.toLowerCase());
  const duration = params.at(-1)?.match(/^([1-9]\d?)[gd]$/u);
  if (duration) params.pop();
  if (params.length > 1) return 'invalid';
  const source = /https?:\/\/[^\s]+/iu.test(context.repliedToText ?? '');
  const kind = params[0]
    ? kindOf(params[0])
    : message.repliedMediaKind
      ? 'file'
      : source
        ? 'source'
        : 'message';
  if (!kind || (kind === 'file' && !message.repliedMediaKind) || (kind === 'source' && !source))
    return 'invalid';
  if ((kind === 'reminder' || kind === 'result') && !context.isReplyToBot) return 'reply';
  return { action: 'add', kind, messageId, ...(duration ? { days: Number(duration[1]) } : {}) };
}

export const projectCommand: CommandSpec = {
  command: 'progetto',
  aliases: ['project', 'proyecto'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: true,
  priority: Priority.DEFAULT,
  async handle(input) {
    const { services, context, person } = input;
    const lang = (await services.getLanguage(context.chatId)).toLowerCase();
    const t = lang.startsWith('it') ? labels.it : /^(es|sp)/u.test(lang) ? labels.es : labels.en;
    if (context.withoutHistory) return response(t.denied);
    const op = parse(input);
    if (typeof op === 'string') return response(t[op]);
    const project = await services.storage.projects.execute(
      {
        ownerTelegramId: person.telegramId,
        chatId: context.chatId,
        threadId: context.threadId ?? null,
      },
      op,
    );
    if (project.status !== 'ok') return response(t[project.status]);
    if (op.action === 'remove') return response(t.removed + ' #' + op.messageId);
    if (op.action === 'add')
      return response(
        t.saved +
          ' #' +
          op.messageId +
          ' · ' +
          t[op.kind] +
          ' · ' +
          date(project.references[0]!.expiresAt),
      );
    const heading = project.title + ' · ' + t.expires + ' ' + date(project.expiresAt);
    if (op.action !== 'list') return response(t.saved + ' · ' + heading);
    const refs = project.references;
    const out = response(
      [
        heading,
        ...(refs.length
          ? refs.map((r) => '#' + r.messageId + ' · ' + t[r.kind] + ' · ' + date(r.expiresAt))
          : [t.noMatches]),
      ].join('\n'),
    );
    const group = String(context.chatId).match(/^-100(\d+)$/u)?.[1];
    if (group && refs.length) {
      const base =
        'https://t.me/c/' + group + '/' + (context.threadId ? context.threadId + '/' : '');
      const buttons = refs.map((r) => ({ text: '#' + r.messageId, url: base + r.messageId }));
      out.customInlineKeyboard = [];
      for (let i = 0; i < buttons.length; i += 4)
        out.customInlineKeyboard.push(buttons.slice(i, i + 4));
    }
    return out;
  },
};
