import { describe, expect, it } from 'vitest';
import { CURATED_CRUCIVERBA_THEMES } from '../src/games/cruciverba/bank.js';
import {
  generateCrosswordLayout,
  validateCrosswordLayout,
} from '../src/games/cruciverba/layout.js';
import { classifyCruciverbaIntent } from '../src/games/cruciverba/intent.js';
import { renderCruciverbaJpg } from '../src/games/cruciverba/renderer.js';
import { CruciverbaRepository } from '../src/games/cruciverba/repository.js';
import { CruciverbaService } from '../src/games/cruciverba/service.js';
import { cruciverbaCommand } from '../src/telegram/handlers/commands/cruciverba.js';
import type { ChatContext, IncomingMessage, Person } from '../src/domain/types.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import type { Services } from '../src/services/index.js';

describe('Cruciverba layout engine', () => {
  it('builds a strictly valid, connected grid for every curated theme', () => {
    for (const pack of CURATED_CRUCIVERBA_THEMES) {
      const layout = generateCrosswordLayout(pack.entries, {
        maxRows: 14,
        maxCols: 14,
        maxWords: 11,
        trials: 32,
      });
      expect(layout, `theme ${pack.theme}`).not.toBeNull();
      expect(layout!.placed.length).toBeGreaterThanOrEqual(6);
      expect(layout!.intersections).toBeGreaterThanOrEqual(5);

      const validation = validateCrosswordLayout(layout!);
      expect(validation, `theme ${pack.theme}: ${validation.errors.join('; ')}`).toEqual({
        valid: true,
        errors: [],
      });
    }
  });

  it('shares the same clue number when O and V words start on the same cell', () => {
    const layout = generateCrosswordLayout(
      [
        { word: 'CASA', clue: 'Abitazione' },
        { word: 'CANE', clue: 'Amico fedele' },
        { word: 'SOLE', clue: 'Stella vicina' },
        { word: 'MARE', clue: 'Acqua salata' },
      ],
      { maxRows: 10, maxCols: 10, maxWords: 4, trials: 16 },
    );
    expect(layout).not.toBeNull();
    const validation = validateCrosswordLayout(layout!);
    expect(validation.valid).toBe(true);

    const byStart = new Map<string, number>();
    for (const word of layout!.placed) {
      const key = `${word.row},${word.col}`;
      const prev = byStart.get(key);
      if (prev !== undefined) {
        expect(word.number).toBe(prev);
      } else {
        byStart.set(key, word.number);
      }
    }
  });
});

describe('Cruciverba renderer, intent, service, and command', () => {
  it('renders crisp JPEG images for initial, partial, and revealed grids', async () => {
    const repo = new CruciverbaRepository();
    const service = new CruciverbaService(repo);
    const started = await service.startRound(42, { telegramId: 1, userHandle: '@starter' });

    expect(started.imageBuffer[0]).toBe(0xff);
    expect(started.imageBuffer[1]).toBe(0xd8);
    expect(started.imageBuffer.length).toBeGreaterThan(10_000);

    const firstWord = started.game.words[0]!;
    const solved = await service.guess(
      42,
      { telegramId: 2, userHandle: '@player' },
      `${firstWord.number}${firstWord.direction} ${firstWord.word}`,
    );
    expect(solved.status).toBe('word_solved');
    expect(solved.imageBuffer?.[0]).toBe(0xff);
    expect(solved.imageBuffer?.[1]).toBe(0xd8);

    const revealed = await renderCruciverbaJpg(solved.game!, { revealAll: true });
    expect(revealed[0]).toBe(0xff);
    expect(revealed[1]).toBe(0xd8);
    expect(revealed[revealed.length - 2]).toBe(0xff);
    expect(revealed[revealed.length - 1]).toBe(0xd9);
  });

  it('supports full gameplay lifecycle, hints, leaderboard, stop reveal, and avoids repeating words', async () => {
    const repo = new CruciverbaRepository();
    const service = new CruciverbaService(repo);
    const starter = { telegramId: 10, userHandle: '@alice' };
    const bob = { telegramId: 20, userHandle: '@bob' };

    const round1 = await service.startRound(99, starter);
    const round1Words = new Set(round1.game.words.map((w) => w.word));
    expect(round1.text).toContain('ORIZZONTALI');
    expect(round1.text).toContain('VERTICALI');

    // Wrong guess
    const wrong = await service.guess(
      99,
      bob,
      `${round1.game.words[0]!.number}${round1.game.words[0]!.direction} ZZZQQQ`,
    );
    expect(wrong.status).toBe('word_miss');

    // Hint reveals one letter
    const hint = await service.revealHint(99);
    expect(hint.imageBuffer).toBeDefined();
    expect(hint.text).toContain('Indizio');

    // Solve all words: first by slot, remaining by plain word
    const first = round1.game.words[0]!;
    const rFirst = await service.guess(99, bob, `${first.number}${first.direction} ${first.word}`);
    expect(rFirst.status).toBe('word_solved');
    expect(rFirst.pointsAwarded).toBe(first.word.length);

    let lastStatus = rFirst.status;
    for (const w of round1.game.words.slice(1)) {
      const res = await service.guess(99, bob, w.word);
      lastStatus = res.status;
    }
    expect(lastStatus).toBe('game_won');

    const lb = await service.getLeaderboardText(99);
    expect(lb).toContain('@bob');

    // Second round avoids repeating the previous round's words.
    const round2 = await service.startRound(99, starter);
    const overlap = round2.game.words.filter((w) => round1Words.has(w.word));
    expect(overlap.length).toBeLessThan(round2.game.words.length);

    // Stop reveals full solution
    const stopped = await service.stopRound(99, starter);
    expect(stopped.imageBuffer).toBeDefined();
    expect(stopped.text).toContain('soluzione completa');
  });

  it('classifies slot guesses, hints, and reply guesses without hijacking chat', () => {
    expect(classifyCruciverbaIntent('1O CASA')).toEqual({
      type: 'slot_guess',
      number: 1,
      direction: 'O',
      word: 'CASA',
    });
    expect(classifyCruciverbaIntent('3 verticale gatto')).toEqual({
      type: 'slot_guess',
      number: 3,
      direction: 'V',
      word: 'GATTO',
    });
    expect(classifyCruciverbaIntent('indizio 2V')).toEqual({
      type: 'request_hint',
      number: 2,
      direction: 'V',
    });
    expect(classifyCruciverbaIntent('PIZZA', { isReplyToBot: true })).toEqual({
      type: 'word_guess',
      word: 'PIZZA',
    });
    expect(classifyCruciverbaIntent('che ore sono?')).toEqual({ type: 'assistant_message' });
    expect(classifyCruciverbaIntent('stasera usciamo a bere una birra')).toEqual({
      type: 'assistant_message',
    });
    expect(classifyCruciverbaIntent('ciao', { isReplyToBot: true })).toEqual({
      type: 'assistant_message',
    });
  });

  it('cruciverbaCommand returns a JPG imageBuffer and HTML clues', async () => {
    const repo = new CruciverbaRepository();
    const cruciverba = new CruciverbaService(repo);
    const person: Person = { telegramId: 1, userHandle: '@tester' };
    const context: ChatContext = {
      chatId: 555,
      isGroup: true,
      isBotMentioned: true,
      isGroupAdmin: false,
      isReplyToBot: false,
    };
    const input = (args: string[]): HandlerInput => ({
      services: { cruciverba } as unknown as Services,
      person,
      context,
      message: { messageText: '/cruciverba', timestamp: new Date() } as IncomingMessage,
      args,
      botUsername: 'GooNeuroBot',
      addressed: true,
    });

    const startRes = await cruciverbaCommand.handle(input([]));
    expect(startRes?.imageBuffer).toBeDefined();
    expect(startRes?.imageBuffer?.[0]).toBe(0xff);
    expect(startRes?.imageBuffer?.[1]).toBe(0xd8);
    expect(startRes?.rawText).toContain('CRUCIVERBA');
    expect(startRes?.textFormat).toBe('html');

    const rulesRes = await cruciverbaCommand.handle(input(['regole']));
    expect(rulesRes?.rawText).toContain('REGOLAMENTO DEL CRUCIVERBA');

    const stopRes = await cruciverbaCommand.handle(input(['stop']));
    expect(stopRes?.imageBuffer).toBeDefined();
  });
});
