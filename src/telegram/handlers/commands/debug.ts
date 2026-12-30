import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

function command(name: 'brain' | 'debuglast'): Omit<CommandSpec, 'command'> {
  return {
    permissions: ['admin', 'allowed_user', 'not_banned'],
    needsTermsAccepted: true,
    priority: Priority.ADMIN,
    adminOnly: true,
    async handle({ services, context }) {
      if (!services.config.env.BRAIN_DEBUG_ENABLED)
        return { rawText: 'Brain debug disabled.', textFormat: 'plain' };
      const turn = await services.storage.brainDebug.getLast(
        context.chatId,
        context.threadId ?? null,
      );
      if (!turn) return { rawText: 'No brain turns recorded yet.', textFormat: 'plain' };
      const {
        createdAt,
        scene,
        evaluation,
        cortex,
        plan,
        sources,
        memories,
        candidates,
        blocked,
        outputChars,
      } = turn;
      const metrics = {
        createdAt,
        scene,
        evaluation,
        cortex,
        plan,
        sources,
        memories,
        candidates,
        blocked,
        outputChars,
      };
      const rawText =
        name === 'debuglast'
          ? JSON.stringify(metrics, null, 2)
          : [
              '🧠 ' + createdAt.toISOString(),
              [scene.userIntent, scene.energy, scene.risk].filter(Boolean).join(' · '),
              'Cortex · ' + (cortex?.source ?? '—') + ' · ' + (cortex?.tools.join(', ') || '—'),
              'Azione · ' + (plan.action ?? evaluation.action ?? '—'),
              'Fonti ' +
                sources +
                ' · Ricordi ' +
                memories +
                ' · Candidati ' +
                candidates +
                ' · Bloccati ' +
                blocked,
              'Risposta · ' + outputChars + ' caratteri',
            ].join('\n');
      return { rawText, textFormat: 'plain' };
    },
  };
}
export const brainCommand: CommandSpec = { command: 'brain', ...command('brain') };
export const debuglastCommand: CommandSpec = { command: 'debuglast', ...command('debuglast') };
