import type { LLMProvider } from '../../providers/llm/types.js';
import { generateCruciverbaPuzzle } from './generator.js';
import { parseCruciverbaSlot } from './intent.js';
import { normalizeCrosswordWord } from './layout.js';
import { renderCruciverbaJpg } from './renderer.js';
import { CruciverbaRepository } from './repository.js';
import type {
  CruciverbaGameState,
  CruciverbaGuessResult,
  CruciverbaPlacedWord,
  CruciverbaPlayer,
} from './types.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatMaskedWord(word: CruciverbaPlacedWord): string {
  if (word.solved) return `<b>${escapeHtml(word.word)}</b>`;
  return word.word
    .split('')
    .map((ch, idx) => (word.revealedIndices.includes(idx) ? ch : '_'))
    .join(' ');
}

export class CruciverbaService {
  constructor(
    private readonly repo: CruciverbaRepository = new CruciverbaRepository(),
    private readonly llm?: LLMProvider,
  ) {}

  async getActiveGame(chatId: number): Promise<CruciverbaGameState | null> {
    return this.repo.getActiveGame(chatId);
  }

  async setBoardMessageIds(
    chatId: number,
    roundNumber: number,
    messageIds: number[],
  ): Promise<void> {
    return this.repo.setBoardMessageIds(chatId, roundNumber, messageIds);
  }

  async setTransientMessageIds(
    chatId: number,
    roundNumber: number,
    messageIds: number[],
  ): Promise<void> {
    return this.repo.setTransientMessageIds(chatId, roundNumber, messageIds);
  }

  async startRound(
    chatId: number,
    starter: CruciverbaPlayer,
    customTheme?: string,
  ): Promise<{ text: string; imageBuffer: Buffer; game: CruciverbaGameState }> {
    const existing = await this.repo.getActiveGame(chatId);
    if (existing) {
      const imageBuffer = await renderCruciverbaJpg(existing);
      return {
        text: `⚠️ C’è già un cruciverba attivo!\n\n${this.formatClues(existing)}`,
        imageBuffer,
        game: existing,
      };
    }

    const usedWords = await this.repo.getUsedWords(chatId);
    const puzzle = await generateCruciverbaPuzzle(this.llm, customTheme, usedWords);
    const now = new Date();

    const game: CruciverbaGameState = {
      chatId,
      roundNumber: Date.now(),
      theme: puzzle.theme,
      rows: puzzle.layout.rows,
      cols: puzzle.layout.cols,
      grid: puzzle.layout.grid,
      words: puzzle.layout.placed.map((p) => ({
        ...p,
        solved: false,
        revealedIndices: [],
      })),
      wrongAttempts: 0,
      status: 'active',
      starter: {
        telegramId: starter.telegramId,
        userHandle: starter.userHandle,
        name: starter.name,
      },
      startedAt: now,
      lastActivityAt: now,
    };

    await this.repo.saveGame(game);
    const imageBuffer = await renderCruciverbaJpg(game);

    const header = [
      `🧩 <b>CRUCIVERBA — ${escapeHtml(game.theme)}</b>`,
      `Avviato da: <b>${escapeHtml(starter.userHandle || starter.name || 'un giocatore')}</b> · Griglia ${game.rows}×${game.cols} · ${game.words.length} parole`,
      '',
      this.formatClues(game),
      '',
      `👉 <i>Rispondi direttamente con <code>1O PAROLA</code> o <code>3V PAROLA</code> (oppure <code>/c indizio 1O</code>)!</i>`,
    ].join('\n');

    return { text: header, imageBuffer, game };
  }

  async guess(
    chatId: number,
    player: CruciverbaPlayer,
    rawInput: string,
  ): Promise<CruciverbaGuessResult> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return {
        status: 'no_active_game',
        player,
        pointsAwarded: 0,
        message: 'Nessun cruciverba attivo. Avviane uno con <code>/cruciverba</code>!',
      };
    }

    const trimmed = rawInput.trim();
    const slotMatch = trimmed.match(
      /^(\d{1,2}\s*(?:o|v|orizz(?:ontal[ei])?|vert(?:ical[ei])?|a|d|across|down))\s*[:\-–]?\s+(.+)$/i,
    );

    let targetSlot: CruciverbaPlacedWord | undefined;
    let guessedWord = '';

    if (slotMatch?.[1] && slotMatch[2]) {
      const parsedSlot = parseCruciverbaSlot(slotMatch[1]);
      if (!parsedSlot) {
        return {
          status: 'invalid',
          player,
          pointsAwarded: 0,
          message:
            'Formato non valido. Usa per esempio <code>1O PAROLA</code> oppure <code>3V PAROLA</code>.',
          game,
        };
      }
      targetSlot = game.words.find(
        (w) => w.number === parsedSlot.number && w.direction === parsedSlot.direction,
      );
      if (!targetSlot) {
        return {
          status: 'slot_not_found',
          player,
          pointsAwarded: 0,
          message: `Non esiste nessuna definizione <b>${parsedSlot.number}${parsedSlot.direction}</b> in questo cruciverba.`,
          game,
        };
      }
      if (targetSlot.solved) {
        return {
          status: 'already_solved',
          player,
          pointsAwarded: 0,
          message: `La <b>${targetSlot.number}${targetSlot.direction}</b> è già stata risolta (${escapeHtml(targetSlot.word)})!`,
          game,
        };
      }
      guessedWord = normalizeCrosswordWord(slotMatch[2]);
    } else {
      guessedWord = normalizeCrosswordWord(trimmed);
      if (guessedWord.length < 2) {
        return {
          status: 'invalid',
          player,
          pointsAwarded: 0,
          message:
            'Inserisci una parola valida o usa <code>1O PAROLA</code> / <code>3V PAROLA</code>.',
          game,
        };
      }
      targetSlot = game.words.find((w) => !w.solved && w.word === guessedWord);
    }

    game.lastActivityAt = new Date();

    if (!targetSlot || targetSlot.word !== guessedWord) {
      game.wrongAttempts += 1;
      await this.repo.saveGame(game);
      return {
        status: 'word_miss',
        player,
        pointsAwarded: 0,
        message: `❌ <b>${escapeHtml(guessedWord)}</b> non è corretta${targetSlot ? ` per la <b>${targetSlot.number}${targetSlot.direction}</b> (${targetSlot.word.length} lettere)` : ''}. Riprova!`,
        game,
      };
    }

    const now = new Date();
    targetSlot.solved = true;
    targetSlot.solvedBy = player.userHandle || player.name || 'giocatore';
    targetSlot.solvedAt = now;
    game.lastSolvedKey = `${targetSlot.number}${targetSlot.direction}`;

    const remaining = game.words.filter((w) => !w.solved);
    const completed = remaining.length === 0;
    const points = targetSlot.word.length + (completed ? 5 : 0);

    if (completed) {
      game.status = 'won';
    }

    await this.repo.saveGame(game);
    const score = await this.repo.recordScore(chatId, player, points, completed);
    const imageBuffer = await renderCruciverbaJpg(game, { revealAll: completed });

    if (completed) {
      const text = [
        `🏆 <b>CRUCIVERBA COMPLETATO!</b>`,
        `${escapeHtml(player.userHandle)} chiude il tabellone con <b>${targetSlot.number}${targetSlot.direction}: ${escapeHtml(targetSlot.word)}</b>!`,
        `Punti assegnati: <b>+${points}</b> (bonus chiusura +5) · Totale: <b>${score.totalPoints} pt</b>`,
        '',
        `📊 Classifica: <code>/c top</code> · Nuova sfida: <code>/cruciverba nuova [tema]</code>`,
      ].join('\n');
      return {
        status: 'game_won',
        player,
        pointsAwarded: points,
        message: text,
        imageBuffer,
        game,
      };
    }

    const text = [
      `✅ <b>${targetSlot.number}${targetSlot.direction}: ${escapeHtml(targetSlot.word)}</b> — presa da <b>${escapeHtml(player.userHandle)}</b> (+${points} pt, totale ${score.totalPoints} pt)!`,
      `Mancano <b>${remaining.length}</b> parole.`,
      '',
      this.formatClues(game, true),
    ].join('\n');

    return {
      status: 'word_solved',
      player,
      pointsAwarded: points,
      message: text,
      imageBuffer,
      game,
    };
  }

  async revealHint(
    chatId: number,
    slotArg?: string,
  ): Promise<{ text: string; imageBuffer?: Buffer; roundNumber?: number }> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return { text: 'Nessun cruciverba attivo. Avviane uno con <code>/cruciverba</code>!' };
    }

    let target: CruciverbaPlacedWord | undefined;
    if (slotArg) {
      const parsed = parseCruciverbaSlot(slotArg);
      if (parsed) {
        target = game.words.find(
          (w) => w.number === parsed.number && w.direction === parsed.direction && !w.solved,
        );
      }
    }
    if (!target) {
      target = game.words.find((w) => !w.solved);
    }
    if (!target) {
      return { text: 'Tutte le parole sono già risolte!', roundNumber: game.roundNumber };
    }

    const hiddenIndices = target.word
      .split('')
      .map((_, i) => i)
      .filter((i) => !target!.revealedIndices.includes(i));

    if (hiddenIndices.length <= 1) {
      const imageBuffer = await renderCruciverbaJpg(game);
      return {
        imageBuffer,
        roundNumber: game.roundNumber,
        text: `💡 La <b>${target.number}${target.direction}</b> è praticamente già svelata: <code>${formatMaskedWord(target)}</code>\n<i>${escapeHtml(target.clue)}</i>\n\n${this.formatClues(game, true)}`,
      };
    }

    const revealIdx = hiddenIndices[Math.floor(Math.random() * hiddenIndices.length)]!;
    target.revealedIndices.push(revealIdx);
    target.revealedIndices.sort((a, b) => a - b);
    game.lastActivityAt = new Date();
    await this.repo.saveGame(game);

    const imageBuffer = await renderCruciverbaJpg(game);
    return {
      imageBuffer,
      roundNumber: game.roundNumber,
      text: `💡 <b>Indizio ${target.number}${target.direction}:</b> svelata la lettera <b>${target.word[revealIdx]}</b> (posizione ${revealIdx + 1})\n<code>${formatMaskedWord(target)}</code>\n<i>${escapeHtml(target.clue)}</i>\n\n${this.formatClues(game, true)}`,
    };
  }

  async renderStatus(
    chatId: number,
  ): Promise<{ text: string; imageBuffer?: Buffer; roundNumber?: number }> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return { text: 'Nessun cruciverba attivo. Avviane uno con <code>/cruciverba</code>!' };
    }
    const imageBuffer = await renderCruciverbaJpg(game);
    return {
      imageBuffer,
      roundNumber: game.roundNumber,
      text: [`🧩 <b>CRUCIVERBA — ${escapeHtml(game.theme)}</b>`, '', this.formatClues(game)].join(
        '\n',
      ),
    };
  }

  async stopRound(
    chatId: number,
    player: CruciverbaPlayer,
  ): Promise<{ text: string; imageBuffer?: Buffer; roundNumber?: number }> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return { text: 'Nessun cruciverba attivo da chiudere.' };
    }
    game.status = 'cancelled';
    game.lastActivityAt = new Date();
    await this.repo.saveGame(game);

    const imageBuffer = await renderCruciverbaJpg(game, { revealAll: true });
    const solutions = game.words
      .map((w) => `• <b>${w.number}${w.direction}</b>: <code>${escapeHtml(w.word)}</code>`)
      .join('\n');

    return {
      imageBuffer,
      roundNumber: game.roundNumber,
      text: [
        `🛑 <b>Cruciverba interrotto</b> da ${escapeHtml(player.userHandle || player.name || 'giocatore')}.`,
        'Ecco la soluzione completa:',
        solutions,
        '',
        'Nuova partita: <code>/cruciverba nuova [tema]</code>',
      ].join('\n'),
    };
  }

  async getLeaderboardText(chatId: number): Promise<string> {
    const board = await this.repo.getLeaderboard(chatId, 10);
    if (board.length === 0) {
      return '📊 <b>Classifica Cruciverba:</b>\nNessun punteggio registrato. Avvia la prima sfida con <code>/cruciverba</code>!';
    }
    const medals = ['🥇', '🥈', '🥉'];
    const lines = board.map((entry, idx) => {
      const icon = medals[idx] ?? `${idx + 1}.`;
      return `${icon} <b>${escapeHtml(entry.userHandle)}</b> — <b>${entry.totalPoints} pt</b> (${entry.wordsSolved} parole, ${entry.puzzlesCompleted} chiusi)`;
    });
    return ['📊 <b>Classifica Cruciverba</b>', '', ...lines].join('\n');
  }

  formatClues(game: CruciverbaGameState, unsolvedOnly = false): string {
    const filterFn = (w: CruciverbaPlacedWord) => !unsolvedOnly || !w.solved;
    const horizontal = game.words
      .filter((w) => w.direction === 'O' && filterFn(w))
      .sort((a, b) => a.number - b.number);
    const vertical = game.words
      .filter((w) => w.direction === 'V' && filterFn(w))
      .sort((a, b) => a.number - b.number);

    const renderLine = (w: CruciverbaPlacedWord): string => {
      const mark = w.solved ? '✅' : '▫️';
      const suffix = w.solved
        ? ` <b>${escapeHtml(w.word)}</b>`
        : ` <i>(${w.word.length} lettere)</i>`;
      return `${mark} <b>${w.number}${w.direction}.</b> ${escapeHtml(w.clue)}${suffix}`;
    };

    const sections: string[] = [];
    if (horizontal.length > 0) {
      sections.push(`<b>➡️ ORIZZONTALI (O)</b>\n${horizontal.map(renderLine).join('\n')}`);
    }
    if (vertical.length > 0) {
      sections.push(`<b>⬇️ VERTICALI (V)</b>\n${vertical.map(renderLine).join('\n')}`);
    }
    return sections.join('\n\n');
  }
}
