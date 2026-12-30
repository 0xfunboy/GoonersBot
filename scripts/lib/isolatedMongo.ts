import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { MongoClient, type Db } from 'mongodb';

/** Start a private local Mongo. Never accept a server URI or use application credentials. */
export async function startIsolatedMongo() {
  const binary = process.env['GOONEURO_TEST_MONGOD'];
  if (!binary) throw new Error('Set GOONEURO_TEST_MONGOD to a trusted local mongod executable');
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const { port } = address;
  const closed = once(probe, 'close');
  probe.close();
  await closed;
  const dir = await mkdtemp(join(tmpdir(), 'gooneuro-test-'));
  const uri = 'mongodb://127.0.0.1:' + port + '/isolated';
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
  let child: ChildProcess | undefined;
  const close = async () => {
    try {
      await client.close();
    } finally {
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        const ended = once(child, 'exit');
        child.kill('SIGTERM');
        const timeout = setTimeout(() => child?.kill('SIGKILL'), 6000);
        try {
          await ended;
        } finally {
          clearTimeout(timeout);
        }
      }
      await rm(dir, { recursive: true, force: true });
    }
  };
  try {
    child = spawn(
      binary,
      [
        '--port',
        String(port),
        '--dbpath',
        dir,
        '--bind_ip',
        '127.0.0.1',
        '--nounixsocket',
        '--wiredTigerCacheSizeGB',
        '0.25',
        '--logpath',
        join(dir, 'server.log'),
      ],
      { stdio: 'ignore' },
    );
    await once(child, 'spawn');
    await client.connect();
    const status = await client.db('admin').command({ getCmdLineOpts: 1 });
    if (child.exitCode !== null || status['parsed']?.storage?.dbPath !== dir)
      throw new Error('Unexpected Mongo server, aborting');
    return { db: client.db('isolated'), uri, close };
  } catch (error) {
    await close();
    throw error;
  }
}
export async function withIsolatedMongo<T>(
  callback: (db: Db, uri: string) => Promise<T>,
): Promise<T> {
  const { db, uri, close } = await startIsolatedMongo();
  try {
    return await callback(db, uri);
  } finally {
    await close();
  }
}
