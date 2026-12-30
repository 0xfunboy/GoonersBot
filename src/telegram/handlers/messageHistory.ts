import type { ChatContext, IncomingMessage, Person } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import type { BotReplyRecord } from '../../brain/types.js';
import type { ModeView } from '../../storage/repositories/modes.js';
import type { StoredMessage } from '../../storage/repositories/messages.js';
import { inferTextFeedback } from '../../brain/textFeedback.js';
import { childLogger } from '../../utils/logger.js';

const log = childLogger('message');

export interface MessageHistory {
  history: StoredMessage[];
  mode: ModeView | null;
  modeName: string;
  modeDescription: string;
  recentReplies: BotReplyRecord[];
  recentNegativeFeedback: boolean;
}

/** Scope history to the active topic, then apply immediate feedback before routing. */
export async function loadMessageHistory(
  services: Pick<Services, 'conversation' | 'modes' | 'storage' | 'lore'>,
  person: Person,
  context: ChatContext,
  message: Pick<IncomingMessage, 'messageText'>,
): Promise<MessageHistory> {
  const [history, mode, recentGlobalReplies, recentPersonalReplies] = await Promise.all([
    services.conversation.getRecent(context.chatId, undefined, context.threadId ?? null),
    services.modes.getActive(context.chatId),
    services.storage.botReplies.getRecent(context.chatId, 10, context.threadId ?? null),
    services.storage.botReplies.getRecentFor(
      context.chatId,
      person.userHandle,
      8,
      context.threadId ?? null,
    ),
  ]);
  const recentReplies = [...recentPersonalReplies, ...recentGlobalReplies]
    .filter(
      (reply, index, all) =>
        all.findIndex(
          (candidate) =>
            (reply._id && candidate._id === reply._id) ||
            (candidate.messageId === reply.messageId &&
              candidate.createdAt.getTime() === reply.createdAt.getTime()),
        ) === index,
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 14);
  const modeName = mode?.name ?? 'Default';
  const modeDescription = mode?.description ?? 'Natural group participant.';

  // Textual feedback must affect the VERY NEXT response, not a scheduler pass 90 seconds later.
  // We score only an exact reply to a known bot message, so random "basta" in group chatter cannot
  // train unrelated output. The background job remains as durability/backfill for missed updates.
  if (context.repliedToMessageId !== undefined && message.messageText?.trim()) {
    const targetReply = recentReplies.find(
      (reply) =>
        reply.messageId === context.repliedToMessageId ||
        reply.messageIds?.includes(context.repliedToMessageId as number),
    );
    if (targetReply) {
      const feedback = inferTextFeedback([message.messageText]);
      if (feedback.score !== 0) {
        targetReply.feedbackScore = feedback.score;
        targetReply.feedbackReasons = feedback.reasons;
        if (targetReply._id) {
          await services.storage.botReplies
            .setFeedback(targetReply._id, feedback.score, feedback.reasons)
            .catch((err) => log.debug({ err }, 'immediate textual feedback persistence failed'));
        }
        if (feedback.score < 0) {
          await Promise.all(
            targetReply.usedMemoryIds.map((memoryId) =>
              services.lore.adjustSalience(memoryId, -0.1, false).catch(() => undefined),
            ),
          );
        }
        log.info(
          {
            chatId: context.chatId,
            botMessageId: context.repliedToMessageId,
            score: feedback.score,
            reasons: feedback.reasons,
          },
          'immediate textual feedback applied',
        );
      }
    }
  }
  const recentNegativeFeedback = recentReplies.some((r) => (r.feedbackScore ?? 0) < 0);

  return { history, mode, modeName, modeDescription, recentReplies, recentNegativeFeedback };
}
