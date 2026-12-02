import { describe, expect, it, vi } from 'vitest';
import { ModeService } from '../src/services/modes.js';
import { BanService } from '../src/services/bans.js';
import { fakeStorage, inMemoryBans } from './helpers.js';

describe('ModeService.add (name heuristic)', () => {
  it('derives the mode name from the first sentence', async () => {
    const add = vi.fn().mockResolvedValue(true);
    const svc = new ModeService(fakeStorage({ modes: { add } }));
    const name = await svc.add(-1, 'Roast mode. Be funny and mean-ish but never hateful.', '@bob');
    expect(name).toBe('Roast mode');
    expect(add).toHaveBeenCalledWith(-1, 'Roast mode', expect.any(String), '@bob', false);
  });

  it('flags an [nsfw]-prefixed custom mode', async () => {
    const add = vi.fn().mockResolvedValue(true);
    const svc = new ModeService(fakeStorage({ modes: { add } }));
    const name = await svc.add(-1, '[nsfw] Filth. very explicit', '@bob');
    expect(name).toBe('Filth');
    expect(add).toHaveBeenCalledWith(-1, 'Filth', expect.any(String), '@bob', true);
  });
  it('returns null for empty description', async () => {
    const svc = new ModeService(fakeStorage({ modes: { add: vi.fn() } }));
    expect(await svc.add(-1, '   ', '@bob')).toBeNull();
  });
  it('returns null on name collision (repo rejects)', async () => {
    const svc = new ModeService(fakeStorage({ modes: { add: vi.fn().mockResolvedValue(false) } }));
    expect(await svc.add(-1, 'Hype. loud energy', '@bob')).toBeNull();
  });

  it('strips redundant mode-name prefix when body follows and updates custom modes safely', async () => {
    const add = vi.fn().mockResolvedValue(true);
    const updateDescription = vi.fn().mockResolvedValue(true);
    const customMode = {
      id: 'm2',
      name: 'profeta',
      description: 'Vecchie istruzioni',
      isActive: true,
      nsfw: false,
      isBuiltin: false,
      createdByHandle: '@bob',
    };
    const builtinMode = {
      id: 'm1',
      name: '🔥 Roast',
      description: 'Roast harder.',
      isActive: false,
      nsfw: false,
      isBuiltin: true,
      createdByHandle: null,
    };
    const svc = new ModeService(
      fakeStorage({
        modes: {
          add,
          list: vi.fn().mockResolvedValue([builtinMode, customMode]),
          updateDescription,
        },
      }),
    );

    await svc.add(-1, 'Profeta. Parla a enigmi brevi.', '@bob');
    expect(add).toHaveBeenCalledWith(-1, 'Profeta', 'Parla a enigmi brevi.', '@bob', false);

    // Single-sentence mode preserves the whole string.
    await svc.add(-1, 'Concise bullets only', '@bob');
    expect(add).toHaveBeenCalledWith(
      -1,
      'Concise bullets only',
      'Concise bullets only',
      '@bob',
      false,
    );

    expect(await svc.updateCustom(-1, 'roast', 'Nuova desc')).toEqual({ status: 'builtin' });
    expect(await svc.updateCustom(-1, 'missing', 'Nuova desc')).toEqual({ status: 'not_found' });

    const updated = await svc.updateCustom(-1, 'profeta', '[nsfw] profeta. Nuove istruzioni.');
    expect(updated).toEqual({
      status: 'updated',
      mode: { ...customMode, description: 'Nuove istruzioni.', nsfw: true },
    });
    expect(updateDescription).toHaveBeenCalledWith(-1, 'm2', 'Nuove istruzioni.', true);

    const audited = await svc.updateCustom(-1, 'profeta', 'Aggiornata da editor.', '@alice');
    expect(audited.status).toBe('updated');
    if (audited.status === 'updated') {
      expect(audited.mode.updatedByHandle).toBe('@alice');
      expect(audited.mode.updatedAt).toBeInstanceOf(Date);
    }
    expect(updateDescription).toHaveBeenCalledWith(
      -1,
      'm2',
      'Aggiornata da editor.',
      undefined,
      '@alice',
    );
  });
});

describe('BanService', () => {
  it('defaults to permanent (0) when no duration given', async () => {
    const bans = inMemoryBans();
    const svc = new BanService(fakeStorage({ bans }), 0);
    const dur = await svc.ban('@bob', undefined, '@admin');
    expect(dur).toBe(0);
    expect(await bans.isBanned('@bob')).toBe(true);
  });
  it('honours a timed ban and expiry', async () => {
    const bans = inMemoryBans();
    const svc = new BanService(fakeStorage({ bans }), 0);
    await svc.ban('@bob', 1, '@admin');
    expect(await bans.isBanned('@bob', new Date(Date.now()))).toBe(true);
    expect(await bans.isBanned('@bob', new Date(Date.now() + 2000))).toBe(false);
  });
  it('uses the configured default duration', async () => {
    const bans = inMemoryBans();
    const svc = new BanService(fakeStorage({ bans }), 3600);
    const dur = await svc.ban('@bob', undefined, '@admin');
    expect(dur).toBe(3600);
  });
  it('unbans', async () => {
    const bans = inMemoryBans();
    const svc = new BanService(fakeStorage({ bans }), 0);
    await svc.ban('@bob', 0, null);
    await svc.unban('@bob');
    expect(await bans.isBanned('@bob')).toBe(false);
  });
});
