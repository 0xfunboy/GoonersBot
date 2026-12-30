import { describe, it, expect } from 'vitest';
import { candidateId, chooseConsent } from '../src/storage/identityMigration.js';
import { actorKey } from '../src/utils/handles.js';

describe('identity migration', () => {
  it('requires two agreeing sources and no conflicting identity', () => {
    for (const ids of [[1], [1, 1, 2], [0, 0], [1, 0, 1], [1.5, 1.5], ['1', '1'], [null, null], []])
      expect(candidateId(ids)).toBeNull();
    expect(candidateId([32, 32])).toBe(32);
    expect(actorKey(32)).toBe('telegram:32');
    expect(() => actorKey(NaN)).toThrow();
  });
  it('prefers a rejection to a newer acceptance, rejects invalid rows', () => {
    const earlier = { handle: '@old', updatedAt: new Date(100), declined: true, accepted: false };
    const newer = { handle: '@new', updatedAt: new Date(200), declined: false, accepted: true };
    expect(chooseConsent([newer, earlier])).toBe(earlier);
    expect(chooseConsent([newer, { ...earlier, declined: false }])).toBeNull();
    expect(chooseConsent([])).toBeNull();
    expect(chooseConsent([newer])).toBe(newer);
  });
});

it('validates bootstrap IDs and avoids interpreting old names as privileges', async () => {
  const { loadEnv } = await import('../src/config/env.js');
  const base = { TELEGRAM_BOT_TOKEN: 'test-token', ADMIN_HANDLES: '@support' };
  expect(loadEnv(base).ADMIN_TELEGRAM_IDS).toEqual([]);
  expect(loadEnv({ ...base, ADMIN_TELEGRAM_IDS: '7,12' }).ADMIN_TELEGRAM_IDS).toEqual([7, 12]);
  for (const key of ['ADMIN_TELEGRAM_IDS', 'ALLOWED_TELEGRAM_IDS']) {
    for (const input of ['-2', '0', '1.9', 'abc', '@user', '1e9', '9007199254740993']) {
      expect(() => loadEnv({ ...base, [key]: input })).toThrow(/Telegram ID/);
    }
  }
});
