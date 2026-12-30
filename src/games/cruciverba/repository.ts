import type { Db } from 'mongodb';
import type { CruciverbaGameState, CruciverbaScore } from './types.js';
import { RoundStore, type GameScope } from '../roundStore.js';

export class CruciverbaRepository extends RoundStore<CruciverbaGameState> {
  constructor(db?: Db, rounds?: Map<string, CruciverbaGameState>, scope?: GameScope) {
    super('cruciverba', db, rounds, scope);
  }
  scoped(scope: GameScope) {
    return new CruciverbaRepository(this.db, this.rounds, scope);
  }

  async getUsedWords(chatId: number, limit = 500): Promise<string[]> {
    const rows = await this.recent(chatId, 80, { 'words.word': 1 });
    return [
      ...new Set(
        rows
          .flatMap((r) => (r.words ?? []).map((w) => w.word.trim().toUpperCase()))
          .filter(Boolean),
      ),
    ].slice(0, Math.max(1, Math.min(limit, 1000)));
  }

  async getLeaderboard(chatId: number, limit = 10): Promise<CruciverbaScore[]> {
    return (await this.totals(chatId, limit)).map((t) => ({
      ...t,
      chatId,
      name: t.name ?? t.userHandle,
    }));
  }

  async pointsFor(chatId: number, telegramId: number): Promise<number> {
    return (await this.totals(chatId, 1, telegramId))[0]?.totalPoints ?? 0;
  }
}
