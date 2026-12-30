import type { Db, WithId } from 'mongodb';
import type { BanDoc, TermsAcceptanceDoc } from '../domain/entities.js';
import { actorKey, normalizeHandle } from '../utils/handles.js';
import { BansRepo } from './repositories/bans.js';
import { TermsRepo, type Consent } from './repositories/terms.js';
import { UsersRepo, uniqueActor } from './repositories/users.js';

export function candidateId(observations: readonly unknown[]): number | null {
  // evidence() has one distinct set per independent collection. A single mutable row
  // is never enough, even for the migration report.
  return observations.length >= 2 ? uniqueActor(observations) : null;
}

export function chooseConsent(rows: TermsAcceptanceDoc[]): TermsAcceptanceDoc | null {
  const ordered = [...rows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return (
    ordered.find((row) => row.declined === true) ??
    (ordered.every((row) => row.accepted === true && row.declined === false)
      ? (ordered[0] ?? null)
      : null)
  );
}

export interface ReviewedBan {
  source: string;
  handle: string;
  from: string;
  until: string | null;
  telegramId: number;
}

export async function inspectIdentityMigration(
  db: Db,
  options: {
    admins: string[];
    allowed: string[];
    applyConsents?: boolean;
    applyBans?: boolean;
    reviewedBans?: ReviewedBan[];
    adminIds?: number[];
    allowedIds?: number[];
  },
) {
  const users = new UsersRepo(db);
  const terms = new TermsRepo(db);
  const candidates: Array<{
    list: 'admin' | 'allowed';
    position: number;
    candidateId: number | null;
  }> = [];
  for (const [list, handles] of [
    ['admin', options.admins],
    ['allowed', options.allowed],
  ] as const) {
    for (const [i, handle] of handles.entries()) {
      const id = candidateId(await users.evidence(normalizeHandle(handle)));
      candidates.push({ list, position: i + 1, candidateId: id });
    }
  }
  const stats = {
    candidates: candidates.filter((row) => row.candidateId !== null).length,
    unresolvedGrants: candidates.filter((row) => row.candidateId === null).length,
    eligibleConsents: 0,
    skippedConsents: 0,
    insertedConsents: 0,
    eligibleBans: 0,
    skippedBans: 0,
    insertedBans: 0,
    coveredBans: 0,
    pendingBans: 0,
    eligibleOperators: 0,
    missingAllowlistIds: options.allowed.length > 0 && !options.allowedIds?.length,
    ready: false,
  };
  const consentById = new Map<number, TermsAcceptanceDoc[]>();
  const uncertain = new Set<number>();
  for await (const row of db
    .collection<TermsAcceptanceDoc>('terms_acceptance')
    .find({})
    .batchSize(100)) {
    if (!row.handle || typeof row.handle !== 'string') {
      stats.skippedConsents++;
      continue;
    }
    const observed = await users.evidence(row.handle);
    const id = candidateId(observed);
    if (!id || !(row.updatedAt instanceof Date) || !Number.isFinite(row.updatedAt.getTime())) {
      stats.skippedConsents++;
      for (const value of observed) uncertain.add(value);
      continue;
    }
    const group = consentById.get(id) ?? [];
    group.push(row);
    consentById.set(id, group);
  }
  for (const [id, rows] of consentById) {
    const row = chooseConsent(rows);
    if (!row || (uncertain.has(id) && !row.declined)) {
      stats.skippedConsents += rows.length;
      continue;
    }
    stats.eligibleConsents++;
    if (options.applyConsents && (await terms.importLegacy(id, row))) stats.insertedConsents++;
  }
  const bans = db.collection<BanDoc>('bans');
  const repo = new BansRepo(db);
  const resolvedBans = new Map<number, WithId<BanDoc>[]>();
  const needsReview: Array<Omit<ReviewedBan, 'telegramId'>> = [];
  const reviewed = new Set(options.reviewedBans ?? []);
  for await (const row of repo.pendingLegacyBans()) {
    if (
      !(row.bannedAt instanceof Date) ||
      !Number.isFinite(row.bannedAt.getTime()) ||
      (row.bannedUntil !== null &&
        (!(row.bannedUntil instanceof Date) || !Number.isFinite(row.bannedUntil.getTime())))
    ) {
      stats.skippedBans++;
      continue;
    }
    const key = {
      source: String(row._id),
      handle: row.handle,
      from: row.bannedAt.toISOString(),
      until: row.bannedUntil?.toISOString() ?? null,
    };
    let id = candidateId(await users.evidence(row.handle));
    if (!id) {
      const match = [...reviewed].find(
        (item) =>
          item.source === key.source &&
          item.handle === key.handle &&
          item.from === key.from &&
          item.until === key.until,
      );
      if (!match) {
        stats.skippedBans++;
        needsReview.push(key);
        continue;
      }
      actorKey(match.telegramId); // reject non-numeric and invalid targets
      reviewed.delete(match);
      id = match.telegramId;
    }
    const group = resolvedBans.get(id) ?? [];
    group.push(row);
    resolvedBans.set(id, group);
  }
  if (reviewed.size) throw new Error('Review does not match pending legacy bans');
  for (const [id, rows] of resolvedBans) {
    stats.eligibleBans++;
    const row = rows.reduce((prior, item) =>
      prior.bannedUntil && (!item.bannedUntil || item.bannedUntil > prior.bannedUntil)
        ? item
        : prior,
    );
    if (!options.applyBans) continue;
    const handle = actorKey(id);
    const result = await bans.updateOne(
      { handle },
      {
        $setOnInsert: {
          handle,
          bannedAt: row.bannedAt,
          bannedUntil: row.bannedUntil,
          bannedByHandle: null,
        },
      },
      { upsert: true },
    );
    stats.insertedBans += result.upsertedCount;
    const numeric = await bans.findOne({ handle });
    if (
      numeric &&
      (numeric.bannedUntil === null ||
        (row.bannedUntil &&
          numeric.bannedUntil instanceof Date &&
          numeric.bannedUntil >= row.bannedUntil))
    ) {
      for (const item of rows) {
        await repo.recordLegacyTransfer(item, id);
        stats.coveredBans++;
      }
    }
  }
  for await (const _row of repo.pendingLegacyBans()) stats.pendingBans++;
  const operators = new Set(options.adminIds ?? []);
  for (const id of await db.collection('bot_admins').distinct('telegramId'))
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) operators.add(id);
  for (const id of operators) {
    const row = await bans.findOne({ handle: actorKey(id) });
    if (!row || (row.bannedUntil instanceof Date && row.bannedUntil <= new Date()))
      stats.eligibleOperators++;
  }
  stats.ready =
    stats.eligibleOperators > 0 && !stats.missingAllowlistIds && stats.pendingBans === 0;
  return { stats, candidates, needsReview };
}

/** Read-only historical consent gate. Interrupted erasures must finish in the ID-aware release. */
export async function inspectRollback(db: Db) {
  const users = new UsersRepo(db);
  const consent = db.collection<Consent>('actor_consent');
  const pendingErasures = await consent.countDocuments({ cleanupPending: true });
  let staleRevocations = 0;
  for await (const item of consent.find({ declined: true }).batchSize(100)) {
    const aliases = await users.listAliasesByTelegramId(item._id);
    // A previously used name is evidence to block rollback, never authority to modify another actor.
    if (item.handle) aliases.push(item.handle);
    if (
      await db
        .collection('terms_acceptance')
        .findOne(
          { handle: { $in: aliases }, $or: [{ accepted: true }, { declined: { $ne: true } }] },
          { projection: { _id: 1 }, collation: { locale: 'en', strength: 2 } },
        )
    )
      staleRevocations++;
  }
  return {
    pendingErasures,
    staleRevocations,
    consentReady: pendingErasures === 0 && staleRevocations === 0,
  };
}
