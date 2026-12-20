import type { CommandSpec } from '../types.js';
import { Priority } from '../types.js';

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

    if (args.length === 0) {
      const active = await services.cruciverba.getActiveGame(context.chatId);
      if (active) {
        const status = await services.cruciverba.renderStatus(context.chatId);
        return {
          imageBuffer: status.imageBuffer,
          rawText: status.text,
          textFormat: 'html',
        };
      }
      const started = await services.cruciverba.startRound(context.chatId, player);
      return {
        imageBuffer: started.imageBuffer,
        rawText: started.text,
        textFormat: 'html',
      };
    }

    const first = (args[0] ?? '').toLowerCase();

    if (['nuova', 'nuovo', 'start', 'gioca', 'play'].includes(first)) {
      const customTheme = args.slice(1).join(' ').trim() || undefined;
      const started = await services.cruciverba.startRound(context.chatId, player, customTheme);
      return {
        imageBuffer: started.imageBuffer,
        rawText: started.text,
        textFormat: 'html',
      };
    }

    if (['griglia', 'tabellone', 'domande', 'schema', 'status'].includes(first)) {
      const status = await services.cruciverba.renderStatus(context.chatId);
      return {
        imageBuffer: status.imageBuffer,
        rawText: status.text,
        textFormat: 'html',
      };
    }

    if (['indizio', 'hint', 'aiuto', 'aiutino'].includes(first)) {
      const slotArg = args.slice(1).join(' ').trim() || undefined;
      const hint = await services.cruciverba.revealHint(context.chatId, slotArg);
      return {
        imageBuffer: hint.imageBuffer,
        rawText: hint.text,
        textFormat: 'html',
      };
    }

    if (['classifica', 'top', 'leaderboard', 'punti', 'score'].includes(first)) {
      const lb = await services.cruciverba.getLeaderboardText(context.chatId);
      return { rawText: lb, textFormat: 'html' };
    }

    if (['stop', 'resa', 'annulla', 'arrenditi', 'quit'].includes(first)) {
      const stopped = await services.cruciverba.stopRound(context.chatId, player);
      return {
        imageBuffer: stopped.imageBuffer,
        rawText: stopped.text,
        textFormat: 'html',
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
    const result = await services.cruciverba.guess(context.chatId, player, guessInput);
    return {
      imageBuffer: result.imageBuffer,
      rawText: result.message,
      textFormat: 'html',
    };
  },
};
