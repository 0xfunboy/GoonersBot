import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatContext, Person } from '../domain/types.js';

interface ApprovedStore {
  chats: number[];
  users: number[];
}

function validate(store: ApprovedStore): void {
  if (
    !Array.isArray(store?.chats) ||
    !Array.isArray(store?.users) ||
    !store.chats.every((id) => Number.isSafeInteger(id) && id !== 0) ||
    !store.users.every((id) => Number.isSafeInteger(id) && id > 0)
  )
    throw new Error('Invalid approval store. Restore the last verified copy.');
}

/** Relative paths always refer to the installation root, even if systemd changes cwd. */
export function approvalPath(path: string): string {
  return resolve(fileURLToPath(new URL('../../', import.meta.url)), path);
}

/** Shared approval store for a single bot process. Only the first installation may seed it. */
export class AccessService {
  private readonly storePath: string;
  private chats = new Set<number>();
  private users = new Set<number>();

  constructor(storePath: string, seedChats: number[], seedUsers: number[]) {
    this.storePath = approvalPath(storePath);
    const marker = this.storePath + '.initialized';
    const current = lstatSync(this.storePath, { throwIfNoEntry: false });
    if (current) {
      if (!current.isFile()) throw new Error('Approval store must be a regular file.');
      let loaded: ApprovedStore;
      try {
        loaded = JSON.parse(readFileSync(this.storePath, 'utf8')) as ApprovedStore;
      } catch {
        throw new Error('Cannot read approval store. Restore the last verified copy.');
      }
      validate(loaded);
      this.chats = new Set(loaded.chats);
      this.users = new Set(loaded.users);
      if (lstatSync(marker, { throwIfNoEntry: false })) return;
    } else {
      if (lstatSync(marker, { throwIfNoEntry: false }))
        throw new Error('Missing approval store. Restore the last verified copy.');
      validate({ chats: seedChats, users: seedUsers });
      mkdirSync(dirname(this.storePath), { recursive: true, mode: 0o700 });
    }
    // Reserve bootstrap before writing any seed. A crash here requires explicit recovery.
    writeFileSync(marker, '1\n', { flag: 'wx', mode: 0o600, flush: true });
    if (!current) this.persist(new Set(seedChats), new Set(seedUsers));
  }

  isChatApproved(chatId: number): boolean {
    return this.chats.has(chatId);
  }
  isUserApproved(userId: number): boolean {
    return this.users.has(userId);
  }
  isApproved(person: Person, context: ChatContext, isAdmin: boolean): boolean {
    return isAdmin || this.users.has(person.telegramId) || this.chats.has(context.chatId);
  }
  approveChat(chatId: number): void {
    this.persist(new Set(this.chats).add(chatId), this.users);
  }
  approveUser(userId: number): void {
    this.persist(this.chats, new Set(this.users).add(userId));
  }
  unapproveChat(chatId: number): boolean {
    const next = new Set(this.chats);
    if (!next.delete(chatId)) return false;
    this.persist(next, this.users);
    return true;
  }
  unapproveUser(userId: number): boolean {
    const next = new Set(this.users);
    if (!next.delete(userId)) return false;
    this.persist(this.chats, next);
    return true;
  }
  list(): ApprovedStore {
    return { chats: [...this.chats], users: [...this.users] };
  }

  private persist(chats: Set<number>, users: Set<number>): void {
    const next = { chats: [...chats], users: [...users] };
    validate(next);
    const temporary = this.storePath + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
      renameSync(temporary, this.storePath);
    } catch (cause) {
      try {
        unlinkSync(temporary);
      } catch {
        // Preserve the original storage error when the write failed before creating the file.
      }
      throw new Error('Cannot persist approval change. No change was applied.', { cause });
    }
    this.chats = chats;
    this.users = users;
  }
}
