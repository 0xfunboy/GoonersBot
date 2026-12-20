import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';
import type { ParoliereGameState } from '../../../games/paroliere/types.js';

function allMessageIds(game: ParoliereGameState | null): number[] {
  if (!game) return [];
  return [...(game.lastBoardMessageIds ?? []), ...(game.transientMessageIds ?? [])];
}

function transientMessageIds(game: ParoliereGameState | null): number[] {
  if (!game) return [];
  return [...(game.transientMessageIds ?? [])];
}

export const paroliereCommand: CommandSpec = {
  command: 'paroliere',
  aliases: ['p'],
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
    const prev = await services.paroliere.getActiveGame(chatId);
    const prevAllIds = allMessageIds(prev);
    const prevTransientIds = transientMessageIds(prev);

    const boardTracking = (roundNumber: number, replaceIds: number[]) => ({
      ...(replaceIds.length > 0 ? { replaceMessageIds: replaceIds } : {}),
      onSentMessageIds: (ids: number[]) =>
        services.paroliere.setBoardMessageIds(chatId, roundNumber, ids),
    });

    if (args.length === 0) {
      if (prev) {
        return {
          rawText: [
            `🎮 <b>IL PAROLIERE — Partita in corso</b>`,
            '',
            services.paroliere.renderBoard(prev),
            '',
            `👉 <i>Scrivi una lettera (es. <code>L</code>), chiedi <code>/p indizio</code> o prova la parola con <code>/p parola</code>!</i>`,
          ].join('\n'),
          textFormat: 'html',
          ...boardTracking(prev.roundNumber, prevAllIds),
        };
      }

      const started = await services.paroliere.startRound(chatId, player);
      return {
        rawText: started.text,
        textFormat: 'html',
        ...boardTracking(started.game.roundNumber, []),
      };
    }

    const first = (args[0] ?? '').toLowerCase();

    if (['nuova', 'nuovo', 'start', 'gioca', 'play'].includes(first)) {
      const customTheme = args.slice(1).join(' ').trim() || undefined;
      const started = await services.paroliere.startRound(chatId, player, customTheme);
      return {
        rawText: started.text,
        textFormat: 'html',
        ...boardTracking(started.game.roundNumber, prev ? prevAllIds : []),
      };
    }

    if (['indizio', 'hint', 'aiuto', 'clue'].includes(first)) {
      const willUnlockBoard = Boolean(prev && prev.cluesRevealed < prev.clues.length);
      const hintMsg = await services.paroliere.unlockHint(chatId);
      const tracking = !prev
        ? {}
        : willUnlockBoard
          ? boardTracking(prev.roundNumber, prevAllIds)
          : {
              ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
              onSentMessageIds: (ids: number[]) =>
                services.paroliere.setTransientMessageIds(chatId, prev.roundNumber, ids),
            };
      return { rawText: hintMsg, textFormat: 'html', ...tracking };
    }

    if (['classifica', 'top', 'leaderboard', 'punti', 'score'].includes(first)) {
      const leaderboard = await services.paroliere.getLeaderboardText(chatId);
      return { rawText: leaderboard, textFormat: 'html' };
    }

    if (['stop', 'resa', 'annulla', 'arrenditi', 'quit'].includes(first)) {
      const stopped = await services.paroliere.stopRound(chatId, player);
      return {
        rawText: stopped,
        textFormat: 'html',
        ...(prev && prevAllIds.length > 0 ? { replaceMessageIds: prevAllIds } : {}),
      };
    }

    if (['regole', 'help', 'info', 'istruzioni'].includes(first)) {
      const rules = [
        `📖 <b>REGOLAMENTO DEL PAROLIERE</b>`,
        '',
        `1. <b>Il banco (AI)</b> sceglie una parola italiana segreta e ne mostra la lunghezza con i trattini <code>_ _ _</code>.`,
        `2. <b>Indovina le lettere:</b> scrivi una lettera (es. <code>L</code> oppure <code>/p L</code>).`,
        `   • Se la lettera c'è, viene svelata e prendi <b>+1 punto</b> per ogni occorrenza!`,
        `   • Se non c'è, si consuma uno dei tentativi di errore di squadra.`,
        `3. <b>Indovina la parola:</b> scrivi la parola per intero (es. <code>/p TAVERNELLO</code>).`,
        `   • Se indovini, vinci tutti i punti delle <b>lettere ancora mancanti</b> + bonus!`,
        `   • Se sbagli, perdi un tentativo.`,
        `4. <b>Comandi utili:</b>`,
        `   • <code>/p indizio</code> — Sblocca un indizio progressivo creato dall'AI.`,
        `   • <code>/p top</code> — Mostra la classifica punti del gruppo.`,
        `   • <code>/p stop</code> — Dichiara resa e svela la parola.`,
      ].join('\n');
      return { rawText: rules, textFormat: 'html' };
    }

    // Direct guess (letter or word)
    const guessInput = args.join(' ').trim();
    const result = await services.paroliere.guess(chatId, player, guessInput);
    const tracking =
      result.status === 'game_won' || result.status === 'word_hit' || result.status === 'game_over'
        ? prevAllIds.length > 0
          ? { replaceMessageIds: prevAllIds }
          : {}
        : result.status === 'invalid'
          ? prev
            ? {
                ...(prevTransientIds.length > 0 ? { replaceMessageIds: prevTransientIds } : {}),
                onSentMessageIds: (ids: number[]) =>
                  services.paroliere.setTransientMessageIds(chatId, prev.roundNumber, ids),
              }
            : {}
          : result.game
            ? boardTracking(result.game.roundNumber, prevAllIds)
            : {};
    return { rawText: result.message, textFormat: 'html', ...tracking };
  },
};
