import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';
import type { CruciverbaGameState } from '../../../games/cruciverba/types.js';

function allMessageIds(game: CruciverbaGameState | null): number[] {
  if (!game) return [];
  return [...(game.lastBoardMessageIds ?? []), ...(game.transientMessageIds ?? [])];
}

function transientMessageIds(game: CruciverbaGameState | null): number[] {
  if (!game) return [];
  return [...(game.transientMessageIds ?? [])];
}

export const cruciverbaCommand: CommandSpec = {
  command: 'cruciverba',
  aliases: ['c'],
  permissions: ['allowed_user', 'not_banned'],
  needsTermsAccepted: false,
  priority: Priority.DEFAULT,
  quotaConversation: false,
  async handle({ services, person, context, args }) {
    const player = {
      telegramId: person.telegramId,
      userHandle: person.userHandle,
      name: person.userHandle,
    };

    const chatId = context.chatId;
    const prev = await services.cruciverba.getActiveGame(chatId);
    const prevAllIds = allMessageIds(prev);
    const prevTransientIds = transientMessageIds(prev);

    const boardTracking = (roundNumber: number, replaceIds: number[]) => ({
      ...(replaceIds.length > 0 ? { replaceMessageIds: replaceIds } : {}),
      onSentMessageIds: (ids: number[]) =>
        services.cruciverba.setBoardMessageIds(chatId, roundNumber, ids),
    });

    if (args.length === 0) {
      if (prev) {
        const status = await services.cruciverba.renderStatus(chatId);
        return {
          imageBuffer: status.imageBuffer,
          rawText: status.text,
          textFormat: 'html',
          ...(status.imageBuffer && status.roundNumber !== undefined
            ? boardTracking(status.roundNumber, prevAllIds)
            : {}),
        };
      }
      const started = await services.cruciverba.startRound(chatId, player);
      return {
        imageBuffer: started.imageBuffer,
        rawText: started.text,
        textFormat: 'html',
        ...boardTracking(started.game.roundNumber, prevAllIds),
      };
    }

    const first = (args[0] ?? '').toLowerCase();

    if (['nuova', 'nuovo', 'start', 'gioca', 'play'].includes(first)) {
      const customTheme = args.slice(1).join(' ').trim() || undefined;
      const started = await services.cruciverba.startRound(chatId, player, customTheme);
      return {
        imageBuffer: started.imageBuffer,
        rawText: started.text,
        textFormat: 'html',
        ...boardTracking(started.game.roundNumber, prev ? prevAllIds : []),
      };
    }

    if (['griglia', 'tabellone', 'domande', 'schema', 'status'].includes(first)) {
      const status = await services.cruciverba.renderStatus(chatId);
      return {
        imageBuffer: status.imageBuffer,
        rawText: status.text,
        textFormat: 'html',
        ...(status.imageBuffer && status.roundNumber !== undefined
          ? boardTracking(status.roundNumber, prevAllIds)
          : {}),
      };
    }

    if (['indizio', 'hint', 'aiuto', 'aiutino'].includes(first)) {
      const slotArg = args.slice(1).join(' ').trim() || undefined;
      const hint = await services.cruciverba.revealHint(chatId, slotArg);
      return {
        imageBuffer: hint.imageBuffer,
        rawText: hint.text,
        textFormat: 'html',
        ...(hint.imageBuffer && hint.roundNumber !== undefined
          ? boardTracking(hint.roundNumber, prevAllIds)
          : {}),
      };
    }

    if (['classifica', 'top', 'leaderboard', 'punti', 'score'].includes(first)) {
      const lb = await services.cruciverba.getLeaderboardText(chatId);
      return { rawText: lb, textFormat: 'html' };
    }

    if (['stop', 'resa', 'annulla', 'arrenditi', 'quit'].includes(first)) {
      const stopped = await services.cruciverba.stopRound(chatId, player);
      return {
        imageBuffer: stopped.imageBuffer,
        rawText: stopped.text,
        textFormat: 'html',
        ...(stopped.imageBuffer && prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
      };
    }

    if (['regole', 'help', 'info', 'istruzioni'].includes(first)) {
      return {
        textFormat: 'html',
        rawText: [
          '📖 <b>REGOLAMENTO DEL CRUCIVERBA</b>',
          '',
          '1. Avvia con <code>/cruciverba</code> o <code>/cruciverba nuova [tema]</code>.',
          '2. Ricevi la griglia in JPG e tutte le definizioni <b>Orizzontali (O)</b> e <b>Verticali (V)</b>.',
          '3. Indovina scrivendo in chat: <code>1O PAROLA</code> oppure <code>3V PAROLA</code> (anche <code>/c 1O PAROLA</code> o rispondendo al messaggio del bot).',
          '4. Ogni parola risolta vale <b>+1 pt per lettera</b> (+5 bonus per chi chiude il tabellone).',
          '5. Comandi: <code>/c griglia</code>, <code>/c indizio [1O]</code>, <code>/c top</code>, <code>/c stop</code>.',
        ].join('\n'),
      };
    }

    const guessInput = args.join(' ').trim();
    const result = await services.cruciverba.guess(chatId, player, guessInput);
    const tracking = result.imageBuffer
      ? result.status === 'game_won'
        ? prevAllIds.length > 0
          ? { replaceMessageIds: prevAllIds }
          : {}
        : result.game
          ? boardTracking(result.game.roundNumber, prevAllIds)
          : {}
      : prev
        ? {
            ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
            onSentMessageIds: (ids: number[]) =>
              services.cruciverba.setTransientMessageIds(chatId, prev.roundNumber, ids),
          }
        : {};
    return {
      imageBuffer: result.imageBuffer,
      rawText: result.message,
      textFormat: 'html',
      ...tracking,
    };
  },
};
