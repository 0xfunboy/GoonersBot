import { roundNotes, type RoundOptions } from '../roundOptions.js';
import { scoreEvent, StaleRound, RepeatedMove } from '../roundStore.js';
import type { LLMProvider } from '../../providers/llm/types.js';
import { generateCruciverbaPuzzle } from './generator.js';
import { parseCruciverbaSlot, parseSlotGuessLine } from './intent.js';
import { normalizeCrosswordWord } from './layout.js';
import { renderCruciverbaJpg } from './renderer.js';
import { CruciverbaRepository } from './repository.js';
import type {
  CruciverbaDirection,
  CruciverbaGameState,
  CruciverbaGuessResult,
  CruciverbaPlacedWord,
  CruciverbaPlayer,
  CruciverbaSlotGuessEntry,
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

let lastRoundNumber = 0;

export class CruciverbaService {
  constructor(
    private readonly repo: CruciverbaRepository = new CruciverbaRepository(),
    private readonly llm?: LLMProvider,
  ) {}

  forTopic(topicId: number | null, messageId?: number, actorId?: number): CruciverbaService {
    return new CruciverbaService(this.repo.scoped({ topicId, messageId, actorId }), this.llm);
  }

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

  teamAction(chatId: number, action: 'entra' | 'esci' | 'squadra') {
    return this.repo.teamAction(chatId, action);
  }

  async startRound(
    chatId: number,
    starter: CruciverbaPlayer,
    customTheme?: string,
    options: RoundOptions = {},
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

    const mode = await this.repo.newMode(chatId, starter.telegramId, options);
    const usedWords = await this.repo.getUsedWords(chatId);
    const puzzle = await generateCruciverbaPuzzle(this.llm, customTheme, usedWords);
    const now = new Date();

    const game: CruciverbaGameState = {
      chatId,
      ...mode,
      roundNumber: Math.max(Date.now(), lastRoundNumber + 1),
      theme: puzzle.theme,
      rows: puzzle.layout.rows,
      cols: puzzle.layout.cols,
      grid: puzzle.layout.grid,
      words: puzzle.layout.placed.map((p) => ({
        ...p,
        solved: false,
        revealedIndices: mode.level === 'facile' && p.word.length > 2 ? [0] : [],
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

    lastRoundNumber = game.roundNumber;
    try {
      await this.repo.saveGame(game);
    } catch (error) {
      if (!(error instanceof StaleRound || error instanceof RepeatedMove)) throw error;
      const active = await this.repo.getActiveGame(chatId);
      if (!active) throw error;
      return {
        game: active,
        text: this.formatClues(active),
        imageBuffer: await renderCruciverbaJpg(active),
      };
    }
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

  private resolveSlot(
    game: CruciverbaGameState,
    number: number,
    direction?: CruciverbaDirection,
    guessedWord?: string,
  ): CruciverbaPlacedWord | undefined {
    if (direction) {
      return game.words.find((w) => w.number === number && w.direction === direction);
    }
    const exact = game.words.filter((w) => w.number === number);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) {
      const unsolved = exact.filter((w) => !w.solved);
      if (guessedWord) {
        const matchWord = unsolved.find((w) => w.word === guessedWord);
        if (matchWord) return matchWord;
      }
      if (unsolved.length === 1) return unsolved[0];
      return exact[0];
    }
    if (number >= 10 && number % 10 === 0) {
      const base = Math.floor(number / 10);
      return game.words.find((w) => w.number === base && w.direction === 'O');
    }
    return undefined;
  }

  async guess(
    chatId: number,
    player: CruciverbaPlayer,
    rawInput: string,
  ): Promise<CruciverbaGuessResult> {
    for (let i = 0; i < 5; i++) {
      try {
        return await this.applyGuess(chatId, player, rawInput);
      } catch (error) {
        if (error instanceof RepeatedMove)
          return { status: 'invalid', player, pointsAwarded: 0, message: 'Mossa già registrata.' };
        if (!(error instanceof StaleRound)) throw error;
      }
    }
    return {
      status: 'invalid',
      player,
      pointsAwarded: 0,
      message: 'La partita è cambiata. Riprova.',
    };
  }

  private async applyGuess(
    chatId: number,
    player: CruciverbaPlayer,
    rawInput: string,
  ): Promise<CruciverbaGuessResult> {
    const game = await this.repo.getActiveGame(chatId);
    if (game && !this.repo.canPlay(game, player.telegramId))
      return { status: 'invalid', player, pointsAwarded: 0, message: 'Per giocare usa /c entra.' };
    if (!game) {
      return {
        status: 'no_active_game',
        player,
        pointsAwarded: 0,
        message: 'Nessun cruciverba attivo. Avviane uno con <code>/cruciverba</code>!',
      };
    }

    const trimmed = rawInput.trim();
    const parsedLine = parseSlotGuessLine(trimmed, true);

    let targetSlot: CruciverbaPlacedWord | undefined;
    let guessedWord = '';

    if (parsedLine) {
      targetSlot = this.resolveSlot(game, parsedLine.number, parsedLine.direction, parsedLine.word);
      if (!targetSlot) {
        const label = `${parsedLine.number}${parsedLine.direction ?? ''}`;
        return {
          status: 'slot_not_found',
          player,
          pointsAwarded: 0,
          message: `Non esiste nessuna definizione <b>${escapeHtml(label)}</b> in questo cruciverba.`,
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
      guessedWord = parsedLine.word;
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
    targetSlot.solvedById = player.telegramId;
    targetSlot.solvedBy = player.userHandle || player.name || 'giocatore';
    targetSlot.solvedAt = now;
    game.lastSolvedKey = `${targetSlot.number}${targetSlot.direction}`;

    const remaining = game.words.filter((w) => !w.solved);
    const completed = remaining.length === 0;
    const points = targetSlot.word.length + (completed ? 5 : 0);

    if (completed) {
      game.status = 'won';
    }

    await this.repo.saveGame(game, scoreEvent(player, points, completed));
    const cumulative = await this.repo.pointsFor(chatId, player.telegramId);
    const imageBuffer = await renderCruciverbaJpg(game, { revealAll: completed });

    if (completed) {
      const text = [
        `🏆 <b>CRUCIVERBA COMPLETATO!</b>`,
        ...roundNotes(game, 'c'),
        `${escapeHtml(player.userHandle)} chiude il tabellone con <b>${targetSlot.number}${targetSlot.direction}: ${escapeHtml(targetSlot.word)}</b>!`,
        `Punti assegnati: <b>+${points}</b> (bonus chiusura +5) · Totale: <b>${cumulative} pt</b>`,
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
      `✅ <b>${targetSlot.number}${targetSlot.direction}: ${escapeHtml(targetSlot.word)}</b> — presa da <b>${escapeHtml(player.userHandle)}</b> (+${points} pt, totale ${cumulative} pt)!`,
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

  async guessBatch(
    chatId: number,
    player: CruciverbaPlayer,
    entries: CruciverbaSlotGuessEntry[],
  ): Promise<CruciverbaGuessResult> {
    for (let i = 0; i < 5; i++) {
      try {
        return await this.applyGuessBatch(chatId, player, entries);
      } catch (error) {
        if (error instanceof RepeatedMove)
          return { status: 'invalid', player, pointsAwarded: 0, message: 'Mossa già registrata.' };
        if (!(error instanceof StaleRound)) throw error;
      }
    }
    return {
      status: 'invalid',
      player,
      pointsAwarded: 0,
      message: 'La partita è cambiata. Riprova.',
    };
  }

  private async applyGuessBatch(
    chatId: number,
    player: CruciverbaPlayer,
    entries: CruciverbaSlotGuessEntry[],
  ): Promise<CruciverbaGuessResult> {
    const game = await this.repo.getActiveGame(chatId);
    if (game && !this.repo.canPlay(game, player.telegramId))
      return { status: 'invalid', player, pointsAwarded: 0, message: 'Per giocare usa /c entra.' };
    if (!game) {
      return {
        status: 'no_active_game',
        player,
        pointsAwarded: 0,
        message: 'Nessun cruciverba attivo. Avviane uno con <code>/cruciverba</code>!',
      };
    }

    const now = new Date();
    const seen = new Set<string>();
    const feedback: string[] = [];
    let solvedCount = 0;
    let totalPoints = 0;
    let wrongCount = 0;

    for (const entry of entries) {
      const dedupeKey = `${entry.number}${entry.direction ?? ''}:${entry.word}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const slot = this.resolveSlot(game, entry.number, entry.direction, entry.word);
      if (!slot) {
        feedback.push(`⚠️ <b>${entry.number}${entry.direction ?? ''}</b> inesistente`);
        continue;
      }

      const label = `${slot.number}${slot.direction}`;
      if (slot.solved) {
        feedback.push(`ℹ️ <b>${label}</b> già risolta (${escapeHtml(slot.word)})`);
        continue;
      }

      if (slot.word === entry.word) {
        slot.solved = true;
        slot.solvedById = player.telegramId;
        slot.solvedBy = player.userHandle || player.name || 'giocatore';
        slot.solvedAt = now;
        game.lastSolvedKey = label;
        const pts = slot.word.length;
        solvedCount += 1;
        totalPoints += pts;
        feedback.push(`✅ <b>${label}: ${escapeHtml(slot.word)}</b> (+${pts} pt)`);
      } else {
        wrongCount += 1;
        feedback.push(
          `❌ <b>${label}: ${escapeHtml(entry.word)}</b> non corretta (${slot.word.length} lettere)`,
        );
      }
    }

    game.lastActivityAt = now;
    game.wrongAttempts += wrongCount;

    const remaining = game.words.filter((w) => !w.solved);
    const completed = solvedCount > 0 && remaining.length === 0;
    if (completed) {
      totalPoints += 5;
      game.status = 'won';
    }

    await this.repo.saveGame(
      game,
      solvedCount > 0 ? scoreEvent(player, totalPoints, completed, solvedCount) : undefined,
    );

    if (solvedCount === 0) {
      return {
        status: 'word_miss',
        player,
        pointsAwarded: 0,
        message: feedback.join('\n') || 'Nessuna risposta valida trovata.',
        game,
      };
    }

    const cumulative = await this.repo.pointsFor(chatId, player.telegramId);
    const imageBuffer = await renderCruciverbaJpg(game, { revealAll: completed });

    if (completed) {
      return {
        status: 'game_won',
        player,
        pointsAwarded: totalPoints,
        imageBuffer,
        game,
        message: [
          `🏆 <b>CRUCIVERBA COMPLETATO!</b>`,
          ...roundNotes(game, 'c'),
          ...feedback,
          `Punti assegnati a <b>${escapeHtml(player.userHandle)}</b>: <b>+${totalPoints} pt</b> (bonus chiusura +5) · Totale: <b>${cumulative} pt</b>`,
          '',
          `📊 Classifica: <code>/c top</code> · Nuova sfida: <code>/cruciverba nuova [tema]</code>`,
        ].join('\n'),
      };
    }

    return {
      status: 'word_solved',
      player,
      pointsAwarded: totalPoints,
      imageBuffer,
      game,
      message: [
        `🧩 <b>Risposte di ${escapeHtml(player.userHandle)}</b> (+${totalPoints} pt, totale ${cumulative} pt):`,
        ...feedback,
        '',
        `Mancano <b>${remaining.length}</b> parole.`,
        '',
        this.formatClues(game, true),
      ].join('\n'),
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

    if (!this.repo.canPlay(game)) return { text: 'Per giocare usa /c entra.' };
    if (
      game.level === 'difficile' &&
      game.words.reduce((sum, w) => sum + w.revealedIndices.length, 0) >=
        Math.ceil(game.words.length / 3)
    ) {
      return { text: 'Indizi esauriti per il livello difficile.' };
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
    if (!this.repo.canPlay(game, player.telegramId)) return { text: 'Per giocare usa /c entra.' };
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

    const sections: string[] = roundNotes(game, 'c');
    if (game.level === 'difficile')
      sections.push('Indizi totali disponibili · ' + Math.ceil(game.words.length / 3));
    if (horizontal.length > 0) {
      sections.push(`<b>➡️ ORIZZONTALI (O)</b>\n${horizontal.map(renderLine).join('\n')}`);
    }
    if (vertical.length > 0) {
      sections.push(`<b>⬇️ VERTICALI (V)</b>\n${vertical.map(renderLine).join('\n')}`);
    }
    return sections.join('\n\n');
  }
}
