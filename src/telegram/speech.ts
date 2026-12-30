import type {
  ChatContext,
  CommandResponse,
  IncomingMessage,
  Person,
  SpeechResult,
} from '../domain/types.js';
import type { Services } from '../services/index.js';
import {
  emptySpeech,
  formatSpeechText,
  hasTimecodes,
  isSpeechLanguage,
  type SpeechLanguage,
  speechAt,
  speechUsage,
  type TranscriptFormat,
} from '../providers/voice/transcript.js';
import {
  MAX_MEDIA_BYTES,
  buildIncomingMessage,
  buildIncomingMessageMetadata,
  type IncomingOptions,
} from './context.js';
import type { Composer, Context } from 'grammy';
import { childLogger } from '../utils/logger.js';

const log = childLogger('telegram-speech');
/** Consume a command caption once, even when the update also matches audio/video/document. */
export function routeSpeechCaptions(
  bot: Composer<Context>,
  username: string,
  handle: (ctx: Context) => Promise<void>,
): void {
  bot.on('message:caption', async (ctx, next) => {
    const target = speechCaptionTarget(ctx.message.caption, username);
    if (target === 'self') return handle(ctx);
    if (target === 'foreign') return;
    return next();
  });
}
type Source = SpeechResult['source'];
type Turn = {
  message: IncomingMessage;
  context: ChatContext;
  person: Person;
  services: Services;
  signal?: AbortSignal;
};
export interface SpeechRequest {
  language?: SpeechLanguage;
  format?: TranscriptFormat;
  at?: number;
  remote?: boolean;
}

export function parseSpeechArgs(args: string[]): SpeechRequest | null {
  const request: SpeechRequest = {};
  for (const word of args) {
    const arg = word.toLowerCase();
    if (isSpeechLanguage(arg) && !request.language) request.language = arg;
    else if (['srt', 'txt', 'vtt'].includes(arg) && !request.format && request.at === undefined)
      request.format = arg as TranscriptFormat;
    else if (/^(?:remoto|remote)$/.test(arg) && !request.remote) request.remote = true;
    else if (
      /^(?:\d{1,2}:[0-5]\d|\d{1,3}):[0-5]\d$/.test(arg) &&
      !request.format &&
      request.at === undefined
    ) {
      request.at =
        arg.split(':').reduce((seconds, value) => seconds * 60 + Number(value), 0) * 1000;
    } else return null;
  }
  // Remote recognition currently returns only plain text. Reject unsupported modes before upload.
  if (
    request.remote &&
    (request.language || request.at !== undefined || (request.format && request.format !== 'txt'))
  )
    return null;
  return request;
}

/** Only an unambiguous single request can bypass the multi-output planner. */
export function directSpeechRequest(text: string): SpeechRequest | undefined {
  const normalized = text
    .replace(/@[a-z0-9_]+/gi, '')
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .trim();
  const intent = normalized.replace(
    /\s+(?:citato|a cui rispondo|in reply|di sopra)(?=\s+(?:al minuto|a |at |srt|vtt|txt|per favore)|$)/u,
    '',
  );
  const match =
    /^(?:(?:mi )?(?:puoi |puoi per favore )?)?(?:trascrivi(?:mi)?|trascrivere|trascrizione|transcribe|transcribe el|transcribe this|qué dice|cosa dice|che cosa dice|che dice|cosa ha detto|che ha detto|what does it say)(?: (?:questo|il|l['’]|the|this|el)?\s*(?:messaggio vocale|audio|vocale|voice note|video|file|video messaggio))?(?: (?:al minuto |a |at )?([\d:]+|uno|due|tre|quattro|cinque|srt|vtt|txt))?(?: per favore| please)?$/u.exec(
      intent,
    );
  if (!match) return;
  const arg = match[1];
  if (!arg) return {};
  const minutes = ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque'].indexOf(arg);
  if (minutes > 0) return { at: minutes * 60_000 };
  if (/^\d{1,3}$/.test(arg)) return { at: Number(arg) * 60_000 };
  return parseSpeechArgs([arg]) ?? undefined;
}

export function explicitlyQuotedSpeech(text: string): boolean {
  return /\b(?:citato|a cui rispondo|in reply|di sopra)\b/iu.test(text);
}

function speechKind(kind: IncomingMessage['currentMediaKind']): boolean {
  return kind === 'voice' || kind === 'audio' || kind === 'video' || kind === 'video_note';
}

type Revision = { id: number; revision: number };
// Keep the original consent revisions for this update only. These references are never
// serialized with conversation history, model input or the work queue.
const pinnedRevisions = new WeakMap<IncomingMessage, Revision[]>();

export async function speechStillAllowed({
  services,
  message,
  context,
  person,
}: Turn): Promise<boolean> {
  const snapshot = pinnedRevisions.get(message);
  if (!snapshot) return true;
  if (services.isApproved(person, context) && (await activeConsent(services, snapshot, context)))
    return true;
  delete message.speechSegments;
  delete message.speechResults;
  delete message.audioBuffer;
  delete message.repliedAudioBuffer;
  delete message.videoBuffer;
  delete message.repliedVideoBuffer;
  return false;
}

export async function speechConsent({ services, person, context, message }: Turn, source: Source) {
  if (source === 'reply' && (context.replyExcluded || message.repliedMediaForwarded)) return;
  const actors = [person.telegramId];
  if (
    source === 'reply' &&
    !context.isReplyToBot &&
    context.repliedToTelegramId !== person.telegramId
  ) {
    if (!context.repliedToTelegramId) return;
    actors.push(context.repliedToTelegramId);
  }
  const repo = services.storage.terms;
  const revisions = await Promise.all(
    actors.map(async (id) =>
      (await repo.withoutHistory?.(id, context.chatId, context.threadId ?? null))
        ? null
        : repo.revision(id),
    ),
  );
  if (revisions.some((revision) => !Number.isSafeInteger(revision))) return;
  const snapshot = actors.map((id, i) => ({ id, revision: revisions[i]! }));
  const pinned = pinnedRevisions.get(message) ?? [];
  for (const actor of snapshot) {
    const prior = pinned.find((item) => item.id === actor.id);
    if (prior && prior.revision !== actor.revision) return;
    if (!prior) pinned.push(actor);
  }
  pinnedRevisions.set(message, pinned);
  return snapshot;
}

/** Covers ordinary dialogue, comparison and visual-only commands as well as speech.
 * A quoted video still requires consent when only one frame would be extracted.
 */
export async function loadTurnMedia(
  ctx: Context,
  turn: Turn,
  options: IncomingOptions,
): Promise<CommandResponse | undefined> {
  const metadata = buildIncomingMessageMetadata(ctx);
  const kind = metadata.repliedMediaKind;
  const protectedReply = !options.skipReplyMedia && (speechKind(kind) || kind === 'animation');
  const protectedCurrent = !options.skipCurrentMedia && speechKind(metadata.currentMediaKind);
  if (protectedReply && metadata.repliedMediaForwarded) return { text: 'stt_revoked' };
  const consent =
    protectedReply || protectedCurrent
      ? await speechConsent(turn, protectedReply ? 'reply' : 'current')
      : undefined;
  if ((protectedReply || protectedCurrent) && !consent) return { text: 'stt_revoked' };
  const downloaded = await buildIncomingMessage(ctx, options);
  if (consent && !(await activeConsent(turn.services, consent, turn.context)))
    return { text: 'stt_revoked' };
  Object.assign(turn.message, downloaded);
}

export async function activeConsent(
  services: Services,
  expected: { id: number; revision: number }[],
  scope: { chatId: number; threadId?: number | null },
): Promise<boolean> {
  const repo = services.storage.terms;
  const latest = await Promise.all(
    expected.map(async ({ id }) =>
      (await repo.withoutHistory?.(id, scope.chatId, scope.threadId ?? null))
        ? null
        : repo.revision(id),
    ),
  );
  return latest.every((value, index) => value !== null && value === expected[index]!.revision);
}

/** Recheck both the caller and the quoted sender after resource waits and before returning content. */
async function pinConsent(turn: Turn, source: Source) {
  const snapshot = await speechConsent(turn, source);
  if (!snapshot) return;
  return async () =>
    turn.services.isApproved(turn.person, turn.context) &&
    activeConsent(turn.services, snapshot, turn.context);
}

export async function transcriptFor(
  turn: Turn,
  source: Source,
  remote = false,
  language?: SpeechLanguage,
): Promise<SpeechResult> {
  const { message, context, person, services } = turn;
  const current = source === 'current';
  const audio = current
    ? message.audioBuffer
    : (message.repliedAudioBuffer ?? message.repliedVideoBuffer);
  const kind = current ? message.currentMediaKind : message.repliedMediaKind;
  const forwarded = current ? message.currentMediaForwarded : message.repliedMediaForwarded;
  const sender = current ? person.telegramId : context.repliedToTelegramId;
  const existing = message.speechResults?.find((item) => item.source === source);
  if (existing)
    return (await speechStillAllowed(turn))
      ? existing
      : emptySpeech(source, 'cancelled', 'revoked');
  if (
    remote &&
    (context.isGroup ||
      context.chatId !== person.telegramId ||
      sender !== person.telegramId ||
      forwarded ||
      kind !== 'voice')
  ) {
    return emptySpeech(source, 'unsupported', 'remote_forbidden');
  }
  if (current ? message.currentMediaTooLarge : message.repliedMediaTooLarge)
    return emptySpeech(source, 'unsupported', 'too_large');
  if (!audio) return emptySpeech(source, 'unsupported', speechKind(kind) ? 'download' : 'missing');
  if (audio.byteLength > MAX_MEDIA_BYTES) return emptySpeech(source, 'unsupported', 'too_large');
  if (turn.signal?.aborted) return emptySpeech(source, 'cancelled');
  if (!services.media.canTranscribe && !remote)
    return emptySpeech(source, 'unsupported', 'unavailable');
  if (remote && !services.media.canTranscribeRemotely)
    return emptySpeech(source, 'unsupported', 'remote_unavailable');
  const allowed = await pinConsent(turn, source);
  if (!allowed) return emptySpeech(source, 'cancelled', 'revoked');
  const started = performance.now();
  const result = await services.media.transcribeSpeech(audio, {
    source,
    messageId: current ? context.messageId : context.repliedToMessageId,
    speakerTelegramId: forwarded ? undefined : sender,
    mode: remote ? 'remote' : 'local',
    ...(language ? { language } : {}),
    signal: turn.signal,
    allowed,
  });
  // A provider can finish after the final consent callback. Discard its result on revocation.
  if (!(await speechStillAllowed(turn))) return emptySpeech(source, 'cancelled', 'revoked');
  (message.speechResults ??= []).push(result);
  if (result.status === 'ok') (message.speechSegments ??= []).push(...result.segments);
  log.info(
    {
      source,
      status: result.status,
      provider: result.provider,
      engine: result.engine,
      providerCalls: result.providerCalls,
      audioMs: result.durationMs,
      elapsedMs: Math.round(performance.now() - started),
    },
    'speech processing complete',
  );
  return result;
}

export function speechResponse(
  result: SpeechResult,
  request: SpeechRequest,
  language: string,
): CommandResponse {
  const usage = speechUsage({ speechResults: [result] });
  const failure = (reason: string): CommandResponse => ({ text: 'stt_' + reason, usage });
  if (result.status !== 'ok' && result.status !== 'uncertain')
    return failure(result.cause ?? result.status);
  const label = result.language
    ? `[ ${result.language.toUpperCase()} ]`
    : language === 'italian'
      ? 'Lingua non rilevata'
      : language === 'spanish'
        ? 'Idioma sin detectar'
        : 'Language undetected';
  const warning =
    result.status !== 'uncertain'
      ? ''
      : language === 'italian'
        ? 'Trascrizione incerta. Conferma per iscritto prima di procedere.'
        : language === 'spanish'
          ? 'Transcripción incierta. Confirma por escrito antes de continuar.'
          : 'Uncertain transcript. Please confirm in writing before proceeding.';
  const header = [label, warning].filter(Boolean).join(' · ');
  const plain = { textFormat: 'plain' as const, usage };
  if (request.at !== undefined) {
    if (!hasTimecodes(result.segments)) return failure('untimed');
    const selected = speechAt(result, request.at);
    if (!selected.length) return failure('gap');
    const time =
      String(Math.floor(request.at / 3_600_000)).padStart(2, '0') +
      new Date(request.at).toISOString().slice(13, 19);
    return {
      ...plain,
      rawText: `${header} · ${time}\n\n${selected.map((s) => s.text).join('\n')}`,
    };
  }
  const format = request.format ?? (result.text.length > 3500 ? 'txt' : undefined);
  const text = formatSpeechText(result, format);
  if (!text) return failure('untimed');
  if (format)
    return {
      ...plain,
      rawText: header,
      documentFilename: `transcript.${format}`,
      documentBuffer: Buffer.from(text, 'utf8'),
    };
  return { ...plain, rawText: `${header}\n\n${text}` };
}

export async function speechCommandResponse(
  turn: Turn,
  request: SpeechRequest,
  language: string,
): Promise<CommandResponse> {
  const source =
    speechKind(turn.message.currentMediaKind) || turn.message.audioBuffer ? 'current' : 'reply';
  const result = await transcriptFor(turn, source, request.remote, request.language);
  return speechResponse(result, request, language);
}

/** A voice message is evidence for a conversation. A short ambiguous word cannot authorize work. */
export async function processTurnSpeech(
  turn: Turn,
  language: string,
  mayUseReply: boolean,
): Promise<CommandResponse | undefined> {
  const { message } = turn;
  const request = directSpeechRequest(message.messageText);
  const current = speechKind(message.currentMediaKind) || Boolean(message.audioBuffer);
  const reply =
    mayUseReply && (speechKind(message.repliedMediaKind) || Boolean(message.repliedAudioBuffer));
  if (!current && !reply) return;
  if (request) {
    const source =
      reply && (!current || explicitlyQuotedSpeech(message.messageText)) ? 'reply' : 'current';
    return speechResponse(await transcriptFor(turn, source), request, language);
  }
  if (current) {
    const result = await transcriptFor(turn, 'current');
    if (result.cause === 'revoked') return { text: 'stt_revoked' };
    if (
      result.status !== 'ok' &&
      !message.messageText.replace(/@\w+/g, '').trim() &&
      !message.videoBuffer
    )
      return speechResponse(result, {}, language);
  }
  if (reply) {
    const result = await transcriptFor(turn, 'reply');
    if (result.cause === 'revoked') return { text: 'stt_revoked' };
    if (
      result.status !== 'ok' &&
      /\b(?:trascriv\w*|trascrizione|transcrib\w*|traduci|translate|riassumi|summari[sz]e)\b/iu.test(
        message.messageText,
      )
    )
      return speechResponse(result, {}, language);
  }
}

export function definiteVoiceRejection(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('error_code' in error)) return false;
  const code = error.error_code;
  return (
    typeof code === 'number' &&
    Number.isInteger(code) &&
    code >= 400 &&
    code < 500 &&
    ![408, 409, 425].includes(code)
  );
}

/** grammY command filters handle message text. Captions need the same targeting check. */
export function speechCaptionTarget(
  caption: string | undefined,
  botUsername: string,
): 'self' | 'foreign' | undefined {
  const match = /^\/(?:trascrivi|stt|transcribe)(?:@(\w+))?(?:\s|$)/i.exec(caption ?? '');
  if (!match) return;
  return !match[1] ||
    [
      botUsername.replace(/^@/, '').toLowerCase(),
      'goonersbot',
      'gooneurobot',
      'goneurobot',
    ].includes(match[1].toLowerCase())
    ? 'self'
    : 'foreign';
}
