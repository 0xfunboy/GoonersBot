import type { Storage } from '../storage/index.js';
import type { Services } from '../services/index.js';

/** Local historical repair. Polling is live, and a failure never replays a completed batch. */
export async function runLegacyMaintenance(
  storage: Storage,
  services: Services,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return;
  await storage.migrateLegacyFacts(signal);
  if (signal.aborted) return;
  for (const chatId of await storage.chats.listStartedChatIds(services.access.list().chats)) {
    if (signal.aborted) return;
    await storage.chatMembers.migratePresence(
      chatId,
      async (member) => {
        if (!(await storage.terms.hasAccepted(member.telegramId))) return;
        const user = await storage.users.getByTelegramId(member.telegramId);
        if (!user || signal.aborted) return;
        await services.social.recordPresence({
          chatId,
          handle: user.handle,
          telegramId: member.telegramId,
          displayName:
            [user.firstName, user.lastName].filter(Boolean).join(' ').trim() || undefined,
          alias: user.firstName ?? undefined,
          seenAt: member.lastSeenAt,
          messageCountDelta: 0,
          minimumMessageCount: member.messageCount,
        });
      },
      signal,
    );
    if (signal.aborted) return;
    await services.lore.maintainLegacyMemory(chatId);
    if (!signal.aborted) await services.social.maintain(chatId);
  }
}
