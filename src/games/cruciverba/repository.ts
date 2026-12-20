import type { Collection, Db } from 'mongodb';
import type { CruciverbaGameState, CruciverbaPlayer, CruciverbaScore } from './types.js';

export class CruciverbaRepository {
  private readonly games?: Collection<CruciverbaGameState>;
  private readonly scores?: Collection<CruciverbaScore>;
  private readonly memGames = new Map<number, CruciverbaGameState>();
  private readonly memUsedWords = new Map<number, string[]>();
  private readonly memScores = new Map<string, CruciverbaScore>();

  constructor(db?: Db) {
    if (db) {
      this.games = db.collection<CruciverbaGameState>('cruciverba_games');
      this.scores = db.collection<CruciverbaScore>('cruciverba_scores');
    }
  }

  async ensureIndexes(): Promise<void> {
    if (!this.games || !this.scores) return;
    await Promise.all([
      this.games.createIndex({ chatId: 1, status: 1 }),
      this.games.createIndex({ chatId: 1, startedAt: -1 }),
      this.scores.createIndex({ chatId: 1, telegramId: 1 }, { unique: true }),
      this.scores.createIndex({ chatId: 1, totalPoints: -1 }),
    ]).catch(() => {});
  }

  async getActiveGame(chatId: number): Promise<CruciverbaGameState | null> {
    if (this.games) {
      const doc = await this.games.findOne({ chatId, status: 'active' });
      return doc ? { ...doc } : null;
    }
    const mem = this.memGames.get(chatId);
    return mem && mem.status === 'active' ? { ...mem } : null;
  }

  async saveGame(game: CruciverbaGameState): Promise<void> {
    this.memGames.set(game.chatId, { ...game });
    if (game.words.length > 0) {
      const existing = this.memUsedWords.get(game.chatId) ?? [];
      const merged = [...game.words.map((w) => w.word.toUpperCase()), ...existing];
      this.memUsedWords.set(game.chatId, [...new Set(merged)].slice(0, 500));
    }
    if (this.games) {
      await this.games.updateOne(
        { chatId: game.chatId, roundNumber: game.roundNumber },
        { $set: game },
        { upsert: true },
      );
    }
  }

  async cancelActiveGame(chatId: number): Promise<void> {
    const active = await this.getActiveGame(chatId);
    if (!active) return;
    active.status = 'cancelled';
    active.lastActivityAt = new Date();
    await this.saveGame(active);
  }

  async setBoardMessageIds(
    chatId: number,
    roundNumber: number,
    messageIds: number[],
  ): Promise<void> {
    const copy = [...messageIds];
    const mem = this.memGames.get(chatId);
    if (mem && mem.roundNumber === roundNumber) {
      mem.lastBoardMessageIds = copy;
      mem.transientMessageIds = [];
    }
    if (this.games) {
      await this.games.updateOne(
        { chatId, roundNumber },
        { $set: { lastBoardMessageIds: copy, transientMessageIds: [] } },
      );
    }
  }

  async setTransientMessageIds(
    chatId: number,
    roundNumber: number,
    messageIds: number[],
  ): Promise<void> {
    const copy = [...messageIds];
    const mem = this.memGames.get(chatId);
    if (mem && mem.roundNumber === roundNumber) {
      mem.transientMessageIds = copy;
    }
    if (this.games) {
      await this.games.updateOne({ chatId, roundNumber }, { $set: { transientMessageIds: copy } });
    }
  }

  async getUsedWords(chatId: number, limit = 500): Promise<string[]> {
    const cap = Math.max(1, Math.min(limit, 1_000));
    if (this.games) {
      const docs = await this.games
        .find({ chatId }, { projection: { 'words.word': 1 } })
        .sort({ startedAt: -1 })
        .limit(80)
        .toArray();
      const seen = new Set<string>();
      const out: string[] = [];
      for (const doc of docs) {
        for (const entry of doc.words ?? []) {
          const w = entry.word?.trim().toUpperCase();
          if (!w || seen.has(w)) continue;
          seen.add(w);
          out.push(w);
          if (out.length >= cap) return out;
        }
      }
      return out;
    }
    return (this.memUsedWords.get(chatId) ?? []).slice(0, cap);
  }

  async recordScore(
    chatId: number,
    player: CruciverbaPlayer,
    points: number,
    completedPuzzle: boolean,
    wordsCount = 1,
  ): Promise<CruciverbaScore> {
    const key = `${chatId}:${player.telegramId}`;
    const now = new Date();
    const handle = player.userHandle || `@user${player.telegramId}`;
    const displayName = player.name || handle;

    if (this.scores) {
      const updated = await this.scores.findOneAndUpdate(
        { chatId, telegramId: player.telegramId },
        {
          $set: {
            userHandle: handle,
            name: displayName,
            lastPlayedAt: now,
          },
          $inc: {
            totalPoints: points,
            wordsSolved: wordsCount,
            puzzlesCompleted: completedPuzzle ? 1 : 0,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (updated) return updated as CruciverbaScore;
    }

    const current = this.memScores.get(key) ?? {
      chatId,
      telegramId: player.telegramId,
      userHandle: handle,
      name: displayName,
      totalPoints: 0,
      wordsSolved: 0,
      puzzlesCompleted: 0,
      lastPlayedAt: now,
    };
    current.totalPoints += points;
    current.wordsSolved += wordsCount;
    current.puzzlesCompleted += completedPuzzle ? 1 : 0;
    current.lastPlayedAt = now;
    current.userHandle = handle;
    current.name = displayName;
    this.memScores.set(key, current);
    return { ...current };
  }

  async getLeaderboard(chatId: number, limit = 10): Promise<CruciverbaScore[]> {
    if (this.scores) {
      const docs = await this.scores
        .find({ chatId })
        .sort({ totalPoints: -1, wordsSolved: -1 })
        .limit(limit)
        .toArray();
      return docs as CruciverbaScore[];
    }
    return [...this.memScores.values()]
      .filter((s) => s.chatId === chatId)
      .sort((a, b) => b.totalPoints - a.totalPoints || b.wordsSolved - a.wordsSolved)
      .slice(0, limit);
  }
}
