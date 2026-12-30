/**
 * MongoDB document shapes. These are the persisted entities behind the repositories.
 * Collections (per MIGRATION_AUDIT §5): chats, users, chat_members, modes, facts, messages,
 * usage, bans, terms_acceptance, media, jobs.
 */

/** NSFW routing mode for a chat. off => never; base => whole chat uses NSFW model; smart => per-message lexicon. */
export type NsfwMode = 'off' | 'base' | 'smart';

/** Normalized Telegram membership states relevant to a bot account. */
export type TelegramMembershipStatus = 'member' | 'administrator' | 'left' | 'kicked';

export interface ChatDoc {
  quietHours?: { start: string; end: string } | null;
  newsPreferred?: string[];
  newsExcluded?: string[];
  topicReplyLimits?: Record<string, number>;
  chatId: number;
  chatName?: string;
  language: string;
  isStarted: boolean;
  conversationTracker: boolean;
  /** Legacy pre-v2 toggle. Continuous mining no longer uses this field. */
  autoFact?: boolean;
  autoengage: boolean;
  autopost?: boolean;
  /** independent per-chat toggle for autonomous generated-image posts */
  imageAutopost?: boolean;
  /** per-chat link-media rehosting toggle; absent means on (default) */
  linkMedia?: boolean;
  /** epoch ms of the newest message seen by the last memory-mining run (skip idle re-mining) */
  lastMinedAt?: number;
  /** Telegram message cursor paired with lastMinedAt, immune to equal-second timestamps. */
  lastMinedMessageId?: number;
  /** independent cursor for social-profile mining; lore failure must not block social continuity */
  lastSocialMinedAt?: number;
  /** Telegram message cursor paired with lastSocialMinedAt. */
  lastSocialMinedMessageId?: number;
  /** Latest membership state observed through Telegram API or a my_chat_member update. */
  telegramMembershipStatus?: TelegramMembershipStatus;
  /** When the latest Telegram membership state was observed. */
  telegramMembershipUpdatedAt?: Date;
  /** Last successful proactive getChatMember audit. */
  telegramMembershipAuditedAt?: Date;
  nsfwMode: NsfwMode;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatMembershipEventDoc {
  chatId: number;
  chatName?: string;
  status: TelegramMembershipStatus;
  previousStatus?: TelegramMembershipStatus;
  source: 'my_chat_member' | 'startup_audit' | 'manual_cleanup';
  /** Telegram update id makes webhook/polling re-delivery idempotent. */
  updateId?: number;
  occurredAt: Date;
  createdAt: Date;
}

export interface ChatQuotaDoc {
  reservations?: Record<string, { kind: 'media' | 'tokens'; amount: number; dayKey: string }>;
  chatId: number;
  plan: import('../quota/plans.js').QuotaPlanId;
  /** Optimistic-concurrency version; every quota mutation must increment it. */
  version: number;
  dayKey: string;
  hourKey: string;
  minuteKey: string;
  daily: {
    conversations: number;
    llmTokens: number;
    webSearches: number;
    pageScans: number;
    news: number;
    images: number;
    media: number;
    mediaBytes: number;
  };
  hourly: {
    conversations: number;
    passiveReplies: number;
  };
  minute: {
    chatRequests: number;
    userRequests: Record<string, number>;
  };
  lastChatRequestAt?: Date;
  lastUserRequestAt: Record<string, Date>;
  warnedThresholds?: {
    daily50?: boolean;
    daily90?: boolean;
  };
  updatedAt: Date;
}

export interface UserDoc {
  handle: string;
  telegramId: number;
  firstName?: string | null;
  lastName?: string | null;
  isPremium?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ChatMemberDoc {
  chatId: number;
  handle: string;
  telegramId: number;
  lastSeenAt: Date;
  messageCount: number;
}

/** Runtime bot-admin grant. Authority is the immutable Telegram user id; handle/name are metadata. */
export interface BotAdminDoc {
  telegramId: number;
  handle: string;
  firstName?: string | null;
  lastName?: string | null;
  grantedByTelegramId: number;
  grantedByHandle: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ModeDoc {
  previousModeId?: string | null;
  chatId: number;
  name: string;
  description: string;
  isBuiltin: boolean;
  isActive: boolean;
  /** when true, this mode always routes to the NSFW model (subject to chat allowing NSFW) */
  nsfw: boolean;
  createdByHandle: string | null;
  createdAt: Date;
  updatedByHandle?: string | null;
  updatedAt?: Date | null;
  activatedByHandle?: string | null;
  activatedAt?: Date | null;
}

export type FactSource = 'manual' | 'auto' | 'introduction';

export interface FactDoc {
  chatId: number;
  userHandle: string;
  fact: string;
  source: FactSource;
  createdByHandle: string | null;
  createdAt: Date;
}

export interface MessageDoc {
  /** Absence denotes legacy cursor-based rows. New messages own their projection receipts. */
  pendingProjections?: ('lore' | 'social')[];
  consentRevision?: number;
  telegramTopicId?: number | null;
  chatId: number;
  messageId?: number | null;
  userHandle: string;
  telegramId?: number | null;
  isBot: boolean;
  messageText: string | null;
  imageDescription?: string | null;
  voiceDescription?: string | null;
  replyToMessageId?: number | null;
  replyToHandle?: string | null;
  mentionedHandles?: string[];
  timestamp: Date;
  createdAt: Date;
}

export type ConversationEntityType =
  | 'person'
  | 'vehicle'
  | 'product'
  | 'place'
  | 'event'
  | 'topic'
  | 'object';

export interface ConversationEntityDoc {
  telegramTopicId?: number | null;
  chatId: number;
  entityId: string;
  type: ConversationEntityType;
  canonicalName: string;
  aliases: string[];
  ownerHandle?: string | null;
  introducedByHandle: string;
  attributes: string[];
  sourceMessageIds: number[];
  threadIds: string[];
  embedding?: number[];
  embeddingSpace?: import('../rag/types.js').EmbeddingSpace;
  confidence: number;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export interface ConversationThreadDoc {
  telegramTopicId?: number | null;
  chatId: number;
  threadId: string;
  title: string;
  summary: string;
  ownerHandle?: string | null;
  introducedByHandle: string;
  participantHandles: string[];
  entityIds: string[];
  entityAliases: string[];
  sourceMessageIds: number[];
  lastMessageId?: number | null;
  lastSpeakerHandle: string;
  embedding?: number[];
  embeddingSpace?: import('../rag/types.js').EmbeddingSpace;
  confidence: number;
  status: 'active' | 'stale' | 'closed';
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export interface UsageDoc {
  handle: string;
  usage: number;
  limit: number;
  lastReset: Date;
  // breakdown counters
  inputTokens: number;
  outputTokens: number;
  estimatedTokens: number;
  imageCalls: number;
  transcriptionCalls: number;
  visionCalls: number;
  costEstimate: number;
  updatedAt: Date;
}

export interface UsageEventDoc {
  modelAttempts?: import('../providers/llm/requestContext.js').ModelAttempt[];
  audioSeconds?: number;
  handle: string;
  chatId: number;
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedTokens: number;
  imageCalls: number;
  transcriptionCalls: number;
  visionCalls: number;
  points: number;
  costEstimate: number;
  createdAt: Date;
}

export interface BanDoc {
  handle: string;
  bannedAt: Date;
  /** null => permanent ban */
  bannedUntil: Date | null;
  bannedByHandle: string | null;
}

export interface TermsAcceptanceDoc {
  handle: string;
  accepted: boolean;
  declined: boolean;
  updatedAt: Date;
}

export type MediaDirection = 'inbound' | 'outbound';
export type MediaKind = 'image' | 'voice' | 'audio';

export interface MediaDoc {
  chatId: number;
  handle: string;
  direction: MediaDirection;
  kind: MediaKind;
  description?: string | null;
  url?: string | null;
  byteSize?: number | null;
  createdAt: Date;
}

/** A reserved autonomous post. The unique key makes duplicate sends impossible per chat. */
export interface AutopostHistoryDoc {
  ticket?: string;
  state?: 'reserved' | 'uncertain' | 'sent';
  expiresAt?: Date;
  messageId?: number;
  chatId: number;
  kind: 'news' | 'image';
  dedupeKey: string;
  createdAt: Date;
}

export type JobStatus = 'pending' | 'running' | 'done' | 'failed';

export interface JobDoc {
  type: string;
  status: JobStatus;
  payload?: Record<string, unknown>;
  scheduledFor: Date;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  error?: string | null;
  createdAt: Date;
}

/**
 * Durable receipt for an inbound Telegram update.
 *
 * The payload is the original update envelope (without downloaded media). Keeping it lets a
 * restarted process replay updates that were acknowledged by long polling but had not reached a
 * terminal state yet. The unique Telegram update id is the idempotency boundary.
 */
export type UpdateInboxStatus =
  | 'queued'
  | 'running'
  | 'done'
  | 'failed'
  | 'cancelled'
  | 'outcome_unknown';

export interface UpdateInboxDoc {
  /** Telegram bot identity. update_id is unique only within one bot's update stream. */
  botId: string;
  updateId: number;
  conversationKey: string;
  actorTelegramId: number | null;
  chatId: number | null;
  payload?: Record<string, unknown>;
  payloadBytes: number;
  status: UpdateInboxStatus;
  attempts: number;
  /** Incremented on every claim; terminal writes must present the same fencing token. */
  fence: number;
  ownerId: string | null;
  leaseUntil: Date | null;
  lastError?: string | null;
  receivedAt: Date;
  updatedAt: Date;
  completedAt?: Date | null;
}

export type EmailDirection = 'inbound' | 'outbound';

export interface EmailMessageDoc {
  ownerTelegramId?: number;
  auditClaimedAt?: Date | null;
  direction: EmailDirection;
  messageId: string;
  imapUid?: number | undefined;
  from: string;
  to: string[];
  cc?: string[] | undefined;
  subject: string;
  textBody: string;
  snippet: string;
  inReplyTo?: string | undefined;
  receivedAt: Date;
  auditNotifiedAt?: Date | null;
  createdAt: Date;
}
