import { describe, expect, it, vi } from 'vitest';
import { PermissionService } from '../src/services/permissions.js';
import type { ChatContext, Person } from '../src/domain/types.js';
import { fakeStorage } from './helpers.js';

const person: Person = { telegramId: 1, userHandle: '@bob' };
const ctx = (over: Partial<ChatContext> = {}): ChatContext => ({
  chatId: -1,
  isGroup: true,
  isBotMentioned: false,
  isGroupAdmin: false,
  isReplyToBot: false,
  ...over,
});

function svc(opts: {
  allowed?: string[] | null;
  admins?: string[] | null;
  learnAdmins?: number[];
  roots?: number[];
  allowIds?: number[];
  banned?: string[];
}) {
  const bannedSet = new Set(opts.banned ?? []);
  const storage = fakeStorage({
    bans: { isBanned: async (h: string) => bannedSet.has(h) },
  });
  return new PermissionService(
    storage,
    opts.allowed ?? null,
    opts.admins ?? null,
    opts.learnAdmins ?? [],
    opts.roots ?? [],
    opts.allowIds ?? [],
  );
}

describe('PermissionService', () => {
  it('allowed_user: null list => everyone allowed', async () => {
    expect(await svc({ allowed: null }).check('allowed_user', person, ctx())).toBe(true);
  });
  it('allowed_user: old names cannot bypass ID restrictions', async () => {
    expect(await svc({ allowed: ['@alice'] }).check('allowed_user', person, ctx())).toBe(false);
    expect(await svc({ allowed: ['@bob'] }).check('allowed_user', person, ctx())).toBe(false);
    expect(await svc({ allowIds: [1] }).check('allowed_user', person, ctx())).toBe(true);
  });
  it('fails before polling if an old allowlist is ignored, all operators are banned or a ban is unmigrated', async () => {
    const storage = fakeStorage({
      bans: {
        isBanned: async (key: string) => key === 'telegram:7',
        hasPendingLegacyBans: async () => false,
      },
      botAdmins: { list: async () => [] },
    });
    const check = (roots: number[], allowed: string[] | null = null) =>
      new PermissionService(storage, allowed, ['@root'], [], roots).initialize();
    await expect(check([])).rejects.toThrow(/ADMIN_TELEGRAM_IDS/);
    await expect(check([7])).rejects.toThrow(/administrator/);
    await expect(check([7, 8])).resolves.toBeUndefined();
    await expect(check([8], ['@operator'])).rejects.toThrow(/ALLOWED_TELEGRAM_IDS/);
    storage.bans.hasPendingLegacyBans = async () => true;
    await expect(check([8])).rejects.toThrow(/legacy bans/);
  });
  it('group_admin reflects context flag', async () => {
    const s = svc({});
    expect(await s.check('group_admin', person, ctx({ isGroupAdmin: false }))).toBe(false);
    expect(await s.check('group_admin', person, ctx({ isGroupAdmin: true }))).toBe(true);
  });
  it('bot_admin accepts bootstrap IDs and runtime grants by immutable Telegram id', async () => {
    expect(await svc({ admins: null }).check('bot_admin', person, ctx())).toBe(false);
    expect(await svc({ roots: [1] }).check('bot_admin', person, ctx())).toBe(true);

    const runtimeAdmin = { telegramId: person.telegramId, handle: '@old_bob' };
    const storage = fakeStorage({
      bans: { isBanned: async () => false, hasPendingLegacyBans: async () => false },
      botAdmins: {
        list: async () => [runtimeAdmin],
        grant: async () => undefined,
        revoke: async () => true,
        refreshIdentity: async () => undefined,
      },
    });
    const permissions = new PermissionService(storage, null, null, []);
    await permissions.initialize();
    expect(await permissions.check('bot_admin', person, ctx())).toBe(true);
    expect(permissions.isBotAdmin('@different_handle', person.telegramId)).toBe(true);
    expect(permissions.isBotAdmin('@old_bob')).toBe(false);
  });
  it('never promotes a recycled name and preserves a renamed root by ID', async () => {
    const permissions = svc({ admins: ['@bob'], roots: [1] });
    expect(permissions.isBotAdmin('@renamed', 1)).toBe(true);
    expect(permissions.isBotAdmin('@bob', 2)).toBe(false);
    expect(permissions.isBotAdmin('@bob')).toBe(false);
  });
  it('runtime grant/revoke remains authoritative by Telegram id across username changes', async () => {
    const grant = vi.fn(async () => undefined);
    const revoke = vi.fn(async () => true);
    const refreshIdentity = vi.fn(async () => undefined);
    const storage = fakeStorage({
      bans: { isBanned: async () => false, hasPendingLegacyBans: async () => false },
      botAdmins: { list: async () => [], grant, revoke, refreshIdentity },
    });
    const permissions = new PermissionService(storage, null, ['@root'], [], [999]);
    await permissions.initialize();

    const target: Person = { telegramId: 77, userHandle: '@oldname' };
    expect(await permissions.grantBotAdmin(target, person)).toBe('granted');
    expect(grant).toHaveBeenCalledWith(target, person);
    expect(permissions.isBotAdmin('@newname', 77)).toBe(true);

    const renamed: Person = { telegramId: 77, userHandle: '@newname' };
    expect(await permissions.revokeBotAdmin(renamed)).toBe('revoked');
    expect(revoke).toHaveBeenCalledWith(77);
    expect(permissions.isBotAdmin('@newname', 77)).toBe(false);

    expect(await permissions.revokeBotAdmin({ telegramId: 999, userHandle: '@root' })).toBe('root');
  });

  it('learn_admin accepts either the immutable Telegram ID or an existing bot-admin ID', async () => {
    expect(
      await svc({ learnAdmins: [person.telegramId] }).check('learn_admin', person, ctx()),
    ).toBe(true);
    expect(await svc({ roots: [1] }).check('learn_admin', person, ctx())).toBe(true);
    expect(await svc({ learnAdmins: [999] }).check('learn_admin', person, ctx())).toBe(false);
  });
  it('admin passes for group admins OR bot admins', async () => {
    // group admin, not a bot admin
    expect(await svc({ admins: null }).check('admin', person, ctx({ isGroupAdmin: true }))).toBe(
      true,
    );
    // bot admin, not a group admin
    expect(await svc({ roots: [1] }).check('admin', person, ctx({ isGroupAdmin: false }))).toBe(
      true,
    );
    // neither
    expect(await svc({ admins: null }).check('admin', person, ctx({ isGroupAdmin: false }))).toBe(
      false,
    );
  });
  it('not_banned fails for banned users', async () => {
    expect(await svc({ banned: ['telegram:1'] }).check('not_banned', person, ctx())).toBe(false);
    expect(await svc({ banned: [] }).check('not_banned', person, ctx())).toBe(true);
  });
  it('checkAll requires every permission (AND)', async () => {
    const s = svc({ allowIds: [1], banned: [] });
    expect(
      await s.checkAll(['allowed_user', 'not_banned'], person, ctx({ isGroupAdmin: true })),
    ).toBe(true);
    expect(
      await s.checkAll(['allowed_user', 'group_admin'], person, ctx({ isGroupAdmin: false })),
    ).toBe(false);
  });
});
