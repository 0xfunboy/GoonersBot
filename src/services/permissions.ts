import type { ChatContext, Person } from '../domain/types.js';
import type { Storage } from '../storage/index.js';
import { childLogger } from '../utils/logger.js';

import { actorKey } from '../utils/handles.js';
const log = childLogger('permissions');

/**
 * Permission primitives, ported from the original auth.py permission classes:
 * - allowed_user : unrestricted or immutable Telegram ID is listed
 * - group_admin  : the user is an admin of the current chat (private chat => always admin)
 * - bot_admin    : bootstrap ADMIN_TELEGRAM_IDS root OR a Mongo-backed runtime grant by Telegram user ID
 * - learn_admin  : bot_admin OR an immutable local-development Telegram user ID
 * - admin        : group_admin OR bot_admin (so root/runtime operators can control the bot anywhere,
 *                  even without being a group admin). Used for control commands.
 * - not_banned   : the user is not currently banned (honours ban expiry)
 *
 * Centralized here so admin/ban checks are never scattered across handlers.
 */
export type Permission =
  | 'allowed_user'
  | 'group_admin'
  | 'bot_admin'
  | 'learn_admin'
  | 'admin'
  | 'not_banned';

export class PermissionService {
  private readonly runtimeAdminIds = new Set<number>();

  constructor(
    private readonly storage: Storage,
    private readonly allowedHandles: string[] | null,
    private readonly adminHandles: string[] | null,
    private readonly localDevelopmentAdminIds: readonly number[] = [],
    private readonly rootIds: readonly number[] = [],
    private readonly allowedIds: readonly number[] = [],
  ) {}

  /** Load id-based runtime grants before Telegram starts accepting updates. */
  async initialize(): Promise<void> {
    this.runtimeAdminIds.clear();
    for (const admin of await this.storage.botAdmins.list()) {
      if (Number.isSafeInteger(admin.telegramId) && admin.telegramId > 0)
        this.runtimeAdminIds.add(admin.telegramId);
    }
    const admins = new Set([...this.rootIds, ...this.runtimeAdminIds]);
    if (this.allowedHandles?.length && !this.allowedIds.length) {
      throw new Error('Legacy allowlist needs ALLOWED_TELEGRAM_IDS before polling.');
    }
    if (await this.storage.bans.hasPendingLegacyBans()) {
      throw new Error('Active legacy bans need verification. Run the identity migration report.');
    }
    if (this.adminHandles?.length || admins.size) {
      for (const id of admins) {
        if (!(await this.storage.bans.isBanned(actorKey(id)))) return;
      }
      throw new Error('No eligible administrator. Verify ADMIN_TELEGRAM_IDS before polling.');
    }
  }

  isAllowed(person: Person): boolean {
    return (
      (!this.allowedHandles?.length && !this.allowedIds.length) ||
      this.allowedIds.includes(person.telegramId) ||
      this.isBotAdminPerson(person)
    );
  }

  isRootAdmin(telegramId: number): boolean {
    return this.rootIds.includes(telegramId);
  }

  isBotAdmin(_handle: string, telegramId?: number): boolean {
    return (
      telegramId !== undefined &&
      (this.isRootAdmin(telegramId) || this.runtimeAdminIds.has(telegramId))
    );
  }

  isBotAdminPerson(person: Person): boolean {
    return this.isBotAdmin(person.userHandle, person.telegramId);
  }

  async grantBotAdmin(target: Person, grantedBy: Person): Promise<'root' | 'existing' | 'granted'> {
    if (this.isRootAdmin(target.telegramId)) return 'root';
    if (this.runtimeAdminIds.has(target.telegramId)) {
      await this.storage.botAdmins.refreshIdentity(target);
      return 'existing';
    }
    await this.storage.botAdmins.grant(target, grantedBy);
    this.runtimeAdminIds.add(target.telegramId);
    return 'granted';
  }

  async revokeBotAdmin(target: Person): Promise<'root' | 'missing' | 'revoked'> {
    if (this.isRootAdmin(target.telegramId)) return 'root';
    if (!this.runtimeAdminIds.has(target.telegramId)) return 'missing';
    await this.storage.botAdmins.revoke(target.telegramId);
    this.runtimeAdminIds.delete(target.telegramId);
    return 'revoked';
  }

  listRuntimeBotAdmins() {
    return this.storage.botAdmins.list();
  }

  /** Refresh username/display metadata while preserving the immutable id grant. */
  async refreshBotAdminIdentity(person: Person): Promise<void> {
    if (!this.runtimeAdminIds.has(person.telegramId)) return;
    await this.storage.botAdmins.refreshIdentity(person);
  }

  async isBanned(person: Person): Promise<boolean> {
    return this.storage.bans.isBanned(actorKey(person.telegramId));
  }

  async check(permission: Permission, person: Person, context: ChatContext): Promise<boolean> {
    switch (permission) {
      case 'allowed_user':
        return this.isAllowed(person);
      case 'group_admin':
        return context.isGroupAdmin;
      case 'bot_admin':
        return this.isBotAdminPerson(person);
      case 'learn_admin':
        return (
          this.isBotAdminPerson(person) || this.localDevelopmentAdminIds.includes(person.telegramId)
        );
      case 'admin':
        return context.isGroupAdmin || this.isBotAdminPerson(person);
      case 'not_banned':
        return !(await this.isBanned(person));
      default: {
        const exhaustive: never = permission;
        throw new Error(`unknown permission: ${String(exhaustive)}`);
      }
    }
  }

  /** AND-composition: all required permissions must pass. */
  async checkAll(
    permissions: readonly Permission[],
    person: Person,
    context: ChatContext,
  ): Promise<boolean> {
    for (const permission of permissions) {
      if (!(await this.check(permission, person, context))) {
        log.info({ permission }, 'permission denied');
        return false;
      }
    }
    return true;
  }
}
