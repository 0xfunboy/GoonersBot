import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { inspectIdentityMigration, inspectRollback } from '../src/storage/identityMigration.js';

async function main() {
  const { values } = parseArgs({
    options: {
      report: { type: 'string' },
      'apply-consents': { type: 'boolean' },
      'apply-bans': { type: 'boolean' },
      'ban-decisions': { type: 'string' },
      check: { type: 'boolean' },
      'check-rollback': { type: 'boolean' },
    },
  });
  const uri = process.env['MONGO_URI'];
  const name = process.env['MONGO_DB'];
  if (!uri || !name) throw new Error('Missing explicit database');
  if (
    (values.check || values['check-rollback']) &&
    (values['apply-bans'] || values['apply-consents'])
  )
    throw new Error('Read-only checks cannot be combined with writes');
  if (values['check-rollback'] && (values.check || values.report))
    throw new Error('Use a standalone rollback check');
  if (values['ban-decisions'] && !values['apply-bans'])
    throw new Error('Ban decisions require explicit application');
  const reviewedBans = values['ban-decisions']
    ? z
        .array(
          z
            .object({
              source: z.string().min(1),
              handle: z.string().min(1),
              from: z.string().datetime(),
              until: z.string().datetime().nullable(),
              telegramId: z.number().int().safe().positive(),
            })
            .strict(),
        )
        .parse(JSON.parse(await readFile(values['ban-decisions'], 'utf8')))
    : undefined;
  const csv = (key: string) =>
    (process.env[key] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const names = (key: string) => (process.env[key]?.trim() === '*' ? [] : csv(key));
  const ids = (key: string) =>
    csv(key).map((value) =>
      z
        .string()
        .regex(/^[1-9]\d*$/)
        .transform(Number)
        .pipe(z.number().int().safe())
        .parse(value),
    );
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    if (values['check-rollback']) {
      const result = await inspectRollback(client.db(name));
      process.stdout.write(JSON.stringify(result) + '\n');
      if (!result.consentReady) process.exitCode = 2;
      return;
    }
    const report = await inspectIdentityMigration(client.db(name), {
      admins: names('ADMIN_HANDLES'),
      allowed: names('ALLOWED_HANDLES'),
      adminIds: ids('ADMIN_TELEGRAM_IDS'),
      allowedIds: ids('ALLOWED_TELEGRAM_IDS'),
      applyConsents: values['apply-consents'] === true,
      applyBans: values['apply-bans'] === true,
      reviewedBans,
    });
    if (values.report)
      await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
    process.stdout.write(JSON.stringify(report.stats) + '\n');
    if (values.check && !report.stats.ready) process.exitCode = 2;
  } finally {
    await client.close();
  }
}
main().catch(() => {
  process.stderr.write(
    'Migrazione non completata. Verificare MONGO_URI, MONGO_DB, opzioni e destinazione nuova del report.\n',
  );
  process.exitCode = 1;
});
