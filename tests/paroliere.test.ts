import { describe, expect, it, vi } from 'vitest';
import { ParoliereService, normalizeItalianWord } from '../src/games/paroliere/service.js';
import { ParoliereRepository } from '../src/games/paroliere/repository.js';
import { classifyParoliereIntent, generateGameCommentary } from '../src/games/paroliere/cortex.js';
import type { LLMProvider } from '../src/providers/llm/types.js';
import { paroliereCommand } from '../src/telegram/handlers/commands/paroliere.js';
import { localizeResponse, sendResponse } from '../src/telegram/render.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import type { Services } from '../src/services/index.js';
import type { ChatContext, IncomingMessage, Person } from '../src/domain/types.js';

describe('Paroliere Game Engine', () => {
  it('normalizes Italian words by stripping accents, symbols and lowercase', () => {
    expect(normalizeItalianWord('  tàvernello!  ')).toBe('TAVERNELLO');
    expect(normalizeItalianWord('piadina romagnòla')).toBe('PIADINAROMAGNOLA');
    expect(normalizeItalianWord('È')).toBe('E');
    expect(normalizeItalianWord('123!?')).toBe('');
  });

  it('starts a new round and initializes board with secret word', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const round = await service.startRound(12345, starter);

    expect(round.game.status).toBe('active');
    expect(round.game.revealedLetters).toHaveLength(0);
    expect(round.game.currentStrikes).toBe(0);
    expect(round.text).toContain('IL PAROLIERE');
    expect(round.text).toContain('_');

    // Prevent double start
    const doubleStart = await service.startRound(12345, starter);
    expect(doubleStart.text).toContain('già una partita in corso');
  });

  it('handles letter hit, repeated letter, and letter miss', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const round = await service.startRound(12345, starter);
    const game = round.game;

    // Force deterministic word for test
    game.word = 'TAVERNELLO';
    game.normalizedWord = 'TAVERNELLO';
    await repo.saveGame(game);

    const player2 = { telegramId: 1002, userHandle: '@giocatore2' };

    // Letter hit: 'L' appears 2 times in TAVERNELLO -> +2 points
    const hitResult = await service.guess(12345, player2, 'L');
    expect(hitResult.status).toBe('letter_hit');
    expect(hitResult.pointsAwarded).toBe(2);
    expect(hitResult.game?.revealedLetters).toContain('L');
    expect(hitResult.message).toContain('2 volte');

    // Repeated letter
    const repeatResult = await service.guess(12345, player2, 'L');
    expect(repeatResult.status).toBe('already_tried');
    expect(repeatResult.pointsAwarded).toBe(0);

    // Letter miss: 'Z'
    const missResult = await service.guess(12345, player2, 'Z');
    expect(missResult.status).toBe('letter_miss');
    expect(missResult.pointsAwarded).toBe(0);
    expect(missResult.game?.wrongLetters).toContain('Z');
    expect(missResult.game?.currentStrikes).toBe(1);
  });

  it('allows guessing the exact full word to win all remaining letters plus bonus', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const round = await service.startRound(12345, starter);
    const game = round.game;
    game.word = 'MORTADELLA';
    game.normalizedWord = 'MORTADELLA';
    // Reveal 'M'
    game.revealedLetters = ['M'];
    await repo.saveGame(game);

    const solver = { telegramId: 1003, userHandle: '@campione' };
    const winResult = await service.guess(12345, solver, 'mortadella');

    expect(winResult.status).toBe('word_hit');
    expect(winResult.pointsAwarded).toBeGreaterThan(5); // remaining letters (9) + bonus
    expect(winResult.message).toContain('BINGO! PAROLA ESATTA!');
    expect(winResult.game?.status).toBe('won');
    expect(winResult.game?.winner?.telegramId).toBe(1003);

    // Leaderboard check
    const lb = await service.getLeaderboardText(12345);
    expect(lb).toContain('@campione');
    expect(lb).toContain('1 parole');
  });

  it('triggers game over when strikes reach maxErrors', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const round = await service.startRound(12345, starter);
    const game = round.game;
    game.word = 'PIADINA';
    game.normalizedWord = 'PIADINA';
    game.maxErrors = 2;
    await repo.saveGame(game);

    const player = { telegramId: 1004, userHandle: '@sfortunato' };
    await service.guess(12345, player, 'Z');
    const gameOver = await service.guess(12345, player, 'K');

    expect(gameOver.status).toBe('game_over');
    expect(gameOver.game?.status).toBe('lost');
    expect(gameOver.message).toContain('PIADINA');
  });

  it('unlocks progressive clues and supports stop/surrender', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const round = await service.startRound(12345, starter);
    const game = round.game;
    game.word = 'TEST';
    game.clues = ['Indizio 1', 'Indizio 2', 'Indizio 3'];
    await repo.saveGame(game);

    const hint1 = await service.unlockHint(12345);
    expect(hint1).toContain('Indizio #1/3');
    expect(hint1).toContain('Indizio 1');

    const hint2 = await service.unlockHint(12345);
    expect(hint2).toContain('Indizio #2/3');
    expect(hint2).toContain('Indizio 2');

    const stopped = await service.stopRound(12345, starter);
    expect(stopped).toContain('Partita annullata');
    expect(stopped).toContain('TEST');

    const activeAfterStop = await service.getActiveGame(12345);
    expect(activeAfterStop).toBeNull();
  });

  it('routes through paroliereCommand correctly', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);

    const fakeServices = {
      paroliere: service,
    } as unknown as Services;

    const fakePerson: Person = {
      telegramId: 777,
      userHandle: '@giocatoreX',
    };

    const fakeContext: ChatContext = {
      chatId: 9999,
      isGroup: true,
      isGroupAdmin: false,
      isBotMentioned: false,
      isReplyToBot: false,
    };

    const fakeMessage = {} as IncomingMessage;

    const input = (args: string[]): HandlerInput => ({
      services: fakeServices,
      person: fakePerson,
      context: fakeContext,
      message: fakeMessage,
      args,
      botUsername: 'GooNeuroBot',
      addressed: true,
    });

    // 1. /paroliere (start)
    const startRes = await paroliereCommand.handle(input([]));
    expect(startRes?.rawText).toContain('IL PAROLIERE');

    // 2. /paroliere indizio
    const hintRes = await paroliereCommand.handle(input(['indizio']));
    expect(hintRes?.rawText).toContain('Indizio #1');

    // 3. /paroliere top
    const topRes = await paroliereCommand.handle(input(['top']));
    expect(topRes?.rawText).toContain('Classifica Paroliere');

    // 4. /paroliere stop
    const stopRes = await paroliereCommand.handle(input(['stop']));
    expect(stopRes?.rawText).toContain('annullata');
  });

  it('correctly disambiguates game moves from assistant messages with classifyParoliereIntent', () => {
    // 1. Single letter guesses
    expect(classifyParoliereIntent('L')).toEqual({ type: 'letter_guess', letter: 'L' });
    expect(classifyParoliereIntent('  r ')).toEqual({ type: 'letter_guess', letter: 'R' });
    expect(classifyParoliereIntent('è')).toEqual({ type: 'letter_guess', letter: 'E' });

    // 2. Natural letter guess phrases
    expect(classifyParoliereIntent('prova la R')).toEqual({ type: 'letter_guess', letter: 'R' });
    expect(classifyParoliereIntent('dico la S')).toEqual({ type: 'letter_guess', letter: 'S' });
    expect(classifyParoliereIntent('lettera B')).toEqual({ type: 'letter_guess', letter: 'B' });
    expect(
      classifyParoliereIntent('@GooNeuroBot metto la Z', { botUsername: 'GooNeuroBot' }),
    ).toEqual({
      type: 'letter_guess',
      letter: 'Z',
    });

    // 3. Natural word guess phrases
    expect(classifyParoliereIntent('secondo me è TAVERNELLO')).toEqual({
      type: 'word_guess',
      word: 'TAVERNELLO',
    });
    expect(classifyParoliereIntent('la parola è PIADINA')).toEqual({
      type: 'word_guess',
      word: 'PIADINA',
    });
    expect(classifyParoliereIntent('dico CARBONARA')).toEqual({
      type: 'word_guess',
      word: 'CARBONARA',
    });
    expect(classifyParoliereIntent('provo con LASAGNE')).toEqual({
      type: 'word_guess',
      word: 'LASAGNE',
    });

    // 4. Direct word guess when replying to bot or addressed
    expect(classifyParoliereIntent('MORTADELLA', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'word_guess',
      word: 'MORTADELLA',
    });

    // 5. Conversational stopwords must NEVER be treated as game moves even in reply to bot
    expect(classifyParoliereIntent('ciao', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'assistant_message',
    });
    expect(classifyParoliereIntent('grazie', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'assistant_message',
    });
    expect(classifyParoliereIntent('ok', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'assistant_message',
    });
    expect(classifyParoliereIntent('boh', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'assistant_message',
    });
    expect(classifyParoliereIntent('perché', { isReplyToBot: true, addressed: true })).toEqual({
      type: 'assistant_message',
    });

    // 6. Questions must NEVER be intercepted as word guesses
    expect(classifyParoliereIntent('chi sei?')).toEqual({ type: 'assistant_message' });
    expect(classifyParoliereIntent('come ti chiami?')).toEqual({ type: 'assistant_message' });
    expect(classifyParoliereIntent('che tempo fa a Roma?')).toEqual({ type: 'assistant_message' });
    expect(classifyParoliereIntent('cosa puoi fare?', { isReplyToBot: true })).toEqual({
      type: 'assistant_message',
    });

    // 7. Natural in-game controls
    expect(classifyParoliereIntent('indizio')).toEqual({ type: 'request_hint' });
    expect(classifyParoliereIntent('dammi un indizio?')).toEqual({ type: 'request_hint' });
    expect(classifyParoliereIntent('ci dai un indizio')).toEqual({ type: 'request_hint' });
    expect(classifyParoliereIntent('aiutino')).toEqual({ type: 'request_hint' });
    expect(classifyParoliereIntent('classifica')).toEqual({ type: 'request_leaderboard' });
    expect(classifyParoliereIntent('chi sta vincendo?')).toEqual({ type: 'request_leaderboard' });
    expect(classifyParoliereIntent('punti')).toEqual({ type: 'request_leaderboard' });
    expect(classifyParoliereIntent('mi arrendo')).toEqual({ type: 'request_stop' });
    expect(classifyParoliereIntent('resa')).toEqual({ type: 'request_stop' });
    expect(classifyParoliereIntent('stop paroliere')).toEqual({ type: 'request_stop' });

    // 8. General group chat discourse
    expect(classifyParoliereIntent('stasera andiamo tutti a mangiare la pizza')).toEqual({
      type: 'assistant_message',
    });
  });

  it('generates dynamic commentary and falls back reliably when LLM is unavailable', async () => {
    // Fallback commentary
    const fallbackComment = await generateGameCommentary({
      event: 'letter_hit',
      playerHandle: '@testuser',
      letterOrWord: 'R',
      occurrences: 2,
      strikes: 1,
      maxErrors: 7,
      remainingLetters: 4,
      category: 'Cucina',
    });
    expect(fallbackComment).toBeTruthy();
    expect(typeof fallbackComment).toBe('string');
    expect(fallbackComment.length).toBeGreaterThan(10);

    // With active mock LLM
    const fakeLlm = {
      capabilities: { chat: true },
      chatCompletion: async () => ({
        text: 'Colpo da maestro! La R spacca il tabellone.',
        usage: { estimated: false },
        model: 'cortex-mock',
      }),
    } as unknown as LLMProvider;

    const llmComment = await generateGameCommentary(
      {
        event: 'letter_hit',
        playerHandle: '@campione',
        letterOrWord: 'T',
        occurrences: 1,
        strikes: 0,
        maxErrors: 7,
        remainingLetters: 3,
        category: 'Cinema',
      },
      fakeLlm,
    );
    expect(llmComment).toBe('Colpo da maestro! La R spacca il tabellone.');
  });

  it('plays 30 consecutive rounds without repeating words in fallback mode', async () => {
    const repo = new ParoliereRepository();
    const service = new ParoliereService(repo);
    const starter = { telegramId: 1001, userHandle: '@giocatore1' };
    const seen = new Set<string>();

    for (let i = 0; i < 30; i++) {
      const round = await service.startRound(777, starter);
      expect(seen.has(round.game.normalizedWord)).toBe(false);
      seen.add(round.game.normalizedWord);
      await repo.cancelActiveGame(777);
    }

    expect(seen.size).toBe(30);
  });

  it('retries LLM generation when the model returns an already-used word', async () => {
    const { generateCortexWord } = await import('../src/games/paroliere/cortex.js');
    const seenPrompts: string[] = [];
    let calls = 0;
    const fakeLlm = {
      capabilities: { chat: true },
      jsonCompletion: async (input: { prompt: string }) => {
        seenPrompts.push(input.prompt);
        calls += 1;
        if (calls === 1) {
          return {
            word: 'TAVERNELLO',
            category: 'Bevande',
            difficulty: 'facile',
            clues: [
              'Indizio 1 abbastanza lungo',
              'Indizio 2 abbastanza lungo',
              'Indizio 3 abbastanza lungo',
            ],
          };
        }
        return {
          word: 'SUBMARINO',
          category: 'Trasporti',
          difficulty: 'media',
          clues: ['Naviga sotto il mare', 'Ha il periscopio', 'Sommergibile'],
        };
      },
    } as unknown as LLMProvider;

    const generated = await generateCortexWord(fakeLlm, undefined, ['TAVERNELLO', 'PIADINA']);
    expect(calls).toBe(2);
    expect(generated.word).toBe('SUBMARINO');
    expect(seenPrompts[0]).toContain('TAVERNELLO');
    expect(seenPrompts[0]).toContain('PIADINA');
  });

  it('tracks and deletes previous board messages across a Paroliere lifecycle', async () => {
    const repo = new ParoliereRepository();
    const paroliere = new ParoliereService(repo);
    const services = {
      paroliere,
      getLanguage: async () => 'it',
      localizer: { t: () => undefined },
    } as unknown as Services;
    const person: Person = { telegramId: 777, userHandle: '@giocatoreX' };
    const context: ChatContext = {
      chatId: 8888,
      isGroup: true,
      isGroupAdmin: false,
      isBotMentioned: false,
      isReplyToBot: false,
    };

    let nextMsgId = 200;
    const deleted: number[] = [];
    const ctx = {
      chat: { id: 8888 },
      message: { message_id: 1 },
      api: {
        deleteMessage: vi.fn(async (_chatId: number, messageId: number) => {
          deleted.push(messageId);
          return true;
        }),
      },
      reply: vi.fn(async () => ({ message_id: ++nextMsgId })),
    };

    const runCmd = async (args: string[]) => {
      const res = await paroliereCommand.handle({
        services,
        person,
        context,
        message: {} as IncomingMessage,
        args,
        botUsername: 'GooNeuroBot',
        addressed: true,
      });
      if (!res) return undefined;
      const localized = await localizeResponse(services, 8888, res);
      await sendResponse(ctx as never, localized);
      return res;
    };

    // 1. Start round -> records initial board message ID
    await runCmd([]);
    const active1 = await paroliere.getActiveGame(8888);
    expect(active1?.lastBoardMessageIds).toEqual([201]);
    expect(deleted).toEqual([]);

    // Force deterministic word for hit/miss checks
    active1!.word = 'PIADINA';
    active1!.normalizedWord = 'PIADINA';
    active1!.clues = ['Clue 1', 'Clue 2'];
    await repo.saveGame(active1!);

    // 2. Letter hit -> deletes 201, records 202
    await runCmd(['A']);
    expect(deleted).toEqual([201]);
    expect((await paroliere.getActiveGame(8888))?.lastBoardMessageIds).toEqual([202]);

    // 3. Letter miss -> deletes 202, records 203
    await runCmd(['Z']);
    expect(deleted).toEqual([201, 202]);
    expect((await paroliere.getActiveGame(8888))?.lastBoardMessageIds).toEqual([203]);

    // 4. Hint -> deletes 203, records 204
    await runCmd(['indizio']);
    expect(deleted).toEqual([201, 202, 203]);
    expect((await paroliere.getActiveGame(8888))?.lastBoardMessageIds).toEqual([204]);

    // 5. Leaderboard -> does NOT delete active board 204
    await runCmd(['top']);
    expect(deleted).toEqual([201, 202, 203]);

    // 6. Stop -> deletes 204, leaves final surrender message
    await runCmd(['stop']);
    expect(deleted).toEqual([201, 202, 203, 204]);
    expect(await paroliere.getActiveGame(8888)).toBeNull();
  });
});
