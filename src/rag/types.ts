export interface Scored<T> {
  value: T;
  score: number;
  reason: string;
}

export interface SemanticRetriever<T> {
  retrieve(queryText: string, k: number): Promise<Scored<T>[]>;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    normA += av * av;
    normB += bv * bv;
  }
  if (normA === 0 || normB === 0) return 0;
  const score = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(score) ? score : 0;
}

/** One embedding coordinate system. Never infer it from a vector length alone. */
export interface EmbeddingSpace {
  model: string;
  version: string;
  dim: number;
}
export interface EmbeddingBatch {
  space?: EmbeddingSpace;
  vectors: number[][];
}
export function sameEmbeddingSpace(
  a: EmbeddingSpace | undefined,
  b: EmbeddingSpace | undefined,
): boolean {
  return Boolean(
    a?.model &&
    a.version &&
    a.dim > 0 &&
    a.model === b?.model &&
    a.version === b.version &&
    a.dim === b.dim,
  );
}
export function compatibleCosine(
  batch: EmbeddingBatch | undefined,
  doc: { embedding?: number[]; embeddingSpace?: EmbeddingSpace },
  dim: number,
): number | null {
  const query = batch?.vectors[0];
  if (
    !query ||
    !doc.embedding ||
    !sameEmbeddingSpace(batch?.space, doc.embeddingSpace) ||
    query.length !== dim ||
    doc.embedding.length !== dim ||
    batch?.space?.dim !== dim
  )
    return null;
  return cosineSimilarity(query, doc.embedding);
}
