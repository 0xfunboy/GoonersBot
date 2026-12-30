import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'dotenv';
import { MongoClient } from 'mongodb';
import { writeBsonSnapshot } from './lib/bsonSnapshot.js';

// Offline application backup, not a transactionally consistent snapshot of other DB writers.
// Usage: pnpm exec tsx scripts/backup-live-mongo.ts /private/empty/directory --service-stopped
const command = promisify(execFile);
let stage = 'arguments';

async function serviceStopped(): Promise<void> {
  const { stdout } = await command(
    'systemctl',
    ['--user', 'show', 'goonerbot.service', '--property=LoadState', '--property=ActiveState'],
    { timeout: 10_000, maxBuffer: 4096 },
  );
  const state = Object.fromEntries(
    stdout
      .trim()
      .split('\n')
      .map((line) => line.split('=')),
  );
  assert.equal(state['LoadState'], 'loaded');
  assert(['inactive', 'failed'].includes(state['ActiveState'] ?? ''));
}

async function main(): Promise<void> {
  const [directory, flag, ...extra] = process.argv.slice(2);
  assert(directory && flag === '--service-stopped' && !extra.length);
  const root = resolve(directory);
  const info = await lstat(root);
  assert(info.isDirectory() && !info.isSymbolicLink());
  assert.equal(info.uid, process.getuid?.());
  assert.equal(info.mode & 0o077, 0);
  assert.equal(await realpath(root), root);
  assert.equal((await readdir(root)).length, 0);
  stage = 'service-state';
  await serviceStopped();
  stage = 'configuration';
  const env = parse(await readFile('.env', 'utf8'));
  const uri = process.env['MONGO_URI'] ?? env['MONGO_URI'];
  const database = process.env['MONGO_DB'] ?? env['MONGO_DB'];
  assert(uri && database);
  const client = new MongoClient(uri, {
    maxPoolSize: 2,
    serverSelectionTimeoutMS: 10_000,
    connectTimeoutMS: 10_000,
    socketTimeoutMS: 120_000,
  });
  const startedAt = new Date();
  try {
    stage = 'connect';
    await client.connect();
    const db = client.db(database);
    const snapshot = await writeBsonSnapshot(
      db,
      root,
      startedAt,
      'Application service stopped; other writers and Mongo TTL deletion are not fenced.',
      serviceStopped,
      (name) => {
        stage = name;
      },
    );
    process.stdout.write(JSON.stringify({ complete: true, ...snapshot }) + '\n');
  } finally {
    await client.close();
  }
}

main().catch(() => {
  // Driver messages can contain credentials, endpoints or document contents. Never print them.
  process.stderr.write(
    `Backup failed at ${stage}; partial directory must not be used as a completed backup.\n`,
  );
  process.exitCode = 1;
});
