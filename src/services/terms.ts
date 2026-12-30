import type { Storage } from '../storage/index.js';

/** The Telegram adapter supplies the verified id. Display handles never authorize actions. */
export class TermsService {
  constructor(
    private readonly storage: Storage,
    private readonly eraseWork?: (actorTelegramId: number) => Promise<void>,
  ) {}

  hasAccepted(_handle: string, telegramId: number): Promise<boolean> {
    return this.storage.terms.hasAccepted(telegramId);
  }
  hasDeclined(_handle: string, telegramId: number): Promise<boolean> {
    return this.storage.terms.hasDeclined(telegramId);
  }

  accept(handle: string, telegramId: number): Promise<void> {
    return this.storage.terms.accept(handle, telegramId);
  }

  async decline(handle: string, telegramId: number): Promise<void> {
    // Fence every new interaction first. An interrupted purge remains denied and resumable.
    const revision = await this.storage.terms.decline(handle, telegramId);
    await this.finishErasure(telegramId, revision);
  }

  async recoverPending(): Promise<void> {
    for (;;) {
      const pending = await this.storage.terms.pendingErasures();
      for (const consent of pending) await this.finishErasure(consent._id, consent.revision);
      if (pending.length < 100) return;
    }
  }

  private async finishErasure(telegramId: number, revision: number): Promise<void> {
    const aliases = await this.storage.users.listAliasesByTelegramId(telegramId);
    // Never use the callback's username to choose which user's data to erase.
    await this.storage.terms.revokeLegacyAliases(aliases);
    await this.storage.eraseMemoryDerivedData(telegramId, aliases);
    await this.eraseWork?.(telegramId);
    await Promise.all([
      this.storage.paroliere.eraseActor(telegramId, aliases),
      this.storage.cruciverba.eraseActor(telegramId, aliases),
      this.storage.updateInbox.redactByActor(telegramId),
    ]);
    for (const alias of aliases) {
      await Promise.all([
        this.storage.messages.deleteByUser(alias, telegramId),
        this.storage.facts.deleteByUser(alias),
        this.storage.modes.deleteByCreator(alias),
        this.storage.memoryItems.deleteByHandleEverywhere(alias),
        this.storage.socialProfiles.deleteByHandleEverywhere(alias, telegramId),
      ]);
    }
    await this.storage.users.scrubActor(telegramId);
    await this.storage.terms.completeErasure(telegramId, revision, aliases);
  }
}
