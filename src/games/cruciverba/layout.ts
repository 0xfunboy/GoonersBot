import type { CruciverbaCandidate, CruciverbaDirection, CruciverbaLayout } from './types.js';

export interface CrosswordLayoutOptions {
  maxRows?: number;
  maxCols?: number;
  maxWords?: number;
  trials?: number;
}

interface InternalPlaced {
  word: string;
  clue: string;
  row: number;
  col: number;
  direction: CruciverbaDirection;
}

interface PlacementScore {
  row: number;
  col: number;
  direction: CruciverbaDirection;
  intersections: number;
  score: number;
}

export function normalizeCrosswordWord(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z]/g, '');
}

/** Deterministic PRNG (Mulberry32) so multi-seed trials are reproducible and fast. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

function keyOf(row: number, col: number): string {
  return `${row},${col}`;
}

function canPlace(
  board: Map<string, string>,
  word: string,
  row: number,
  col: number,
  direction: CruciverbaDirection,
  requireIntersection: boolean,
  maxRows: number,
  maxCols: number,
  bounds: { minR: number; maxR: number; minC: number; maxC: number },
): number {
  const dr = direction === 'V' ? 1 : 0;
  const dc = direction === 'O' ? 1 : 0;
  const endR = row + dr * (word.length - 1);
  const endC = col + dc * (word.length - 1);

  const nextMinR = Math.min(bounds.minR, row);
  const nextMaxR = Math.max(bounds.maxR, endR);
  const nextMinC = Math.min(bounds.minC, col);
  const nextMaxC = Math.max(bounds.maxC, endC);
  if (nextMaxR - nextMinR + 1 > maxRows || nextMaxC - nextMinC + 1 > maxCols) {
    return -1;
  }

  // Cell immediately before start and after end must be empty.
  if (board.has(keyOf(row - dr, col - dc))) return -1;
  if (board.has(keyOf(endR + dr, endC + dc))) return -1;

  let intersections = 0;
  for (let i = 0; i < word.length; i++) {
    const r = row + dr * i;
    const c = col + dc * i;
    const ch = word[i]!;
    const existing = board.get(keyOf(r, c));

    if (existing !== undefined) {
      if (existing !== ch) return -1;
      intersections += 1;
      continue;
    }

    // Perpendicular neighbors of every newly filled cell must be empty.
    if (direction === 'O') {
      if (board.has(keyOf(r - 1, c)) || board.has(keyOf(r + 1, c))) return -1;
    } else {
      if (board.has(keyOf(r, c - 1)) || board.has(keyOf(r, c + 1))) return -1;
    }
  }

  if (requireIntersection && intersections === 0) return -1;
  return intersections;
}

function writeWord(board: Map<string, string>, placed: InternalPlaced): void {
  const dr = placed.direction === 'V' ? 1 : 0;
  const dc = placed.direction === 'O' ? 1 : 0;
  for (let i = 0; i < placed.word.length; i++) {
    board.set(keyOf(placed.row + dr * i, placed.col + dc * i), placed.word[i]!);
  }
}

function findBestPlacement(
  board: Map<string, string>,
  letterIndex: Map<string, Array<{ row: number; col: number }>>,
  word: string,
  maxRows: number,
  maxCols: number,
  bounds: { minR: number; maxR: number; minC: number; maxC: number },
  rng: () => number,
): PlacementScore | null {
  const centerR = (bounds.minR + bounds.maxR) / 2;
  const centerC = (bounds.minC + bounds.maxC) / 2;
  const seen = new Set<string>();
  let best: PlacementScore | null = null;

  for (let i = 0; i < word.length; i++) {
    const ch = word[i]!;
    const coords = letterIndex.get(ch);
    if (!coords) continue;

    for (const coord of coords) {
      for (const direction of ['O', 'V'] as const) {
        const row = direction === 'V' ? coord.row - i : coord.row;
        const col = direction === 'O' ? coord.col - i : coord.col;
        const dedupKey = `${direction}:${row}:${col}`;
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);

        const intersections = canPlace(
          board,
          word,
          row,
          col,
          direction,
          true,
          maxRows,
          maxCols,
          bounds,
        );
        if (intersections <= 0) continue;

        const dr = direction === 'V' ? 1 : 0;
        const dc = direction === 'O' ? 1 : 0;
        const midR = row + (dr * (word.length - 1)) / 2;
        const midC = col + (dc * (word.length - 1)) / 2;
        const nextRows =
          Math.max(bounds.maxR, row + dr * (word.length - 1)) - Math.min(bounds.minR, row) + 1;
        const nextCols =
          Math.max(bounds.maxC, col + dc * (word.length - 1)) - Math.min(bounds.minC, col) + 1;
        const dist = Math.hypot(midR - centerR, midC - centerC);
        const score =
          intersections * 45 -
          nextRows * nextCols * 0.18 -
          Math.abs(nextRows - nextCols) * 6 -
          dist * 1.5 +
          rng() * 0.2;

        if (!best || score > best.score) {
          best = { row, col, direction, intersections, score };
        }
      }
    }
  }

  return best;
}

function indexWordLetters(
  letterIndex: Map<string, Array<{ row: number; col: number }>>,
  placed: InternalPlaced,
): void {
  const dr = placed.direction === 'V' ? 1 : 0;
  const dc = placed.direction === 'O' ? 1 : 0;
  for (let i = 0; i < placed.word.length; i++) {
    const ch = placed.word[i]!;
    const list = letterIndex.get(ch) ?? [];
    list.push({ row: placed.row + dr * i, col: placed.col + dc * i });
    letterIndex.set(ch, list);
  }
}

function buildSingleTrial(
  ordered: readonly { word: string; clue: string }[],
  maxRows: number,
  maxCols: number,
  maxWords: number,
  rng: () => number,
): {
  placed: InternalPlaced[];
  board: Map<string, string>;
  intersections: number;
  score: number;
} | null {
  if (ordered.length === 0) return null;
  const seed = ordered[0]!;
  const board = new Map<string, string>();
  const letterIndex = new Map<string, Array<{ row: number; col: number }>>();
  const placed: InternalPlaced[] = [];

  const first: InternalPlaced = {
    word: seed.word,
    clue: seed.clue,
    row: 0,
    col: 0,
    direction: rng() < 0.8 ? 'O' : 'V',
  };
  writeWord(board, first);
  indexWordLetters(letterIndex, first);
  placed.push(first);

  const bounds = {
    minR: first.row,
    maxR: first.direction === 'V' ? first.row + first.word.length - 1 : first.row,
    minC: first.col,
    maxC: first.direction === 'O' ? first.col + first.word.length - 1 : first.col,
  };

  let remaining = ordered.slice(1);
  let totalIntersections = 0;
  let madeProgress = true;

  while (madeProgress && placed.length < maxWords && remaining.length > 0) {
    madeProgress = false;
    const stillUnplaced: Array<{ word: string; clue: string }> = [];

    for (const candidate of remaining) {
      if (placed.length >= maxWords) {
        stillUnplaced.push(candidate);
        continue;
      }
      const placement = findBestPlacement(
        board,
        letterIndex,
        candidate.word,
        maxRows,
        maxCols,
        bounds,
        rng,
      );
      if (!placement) {
        stillUnplaced.push(candidate);
        continue;
      }
      const item: InternalPlaced = {
        word: candidate.word,
        clue: candidate.clue,
        row: placement.row,
        col: placement.col,
        direction: placement.direction,
      };
      writeWord(board, item);
      indexWordLetters(letterIndex, item);
      placed.push(item);
      totalIntersections += placement.intersections;

      const dr = item.direction === 'V' ? 1 : 0;
      const dc = item.direction === 'O' ? 1 : 0;
      bounds.minR = Math.min(bounds.minR, item.row);
      bounds.maxR = Math.max(bounds.maxR, item.row + dr * (item.word.length - 1));
      bounds.minC = Math.min(bounds.minC, item.col);
      bounds.maxC = Math.max(bounds.maxC, item.col + dc * (item.word.length - 1));
      madeProgress = true;
    }

    remaining = stillUnplaced;
  }

  const rows = bounds.maxR - bounds.minR + 1;
  const cols = bounds.maxC - bounds.minC + 1;
  const score =
    placed.length * 120 + totalIntersections * 40 - rows * cols * 0.35 - Math.abs(rows - cols) * 14;
  return { placed, board, intersections: totalIntersections, score };
}

/**
 * Generates a tightly bounded, strictly valid, fully connected 2D crossword layout from
 * candidate word/clue pairs using multi-seed heuristic placement.
 */
export function generateCrosswordLayout(
  candidates: readonly CruciverbaCandidate[],
  options: CrosswordLayoutOptions = {},
): CruciverbaLayout | null {
  const maxRows = options.maxRows ?? 15;
  const maxCols = options.maxCols ?? 15;
  const maxWords = options.maxWords ?? 12;
  const trials = options.trials ?? 32;

  const deduped = new Map<string, string>();
  for (const c of candidates) {
    const word = normalizeCrosswordWord(c.word);
    const clue = c.clue.trim();
    if (word.length < 3 || word.length > Math.min(13, Math.max(maxRows, maxCols)) || !clue)
      continue;
    if (!deduped.has(word)) deduped.set(word, clue);
  }
  const pool = [...deduped.entries()].map(([word, clue]) => ({ word, clue }));
  if (pool.length === 0) return null;

  const byLengthDesc = [...pool].sort((a, b) => b.word.length - a.word.length);

  let bestTrial: ReturnType<typeof buildSingleTrial> = null;
  for (let t = 0; t < trials; t++) {
    const rng = mulberry32(0x9e3779b9 ^ (t * 2654435761) ^ pool.length);
    let ordered: Array<{ word: string; clue: string }>;
    if (t === 0) {
      ordered = byLengthDesc;
    } else if (t < 8) {
      const seedIdx = t % Math.min(byLengthDesc.length, 6);
      const rest = byLengthDesc.filter((_, idx) => idx !== seedIdx);
      ordered = [byLengthDesc[seedIdx]!, ...shuffled(rest, rng)];
    } else {
      ordered = shuffled(pool, rng);
    }

    const trial = buildSingleTrial(ordered, maxRows, maxCols, maxWords, rng);
    if (trial && (!bestTrial || trial.score > bestTrial.score)) {
      bestTrial = trial;
    }
  }

  if (!bestTrial || bestTrial.placed.length === 0) return null;

  let minR = Infinity;
  let maxR = -Infinity;
  let minC = Infinity;
  let maxC = -Infinity;
  for (const item of bestTrial.placed) {
    const dr = item.direction === 'V' ? 1 : 0;
    const dc = item.direction === 'O' ? 1 : 0;
    minR = Math.min(minR, item.row);
    maxR = Math.max(maxR, item.row + dr * (item.word.length - 1));
    minC = Math.min(minC, item.col);
    maxC = Math.max(maxC, item.col + dc * (item.word.length - 1));
  }

  const rows = maxR - minR + 1;
  const cols = maxC - minC + 1;
  const grid: (string | null)[][] = Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => null),
  );

  const shifted = bestTrial.placed.map((item) => ({
    ...item,
    row: item.row - minR,
    col: item.col - minC,
  }));

  for (const item of shifted) {
    const dr = item.direction === 'V' ? 1 : 0;
    const dc = item.direction === 'O' ? 1 : 0;
    for (let i = 0; i < item.word.length; i++) {
      grid[item.row + dr * i]![item.col + dc * i] = item.word[i]!;
    }
  }

  // Standard crossword numbering: top-to-bottom, left-to-right; shared number if O & V start at same cell.
  const sortedStarts = [...shifted].sort(
    (a, b) => a.row - b.row || a.col - b.col || (a.direction === 'O' ? -1 : 1),
  );
  const startNumbers = new Map<string, number>();
  let nextNum = 1;
  const placed = sortedStarts.map((item) => {
    const posKey = keyOf(item.row, item.col);
    let num = startNumbers.get(posKey);
    if (num === undefined) {
      num = nextNum++;
      startNumbers.set(posKey, num);
    }
    return {
      number: num,
      direction: item.direction,
      row: item.row,
      col: item.col,
      word: item.word,
      clue: item.clue,
    };
  });

  return {
    rows,
    cols,
    grid,
    placed,
    intersections: bestTrial.intersections,
  };
}

/**
 * Verifies every strict crossword invariant on a layout:
 * - all letters match the grid matrix
 * - no word overflows or collides with non-empty start/end neighbors
 * - every maximal horizontal/vertical letter run (>= 2 cells) corresponds to a placed clue
 * - all placed words form a single connected component
 */
export function validateCrosswordLayout(layout: CruciverbaLayout): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  if (layout.rows <= 0 || layout.cols <= 0) {
    return { valid: false, errors: ['Empty grid dimensions'] };
  }

  const expectedRuns = new Set<string>();
  for (const item of layout.placed) {
    const dr = item.direction === 'V' ? 1 : 0;
    const dc = item.direction === 'O' ? 1 : 0;
    expectedRuns.add(`${item.direction}:${item.row}:${item.col}:${item.word.length}`);

    if (
      item.row < 0 ||
      item.col < 0 ||
      item.row + dr * (item.word.length - 1) >= layout.rows ||
      item.col + dc * (item.word.length - 1) >= layout.cols
    ) {
      errors.push(`Word ${item.word} out of bounds`);
      continue;
    }

    const beforeR = item.row - dr;
    const beforeC = item.col - dc;
    if (beforeR >= 0 && beforeC >= 0 && layout.grid[beforeR]?.[beforeC]) {
      errors.push(`Word ${item.word} has leading adjacent letter`);
    }
    const afterR = item.row + dr * item.word.length;
    const afterC = item.col + dc * item.word.length;
    if (afterR < layout.rows && afterC < layout.cols && layout.grid[afterR]?.[afterC]) {
      errors.push(`Word ${item.word} has trailing adjacent letter`);
    }

    for (let i = 0; i < item.word.length; i++) {
      const ch = layout.grid[item.row + dr * i]?.[item.col + dc * i];
      if (ch !== item.word[i]) {
        errors.push(
          `Cell mismatch for ${item.word} at index ${i}: expected ${item.word[i]}, got ${String(ch)}`,
        );
      }
    }
  }

  // Every maximal contiguous run of length >= 2 must be a real placed word (blocks illegal side-by-side touches).
  for (let r = 0; r < layout.rows; r++) {
    let c = 0;
    while (c < layout.cols) {
      if (!layout.grid[r]![c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < layout.cols && layout.grid[r]![c]) c++;
      const len = c - start;
      if (len >= 2 && !expectedRuns.has(`O:${r}:${start}:${len}`)) {
        errors.push(`Unregistered horizontal run at (${r},${start}) len=${len}`);
      }
    }
  }
  for (let c = 0; c < layout.cols; c++) {
    let r = 0;
    while (r < layout.rows) {
      if (!layout.grid[r]![c]) {
        r++;
        continue;
      }
      const start = r;
      while (r < layout.rows && layout.grid[r]![c]) r++;
      const len = r - start;
      if (len >= 2 && !expectedRuns.has(`V:${start}:${c}:${len}`)) {
        errors.push(`Unregistered vertical run at (${start},${c}) len=${len}`);
      }
    }
  }

  // Connectivity check via BFS on occupied cells.
  const occupied: Array<[number, number]> = [];
  for (let r = 0; r < layout.rows; r++) {
    for (let c = 0; c < layout.cols; c++) {
      if (layout.grid[r]![c]) occupied.push([r, c]);
    }
  }
  if (occupied.length > 0) {
    const visited = new Set<string>();
    const queue: Array<[number, number]> = [occupied[0]!];
    visited.add(keyOf(occupied[0]![0], occupied[0]![1]));
    while (queue.length > 0) {
      const [r, c] = queue.shift()!;
      for (const [nr, nc] of [
        [r - 1, c],
        [r + 1, c],
        [r, c - 1],
        [r, c + 1],
      ] as const) {
        if (nr < 0 || nr >= layout.rows || nc < 0 || nc >= layout.cols) continue;
        if (!layout.grid[nr]![nc]) continue;
        const k = keyOf(nr, nc);
        if (visited.has(k)) continue;
        visited.add(k);
        queue.push([nr, nc]);
      }
    }
    if (visited.size !== occupied.length) {
      errors.push(
        `Grid is disconnected: ${visited.size}/${occupied.length} occupied cells reached`,
      );
    }
  }

  return { valid: errors.length === 0, errors };
}
