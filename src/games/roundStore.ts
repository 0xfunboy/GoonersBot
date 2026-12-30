import { adaptiveLevel, teamSummary, type RoundLevel, type RoundOptions } from './roundOptions.js';
import { MongoServerError, type Db, type Document } from 'mongodb';
import { TermsRepo } from '../storage/repositories/terms.js';

interface Player {
  telegramId: number;
  userHandle: string;
  name?: string;
}

export interface ScoreEvent extends Player {
  points: number;
  completed: boolean;
  words: number;
  playedAt: Date;
}

export interface RoundMetadata {
  telegramTopicId?: number | null;
  revision?: number;
  appliedMoves?: number[];
  scores?: ScoreEvent[];
  /** Absent means the existing open game, including legacy rounds. */
  teamIds?: number[];
  level?: RoundLevel;
  adaptive?: boolean;
}

interface Round extends RoundMetadata {
  chatId: number;
  roundNumber: number;
  startedAt: Date;
  lastActivityAt: Date;
  status: string;
  starter: Player;
  winner?: Player;
  words?: Array<{ solvedBy?: string; solvedById?: number }>;
  lastBoardMessageIds?: number[];
  transientMessageIds?: number[];
}

interface ScoreTotal extends Player {
  totalPoints: number;
  wordsWon: number;
  lettersWon: number;
  gamesPlayed: number;
  wordsSolved: number;
  puzzlesCompleted: number;
  winStreak: number;
  lastPlayedAt: Date;
}

type GameKind = 'paroliere' | 'cruciverba';
export class StaleRound extends Error {}
export class RepeatedMove extends Error {}

export interface GameScope {
  topicId: number | null;
  messageId?: number;
  actorId?: number;
}

/** All game changes, including the score event, share one atomic document replacement.
 * Old score rows are a read-only baseline in the main topic. No cross-collection transaction
 * or replayable increment is needed on standalone Mongo.
 */
export class RoundStore<T extends Round> {
  private readonly games;
  private readonly legacyScores;
  private readonly terms;
  private readonly scope: GameScope;
  private lastRevision?: number;
  constructor(
    protected readonly kind: GameKind,
    protected readonly db?: Db,
    protected readonly rounds = new Map<string, T>(),
    scope?: GameScope,
  ) {
    this.games = db?.collection(kind + '_games');
    this.legacyScores = db?.collection(kind + '_scores');
    this.terms = db ? new TermsRepo(db) : undefined;
    this.scope = scope ?? { topicId: null };
  }

  async ensureIndexes(): Promise<void> {
    if (!this.games) return;
    await this.games.createIndex(
      { chatId: 1, telegramTopicId: 1 },
      { unique: true, partialFilterExpression: { status: 'active' }, name: 'one_active_per_topic' },
    );
    await this.games.createIndex(
      { chatId: 1, telegramTopicId: 1, roundNumber: 1 },
      {
        unique: true,
        partialFilterExpression: { revision: { $exists: true } },
        name: 'round_by_topic',
      },
    );
    await this.games.createIndex(
      { chatId: 1, telegramTopicId: 1, appliedMoves: 1 },
      {
        unique: true,
        partialFilterExpression: { 'appliedMoves.0': { $exists: true } },
        name: 'move_once',
      },
    );
    await this.games.createIndex({ chatId: 1, telegramTopicId: 1, startedAt: -1 });
    await this.games.createIndex({ 'scores.telegramId': 1 });
    await this.games.createIndex({ teamIds: 1 }, { sparse: true });
  }

  private filter(chatId: number) {
    return { chatId, telegramTopicId: this.scope.topicId };
  }
  private localRounds(chatId: number): T[] {
    return [...this.rounds.values()].filter(
      (r) => r.chatId === chatId && (r.telegramTopicId ?? null) === this.scope.topicId,
    );
  }
  async getActiveGame(chatId: number): Promise<T | null> {
    const doc = this.games
      ? await this.games.findOne(
          { ...this.filter(chatId), status: 'active' },
          { projection: { _id: 0 } },
        )
      : this.localRounds(chatId).find((r) => r.status === 'active');
    this.lastRevision = doc?.revision ?? 0;
    return doc ? (structuredClone(doc) as T) : null;
  }

  protected async recent(chatId: number, limit: number, projection: Document): Promise<T[]> {
    if (this.games)
      return (await this.games
        .find(this.filter(chatId), { projection })
        .sort({ startedAt: -1 })
        .limit(limit)
        .toArray()) as unknown as T[];
    return this.localRounds(chatId).reverse().slice(0, limit);
  }

  private async alreadyMoved(chatId: number): Promise<boolean> {
    const id = this.scope.messageId;
    if (id === undefined) return false;
    return this.games
      ? Boolean(
          await this.games.findOne(
            { ...this.filter(chatId), appliedMoves: id },
            { projection: { _id: 1 } },
          ),
        )
      : this.localRounds(chatId).some((doc) => doc.appliedMoves?.includes(id));
  }

  canPlay(game: T, actor = this.scope.actorId): boolean {
    if (actor !== undefined && this.scope.actorId !== undefined && actor !== this.scope.actorId)
      return false;
    return !game.teamIds || (actor !== undefined && game.teamIds.includes(actor));
  }

  async newMode(chatId: number, starterId: number, options: RoundOptions): Promise<RoundMetadata> {
    if (this.scope.actorId !== undefined && starterId !== this.scope.actorId)
      throw new Error('Invalid game starter');
    const result: RoundMetadata = options.cooperative ? { teamIds: [starterId] } : {};
    if (options.difficulty === 'auto') {
      result.adaptive = true;
      result.level = adaptiveLevel(
        await this.recent(chatId, 3, { status: 1, currentStrikes: 1, wrongAttempts: 1 }),
      );
    } else if (options.difficulty) result.level = options.difficulty;
    return result;
  }

  async teamAction(
    chatId: number,
    action: 'entra' | 'esci' | 'squadra',
  ): Promise<{ text: string; closed?: boolean }> {
    const actor = this.scope.actorId;
    if (!actor) return { text: 'Identità mancante.' };
    for (let i = 0; i < 5; i++) {
      const game = await this.getActiveGame(chatId);
      if (!game?.teamIds)
        return { text: 'Nessuna partita cooperativa in corso. Per avviarne una usa nuova --coop.' };
      if (action === 'squadra') return { text: teamSummary(game) };
      const present = game.teamIds.includes(actor);
      if (present === (action === 'entra'))
        return { text: present ? 'Sei già in squadra.' : 'Non sei in squadra.' };
      if (action === 'entra') game.teamIds.push(actor);
      else game.teamIds = game.teamIds.filter((id) => id !== actor);
      if (!game.teamIds.length) game.status = 'cancelled';
      game.lastActivityAt = new Date();
      try {
        await this.commit(game);
        if (game.status === 'cancelled')
          return { text: 'Squadra vuota. Partita chiusa.', closed: true };
        return {
          text:
            (action === 'entra' ? 'Ti sei unito alla squadra. ' : 'Sei uscito dalla squadra. ') +
            teamSummary(game),
        };
      } catch (error) {
        if (error instanceof RepeatedMove) return { text: 'Adesione già registrata.' };
        if (!(error instanceof StaleRound)) throw error;
      }
    }
    return { text: 'La squadra è cambiata. Riprova.' };
  }

  async saveGame(game: T, score?: ScoreEvent): Promise<void> {
    if (!this.canPlay(game, score?.telegramId)) throw new Error('Actor is not a participant');
    await this.commit(game, score);
  }

  private async commit(game: T, score?: ScoreEvent): Promise<void> {
    const { topicId, messageId, actorId } = this.scope;
    if (game.telegramTopicId !== undefined && game.telegramTopicId !== topicId)
      throw new Error('Game topic changed');
    if (await this.alreadyMoved(game.chatId)) throw new RepeatedMove();
    const expected = game.revision ?? 0;
    const next = {
      ...game,
      telegramTopicId: topicId,
      revision: expected + 1,
      ...(messageId !== undefined
        ? { appliedMoves: [...(game.appliedMoves ?? []), messageId] }
        : {}),
      ...(score ? { scores: [...(game.scores ?? []), score] } : {}),
    };
    const filter = { ...this.filter(game.chatId), roundNumber: game.roundNumber };
    if (this.games) {
      const epoch = actorId && this.terms ? await this.terms.revision(actorId) : undefined;
      if (epoch === null) throw new Error('Game permission revoked');
      try {
        const res = await this.games.replaceOne(
          { ...filter, status: 'active', revision: expected || { $exists: false } },
          next,
          { upsert: expected === 0 },
        );
        if (!res.matchedCount && !res.upsertedCount) throw new StaleRound();
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) {
          if (await this.alreadyMoved(game.chatId)) throw new RepeatedMove();
          throw new StaleRound();
        }
        throw error;
      }
      if (actorId && this.terms && epoch !== (await this.terms.revision(actorId))) {
        await this.eraseActor(actorId, []);
        throw new Error('Game permission changed during save');
      }
    } else {
      const key = [game.chatId, topicId, game.roundNumber].join(':');
      const current = this.rounds.get(key);
      if (
        (current?.revision ?? 0) !== expected ||
        (current && current.status !== 'active') ||
        (!expected && this.localRounds(game.chatId).some((r) => r.status === 'active'))
      )
        throw new StaleRound();
      this.rounds.set(key, structuredClone(next));
    }
    Object.assign(game, next);
    this.lastRevision = next.revision;
  }

  async cancelActiveGame(chatId: number): Promise<void> {
    const active = await this.getActiveGame(chatId);
    if (!active) return;
    active.status = 'cancelled';
    active.lastActivityAt = new Date();
    await this.saveGame(active);
  }

  private async attach(chatId: number, roundNumber: number, patch: Partial<Round>): Promise<void> {
    const expected = this.lastRevision;
    if (this.games) {
      const res = await this.games.updateOne(
        {
          ...this.filter(chatId),
          roundNumber,
          status: 'active',
          ...(expected !== undefined ? { revision: expected || { $exists: false } } : {}),
        },
        { $set: patch, $inc: { revision: 1 } },
      );
      if (!res.matchedCount) throw new StaleRound();
    } else {
      const game = this.localRounds(chatId).find(
        (r) => r.roundNumber === roundNumber && r.status === 'active',
      );
      if (!game || (expected !== undefined && expected !== (game.revision ?? 0)))
        throw new StaleRound();
      Object.assign(game, patch);
      game.revision = (game.revision ?? 0) + 1;
    }
    if (expected !== undefined) this.lastRevision = expected + 1;
  }

  setBoardMessageIds(chatId: number, roundNumber: number, messageIds: number[]): Promise<void> {
    return this.attach(chatId, roundNumber, {
      lastBoardMessageIds: [...messageIds],
      transientMessageIds: [],
    });
  }

  setTransientMessageIds(chatId: number, roundNumber: number, messageIds: number[]): Promise<void> {
    return this.attach(chatId, roundNumber, { transientMessageIds: [...messageIds] });
  }

  async eraseActor(telegramId: number, aliases: string[]): Promise<void> {
    const anonymous = { telegramId: 0, userHandle: 'giocatore' };
    if (this.games) {
      const fields: Document = {
        scores: {
          $filter: {
            input: { $ifNull: ['$scores', []] },
            as: 's',
            cond: { $ne: ['$$s.telegramId', telegramId] },
          },
        },
        starter: { $cond: [{ $eq: ['$starter.telegramId', telegramId] }, anonymous, '$starter'] },
        teamIds: {
          $cond: [
            { $isArray: '$teamIds' },
            { $setDifference: ['$teamIds', [telegramId]] },
            '$$REMOVE',
          ],
        },
        status: {
          $cond: [
            { $and: [{ $eq: ['$status', 'active'] }, { $eq: ['$teamIds', [telegramId]] }] },
            'cancelled',
            '$status',
          ],
        },
        winner: { $cond: [{ $eq: ['$winner.telegramId', telegramId] }, '$$REMOVE', '$winner'] },
        revision: { $add: [{ $ifNull: ['$revision', 0] }, 1] },
      };
      if (this.kind === 'cruciverba')
        fields['words'] = {
          $map: {
            input: '$words',
            as: 'w',
            in: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$$w.solvedById', telegramId] },
                    {
                      $and: [
                        { $eq: [{ $ifNull: ['$$w.solvedById', null] }, null] },
                        { $in: ['$$w.solvedBy', { $literal: aliases }] },
                      ],
                    },
                  ],
                },
                { $mergeObjects: ['$$w', { solvedBy: 'giocatore', solvedById: 0 }] },
                '$$w',
              ],
            },
          },
        };
      await this.games.updateMany(
        {
          $or: [
            { teamIds: telegramId },
            { 'scores.telegramId': telegramId },
            { 'starter.telegramId': telegramId },
            { 'winner.telegramId': telegramId },
            { 'words.solvedById': telegramId },
            { 'words.solvedBy': { $in: aliases } },
          ],
        },
        [{ $set: fields }],
      );
      await this.legacyScores!.deleteMany({ telegramId });
      return;
    }
    for (const game of this.rounds.values()) {
      if (game.teamIds?.includes(telegramId)) {
        game.teamIds = game.teamIds.filter((id) => id !== telegramId);
        if (!game.teamIds.length && game.status === 'active') game.status = 'cancelled';
      }
      game.scores = game.scores?.filter((event) => event.telegramId !== telegramId);
      if (game.starter.telegramId === telegramId) game.starter = anonymous;
      if (game.winner?.telegramId === telegramId) delete game.winner;
      for (const word of game.words ?? [])
        if (
          word.solvedById === telegramId ||
          (word.solvedById === undefined && aliases.includes(word.solvedBy ?? ''))
        ) {
          word.solvedBy = 'giocatore';
          word.solvedById = 0;
        }
      game.revision = (game.revision ?? 0) + 1;
    }
  }

  protected async totals(chatId: number, limit: number, actor?: number): Promise<ScoreTotal[]> {
    const totals = new Map<number, ScoreTotal>();
    if (this.legacyScores && this.scope.topicId === null) {
      for await (const row of this.legacyScores.find({
        chatId,
        ...(actor ? { telegramId: actor } : {}),
      })) {
        totals.set(row.telegramId, {
          wordsWon: 0,
          lettersWon: 0,
          gamesPlayed: 0,
          wordsSolved: 0,
          puzzlesCompleted: 0,
          winStreak: 0,
          ...row,
        } as unknown as ScoreTotal);
      }
    }
    const add = (event: ScoreEvent) => {
      if (actor && event.telegramId !== actor) return;
      const t = totals.get(event.telegramId) ?? {
        telegramId: event.telegramId,
        userHandle: event.userHandle,
        name: event.name,
        wordsWon: 0,
        lettersWon: 0,
        gamesPlayed: 0,
        wordsSolved: 0,
        puzzlesCompleted: 0,
        winStreak: 0,
        totalPoints: 0,
        lastPlayedAt: event.playedAt,
      };
      t.totalPoints += event.points;
      t.wordsWon += Number(event.completed);
      t.winStreak += Number(event.completed);
      t.lettersWon += Number(!event.completed);
      t.gamesPlayed++;
      t.wordsSolved += event.words;
      t.puzzlesCompleted += Number(event.completed);
      if (event.playedAt >= t.lastPlayedAt) {
        t.userHandle = event.userHandle;
        t.name = event.name;
        t.lastPlayedAt = event.playedAt;
      }
      totals.set(event.telegramId, t);
    };
    if (this.games) {
      const cursor = this.games.find(
        {
          ...this.filter(chatId),
          ...(actor ? { 'scores.telegramId': actor } : { 'scores.0': { $exists: true } }),
        },
        { projection: { _id: 0, scores: 1 } },
      );
      for await (const row of cursor) for (const e of row.scores as ScoreEvent[]) add(e);
    } else for (const row of this.localRounds(chatId)) for (const e of row.scores ?? []) add(e);
    const leaders = [...totals.values()]
      .sort(
        (a, b) =>
          b.totalPoints - a.totalPoints ||
          b.wordsSolved - a.wordsSolved ||
          b.wordsWon - a.wordsWon ||
          a.telegramId - b.telegramId,
      )
      .slice(0, limit);
    if (this.db && leaders.length) {
      const users = await this.db
        .collection<{ _id: number; handle: string }>('actor_profiles')
        .find({ _id: { $in: leaders.map((row) => row.telegramId) } }, { projection: { handle: 1 } })
        .toArray();
      const names = new Map(users.map((user) => [user._id, user.handle]));
      for (const row of leaders) {
        const name = names.get(row.telegramId);
        if (name) {
          row.userHandle = name;
          row.name = name;
        }
      }
    }
    return leaders;
  }
}

export function scoreEvent(
  player: Player,
  points: number,
  completed: boolean,
  words = 1,
): ScoreEvent {
  return { ...player, points, completed, words, playedAt: new Date() };
}
