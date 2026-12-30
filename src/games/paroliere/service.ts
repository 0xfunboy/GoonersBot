import { roundNotes, type RoundOptions } from '../roundOptions.js';
import { scoreEvent, StaleRound, RepeatedMove } from '../roundStore.js';
import type { LLMProvider } from '../../providers/llm/types.js';
import type { ParoliereGameState, ParoliereGuessResult, ParolierePlayer } from './types.js';
import { ParoliereRepository } from './repository.js';
import {
  generateCortexWord,
  generateGameCommentary,
  getVictoryCommentAsync,
  getDefeatCommentAsync,
} from './cortex.js';

export function normalizeItalianWord(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z]/g, '');
}

let lastRoundNumber = 0;

export class ParoliereService {
  constructor(
    private readonly repo: ParoliereRepository = new ParoliereRepository(),
    private readonly llm?: LLMProvider,
  ) {}

  forTopic(topicId: number | null, messageId?: number, actorId?: number): ParoliereService {
    return new ParoliereService(this.repo.scoped({ topicId, messageId, actorId }), this.llm);
  }

  async getActiveGame(chatId: number): Promise<ParoliereGameState | null> {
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
    starter: ParolierePlayer,
    customTheme?: string,
    options: RoundOptions = {},
  ): Promise<{ text: string; game: ParoliereGameState }> {
    const existing = await this.repo.getActiveGame(chatId);
    if (existing) {
      return {
        text: `⚠️ C'è già una partita in corso in questo gruppo!\n\n${this.renderBoard(existing)}`,
        game: existing,
      };
    }

    const mode = await this.repo.newMode(chatId, starter.telegramId, options);
    const usedWords = await this.repo.getUsedWords(chatId);
    const wordData = await generateCortexWord(this.llm, customTheme, usedWords);
    const normalizedWord = normalizeItalianWord(wordData.word);
    const now = new Date();

    const game: ParoliereGameState = {
      chatId,
      ...mode,
      roundNumber: Math.max(Date.now(), lastRoundNumber + 1),
      word: wordData.word,
      normalizedWord,
      category: wordData.category,
      clues: wordData.clues,
      cluesRevealed: 0,
      revealedLetters: [],
      triedLetters: [],
      wrongLetters: [],
      wrongWords: [],
      maxErrors: mode.level === 'facile' ? 10 : mode.level === 'difficile' ? 5 : 7,
      currentStrikes: 0,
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
      return { game: active, text: this.renderBoard(active) };
    }

    const welcome = [
      `🎮 <b>IL PAROLIERE — Nuova Partita!</b>`,
      `Avviata da: <b>${escapeHtml(starter.userHandle || starter.name || 'un giocatore')}</b>`,
      '',
      this.renderBoard(game),
      '',
      `👉 <i>Scrivi una lettera (es. <code>L</code>) o prova la parola intera con <code>/p parola</code>!</i>`,
    ].join('\n');

    return { text: welcome, game };
  }

  async guess(
    chatId: number,
    player: ParolierePlayer,
    rawInput: string,
  ): Promise<ParoliereGuessResult> {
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
    player: ParolierePlayer,
    rawInput: string,
  ): Promise<ParoliereGuessResult> {
    const game = await this.repo.getActiveGame(chatId);
    if (game && !this.repo.canPlay(game, player.telegramId))
      return { status: 'invalid', player, pointsAwarded: 0, message: 'Per giocare usa /p entra.' };
    if (!game) {
      return {
        status: 'no_active_game',
        player,
        pointsAwarded: 0,
        message: 'Nessuna partita attiva al Paroliere. Avviane una con <code>/paroliere</code>!',
      };
    }

    const cleanInput = normalizeItalianWord(rawInput);
    if (!cleanInput) {
      return {
        status: 'invalid',
        player,
        pointsAwarded: 0,
        message: 'Tentativo non valido: inserisci almeno una lettera dell’alfabeto.',
        game,
      };
    }

    game.lastActivityAt = new Date();

    // 1. Single letter guess
    if (cleanInput.length === 1) {
      const letter = cleanInput;
      if (game.triedLetters.includes(letter)) {
        const commentary = await generateGameCommentary(
          {
            event: 'already_tried',
            playerHandle: player.userHandle,
            letterOrWord: letter,
            strikes: game.currentStrikes,
            maxErrors: game.maxErrors,
            remainingLetters: this.countHiddenLetters(game),
            category: game.category,
          },
          this.llm,
        );
        return {
          status: 'already_tried',
          player,
          pointsAwarded: 0,
          message: `${commentary}\n\n${this.renderBoard(game)}`,
          game,
        };
      }

      game.triedLetters.push(letter);
      const occurrences = (game.normalizedWord.match(new RegExp(letter, 'g')) || []).length;

      if (occurrences > 0) {
        game.revealedLetters.push(letter);
        const points = occurrences; // 1 point per letter found
        const event = scoreEvent(player, points, false);

        // Check if all letters are now revealed
        const remainingHidden = this.countHiddenLetters(game);
        if (remainingHidden === 0) {
          game.status = 'won';
          game.winner = {
            telegramId: player.telegramId,
            userHandle: player.userHandle,
            name: player.name,
            pointsWon: points,
          };
          await this.repo.saveGame(game, event);

          const winComment = await getVictoryCommentAsync(
            player.userHandle,
            game.word,
            points,
            game.category,
            this.llm,
          );
          const victoryText = [
            ...roundNotes(game, 'p'),
            `🎉 <b>PAROLA COMPLETATA!</b>`,
            `<b>${escapeHtml(player.userHandle)}</b> ha svelato l’ultima lettera!`,
            `La parola era: <b>${game.word}</b>`,
            `Punti guadagnati: <b>+${points} pt</b>`,
            '',
            winComment,
            '',
            `🏆 <i>Visualizza la classifica del gruppo con <code>/paroliere top</code> o avvia un’altra con <code>/paroliere</code>!</i>`,
          ].join('\n');

          return {
            status: 'game_won',
            player,
            pointsAwarded: points,
            message: victoryText,
            game,
            remainingLetters: 0,
          };
        }

        await this.repo.saveGame(game, event);
        const commentary = await generateGameCommentary(
          {
            event: 'letter_hit',
            playerHandle: player.userHandle,
            letterOrWord: letter,
            occurrences,
            strikes: game.currentStrikes,
            maxErrors: game.maxErrors,
            remainingLetters: remainingHidden,
            category: game.category,
          },
          this.llm,
        );

        const msg = [
          commentary,
          `🎯 Lettera <b>${letter}</b> presente ${occurrences > 1 ? `(${occurrences} volte)` : ''}! (+${points} pt per <b>${escapeHtml(player.userHandle)}</b>)`,
          '',
          this.renderBoard(game),
        ].join('\n');

        return {
          status: 'letter_hit',
          player,
          pointsAwarded: points,
          message: msg,
          game,
          remainingLetters: remainingHidden,
        };
      }

      // Letter miss
      game.wrongLetters.push(letter);
      game.currentStrikes++;

      if (game.currentStrikes >= game.maxErrors) {
        game.status = 'lost';
        await this.repo.saveGame(game);
        const defeatRoast = await getDefeatCommentAsync(game.word, game.category, this.llm);
        return {
          status: 'game_over',
          player,
          pointsAwarded: 0,
          message: `${defeatRoast}\n\nAvvia una rivincita con <code>/paroliere</code>!`,
          game,
        };
      }

      await this.repo.saveGame(game);
      const commentary = await generateGameCommentary(
        {
          event: 'letter_miss',
          playerHandle: player.userHandle,
          letterOrWord: letter,
          strikes: game.currentStrikes,
          maxErrors: game.maxErrors,
          remainingLetters: this.countHiddenLetters(game),
          category: game.category,
        },
        this.llm,
      );

      const msg = [commentary, '', this.renderBoard(game)].join('\n');

      return {
        status: 'letter_miss',
        player,
        pointsAwarded: 0,
        message: msg,
        game,
      };
    }

    // 2. Full word guess
    if (cleanInput === game.normalizedWord) {
      // Winner!
      // Points won = number of letters that were still missing + difficulty bonus
      const remainingLetters = this.countHiddenLetters(game);
      const difficultyBonus = game.normalizedWord.length >= 10 ? 3 : 1;
      const totalPointsWon = Math.max(2, remainingLetters) + difficultyBonus;

      game.status = 'won';
      game.revealedLetters = Array.from(new Set(game.normalizedWord.split('')));
      game.winner = {
        telegramId: player.telegramId,
        userHandle: player.userHandle,
        name: player.name,
        pointsWon: totalPointsWon,
      };

      await this.repo.saveGame(game, scoreEvent(player, totalPointsWon, true));

      const winComment = await getVictoryCommentAsync(
        player.userHandle,
        game.word,
        totalPointsWon,
        game.category,
        this.llm,
      );
      const text = [
        ...roundNotes(game, 'p'),
        `🏆 <b>BINGO! PAROLA ESATTA!</b>`,
        `Grande colpo di <b>${escapeHtml(player.userHandle)}</b>!`,
        `La parola misteriosa era: <b>${game.word}</b>!`,
        `Punti guadagnati per le lettere mancanti + bonus: <b>+${totalPointsWon} pt</b>!`,
        '',
        winComment,
        '',
        `🎮 <i>Per una nuova sfida digita <code>/paroliere</code>, o guarda la classifica con <code>/paroliere top</code>!</i>`,
      ].join('\n');

      return {
        status: 'word_hit',
        player,
        pointsAwarded: totalPointsWon,
        message: text,
        game,
        remainingLetters: 0,
      };
    }

    // Wrong word guess
    game.wrongWords.push(cleanInput);
    game.currentStrikes++;

    if (game.currentStrikes >= game.maxErrors) {
      game.status = 'lost';
      await this.repo.saveGame(game);
      const defeatRoast = await getDefeatCommentAsync(game.word, game.category, this.llm);
      return {
        status: 'game_over',
        player,
        pointsAwarded: 0,
        message: `${defeatRoast}\n\nRitenta con una nuova partita: <code>/paroliere</code>!`,
        game,
      };
    }

    await this.repo.saveGame(game);
    const commentary = await generateGameCommentary(
      {
        event: 'word_miss',
        playerHandle: player.userHandle,
        letterOrWord: cleanInput,
        strikes: game.currentStrikes,
        maxErrors: game.maxErrors,
        remainingLetters: this.countHiddenLetters(game),
        category: game.category,
      },
      this.llm,
    );

    const msg = [commentary, '', this.renderBoard(game)].join('\n');

    return {
      status: 'word_miss',
      player,
      pointsAwarded: 0,
      message: msg,
      game,
    };
  }

  async unlockHint(chatId: number): Promise<string> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return 'Nessuna partita attiva. Iniziane una con <code>/paroliere</code>!';
    }

    if (!this.repo.canPlay(game)) return 'Per giocare usa /p entra.';
    if (game.cluesRevealed >= game.clues.length) {
      return '💡 Tutti gli indizi a disposizione sono già stati rivelati!';
    }

    game.cluesRevealed++;
    await this.repo.saveGame(game);

    const clueText = game.clues[game.cluesRevealed - 1]!;
    const hintIntro = await generateGameCommentary(
      {
        event: 'hint_revealed',
        playerHandle: 'giocatori',
        letterOrWord: '',
        strikes: game.currentStrikes,
        maxErrors: game.maxErrors,
        remainingLetters: this.countHiddenLetters(game),
        category: game.category,
      },
      this.llm,
    );

    return [
      hintIntro,
      `💡 <b>Indizio #${game.cluesRevealed}/${game.clues.length}:</b>`,
      `<i>"${escapeHtml(clueText)}"</i>`,
      '',
      this.renderBoard(game),
    ].join('\n');
  }

  async stopRound(chatId: number, player: ParolierePlayer): Promise<string> {
    const game = await this.repo.getActiveGame(chatId);
    if (!game) {
      return 'Nessuna partita attiva da annullare.';
    }

    if (!this.repo.canPlay(game, player.telegramId)) return 'Per giocare usa /p entra.';
    game.status = 'cancelled';
    await this.repo.saveGame(game);

    return [
      `🏳️ Partita annullata da <b>${escapeHtml(player.userHandle)}</b>.`,
      `La parola misteriosa era: <b>${game.word}</b>.`,
      '',
      'Avvia un nuovo round quando vuoi con <code>/paroliere</code>!',
    ].join('\n');
  }

  async getLeaderboardText(chatId: number): Promise<string> {
    const scores = await this.repo.getLeaderboard(chatId, 10);
    if (scores.length === 0) {
      return '📊 <b>Classifica Paroliere:</b>\nNessun punteggio registrato finora. Gioca con <code>/paroliere</code> per essere il primo!';
    }

    const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
    const lines = scores.map((score, i) => {
      const medal = medals[i] || '▫️';
      return `${medal} <b>${escapeHtml(score.userHandle)}</b> — <b>${score.totalPoints} pt</b> (${score.wordsWon} parole, ${score.lettersWon} lettere)`;
    });

    return [
      `🏆 <b>CLASSIFICA PAROLIERE DEL GRUPPO</b>`,
      '',
      ...lines,
      '',
      `🎯 <i>Gioca con <code>/paroliere</code> o <code>/p &lt;lettera&gt;</code>!</i>`,
    ].join('\n');
  }

  renderBoard(game: ParoliereGameState): string {
    const displayTiles = game.normalizedWord
      .split('')
      .map((letter) => (game.revealedLetters.includes(letter) ? letter : '_'))
      .join(' ');

    const remainingHidden = this.countHiddenLetters(game);
    const strikesLeft = game.maxErrors - game.currentStrikes;
    const errorsDisplay = game.wrongLetters.length > 0 ? game.wrongLetters.join(', ') : 'Nessuno';

    const hintsLine =
      game.cluesRevealed > 0
        ? `💡 Indizi usati: ${game.cluesRevealed}/${game.clues.length}\n` +
          game.clues
            .slice(0, game.cluesRevealed)
            .map((c, i) => `  #${i + 1}: <i>${escapeHtml(c)}</i>`)
            .join('\n')
        : `💡 Indizi disponibili: ${game.clues.length} (chiedi con <code>/p indizio</code>)`;

    return [
      ...roundNotes(game, 'p'),
      `🎭 Tema: <b>${escapeHtml(game.category)}</b>`,
      `Parola: <code>${displayTiles}</code>  (${game.word.length} lettere)`,
      '',
      `❌ Errori (${game.currentStrikes}/${game.maxErrors}): <code>${errorsDisplay}</code>`,
      `❤️ Tentativi rimasti: <b>${strikesLeft}</b>`,
      `💰 Punti parola in palio: <b>${Math.max(2, remainingHidden)} pt</b>`,
      '',
      hintsLine,
    ].join('\n');
  }

  private countHiddenLetters(game: ParoliereGameState): number {
    return game.normalizedWord.split('').filter((char) => !game.revealedLetters.includes(char))
      .length;
  }
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
