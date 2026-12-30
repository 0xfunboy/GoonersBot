import type { IncomingMessage } from '../../domain/types.js';
import type { Services } from '../../services/index.js';
import type { LinkMediaResult } from '../../services/linkMedia.js';
import { mediaUrlKey } from '../../providers/media/linkMedia/url.js';

export function mediaSizeNotice(services: Services): string {
  const size = services.config.linkMedia.maxUploadBytes;
  return Number.isFinite(size) && size > 0
    ? 'Il file supera il limite di invio configurato di ' + Math.round(size / 1048576) + ' MiB.'
    : 'Il file supera il limite di invio configurato per questa chat.';
}

/**
 * The deterministic link pipeline owns download success/failure. Conversation inference may run
 * only after a successful rehost (when addressed or passive replies are enabled); otherwise an
 * agent could mistake a merely resolved URL for a delivered Telegram media artifact.
 */
export function shouldStopAfterDeterministicLinkMedia(input: {
  handled: boolean;
  failedUrlCount: number;
  /** URLs found before entering the handler; remains trustworthy if the handler itself throws. */
  detectedUrlCount?: number;
  reason?: string;
  addressed: boolean;
  autoengageEnabled: boolean;
}): boolean {
  if (!input.handled && input.failedUrlCount > 0) return true;
  // A thrown handler cannot report its own attempted/failed URLs reliably. The caller still knows
  // whether it invoked the handler for a detected URL, so fail closed instead of letting an agent
  // describe a media artifact that was never delivered.
  if (!input.handled && input.reason === 'handler_error' && (input.detectedUrlCount ?? 0) > 0) {
    return true;
  }
  return input.handled && !input.addressed && !input.autoengageEnabled;
}

/** Preserve deterministic ownership of every detected URL when the rehost handler itself fails. */
export function linkMediaHandlerErrorResult(urls: readonly URL[]): LinkMediaResult {
  const attemptedUrls = [...new Set(urls.map(String))];
  return {
    handled: false,
    reason: 'handler_error',
    ...(attemptedUrls.length > 0 ? { attemptedUrls, failedUrls: attemptedUrls } : {}),
  };
}

/** Human-readable bounded-media durations without invoking the conversational model. */
export function formatMediaDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
    : `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
}

export function durationLimitVars(result: LinkMediaResult): Record<string, string> | undefined {
  if (result.reason !== 'duration_exceeded' || !result.durationLimit) return undefined;
  return {
    duration: formatMediaDuration(result.durationLimit.durationSeconds),
    limit: formatMediaDuration(result.durationLimit.maxDurationSeconds),
  };
}

function explicitlyTargetsRepliedMedia(text: string): boolean {
  return /\b(?:trascrivi|trascrizione|cosa (?:dice|ha detto)|che (?:dice|ha detto)|audio|video|vocale|media)\b.{0,50}\b(?:a cui rispondo|citato|reply|sopra|quello|quella)\b|\b(?:a cui rispondo|messaggio citato|reply)\b.{0,50}\b(?:audio|video|vocale|media|trascrivi)\b/iu.test(
    text,
  );
}

export function shouldInspectRepliedMedia(hadCurrentMedia: boolean, authoredText: string): boolean {
  return (
    !hadCurrentMedia ||
    explicitlyTargetsRepliedMedia(authoredText) ||
    /\b(entramb[ie]|tutt[ie] e due|both|confronta|compare)\b/i.test(authoredText)
  );
}

/**
 * The only URL fast path allowed before semantic intent evaluation.
 *
 * A bare share (optionally addressed only by @bot and punctuation/emoji) keeps the chat's delegated
 * auto-rehost behavior. Any human words — especially a negation, audit request or question — force
 * the normal Cortex/evaluator path before a downloader can run.
 */
export function isUnambiguousUrlFastPath(
  text: string,
  detectedUrls: readonly URL[],
  botUsername: string,
): boolean {
  if (detectedUrls.length === 0) return false;
  const username = botUsername.replace(/^@/, '');
  const withoutUrls = text.replace(/https?:\/\/[^\s<>()]+/giu, ' ');
  const withoutAddress = withoutUrls.replace(
    new RegExp(`@${username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'giu'),
    ' ',
  );
  return withoutAddress.replace(/[\p{P}\p{S}\s]/gu, '').length === 0;
}

export function currentMediaUnavailableMarker(kind: IncomingMessage['currentMediaKind']): string {
  return `[CURRENT ${String(kind ?? 'media').toUpperCase()} PRESENT BUT NOT AVAILABLE FOR ANALYSIS]`;
}

export function mediaRehostFailureText(
  services: Services,
  result: LinkMediaResult,
  url: string,
  language: string,
): string {
  if (result.reason === 'size_exceeded') {
    return mediaSizeNotice(services);
  }
  const durationVars = durationLimitVars(result);
  if (durationVars) {
    return (
      services.localizer.t('media_rehost_duration_exceeded', durationVars, language) ??
      `Rehost non disponibile: durata ${durationVars['duration']}, limite consentito ${durationVars['limit']}.`
    );
  }
  return services.localizer.t('media_rehost_failed', { url }, language) ?? url;
}

/** Build message-storage metadata from the platform context. */
export function sameUrl(left: string, right: string): boolean {
  const a = mediaUrlKey(left);
  const b = mediaUrlKey(right);
  return a && b ? a === b : left === right;
}
