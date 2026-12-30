import type { IncomingMessage, SpeechResult, SpeechSegment } from '../../domain/types.js';

export type TranscriptFormat = 'txt' | 'srt' | 'vtt';
const speechLanguages = ['it', 'en', 'es', 'pt', 'ru', 'uk', 'auto'] as const;
export type SpeechLanguage = (typeof speechLanguages)[number];
export function isSpeechLanguage(value: string): value is SpeechLanguage {
  return speechLanguages.some((language) => language === value);
}
export type SpeechSource = Pick<SpeechSegment, 'source' | 'messageId' | 'speakerTelegramId'>;

/** Unknown or absent timecodes must not be manufactured from text length. */
export function hasTimecodes(segments: SpeechSegment[]): boolean {
  return (
    segments.length > 0 &&
    segments.every(
      ({ startMs, endMs }) =>
        startMs !== undefined &&
        endMs !== undefined &&
        Number.isSafeInteger(startMs) &&
        Number.isSafeInteger(endMs) &&
        startMs >= 0 &&
        endMs > startMs,
    )
  );
}

function timestamp(ms: number, separator: string): string {
  const part = (value: number) => String(Math.floor(value)).padStart(2, '0');
  return `${part(ms / 3600000)}:${part((ms / 60000) % 60)}:${part((ms / 1000) % 60)}${separator}${String(ms % 1000).padStart(3, '0')}`;
}

export function formatSpeechText(result: SpeechResult, format: TranscriptFormat = 'txt'): string {
  if (result.status !== 'ok' && result.status !== 'uncertain') return '';
  if (format === 'txt') return result.text;
  if (!hasTimecodes(result.segments)) return '';
  const separator = format === 'srt' ? ',' : '.';
  const cues = result.segments.map((segment, i) => {
    const start = timestamp(segment.startMs!, separator);
    const end = timestamp(segment.endMs!, separator);
    const content = segment.text
      .replace(/\r/g, '')
      .replace(/\n\s*\n/g, '\n')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    return `${i + 1}\n${start} --> ${end}\n${content}`;
  });
  return (format === 'vtt' ? 'WEBVTT\n\n' : '') + cues.join('\n\n') + '\n';
}

/** Return only the actual cue covering this instant. Gaps are meaningful. */
export function speechAt(result: SpeechResult, atMs: number): SpeechSegment[] {
  return result.segments.filter(
    ({ startMs, endMs }) =>
      startMs !== undefined && endMs !== undefined && startMs <= atMs && atMs < endMs,
  );
}

/** One source admission, even when the engine reads several partially overlapping windows. */
export function speechUsage(message: Pick<IncomingMessage, 'speechResults'>): {
  transcriptionCalls: number;
  audioSeconds: number;
} {
  const results = message.speechResults ?? [];
  return {
    transcriptionCalls: results.reduce((sum, item) => sum + item.attempts, 0),
    audioSeconds: results.reduce((sum, item) => sum + (item.durationMs ?? 0), 0) / 1000,
  };
}

export function emptySpeech(
  source: SpeechSource['source'],
  status: SpeechResult['status'],
  cause?: string,
): SpeechResult {
  return { source, status, cause, text: '', segments: [], attempts: 0 };
}

/** A repeated word at a chunk boundary is removed only inside the actual overlap. */
export function appendSpeechWindow(
  target: SpeechSegment[],
  next: SpeechSegment[],
  overlapEndMs: number,
): void {
  if (!next.length) return;
  if (!target.length || overlapEndMs <= 0) {
    target.push(...next);
    return;
  }
  const normalized = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const previousEnd = target.at(-1)?.endMs;
  const previous = target
    .slice(-2)
    .map((part) => part.text)
    .join(' ')
    .split(/\s+/)
    .slice(-12);
  for (const part of next) {
    if (part.startMs !== undefined && part.startMs >= overlapEndMs) break;
    if (part.startMs !== undefined && previousEnd !== undefined && part.startMs >= previousEnd)
      break;
    const words = part.text.split(/\s+/);
    let common = Math.min(previous.length, words.length);
    while (
      common > 0 &&
      !previous
        .slice(-common)
        .every((word, i) => normalized(word) && normalized(word) === normalized(words[i]!))
    )
      common--;
    if (common === 0 || (common === 1 && part.startMs === undefined)) break;
    if (common === words.length) {
      next = next.slice(1);
      continue;
    }
    next = [{ ...part, text: words.slice(common).join(' ') }, ...next.slice(1)];
    break;
  }
  target.push(...next);
}
