import { describe, it, expect } from 'vitest';
import { ParoliereService } from '../src/games/paroliere/service.js';
import { CruciverbaService } from '../src/games/cruciverba/service.js';
import { paroliereCommand } from '../src/telegram/handlers/commands/paroliere.js';
import { cruciverbaCommand } from '../src/telegram/handlers/commands/cruciverba.js';
import type { HandlerInput } from '../src/telegram/handlers/types.js';
import { adaptiveLevel, parseRoundOptions } from '../src/games/roundOptions.js';

const a = { userHandle: '@a', telegramId: 1 };
const b = { userHandle: '@b', telegramId: 2 };

describe('explicit game options', () => {
  it('leaves default custom themes alone and rejects conflicting levels', () => {
    expect(parseRoundOptions(['facile', '--auto'])).toEqual({
      options: {},
      theme: 'facile --auto',
    });
    expect(parseRoundOptions(['--coop', '--auto', 'natura'])).toEqual({
      options: { cooperative: true, difficulty: 'auto' },
      theme: 'natura',
    });
    expect(parseRoundOptions(['--auto', '--difficile'])).toBeNull();
    expect(adaptiveLevel([{ status: 'won' }])).toBe('standard');
    expect(adaptiveLevel([{ status: 'lost' }, { status: 'cancelled' }])).toBe('facile');
    expect(
      adaptiveLevel([
        { status: 'won', wrongAttempts: 0 },
        { status: 'won', wrongAttempts: 2 },
      ]),
    ).toBe('difficile');
  });
  it('adapts the next explicit round only in its topic and preserves defaults elsewhere', async () => {
    const game = new ParoliereService();
    for (let i = 0; i < 2; i++) {
      const started = await game.forTopic(22, 10 * i + 1, 1).startRound(-50, a);
      expect(started.game.teamIds).toBeUndefined();
      expect(started.game.maxErrors).toBe(7);
      await game.forTopic(22, 10 * i + 2, 1).guess(-50, a, started.game.word);
    }
    const next = await game
      .forTopic(22, 21, 1)
      .startRound(-50, a, undefined, { difficulty: 'auto' });
    expect(next.game.maxErrors).toBe(5);
    expect(next.game.level).toBe('difficile');
    const other = await game
      .forTopic(23, 22, 1)
      .startRound(-50, a, undefined, { difficulty: 'auto' });
    expect(other.game.maxErrors).toBe(7);
    expect(other.game.level).toBe('standard');
  });
  for (const name of ['paroliere', 'cruciverba'] as const) {
    it(
      'requires explicit membership before playing, closes on last leave and preserves individual scores in ' +
        name,
      async () => {
        const services = { paroliere: new ParoliereService(), cruciverba: new CruciverbaService() };
        let messageId = 0;
        const cmd = name === 'paroliere' ? paroliereCommand : cruciverbaCommand;
        const call = (person: typeof a, ...args: string[]) =>
          cmd.handle({
            services,
            person,
            args,
            context: { chatId: -99, messageId: ++messageId, threadId: 8 },
          } as unknown as HandlerInput);
        const game = services[name];
        const active = () => game.forTopic(8).getActiveGame(-99);
        const start = await call(a, 'nuova', '--coop', '--facile');
        expect(start?.rawText).toContain('Squadra');
        const first = await active();
        expect(first?.teamIds).toEqual([1]);
        if (first && 'words' in first) expect(first.words[0]?.revealedIndices).toEqual([0]);
        else if (first) expect(first.maxErrors).toBe(10);
        expect((await call(b, 'stop'))?.rawText).toContain('entra');
        expect((await call(b, 'indizio'))?.rawText).toContain('entra');
        expect((await game.forTopic(8, ++messageId, 2).guess(-99, b, 'A')).status).toBe('invalid');
        expect((await active())?.revision).toBe(first?.revision);
        await call(b, 'entra');
        await call(b, 'entra');
        expect((await active())?.teamIds).toEqual([1, 2]);
        const input = first && 'word' in first ? first.normalizedWord[0]! : first!.words[0]!.word;
        const move = await game.forTopic(8, ++messageId, 2).guess(-99, b, input);
        expect(move.pointsAwarded).toBeGreaterThan(0);
        expect((await call(a, 'squadra'))?.rawText).toContain(move.pointsAwarded + ' pt totali');
        await call(b, 'esci');
        expect((await active())?.teamIds).toEqual([1]);
        expect((await call(a, 'esci'))?.rawText).toContain('chiusa');
        expect(await active()).toBeNull();
        expect((await call(b, 'top'))?.rawText).toContain('@b');
      },
    );
  }
});
