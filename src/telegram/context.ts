import { readFile, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Context } from 'grammy';
import type { Message, MessageEntity } from 'grammy/types';
import type { ChatContext, IncomingMessage, MessageAttachment, Person } from '../domain/types.js';
import { fallbackHandle, normalizeHandle } from '../utils/handles.js';
import { childLogger } from '../utils/logger.js';
import { requestsOcr } from '../documents/documentProcessor.js';

const log = childLogger('tg-context');

export const MAX_MEDIA_BYTES = 20 * 1024 * 1024; // 20MB safety cap on downloads

// Keep only the fact that middleware discarded a private or history-free source.
const excludedReplies = new WeakSet<Message>();
export function excludeReply(message: Message): void {
  excludedReplies.add(message);
  delete message.reply_to_message;
  delete message.quote;
}

/** Match both scopes before using any embedded reply fields, even the sender or caption. */
export function scopedReply(message: Message | undefined): Message | undefined {
  const reply = message?.reply_to_message;
  if (!reply || (message?.message_thread_id ?? null) !== (reply.message_thread_id ?? null)) return;
  if (
    message?.chat?.id !== undefined &&
    reply.chat?.id !== undefined &&
    message.chat.id !== reply.chat.id
  )
    return;
  // The protected owner-only mailbox and its confirmation tokens must never become model context.
  if (isConfidentialReply(reply)) return;
  return reply;
}
export function isConfidentialReply(reply: Message): boolean {
  const text = reply.text ?? reply.caption ?? '';
  return Boolean(
    reply.has_protected_content ||
    /^\/(?:posta|mail)(?:@\w+)?(?:\s|$)/iu.test(text) ||
    (reply.from?.is_bot &&
      /(?:\/posta (?:conferma|annulla)\b|EMAIL (?:RICEVUTA|INVIATA) \(Gooneuro\))/u.test(text)),
  );
}

export function buildPerson(ctx: Context): Person | null {
  const from = ctx.from;
  if (!from) return null;
  const handle = from.username ? normalizeHandle(from.username) : fallbackHandle(from.id);
  const person: Person = {
    telegramId: from.id,
    userHandle: handle,
  };
  if (from.first_name) person.firstName = from.first_name;
  if (from.last_name) person.lastName = from.last_name;
  if (from.is_premium !== undefined) person.isPremium = from.is_premium;
  return person;
}

/** True if the bot is addressed: private chat, reply-to-bot, or @mention in text. */
export function isBotAddressed(
  ctx: Context,
  botUsername: string,
): { mentioned: boolean; replyToBot: boolean } {
  const msg = ctx.message;
  if (!msg) return { mentioned: false, replyToBot: false };
  const isPrivate = ctx.chat?.type === 'private';
  const text = msg.text ?? msg.caption ?? '';
  const cleanBotUsername = botUsername.replace(/^@/, '').toLowerCase();
  const mentionTag = `@${cleanBotUsername}`;
  const hasMention =
    text.toLowerCase().includes(mentionTag) ||
    text.toLowerCase().includes('@gooneuro') ||
    text.toLowerCase().includes('@gooneurobot') ||
    text.toLowerCase().includes('@goneurobot') ||
    text.toLowerCase().includes('@goonersbot');
  const repliedFrom = scopedReply(msg)?.from;
  const isMeId = ctx.me?.id !== undefined && repliedFrom?.id === ctx.me.id;
  const repliedUsername = repliedFrom?.username?.toLowerCase();
  const replyToBot =
    repliedFrom?.is_bot === true &&
    (ctx.me?.id !== undefined
      ? isMeId
      : repliedUsername === cleanBotUsername ||
        repliedUsername === 'gooneurobot' ||
        repliedUsername === 'goneurobot' ||
        repliedUsername === 'goonersbot');
  return { mentioned: isPrivate || hasMention || replyToBot, replyToBot };
}

export async function isGroupAdmin(ctx: Context): Promise<boolean> {
  if (ctx.chat?.type === 'private') return true;
  if (!ctx.chat || !ctx.from) return false;
  try {
    const member = await ctx.getChatMember(ctx.from.id);
    return member.status === 'administrator' || member.status === 'creator';
  } catch (err) {
    log.warn({ err }, 'getChatMember failed; treating as non-admin');
    return false;
  }
}

export async function buildChatContext(
  ctx: Context,
  botUsername: string,
): Promise<ChatContext | null> {
  const chat = ctx.chat;
  if (!chat) return null;
  const { mentioned, replyToBot } = isBotAddressed(ctx, botUsername);
  const isGroup = chat.type === 'group' || chat.type === 'supergroup';
  const reply = scopedReply(ctx.message);
  const repliedFrom = reply?.from;

  const text = ctx.message?.text ?? ctx.message?.caption ?? '';
  const out: ChatContext = {
    chatId: chat.id,
    isGroup,
    isBotMentioned: mentioned,
    isGroupAdmin: await isGroupAdmin(ctx),
    isReplyToBot: replyToBot,
    mentionedHandles: extractMentions(text),
  };
  if ('title' in chat && chat.title) out.chatName = chat.title;
  // `ctx.message` is absent on callback queries, while `ctx.msg` resolves both ordinary and
  // callback-origin messages. Keeping the topic here is essential for resumable background jobs.
  const originMessage = ctx.msg ?? ctx.message;
  if (originMessage?.message_thread_id !== undefined)
    out.threadId = originMessage.message_thread_id;
  if (originMessage?.message_id !== undefined) out.messageId = originMessage.message_id;
  if (repliedFrom) {
    out.repliedToUserHandle = repliedFrom.username
      ? normalizeHandle(repliedFrom.username)
      : fallbackHandle(repliedFrom.id);
    out.repliedToTelegramId = repliedFrom.id;
    if (repliedFrom.first_name) out.repliedToFirstName = repliedFrom.first_name;
    if (repliedFrom.last_name) out.repliedToLastName = repliedFrom.last_name;
  }
  if (
    ctx.message &&
    (excludedReplies.has(ctx.message) ||
      ctx.message.external_reply ||
      ctx.message.reply_to_story ||
      (!reply && (ctx.message.reply_to_message || ctx.message.quote)) ||
      (reply && (!Number.isSafeInteger(reply.message_id) || reply.message_id <= 0)))
  )
    out.replyExcluded = true;
  if (reply?.message_id !== undefined) {
    out.repliedToMessageId = reply.message_id;
  }
  const repliedText = reply?.text ?? reply?.caption;
  if (repliedText) out.repliedToText = repliedText;
  return out;
}

/** Extract @handles mentioned in message text (excludes bare @). */
export function extractMentions(text: string): string[] {
  const matches = text.match(/@[A-Za-z0-9_]{3,}/g) ?? [];
  return [...new Set(matches.map((m) => m.toLowerCase()))];
}

/** Download a Telegram file by file_id into a Buffer (with size cap). */
export async function downloadFile(
  ctx: Pick<Context, 'api'>,
  fileId: string,
  declaredSize: number | undefined,
  signal: AbortSignal,
  onTooLarge: () => void,
): Promise<Buffer | null> {
  if (declaredSize !== undefined && declaredSize > MAX_MEDIA_BYTES) {
    onTooLarge();
    log.debug({ size: declaredSize }, 'media exceeds inbound analysis cap; skipping download');
    return null;
  }
  try {
    signal.throwIfAborted();
    const file = await ctx.api.getFile(fileId, signal as Parameters<typeof ctx.api.getFile>[1]);
    signal.throwIfAborted();
    if (file.file_size && file.file_size > MAX_MEDIA_BYTES) {
      onTooLarge();
      log.warn({ size: file.file_size }, 'media exceeds size cap; skipping download');
      return null;
    }
    // Telegram Local Bot API (`--local`) returns an absolute local `file_path`. Read it directly
    // instead of reconstructing the cloud `api.telegram.org/file/...` URL. The same inbound cap
    // applies before and after the read, so switching API roots cannot expand analysis exposure.
    if (file.file_path && isAbsolute(file.file_path)) {
      const metadata = await stat(file.file_path).catch(() => null);
      if (!metadata?.isFile() || metadata.size > MAX_MEDIA_BYTES) {
        if (metadata?.isFile()) onTooLarge();
        if (metadata?.isFile())
          log.warn({ size: metadata.size }, 'local Telegram media exceeds size cap; skipping read');
        return null;
      }
      const buffer = await readFile(file.file_path, { signal });
      if (buffer.byteLength > MAX_MEDIA_BYTES) onTooLarge();
      return buffer.byteLength <= MAX_MEDIA_BYTES ? buffer : null;
    }

    if (!file.file_path) return null;
    const token = ctx.api.token;
    const url = `https://api.telegram.org/file/bot${token}/${file.file_path}`;
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES) {
      onTooLarge();
      await res.body?.cancel().catch(() => undefined);
      log.warn({ size: contentLength }, 'media response exceeds size cap; skipping download');
      return null;
    }
    if (!res.body) return null;
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_MEDIA_BYTES) {
          onTooLarge();
          await reader.cancel().catch(() => undefined);
          log.warn({ size: total }, 'media body exceeds size cap; aborting download');
          return null;
        }
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  } catch (err) {
    if (signal.aborted) signal.throwIfAborted();
    log.warn({ reason: err instanceof Error ? err.name : 'unknown' }, 'file download failed');
    return null;
  }
}

export interface IncomingOptions {
  image: boolean;
  voice: boolean;
  documents?: boolean;
  signal?: AbortSignal;
  skipReplyMedia?: boolean;
  skipCurrentMedia?: boolean;
}

export function buildIncomingMessageMetadata(ctx: Context): IncomingMessage {
  const msg = ctx.message;
  const rawText = msg?.text ?? msg?.caption ?? '';
  const entities = msg?.text !== undefined ? msg.entities : msg?.caption_entities;
  const message: IncomingMessage = {
    messageText: appendTextLinkUrls(rawText, entities),
    timestamp: msg?.date ? new Date(msg.date * 1000) : new Date(),
  };
  if (!msg) return message;
  const current = telegramMedia(msg);
  const reply = scopedReply(msg);
  const replied = reply && telegramMedia(reply);
  if (current) {
    message.currentMediaKind = current.kind;
    if ((current.file_size ?? 0) > MAX_MEDIA_BYTES) message.currentMediaTooLarge = true;
    if (msg.forward_origin || msg.sender_chat) message.currentMediaForwarded = true;
  }
  if (replied) {
    message.repliedMediaKind = replied.kind;
    if ((replied.file_size ?? 0) > MAX_MEDIA_BYTES) message.repliedMediaTooLarge = true;
  }
  if (reply?.forward_origin || reply?.sender_chat || reply?.is_automatic_forward)
    message.repliedMediaForwarded = true;
  return message;
}

/** Fetch only admitted sources. A video shares one download between vision and speech. */
export async function buildIncomingMessage(
  ctx: Context,
  opts: IncomingOptions,
): Promise<IncomingMessage> {
  const out = buildIncomingMessageMetadata(ctx);
  const msg = ctx.message;
  const deadline = AbortSignal.timeout(30_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const load = async (item: Message, source: MessageAttachment['source']) => {
    const media = telegramMedia(item);
    if (!media) return;
    const { kind, file_id, file_size, mime_type, file_name } = media;
    const video = kind === 'video' || kind === 'video_note' || kind === 'animation';
    const wanted =
      kind === 'document'
        ? opts.documents
        : kind === 'photo'
          ? opts.image
          : video
            ? opts.voice || opts.image
            : opts.voice;
    if (!wanted) return;
    const current = source === 'current';
    const buf = await downloadFile(ctx, file_id, file_size, signal, () => {
      if (current) out.currentMediaTooLarge = true;
      else out.repliedMediaTooLarge = true;
    });
    if (!buf) return;
    if (kind === 'document') {
      (out.attachments ??= []).push(toAttachment(buf, file_name, mime_type, file_size, source));
    } else if (kind === 'photo' && opts.documents && requestsOcr(out.messageText)) {
      // Explicit local OCR of a photo must not also invoke a vision provider.
      (out.attachments ??= []).push(
        toAttachment(buf, 'photo.jpg', 'image/jpeg', file_size, source),
      );
    } else if (kind === 'photo') {
      if (current) {
        out.imageBuffer = buf;
        out.imageMime = 'image/jpeg';
      } else {
        out.repliedImageBuffer = buf;
        out.repliedImageMime = 'image/jpeg';
      }
    } else {
      const mime =
        mime_type ||
        (video ? 'video/mp4' : kind === 'voice' ? 'audio/ogg' : 'application/octet-stream');
      if (video) {
        if (current) out.videoBuffer = buf;
        else out.repliedVideoBuffer = buf;
      }
      if (!opts.voice || kind === 'animation') return;
      if (current) {
        out.audioBuffer = buf;
        out.audioMime = mime;
      } else {
        if (!video) out.repliedAudioBuffer = buf;
        out.repliedAudioMime = mime;
      }
    }
  };
  if (msg && !opts.skipCurrentMedia) await load(msg, 'current');
  const reply = scopedReply(msg);
  if (reply && !opts.skipReplyMedia) await load(reply, 'reply');
  return out;
}

/** Include URLs hidden behind Telegram text_link/caption entities in the normal URL pipeline. */
export function appendTextLinkUrls(
  text: string,
  entities: readonly MessageEntity[] | undefined,
): string {
  const hiddenUrls = (entities ?? []).flatMap((entity) => {
    if (entity.type !== 'text_link') return [];
    try {
      const url = new URL(entity.url);
      return url.protocol === 'http:' || url.protocol === 'https:' ? [url.toString()] : [];
    } catch {
      return [];
    }
  });
  const missing = [...new Set(hiddenUrls)].filter((url) => !text.includes(url));
  return [text, ...missing].filter(Boolean).join('\n');
}

interface TelegramMedia {
  kind: NonNullable<IncomingMessage['currentMediaKind']>;
  duration?: number;
  file_id: string;
  file_name?: string;
  file_size?: number;
  mime_type?: string;
}

/** Classify both message positions identically, even for audio/video sent as a file. */
export function telegramMedia(message: Message): TelegramMedia | undefined {
  const photo = message.photo?.at(-1);
  if (photo) return { ...photo, kind: 'photo' };
  if (message.video) return { ...message.video, kind: 'video' };
  if (message.video_note) return { ...message.video_note, kind: 'video_note' };
  if (message.animation) return { ...message.animation, kind: 'animation' };
  if (message.voice) return { ...message.voice, kind: 'voice' };
  if (message.audio) return { ...message.audio, kind: 'audio' };
  if (!message.document) return;
  const doc = message.document;
  const mime = doc.mime_type?.toLowerCase().split(';')[0]?.trim() ?? '';
  const name = doc.file_name ?? '';
  const guess = !mime || mime === 'application/octet-stream';
  if (
    /^audio\//.test(mime) ||
    mime === 'application/ogg' ||
    (guess && /\.(?:ogg|opus|mp3|wav|m4a|flac|aac)$/i.test(name))
  )
    return { ...doc, kind: 'audio' };
  if (/^video\//.test(mime) || (guess && /\.(?:mp4|mov|mkv|avi|m4v|webm)$/i.test(name)))
    return { ...doc, kind: 'video' };
  return { ...doc, kind: 'document' };
}

function toAttachment(
  buffer: Buffer,
  fileName: string | undefined,
  mime: string | undefined,
  declaredSize: number | undefined,
  source: MessageAttachment['source'],
): MessageAttachment {
  return {
    buffer,
    fileName: fileName?.trim() || 'attachment',
    mime: mime?.trim() || 'application/octet-stream',
    size: declaredSize ?? buffer.byteLength,
    source,
  };
}
