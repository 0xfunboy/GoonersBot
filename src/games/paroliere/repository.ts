import type { Db, Collection } from 'mongodb';
import type { ParoliereGameState, ParoliereScore, ParolierePlayer } from './types.js';

export class ParoliereRepository {
  private readonly games?: Collection<ParoliereGameState>;
  private readonly scores?: Collection<ParoliereScore>;
  private readonly memGames = new Map<number, ParoliereGameState>();
  private readonly memUsedWords = new Map<number, string[]>();
  private readonly memScores = new Map<string, ParoliereScore>();

  constructor(db?: Db) {
    if (db) {
      this.games = db.collection<ParoliereGameState>('paroliere_games');
      this.scores = db.collection<ParoliereScore>('paroliere_scores');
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

  async getActiveGame(chatId: number): Promise<ParoliereGameState | null> {
    if (this.games) {
      const doc = await this.games.findOne({ chatId, status: 'active' });
      return doc ? { ...doc } : null;
    }
    const mem = this.memGames.get(chatId);
    return mem && mem.status === 'active' ? { ...mem } : null;
  }

  async saveGame(game: ParoliereGameState): Promise<void> {
    this.memGames.set(game.chatId, { ...game });
    if (game.normalizedWord) {
      const existing = this.memUsedWords.get(game.chatId) ?? [];
      const filtered = existing.filter((word) => word !== game.normalizedWord);
      filtered.unshift(game.normalizedWord);
      this.memUsedWords.set(game.chatId, filtered.slice(0, 500));
    }
    if (this.games) {
      await this.games.updateOne(
        { chatId: game.chatId, roundNumber: game.roundNumber },
        { $set: game },
        { upsert: true },
      );
    }
  }

  async getUsedWords(chatId: number, limit = 500): Promise<string[]> {
    const cap = Math.max(1, Math.min(limit, 1_000));
    if (this.games) {
      const docs = await this.games
        .find({ chatId }, { projection: { normalizedWord: 1 } })
        .sort({ startedAt: -1 })
        .limit(cap)
        .toArray();
      const seen = new Set<string>();
      const ordered: string[] = [];
      for (const doc of docs) {
        const word = doc.normalizedWord?.trim().toUpperCase();
        if (!word || seen.has(word)) continue;
        seen.add(word);
        ordered.push(word);
      }
      return ordered;
    }
    return (this.memUsedWords.get(chatId) ?? []).slice(0, cap);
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

  async recordScore(
    chatId: number,
    player: ParolierePlayer,
    points: number,
    isWordWin: boolean,
  ): Promise<ParoliereScore> {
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
            wordsWon: isWordWin ? 1 : 0,
            lettersWon: isWordWin ? 0 : 1,
            gamesPlayed: 1,
            winStreak: isWordWin ? 1 : 0,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      if (updated) return updated as ParoliereScore;
    }

    const current = this.memScores.get(key) ?? {
      chatId,
      telegramId: player.telegramId,
      userHandle: handle,
      name: displayName,
      totalPoints: 0,
      wordsWon: 0,
      lettersWon: 0,
      gamesPlayed: 0,
      winStreak: 0,
      lastPlayedAt: now,
    };

    current.totalPoints += points;
    current.wordsWon += isWordWin ? 1 : 0;
    current.lettersWon += isWordWin ? 0 : 1;
    current.gamesPlayed += 1;
    current.winStreak = isWordWin ? current.winStreak + 1 : current.winStreak;
    current.lastPlayedAt = now;
    current.userHandle = handle;
    current.name = displayName;
    this.memScores.set(key, current);
    return { ...current };
  }

  async getLeaderboard(chatId: number, limit = 10): Promise<ParoliereScore[]> {
    if (this.scores) {
      const docs = await this.scores
        .find({ chatId })
        .sort({ totalPoints: -1, wordsWon: -1 })
        .limit(limit)
        .toArray();
      return docs as ParoliereScore[];
    }

    const all = Array.from(this.memScores.values())
      .filter((s) => s.chatId === chatId)
      .sort((a, b) => b.totalPoints - a.totalPoints || b.wordsWon - a.wordsWon);
    return all.slice(0, limit);
  }

  async resetLeaderboard(chatId: number): Promise<void> {
    if (this.scores) {
      await this.scores.deleteMany({ chatId });
    }
    for (const [key, score] of this.memScores.entries()) {
      if (score.chatId === chatId) this.memScores.delete(key);
    }
  }
}
