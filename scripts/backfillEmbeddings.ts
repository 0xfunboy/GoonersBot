/* eslint-disable no-console */

import { loadConfig } from '../src/config/index.js';
import { createLLMProvider } from '../src/providers/llm/factory.js';
import { createEmbedder } from '../src/rag/embedder.js';
import { Storage } from '../src/storage/index.js';

import { backfillEmbeddings } from '../src/rag/backfill.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const llm = createLLMProvider(config.llm, config.embeddings);
  const embedder = createEmbedder(llm, config.embeddings);
  if (!embedder.enabled) {
    console.error(
      'Embeddings unavailable: set EMBEDDINGS_ENABLED=true and configure Gemini embeddings via GemRouter /v1/embeddings.',
    );
    process.exitCode = 1;
    return;
  }

  const storage = await Storage.connect(config.env);
  try {
    await storage.ensureIndexes();
    const { memoryTotal, knowledgeTotal } = await backfillEmbeddings(
      storage,
      embedder,
      config.embeddings.dim,
    );
    console.log(`backfill complete: memory=${memoryTotal} knowledge=${knowledgeTotal}`);
  } finally {
    await storage.close();
  }
}

main().catch(() => {
  console.error('Embedding backfill interrupted. Check provider and database, then resume.');
  process.exit(1);
});
