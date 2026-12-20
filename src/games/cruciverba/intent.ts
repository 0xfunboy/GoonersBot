import { CONVERSATIONAL_STOPWORDS } from '../paroliere/cortex.js';
import { normalizeCrosswordWord } from './layout.js';
import type { CruciverbaDirection, CruciverbaIntent, CruciverbaSlotGuessEntry } from './types.js';

export interface ClassifyCruciverbaOptions {
  isReplyToBot?: boolean;
  addressed?: boolean;
  botUsername?: string;
}

const QUESTION_WORD_START_RE = /^(?:come|cosa|perch[eé]|quando|quanto|quanti|quante|chi|dove)\b/i;
const EXPLICIT_DIRECTION_SLOT_RE =
  /^(\d{1,2})\s*(o|v|orizz(?:ontal[ei])?|vert(?:ical[ei])?|a|d|across|down)\s*[:\-–.)]?\s+(.+)$/i;
const BARE_NUMBER_SLOT_RE = /^(\d{1,2})\s*[:\-–.)]?\s+(.+)$/;

function parseDirectionToken(raw: string): CruciverbaDirection | undefined {
  const token = raw.trim().toLowerCase();
  if (['o', 'orizz', 'orizzontale', 'orizzontali', 'a', 'across'].includes(token)) return 'O';
  if (['v', 'vert', 'verticale', 'verticali', 'd', 'down'].includes(token)) return 'V';
  return undefined;
}

function cleanGuessCandidate(raw: string): string | null {
  const withoutNotes = raw
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutNotes) return null;
  if (QUESTION_WORD_START_RE.test(withoutNotes)) return null;
  const words = withoutNotes.split(' ').filter(Boolean);
  if (words.length < 1 || words.length > 4) return null;
  const normalized = normalizeCrosswordWord(withoutNotes);
  if (normalized.length < 2 || normalized.length > 30) return null;
  return normalized;
}

/**
 * Parses a single guess line such as `4O token (but not sure)`, `7O buffer?`,
 * `6O macchina di turing ☺️`, or (when `allowBareNumber` is true) `20 linux`.
 */
export function parseSlotGuessLine(
  line: string,
  allowBareNumber: boolean,
): CruciverbaSlotGuessEntry | null {
  const stripped = line.replace(/^[\s•\-*]+/, '').trim();
  if (!stripped) return null;

  const explicit = stripped.match(EXPLICIT_DIRECTION_SLOT_RE);
  if (explicit?.[1] && explicit[2] && explicit[3]) {
    const number = Number(explicit[1]);
    const direction = parseDirectionToken(explicit[2]);
    const word = cleanGuessCandidate(explicit[3]);
    if (Number.isSafeInteger(number) && number >= 1 && direction && word) {
      return { number, direction, word };
    }
    return null;
  }

  if (allowBareNumber) {
    const bare = stripped.match(BARE_NUMBER_SLOT_RE);
    if (bare?.[1] && bare[2]) {
      const number = Number(bare[1]);
      const word = cleanGuessCandidate(bare[2]);
      if (Number.isSafeInteger(number) && number >= 1 && word) {
        return { number, word };
      }
    }
  }

  return null;
}

/** Parses an explicit slot reference like `1O`, `3 V`, `2 orizzontale`, `4 verticale`, `1a`, `3d`. */
export function parseCruciverbaSlot(
  raw: string,
): { number: number; direction: CruciverbaDirection } | null {
  const match = raw
    .trim()
    .match(/^(\d{1,2})\s*(o|v|orizz(?:ontal[ei])?|vert(?:ical[ei])?|a|d|across|down)\b/i);
  if (!match?.[1] || !match[2]) return null;
  const number = Number(match[1]);
  const direction = parseDirectionToken(match[2]);
  if (!Number.isSafeInteger(number) || number < 1 || !direction) return null;
  return { number, direction };
}

/**
 * Disambiguates whether a message during an active Cruciverba round is an in-game move
 * or an ordinary conversational message for Gooneuro.
 */
export function classifyCruciverbaIntent(
  rawText: string,
  options: ClassifyCruciverbaOptions = {},
): CruciverbaIntent {
  if (!rawText) return { type: 'assistant_message' };
  let clean = rawText.trim();
  if (options.botUsername) {
    const mentionRegex = new RegExp(`^@?${options.botUsername}\\b[:\\s]*`, 'i');
    clean = clean.replace(mentionRegex, '').trim();
  }
  if (!clean) return { type: 'assistant_message' };

  // Strip optional /c or /cruciverba prefix for unified parsing.
  clean = clean.replace(/^(?:\/c|\/cruciverba)\s+/i, '').trim();
  if (!clean) return { type: 'assistant_message' };

  // Explicit hint with optional slot: "indizio", "indizio 3V", "aiutino 1 orizzontale"
  const hintMatch = clean.match(/^(?:indizio|aiutino|aiuto|hint)(?:\s+(.+))?\s*\??$/i);
  if (hintMatch) {
    const slot = hintMatch[1] ? parseCruciverbaSlot(hintMatch[1]) : null;
    if (slot) return { type: 'request_hint', number: slot.number, direction: slot.direction };
    return { type: 'request_hint' };
  }

  // Show grid / clues
  if (/^(?:griglia|tabellone|domande|definizioni|cruciverba|schema)\s*\??$/i.test(clean)) {
    return { type: 'request_grid' };
  }

  // Leaderboard
  if (/^(?:classifica\s+cruciverba|punti\s+cruciverba|top\s+cruciverba)\s*\??$/i.test(clean)) {
    return { type: 'request_leaderboard' };
  }

  // Stop / surrender
  if (
    /^(?:stop\s+cruciverba|resa\s+cruciverba|arrenditi\s+cruciverba|chiudi\s+cruciverba|annulla\s+cruciverba)\s*!*$/i.test(
      clean,
    ) ||
    (options.isReplyToBot && /^(?:mi\s+arrendo|resa|arrendo)\s*!*$/i.test(clean))
  ) {
    return { type: 'request_stop' };
  }

  // Multi-line batch guesses (checked before general `?` rejection so e.g. `7O buffer?` stays in-game)
  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length >= 2) {
    const hasAnyExplicitDirection = lines.some((line) =>
      EXPLICIT_DIRECTION_SLOT_RE.test(line.replace(/^[\s•\-*]+/, '').trim()),
    );
    const allowBare = Boolean(options.isReplyToBot) || hasAnyExplicitDirection;
    const parsed = lines
      .map((line) => parseSlotGuessLine(line, allowBare))
      .filter((entry): entry is CruciverbaSlotGuessEntry => entry !== null);
    if (
      parsed.length >= 2 &&
      (parsed.length === lines.length || parsed.length / lines.length >= 0.75)
    ) {
      return { type: 'batch_guess', guesses: parsed };
    }
  }

  // Single-line slot guess (checked before general `?` rejection for explicit direction e.g. `7O buffer?`)
  const singleSlot = parseSlotGuessLine(clean, Boolean(options.isReplyToBot));
  if (singleSlot) {
    if (singleSlot.direction) {
      return {
        type: 'slot_guess',
        number: singleSlot.number,
        direction: singleSlot.direction,
        word: singleSlot.word,
      };
    }
    if (!/[?¿]/.test(clean)) {
      return {
        type: 'slot_guess',
        number: singleSlot.number,
        word: singleSlot.word,
      };
    }
  }

  // Questions always pass through to the assistant.
  if (/[?¿]/.test(clean)) {
    return { type: 'assistant_message' };
  }

  // Standalone word guess strictly when replying directly to the bot.
  if (options.isReplyToBot) {
    const lower = clean.toLowerCase();
    if (/^[a-zA-ZàèéìòùÀÈÉÌÒÙ]{3,15}$/i.test(clean) && !CONVERSATIONAL_STOPWORDS.has(lower)) {
      return { type: 'word_guess', word: normalizeCrosswordWord(clean) };
    }
  }

  return { type: 'assistant_message' };
}
