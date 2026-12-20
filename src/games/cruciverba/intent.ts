import { CONVERSATIONAL_STOPWORDS } from '../paroliere/cortex.js';
import { normalizeCrosswordWord } from './layout.js';
import type { CruciverbaDirection, CruciverbaIntent } from './types.js';

export interface ClassifyCruciverbaOptions {
  isReplyToBot?: boolean;
  addressed?: boolean;
  botUsername?: string;
}

function parseDirectionToken(raw: string): CruciverbaDirection | undefined {
  const token = raw.trim().toLowerCase();
  if (['o', 'orizz', 'orizzontale', 'orizzontali', 'a', 'across'].includes(token)) return 'O';
  if (['v', 'vert', 'verticale', 'verticali', 'd', 'down'].includes(token)) return 'V';
  return undefined;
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

  // Questions always pass through to the assistant.
  if (/[?¿]/.test(clean)) {
    return { type: 'assistant_message' };
  }

  // Explicit slot guess anywhere in the chat: "1O CASA", "3 verticale gatto", "1a pizza"
  const slotGuessMatch = clean.match(
    /^(\d{1,2})\s*(o|v|orizz(?:ontal[ei])?|vert(?:ical[ei])?|a|d|across|down)\s*[:\-–]?\s+([a-zA-ZàèéìòùÀÈÉÌÒÙ]{2,18})$/i,
  );
  if (slotGuessMatch?.[1] && slotGuessMatch[2] && slotGuessMatch[3]) {
    const number = Number(slotGuessMatch[1]);
    const direction = parseDirectionToken(slotGuessMatch[2]);
    const word = normalizeCrosswordWord(slotGuessMatch[3]);
    if (Number.isSafeInteger(number) && number >= 1 && direction && word.length >= 2) {
      return { type: 'slot_guess', number, direction, word };
    }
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
