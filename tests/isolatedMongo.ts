import { beforeAll, afterAll } from 'vitest';
import type { Db } from 'mongodb';
import { startIsolatedMongo } from '../scripts/lib/isolatedMongo.js';
export function useIsolatedMongo(): () => Db {
  let instance: Awaited<ReturnType<typeof startIsolatedMongo>>;
  beforeAll(async () => {
    instance = await startIsolatedMongo();
  }, 18000);
  afterAll(async () => {
    await instance?.close();
  }, 15000);
  return () => instance.db;
}
