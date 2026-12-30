import type { RoundMetadata } from '../roundStore.js';
export type ParoliereDifficulty = 'facile' | 'media' | 'difficile' | 'leggendaria';

export type ParoliereIntent =
  | { type: 'letter_guess'; letter: string }
  | { type: 'word_guess'; word: string }
  | { type: 'request_hint' }
  | { type: 'request_leaderboard' }
  | { type: 'request_stop' }
  | { type: 'assistant_message' };

export type ParoliereCommentaryEventType =
  | 'letter_hit'
  | 'letter_miss'
  | 'word_miss'
  | 'already_tried'
  | 'hint_revealed';

export interface ParoliereCommentaryContext {
  event: ParoliereCommentaryEventType;
  playerHandle: string;
  letterOrWord: string;
  occurrences?: number;
  strikes: number;
  maxErrors: number;
  remainingLetters?: number;
  category: string;
}

export interface ParoliereGameWord {
  word: string;
  category: string;
  clues: string[];
  difficulty: ParoliereDifficulty;
  funFact?: string;
}

export interface ParoliereGameState extends RoundMetadata {
  chatId: number;
  roundNumber: number;
  word: string;
  normalizedWord: string;
  category: string;
  clues: string[];
  cluesRevealed: number;
  revealedLetters: string[];
  triedLetters: string[];
  wrongLetters: string[];
  wrongWords: string[];
  maxErrors: number;
  currentStrikes: number;
  status: 'active' | 'won' | 'lost' | 'cancelled';
  lastBoardMessageIds?: number[];
  transientMessageIds?: number[];
  starter: {
    telegramId: number;
    userHandle: string;
    name?: string;
  };
  winner?: {
    telegramId: number;
    userHandle: string;
    name?: string;
    pointsWon: number;
  };
  startedAt: Date;
  lastActivityAt: Date;
}

export interface ParoliereScore {
  chatId: number;
  telegramId: number;
  userHandle: string;
  name: string;
  totalPoints: number;
  wordsWon: number;
  lettersWon: number;
  gamesPlayed: number;
  winStreak: number;
  lastPlayedAt: Date;
}

export type ParoliereGuessStatus =
  | 'letter_hit'
  | 'letter_miss'
  | 'already_tried'
  | 'word_hit'
  | 'word_miss'
  | 'game_won'
  | 'game_over'
  | 'no_active_game'
  | 'invalid';

export interface ParolierePlayer {
  telegramId: number;
  userHandle: string;
  name?: string;
}

export interface ParoliereGuessResult {
  status: ParoliereGuessStatus;
  player: ParolierePlayer;
  pointsAwarded: number;
  message: string;
  game?: ParoliereGameState;
  remainingLetters?: number;
}
