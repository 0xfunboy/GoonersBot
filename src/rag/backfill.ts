import type { Storage } from '../storage/index.js';
import type { Embedder } from './embedder.js';
import { sameEmbeddingSpace } from './types.js';
import { redactSecrets } from '../utils/secrets.js';

/** Each successful row is its own checkpoint. Pause on outage or a mid-run model switch. */
export async function backfillEmbeddings(storage: Storage, embedder: Embedder, dim: number) {
  const probe = await embedder.embedBatch?.(['embedding space']);
  const space = probe?.space;
  if (!space || space.dim !== dim || probe.vectors[0]?.length !== dim)
    throw new Error('Embedding space unavailable');
  const batchSize = 64;
  async function run<T>(
    next: () => Promise<T[]>,
    source: (row: T) => string,
    save: (row: T, vector: number[]) => Promise<boolean>,
  ) {
    let count = 0;
    for (;;) {
      const rows = await next();
      if (!rows.length) return count;
      const batch = await embedder.embedBatch?.(rows.map((row) => redactSecrets(source(row))));
      if (!batch || !sameEmbeddingSpace(space, batch.space) || batch.vectors.length !== rows.length)
        throw new Error('Embedding route changed or unavailable');
      let changed = 0;
      for (const [index, row] of rows.entries()) {
        const vector = batch.vectors[index];
        if (vector?.length === dim && (await save(row, vector))) changed++;
      }
      if (!changed) throw new Error('No embedding progress');
      count += changed;
    }
  }
  const memoryTotal = await run(
    () => storage.memoryItems.listMissingEmbedding(space, batchSize),
    (row) => row.text,
    (row, vector) => storage.memoryItems.setEmbedding(row, vector, space),
  );
  const knowledgeTotal = await run(
    () => storage.knowledge.listMissingEmbedding(space, batchSize),
    (row) => [row.topic, ...row.aliases, ...row.tags, row.text].join(' '),
    (row, vector) => storage.knowledge.setEmbedding(row, vector, space),
  );
  return { memoryTotal, knowledgeTotal };
}
