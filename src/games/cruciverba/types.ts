import type { RoundMetadata } from '../roundStore.js';
export type CruciverbaDirection = 'O' | 'V';

export interface CruciverbaCandidate {
  word: string;
  clue: string;
}

export interface CruciverbaPlacedWord {
  number: number;
  direction: CruciverbaDirection;
  row: number;
  col: number;
  word: string;
  clue: string;
  solved: boolean;
  solvedBy?: string;
  solvedById?: number;
  solvedAt?: Date;
  /** Zero-based character indices revealed by hints (not yet solved). */
  revealedIndices: number[];
}

export interface CruciverbaLayout {
  rows: number;
  cols: number;
  /** Matrix of uppercase A-Z letters or null for black cells. */
  grid: (string | null)[][];
  placed: Omit<CruciverbaPlacedWord, 'solved' | 'solvedBy' | 'solvedAt' | 'revealedIndices'>[];
  intersections: number;
}

export interface CruciverbaPlayer {
  telegramId: number;
  userHandle: string;
  name?: string;
}

export interface CruciverbaGameState extends RoundMetadata {
  chatId: number;
  roundNumber: number;
  theme: string;
  rows: number;
  cols: number;
  grid: (string | null)[][];
  words: CruciverbaPlacedWord[];
  lastSolvedKey?: string;
  wrongAttempts: number;
  status: 'active' | 'won' | 'cancelled';
  lastBoardMessageIds?: number[];
  transientMessageIds?: number[];
  starter: CruciverbaPlayer;
  startedAt: Date;
  lastActivityAt: Date;
}

export interface CruciverbaScore {
  chatId: number;
  telegramId: number;
  userHandle: string;
  name: string;
  totalPoints: number;
  wordsSolved: number;
  puzzlesCompleted: number;
  lastPlayedAt: Date;
}

export interface CruciverbaSlotGuessEntry {
  number: number;
  direction?: CruciverbaDirection;
  word: string;
}

export type CruciverbaIntent =
  | { type: 'slot_guess'; number: number; direction?: CruciverbaDirection; word: string }
  | { type: 'batch_guess'; guesses: CruciverbaSlotGuessEntry[] }
  | { type: 'word_guess'; word: string }
  | { type: 'request_hint'; number?: number; direction?: CruciverbaDirection }
  | { type: 'request_grid' }
  | { type: 'request_leaderboard' }
  | { type: 'request_stop' }
  | { type: 'assistant_message' };

export type CruciverbaGuessStatus =
  | 'word_solved'
  | 'game_won'
  | 'already_solved'
  | 'word_miss'
  | 'slot_not_found'
  | 'no_active_game'
  | 'invalid';

export interface CruciverbaGuessResult {
  status: CruciverbaGuessStatus;
  player: CruciverbaPlayer;
  pointsAwarded: number;
  message: string;
  imageBuffer?: Buffer;
  game?: CruciverbaGameState;
}
