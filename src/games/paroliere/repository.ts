import type { Db } from 'mongodb';
import type { ParoliereGameState, ParoliereScore } from './types.js';
import { RoundStore, type GameScope } from '../roundStore.js';

export class ParoliereRepository extends RoundStore<ParoliereGameState> {
  constructor(db?: Db, rounds?: Map<string, ParoliereGameState>, scope?: GameScope) {
    super('paroliere', db, rounds, scope);
  }
  scoped(scope: GameScope) {
    return new ParoliereRepository(this.db, this.rounds, scope);
  }

  async getUsedWords(chatId: number, limit = 500): Promise<string[]> {
    const rows = await this.recent(chatId, Math.max(1, Math.min(limit, 1000)), {
      normalizedWord: 1,
    });
    return [...new Set(rows.map((r) => r.normalizedWord?.trim().toUpperCase()).filter(Boolean))];
  }

  async getLeaderboard(chatId: number, limit = 10): Promise<ParoliereScore[]> {
    return (await this.totals(chatId, limit)).map((t) => ({
      ...t,
      chatId,
      name: t.name ?? t.userHandle,
    }));
  }
}
