import type { Db } from 'mongodb';
import type { BanDoc, TermsAcceptanceDoc } from '../domain/entities.js';
import { actorKey, normalizeHandle } from '../utils/handles.js';
import { TermsRepo } from './repositories/terms.js';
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

export async function inspectIdentityMigration(
  db: Db,
  options: {
    admins: string[];
    allowed: string[];
    applyConsents?: boolean;
    applyBans?: boolean;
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
  const resolvedBans = new Map<number, BanDoc>();
  for await (const row of bans.find({ handle: /^@/ }).batchSize(100)) {
    if (row.bannedUntil && row.bannedUntil <= new Date()) continue;
    const id = candidateId(await users.evidence(row.handle));
    if (!id) {
      stats.skippedBans++;
      continue;
    }
    const prior = resolvedBans.get(id);
    if (!prior || (prior.bannedUntil && (!row.bannedUntil || row.bannedUntil > prior.bannedUntil)))
      resolvedBans.set(id, row);
  }
  for (const [id, row] of resolvedBans) {
    stats.eligibleBans++;
    if (options.applyBans) {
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
    }
  }
  return { stats, candidates };
}
