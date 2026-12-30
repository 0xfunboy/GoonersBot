/**
 * Platform-agnostic domain types. The Telegram adapter builds these from grammY updates;
 * services and handlers only ever see these (never raw grammY objects). This preserves the
 * original project's deliberately portable core.
 */

/** A person interacting with the bot (group member or DM user). */
export interface Person {
  telegramId: number;
  /** normalized handle, always starts with '@'; falls back to '@id<telegramId>' if no username */
  userHandle: string;
  firstName?: string | undefined;
  lastName?: string | undefined;
  isPremium?: boolean | undefined;
}

/** The chat context an interaction happens in. */
export interface ChatContext {
  /** A verified actor preference for this chat and forum topic only. */
  withoutHistory?: boolean;
  chatId: number;
  chatName?: string | undefined;
  threadId?: number | undefined;
  /** id of the triggering message (when available) */
  messageId?: number | undefined;
  isGroup: boolean;
  isBotMentioned: boolean;
  isGroupAdmin: boolean;
  /** A reply was present but its source is unavailable. Never substitute recent history. */
  replyExcluded?: boolean;
  /** handle of the user whose message was replied to, if any */
  repliedToUserHandle?: string | undefined;
  /** immutable Telegram id of the replied-to user, if any */
  repliedToTelegramId?: number | undefined;
  repliedToFirstName?: string | undefined;
  repliedToLastName?: string | undefined;
  /** id of the replied-to message, if any (used for reply-aware context and /forget) */
  repliedToMessageId?: number | undefined;
  /** text/caption of the replied-to message, if any (used for /traduci) */
  repliedToText?: string | undefined;
  /** @handles mentioned in the message text */
  mentionedHandles?: string[] | undefined;
  /** true when the replied-to message was authored by the bot */
  isReplyToBot: boolean;
}

/**
 * A file attached to the current message or to the message being replied to.
 *
 * Attachments stay platform-agnostic after the Telegram adapter downloads them. Keeping the
 * filename and MIME type is important: document extraction cannot reliably infer formats from
 * bytes alone and a reply such as "summarize this" must retain where the file came from.
 */
export interface MessageAttachment {
  fileName: string;
  mime: string;
  size: number;
  buffer: Buffer;
  source: 'current' | 'reply';
}

/** The sender identifies the source message, never an inferred speaker identity. */
export interface SpeechSegment {
  source: 'current' | 'reply';
  text: string;
  startMs?: number;
  endMs?: number;
  messageId?: number;
  speakerTelegramId?: number;
}

export interface SpeechResult {
  status: 'ok' | 'no_speech' | 'uncertain' | 'unsupported' | 'timeout' | 'cancelled' | 'failed';
  source: SpeechSegment['source'];
  language?: string;
  text: string;
  segments: SpeechSegment[];
  durationMs?: number;
  attempts: number;
  providerCalls?: number;
  provider?: 'local' | 'remote';
  engine?: 'tinyasr' | 'whisper' | 'mixed';
  cause?: string;
}

/** A raw incoming message with optional media buffers (downloaded only when relevant). */
export interface IncomingMessage {
  messageText: string;
  timestamp: Date;
  /** Speech is transient evidence, never interpolated into typed instructions. */
  speechSegments?: SpeechSegment[];
  speechResults?: SpeechResult[];
  currentMediaTooLarge?: boolean;
  repliedMediaTooLarge?: boolean;
  currentMediaForwarded?: boolean;
  repliedMediaForwarded?: boolean;
  /** Platform-declared current media kind, retained even if the file could not be downloaded. */
  currentMediaKind?:
    | 'photo'
    | 'voice'
    | 'audio'
    | 'video'
    | 'video_note'
    | 'animation'
    | 'document';
  /** Platform-declared replied-to media kind; provenance only, never interchangeable with current media. */
  repliedMediaKind?:
    | 'photo'
    | 'voice'
    | 'audio'
    | 'video'
    | 'video_note'
    | 'animation'
    | 'document';
  imageBuffer?: Buffer | undefined;
  imageMime?: string | undefined;
  audioBuffer?: Buffer | undefined;
  audioMime?: string | undefined;
  /** video/video-note from the current message (a frame is extracted for vision) */
  videoBuffer?: Buffer | undefined;
  /** media from the replied-to message (for "who/what is this image/video", "cosa ha detto") */
  repliedImageBuffer?: Buffer | undefined;
  repliedImageMime?: string | undefined;
  repliedVideoBuffer?: Buffer | undefined;
  repliedAudioBuffer?: Buffer | undefined;
  repliedAudioMime?: string | undefined;
  /** Generic documents (PDF, DOCX, text, code, JSON, CSV, HTML...) from this turn or its reply. */
  attachments?: MessageAttachment[] | undefined;
}

/** A message after media has been transcribed/described to text. */
export interface TranscribedMessage {
  messageText: string | null;
  timestamp: Date;
  imageDescription?: string | null;
  voiceDescription?: string | null;
  /** Extracted document context, kept separate from the user's actual words. */
  attachmentDescription?: string | null;
}

/** The full input passed to a handler. */
export interface BotInput {
  person: Person;
  context: ChatContext;
  message: IncomingMessage;
  args: string[];
}

/** A single inline-keyboard built from id->label pairs (with pagination support). */
export interface KeyboardResponse {
  /** ordered map of value-id -> display label */
  options: Array<{ id: string; label: string }>;
  /** callback namespace used for pagination repaint */
  callback: string;
  /** action prefix encoded into each button's callback_data */
  buttonAction: string;
  /** zero-based page selected by a pagination callback */
  page?: number;
  /** Buttons per row (defaults to one; confirmations use two for SI | NO). */
  columns?: number;
}

/** Rendering contract used by the Telegram adapter for final response text. */
export type ResponseTextFormat = 'html' | 'markdown' | 'plain';

/** Explicit escape hatch for the very few localized variables that intentionally contain HTML. */
export interface TrustedHtmlValue {
  readonly kind: 'trusted_html';
  readonly value: string;
}

export type ResponseVariable = string | number | TrustedHtmlValue;

/**
 * Abstract response returned by handlers. `text` is a translation KEY (localized later),
 * unless `rawText` is set (already-final text, e.g. AI output). Mirrors the original
 * CommandResponse/LocalizedCommandResponse split.
 */
export interface InlineKeyboardButtonSpec {
  text: string;
  callback_data?: string;
  url?: string;
}

export type CustomInlineKeyboard = InlineKeyboardButtonSpec[][];

/** Dimensions/duration/poster that make Telegram render a video as an inline, autoplaying player. */
export interface VideoSendMeta {
  width?: number | undefined;
  height?: number | undefined;
  duration?: number | undefined;
  thumbnail?: Buffer | undefined;
}

/**
 * Abstract response returned by handlers. `text` is a translation KEY (localized later),
 * unless `rawText` is set (already-final text, e.g. AI output). Mirrors the original
 * CommandResponse/LocalizedCommandResponse split.
 */
export interface CommandResponse {
  newsDelivery?: import('../services/autonomousPoster.js').PostDelivery;
  /** translation key to localize */
  text?: string | undefined;
  /** interpolation vars for the translation key */
  vars?: Record<string, ResponseVariable> | undefined;
  /** already-final text that must NOT be localized (AI output) */
  rawText?: string | undefined;
  /**
   * Markup carried by `rawText`. Localized strings default to trusted Telegram HTML; raw AI output
   * defaults to CommonMark and is converted by the Telegram adapter.
   */
  textFormat?: ResponseTextFormat | undefined;
  /** image to send (url or buffer) */
  imageUrl?: string | undefined;
  imageBuffer?: Buffer | undefined;
  /** animation / GIF to send (url or buffer) */
  animationUrl?: string | undefined;
  animationBuffer?: Buffer | undefined;
  /** Telegram spoiler overlay; set only for explicitly NSFW generated images. */
  imageSpoiler?: boolean | undefined;
  /** audio (TTS) to send */
  audioBuffer?: Buffer | undefined;
  documentBuffer?: Buffer;
  documentFilename?: string;
  /** generated video to send inline (must already be +faststart: see prepareVideoForTelegram) */
  videoBuffer?: Buffer | undefined;
  videoSpoiler?: boolean | undefined;
  videoMeta?: VideoSendMeta | undefined;
  keyboard?: KeyboardResponse | undefined;
  /** arbitrary multi-row inline keyboard buttons */
  customInlineKeyboard?: CustomInlineKeyboard | undefined;
  /** for callbacks: delete the message the button was attached to before replying (terms prompt) */
  deleteOrigin?: boolean | undefined;
  /** Keep the callback prompt as an audit trail but remove buttons once the choice is consumed. */
  clearOriginKeyboard?: boolean | undefined;
  /** Delete the replied-to bot message by its message id (used by /del). */
  deleteRepliedMessage?: number | undefined;
  /** Delete the command message itself (used by /del to keep the chat clean). */
  deleteOriginCommand?: boolean | undefined;
  /** if set, the sent message self-destructs after this many ms (ephemeral prompts like /tos) */
  ephemeralMs?: number | undefined;
  /** Optional callback invoked right after the response is dispatched to Telegram (or if dispatch fails). */
  afterSend?: (() => void) | undefined;
  /** Previous bot message IDs in the same chat to delete right after this response is successfully sent. */
  replaceMessageIds?: number[] | undefined;
  /** Callback receiving every Telegram message_id produced by sending this response. */
  onSentMessageIds?: ((messageIds: number[]) => void | Promise<void>) | undefined;
  /** Non-text provider usage produced by a command, consumed by dispatch accounting only. */
  usage?: {
    imageCalls?: number;
    transcriptionCalls?: number;
    audioSeconds?: number;
    visionCalls?: number;
  };
}

/** A localized, render-ready response. */
export interface LocalizedResponse {
  documentBuffer?: Buffer;
  documentFilename?: string;
  text?: string | undefined;
  textFormat?: ResponseTextFormat | undefined;
  imageUrl?: string | undefined;
  imageBuffer?: Buffer | undefined;
  imageSpoiler?: boolean | undefined;
  animationUrl?: string | undefined;
  animationBuffer?: Buffer | undefined;
  audioBuffer?: Buffer | undefined;
  videoBuffer?: Buffer | undefined;
  videoSpoiler?: boolean | undefined;
  videoMeta?: VideoSendMeta | undefined;
  keyboard?: KeyboardResponse | undefined;
  customInlineKeyboard?: CustomInlineKeyboard | undefined;
  replaceMessageIds?: number[] | undefined;
  onSentMessageIds?: ((messageIds: number[]) => void | Promise<void>) | undefined;
}
