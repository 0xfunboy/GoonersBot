import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { MongoClient } from 'mongodb';
import { inspectIdentityMigration } from '../src/storage/identityMigration.js';

async function main() {
  const { values } = parseArgs({
    options: {
      report: { type: 'string' },
      'apply-consents': { type: 'boolean' },
      'apply-bans': { type: 'boolean' },
    },
  });
  const uri = process.env['MONGO_URI'];
  const name = process.env['MONGO_DB'];
  if (!uri || !name) throw new Error('Missing explicit database');
  const csv = (key: string) =>
    (process.env[key] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  try {
    await client.connect();
    const report = await inspectIdentityMigration(client.db(name), {
      admins: csv('ADMIN_HANDLES'),
      allowed: csv('ALLOWED_HANDLES'),
      applyConsents: values['apply-consents'] === true,
      applyBans: values['apply-bans'] === true,
    });
    if (values.report)
      await writeFile(values.report, JSON.stringify(report, null, 2) + '\n', {
        mode: 0o600,
        flag: 'wx',
      });
    process.stdout.write(JSON.stringify(report.stats) + '\n');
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
