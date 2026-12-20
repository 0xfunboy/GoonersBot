import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { LLMProvider } from '../../providers/llm/types.js';
import { childLogger } from '../../utils/logger.js';
import { pickFallbackCruciverbaCandidates } from './bank.js';
import { generateCrosswordLayout, normalizeCrosswordWord } from './layout.js';
import type { CruciverbaCandidate, CruciverbaLayout } from './types.js';

const log = childLogger('cruciverba-generator');

const llmCruciverbaSchema = z.object({
  theme: z.string().min(3).max(60),
  entries: z
    .array(
      z.object({
        word: z.string().min(3).max(13),
        clue: z.string().min(6).max(160),
      }),
    )
    .min(8)
    .max(30),
});

const RANDOM_CROSSWORD_THEMES: readonly string[] = [
  'Cucina regionale italiana',
  'Scienza e spazio',
  'Cinema e serie TV',
  'Animali e natura selvaggia',
  'Tecnologia, hardware e internet',
  'Geografia europea e viaggi',
  'Musica, strumenti e concerti',
  'Sport olimpici e calcio',
  'Oggetti della casa e vita quotidiana',
  'Mitologia antica e leggende',
  'Storia romana e medievale',
  'Mestieri artigiani e professioni',
  'Dolci, colazioni e bevande',
  'Mare, navigazione e pesca',
  'Montagna, clima ed escursioni',
  'Arte, pittura e architettura',
  'Fumetti, videogiochi e cultura pop',
  'Orto, spezie e botanica',
];

export interface GeneratedCruciverbaPuzzle {
  theme: string;
  layout: CruciverbaLayout;
  source: 'llm' | 'hybrid' | 'fallback';
}

function dedupeCandidates(
  entries: readonly CruciverbaCandidate[],
  excluded: Set<string>,
): CruciverbaCandidate[] {
  const seen = new Set<string>();
  const out: CruciverbaCandidate[] = [];
  for (const entry of entries) {
    const word = normalizeCrosswordWord(entry.word);
    const clue = entry.clue.trim();
    if (word.length < 3 || word.length > 11 || !clue) continue;
    if (excluded.has(word) || seen.has(word)) continue;
    seen.add(word);
    out.push({ word, clue });
  }
  return out;
}

/**
 * Hybrid open-source-style crossword generator:
 * 1. LLM generates themed Italian word/clue pairs (avoiding previously played words).
 * 2. Deterministic multi-seed layout engine arranges valid, densely connected intersections.
 * 3. Falls back smoothly to curated Italian themes if LLM is slow/unavailable or produces too few overlaps.
 */
export async function generateCruciverbaPuzzle(
  llm?: LLMProvider,
  themeHint?: string,
  excludeWords: readonly string[] = [],
): Promise<GeneratedCruciverbaPuzzle> {
  const excludedSet = new Set(excludeWords.map(normalizeCrosswordWord).filter(Boolean));
  const fallback = pickFallbackCruciverbaCandidates(themeHint, excludedSet);

  let theme = themeHint?.trim() || fallback.theme;
  let llmCandidates: CruciverbaCandidate[] = [];

  if (llm && llm.capabilities.chat) {
    const targetTheme =
      themeHint?.trim() || RANDOM_CROSSWORD_THEMES[randomInt(RANDOM_CROSSWORD_THEMES.length)]!;
    const banned = [...excludedSet].slice(0, 100);

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 18_000);
      const res = await llm.jsonCompletion({
        system: [
          'Sei un autore esperto della Settimana Enigmistica italiana.',
          'Genera definizioni brevi, brillanti e precise per un cruciverba italiano.',
          'Regole rigorose:',
          '- Restituisci 20-24 voci uniche nel campo "entries".',
          '- Ogni "word" deve essere UNA SOLA parola italiana valida (solo lettere A-Z, senza accenti, spazi, apostrofi o trattini), lunga tra 3 e 10 lettere.',
          '- Privilegia parole ricche di vocali comuni (A, E, I, O) e consonanti frequenti (R, S, T, L, N, C, M, P) così si incrociano bene in griglia.',
          '- Ogni "clue" deve essere una definizione enigmistica chiara e concisa (senza mai contenere la risposta o radici troppo ovvie).',
          '- Non ripetere nessuna delle parole vietate.',
        ].join('\n'),
        prompt: [
          `Crea un cruciverba sul tema: "${targetTheme}".`,
          ...(banned.length > 0 ? [`PAROLE VIETATE (già usate): ${banned.join(', ')}.`] : []),
        ].join('\n'),
        schema: llmCruciverbaSchema,
        temperature: 0.9,
        maxTokens: 1_800,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (res) {
        theme = themeHint?.trim() || res.theme.trim() || targetTheme;
        llmCandidates = dedupeCandidates(res.entries, excludedSet);
      }
    } catch (err) {
      log.debug({ err }, 'cruciverba LLM generation failed; using curated fallback');
    }
  }

  let layout: CruciverbaLayout | null = null;
  let source: GeneratedCruciverbaPuzzle['source'] = 'fallback';

  if (llmCandidates.length >= 10) {
    layout = generateCrosswordLayout(llmCandidates, {
      maxRows: 14,
      maxCols: 14,
      maxWords: 11,
      trials: 36,
    });
    if (layout && layout.placed.length >= 6) {
      source = 'llm';
    }
  }

  if (!layout || layout.placed.length < 6) {
    const merged = dedupeCandidates([...llmCandidates, ...fallback.candidates], excludedSet);
    layout = generateCrosswordLayout(merged, {
      maxRows: 14,
      maxCols: 14,
      maxWords: 11,
      trials: 40,
    });
    source = llmCandidates.length > 0 ? 'hybrid' : 'fallback';
  }

  if (!layout || layout.placed.length < 3) {
    // Absolute last-resort guarantee: ignore exclusions and build directly from base pack.
    layout = generateCrosswordLayout(fallback.candidates, {
      maxRows: 15,
      maxCols: 15,
      maxWords: 10,
      trials: 40,
    });
    if (!layout) {
      throw new Error('Impossibile costruire una griglia valida per il cruciverba.');
    }
    source = 'fallback';
  }

  return { theme, layout, source };
}
