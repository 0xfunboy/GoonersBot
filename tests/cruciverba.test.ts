import { describe, expect, it, vi } from 'vitest';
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
import { localizeResponse, sendResponse } from '../src/telegram/render.js';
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

  it('tracks and deletes previous board and transient messages across a Cruciverba lifecycle', async () => {
    const repo = new CruciverbaRepository();
    const cruciverba = new CruciverbaService(repo);
    const services = {
      cruciverba,
      getLanguage: async () => 'it',
      localizer: { t: () => undefined },
    } as unknown as Services;
    const person: Person = { telegramId: 1, userHandle: '@tester' };
    const context: ChatContext = {
      chatId: 777,
      isGroup: true,
      isBotMentioned: true,
      isGroupAdmin: false,
      isReplyToBot: false,
    };

    let nextMsgId = 100;
    const deleted: number[] = [];
    const ctx = {
      chat: { id: 777 },
      message: { message_id: 1 },
      api: {
        deleteMessage: vi.fn(async (_chatId: number, messageId: number) => {
          deleted.push(messageId);
          return true;
        }),
      },
      replyWithPhoto: vi.fn(async () => ({ message_id: ++nextMsgId })),
      reply: vi.fn(async () => ({ message_id: ++nextMsgId })),
    };

    const runCmd = async (args: string[]) => {
      const res = await cruciverbaCommand.handle({
        services,
        person,
        context,
        message: { messageText: `/c ${args.join(' ')}`, timestamp: new Date() } as IncomingMessage,
        args,
        botUsername: 'GooNeuroBot',
        addressed: true,
      });
      if (!res) return undefined;
      const localized = await localizeResponse(services, 777, res);
      await sendResponse(ctx as never, localized);
      return res;
    };

    // 1. Start round -> photo 101 (+ overflow clues 102 if > 1000 chars)
    await runCmd([]);
    const startGame = await cruciverba.getActiveGame(777);
    const boardIds1 = [...(startGame?.lastBoardMessageIds ?? [])];
    expect(boardIds1.length).toBeGreaterThanOrEqual(1);
    expect(deleted).toEqual([]);

    // 2. First wrong guess -> keeps board untouched, records transient
    const firstWord = startGame!.words[0]!;
    await runCmd([`${firstWord.number}${firstWord.direction}`, 'ZZZQQQ']);
    const afterMiss1 = await cruciverba.getActiveGame(777);
    expect(deleted).toEqual([]);
    expect(afterMiss1?.lastBoardMessageIds).toEqual(boardIds1);
    expect(afterMiss1?.transientMessageIds).toHaveLength(1);
    const miss1Id = afterMiss1!.transientMessageIds![0]!;

    // 3. Second wrong guess -> deletes only first wrong-guess message, preserves board
    await runCmd([`${firstWord.number}${firstWord.direction}`, 'XXXYYY']);
    const afterMiss2 = await cruciverba.getActiveGame(777);
    expect(deleted).toEqual([miss1Id]);
    expect(afterMiss2?.lastBoardMessageIds).toEqual(boardIds1);
    expect(afterMiss2?.transientMessageIds).toHaveLength(1);
    const miss2Id = afterMiss2!.transientMessageIds![0]!;

    // 4. Solve a word -> deletes previous board + transient wrong guess, records new board IDs
    await runCmd([`${firstWord.number}${firstWord.direction}`, firstWord.word]);
    const afterSolve = await cruciverba.getActiveGame(777);
    expect(deleted).toEqual(expect.arrayContaining([...boardIds1, miss1Id, miss2Id]));
    const boardIds2 = [...(afterSolve?.lastBoardMessageIds ?? [])];
    expect(boardIds2.length).toBeGreaterThanOrEqual(1);
    expect(afterSolve?.transientMessageIds).toEqual([]);

    // 5. Leaderboard -> does NOT delete active board
    const deletedBeforeTop = [...deleted];
    await runCmd(['top']);
    expect(deleted).toEqual(deletedBeforeTop);

    // 6. Hint -> deletes previous board, includes remaining clues, records new board IDs
    const hintRes = await runCmd(['indizio']);
    expect(hintRes?.rawText).toMatch(/ORIZZONTALI|VERTICALI/);
    expect(deleted).toEqual(expect.arrayContaining(boardIds2));
    const afterHint = await cruciverba.getActiveGame(777);
    const boardIds3 = [...(afterHint?.lastBoardMessageIds ?? [])];
    expect(boardIds3.length).toBeGreaterThanOrEqual(1);

    // 7. Stop -> deletes previous board, leaves final solution message
    await runCmd(['stop']);
    expect(deleted).toEqual(expect.arrayContaining(boardIds3));
    expect(await cruciverba.getActiveGame(777)).toBeNull();
  });

  it('parses multi-line batch guesses, uncertainty ?, notes/emojis, and 0-for-O typos', () => {
    expect(
      classifyCruciverbaIntent(
        '2O linux\n4O token (but not sure)\n5O cloud\n6O macchina di turing ☺️\n7O buffer? \n9O frame',
        { isReplyToBot: true },
      ),
    ).toEqual({
      type: 'batch_guess',
      guesses: [
        { number: 2, direction: 'O', word: 'LINUX' },
        { number: 4, direction: 'O', word: 'TOKEN' },
        { number: 5, direction: 'O', word: 'CLOUD' },
        { number: 6, direction: 'O', word: 'MACCHINADITURING' },
        { number: 7, direction: 'O', word: 'BUFFER' },
        { number: 9, direction: 'O', word: 'FRAME' },
      ],
    });

    expect(classifyCruciverbaIntent('20 linux', { isReplyToBot: true })).toEqual({
      type: 'slot_guess',
      number: 20,
      word: 'LINUX',
    });
    expect(classifyCruciverbaIntent('20 minuti', { isReplyToBot: false })).toEqual({
      type: 'assistant_message',
    });
    expect(classifyCruciverbaIntent('7O buffer?', { isReplyToBot: false })).toEqual({
      type: 'slot_guess',
      number: 7,
      direction: 'O',
      word: 'BUFFER',
    });
  });

  it('resolves bare/typo slot numbers and processes multi-word batch guesses cleanly', async () => {
    const repo = new CruciverbaRepository();
    const service = new CruciverbaService(repo);
    const starter = { telegramId: 1, userHandle: '@starter' };
    const player = { telegramId: 2, userHandle: '@frenciula' };

    const started = await service.startRound(1001, starter);
    const game = started.game;
    game.words = [
      {
        number: 2,
        direction: 'O',
        row: 0,
        col: 0,
        word: 'LINUX',
        clue: 'OS open source',
        solved: false,
        revealedIndices: [],
      },
      {
        number: 4,
        direction: 'O',
        row: 2,
        col: 0,
        word: 'TOKEN',
        clue: 'Unità AI',
        solved: false,
        revealedIndices: [],
      },
      {
        number: 5,
        direction: 'O',
        row: 4,
        col: 0,
        word: 'CLOUD',
        clue: 'Nuvola',
        solved: false,
        revealedIndices: [],
      },
      {
        number: 6,
        direction: 'O',
        row: 6,
        col: 0,
        word: 'ROBOT',
        clue: 'Macchina',
        solved: false,
        revealedIndices: [],
      },
      {
        number: 10,
        direction: 'V',
        row: 0,
        col: 0,
        word: 'OLIO',
        clue: 'Oro liquido',
        solved: false,
        revealedIndices: [],
      },
    ];
    await repo.saveGame(game);

    // 20 -> typo for 2O
    const typoRes = await service.guess(1001, starter, '20 linux');
    expect(typoRes.status).toBe('word_solved');
    expect(typoRes.message).toContain('2O: LINUX');

    // 10 -> bare exact match for 10V
    const bareRes = await service.guess(1001, starter, '10 olio');
    expect(bareRes.status).toBe('word_solved');
    expect(bareRes.message).toContain('10V: OLIO');

    // Batch guess with already-solved, two hits, one miss, and one nonexistent slot
    const batchRes = await service.guessBatch(1001, player, [
      { number: 2, direction: 'O', word: 'LINUX' },
      { number: 4, direction: 'O', word: 'TOKEN' },
      { number: 5, direction: 'O', word: 'CLOUD' },
      { number: 6, direction: 'O', word: 'MACCHINADITURING' },
      { number: 99, direction: 'O', word: 'TEST' },
    ]);
    expect(batchRes.status).toBe('word_solved');
    expect(batchRes.pointsAwarded).toBe(10); // TOKEN (5) + CLOUD (5)
    expect(batchRes.imageBuffer).toBeDefined();
    expect(batchRes.message).toContain('2O');
    expect(batchRes.message).toContain('già risolta');
    expect(batchRes.message).toContain('4O: TOKEN');
    expect(batchRes.message).toContain('5O: CLOUD');
    expect(batchRes.message).toContain('MACCHINADITURING');
    expect(batchRes.message).toContain('99O');

    const lb = await repo.getLeaderboard(1001, 10);
    const frenciulaScore = lb.find((s) => s.telegramId === 2);
    expect(frenciulaScore?.totalPoints).toBe(10);
    expect(frenciulaScore?.wordsSolved).toBe(2);
  });
});
