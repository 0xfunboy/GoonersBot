import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { LLMProvider } from '../../providers/llm/types.js';
import type { ParoliereGameWord, ParoliereIntent, ParoliereCommentaryContext } from './types.js';
import { getRandomCuratedWord } from './words.js';
import { childLogger } from '../../utils/logger.js';

const log = childLogger('paroliere-cortex');

export const cortexWordSchema = z.object({
  word: z.string().min(4).max(18),
  category: z.string().min(3).max(70),
  difficulty: z.enum(['facile', 'media', 'difficile', 'leggendaria']).default('media'),
  clues: z.array(z.string().min(5)).min(2).max(4),
  funFact: z.string().optional(),
});

export function normalizeCandidateWord(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Z]/g, '');
}

/**
 * Conversational stopwords and discourse markers that should never be intercepted
 * as Paroliere moves, even if sent in reply to the bot or addressed to the bot.
 */
export const CONVERSATIONAL_STOPWORDS = new Set([
  'ciao',
  'salve',
  'buongiorno',
  'buonasera',
  'buonanotte',
  'notte',
  'hey',
  'ehi',
  'we',
  'ue',
  'uè',
  'hola',
  'grazie',
  'prego',
  'scusa',
  'scusami',
  'perdonami',
  'favore',
  'grazie mille',
  'si',
  'sì',
  'no',
  'non',
  'ok',
  'okay',
  'va bene',
  'vabbeh',
  'boh',
  'mah',
  'chissà',
  'perché',
  'perche',
  'come',
  'cosa',
  'chi',
  'quando',
  'dove',
  'quanto',
  'quanti',
  'quale',
  'quali',
  'esatto',
  'perfetto',
  'ottimo',
  'bene',
  'male',
  'giusto',
  'sbagliato',
  'vero',
  'falso',
  'sicuro',
  'bot',
  'goonerbot',
  'assistente',
  'admin',
  'aiuto',
  'canale',
  'gruppo',
  'moderatore',
  'link',
  'foto',
  'video',
  'musica',
  'audio',
  'file',
  'immagine',
  'immagini',
  'pdf',
  'documento',
  'lol',
  'lmao',
  'rofl',
  'hahaha',
  'ahahah',
  'ahah',
  'haha',
  'xd',
  'top',
  'rip',
  'gg',
  'bello',
  'brutto',
  'bravo',
  'grande',
  'mitico',
  'capito',
  'capisco',
  'ascolta',
  'dimmi',
  'guarda',
  'anche',
  'pure',
  'forse',
  'magari',
  'quasi',
  'ancora',
  'mai',
  'sempre',
  'subito',
]);

export interface ClassifyIntentOptions {
  isReplyToBot?: boolean;
  addressed?: boolean;
  botUsername?: string;
}

/**
 * Disambiguates whether a user message in an active Paroliere channel is:
 * - A single letter guess ("L", "prova la R", "dico la S")
 * - A word guess ("secondo me è TAVERNELLO", "la parola è PIADINA", or a single word replying to the board)
 * - An in-game control command ("indizio", "classifica", "mi arrendo")
 * - Or a natural message intended for the conversational assistant / LLM Cortex.
 */
export function classifyParoliereIntent(
  rawText: string,
  options: ClassifyIntentOptions = {},
): ParoliereIntent {
  if (!rawText) return { type: 'assistant_message' };

  let clean = rawText.trim();
  if (options.botUsername) {
    const mentionRegex = new RegExp(`^@?${options.botUsername}\\b[:\\s]*`, 'i');
    clean = clean.replace(mentionRegex, '').trim();
  }

  if (!clean) return { type: 'assistant_message' };

  // 1. In-game actions / controls (with or without question mark)
  if (
    /^(?:(?:\/p|\/paroliere)\s+)?(?:indizio|un\s+indizio|dammi\s+un\s+indizio|ci\s+dai\s+un\s+indizio|voglio\s+un\s+indizio|aiutino|suggerimento|hint)\s*\??$/i.test(
      clean,
    )
  ) {
    return { type: 'request_hint' };
  }

  if (
    /^(?:(?:\/p|\/paroliere)\s+)?(?:classifica|punti|top|top\s+paroliere|classifica\s+paroliere|punteggio|chi\s+vince|chi\s+sta\s+vincendo)\s*\??$/i.test(
      clean,
    )
  ) {
    return { type: 'request_leaderboard' };
  }

  if (
    /^(?:(?:\/p|\/paroliere)\s+)?(?:resa|mi\s+arrendo|arrendo|stop\s+paroliere|basta\s+paroliere|chiudi\s+paroliere|annulla\s+paroliere)\s*!*$/i.test(
      clean,
    )
  ) {
    return { type: 'request_stop' };
  }

  // 2. If it contains a question mark '?' and didn't match the in-game questions above,
  // it is unequivocally an inquiry to the conversational assistant!
  if (/[?¿]/.test(clean)) {
    return { type: 'assistant_message' };
  }

  // 3. Conversational stop words (greetings, confirmations, casual remarks)
  const lower = clean.toLowerCase();
  if (CONVERSATIONAL_STOPWORDS.has(lower)) {
    return { type: 'assistant_message' };
  }

  // 4. Slash command shortcut without prefix dispatch (/p <arg> or /paroliere <arg>)
  const slashMatch = clean.match(/^(?:\/p|\/paroliere)\s+([a-zA-ZàèéìòùÀÈÉÌÒÙ]{1,25})$/i);
  if (slashMatch) {
    const candidate = normalizeCandidateWord(slashMatch[1]!);
    if (candidate.length === 1) {
      return { type: 'letter_guess', letter: candidate };
    }
    if (candidate.length >= 3) {
      return { type: 'word_guess', word: candidate };
    }
  }

  // 5. Single letter guess (e.g. "R", "a", "Z")
  if (/^[a-zA-ZàèéìòùÀÈÉÌÒÙ]$/i.test(clean)) {
    return { type: 'letter_guess', letter: normalizeCandidateWord(clean) };
  }

  // 6. Natural letter guess phrases (e.g. "prova la R", "dico S", "lettera B")
  const naturalLetterMatch = clean.match(
    /^(?:lettera|la|dico|prova|provo|scelgo|metto|voto)\s+(?:la\s+)?([a-zA-ZàèéìòùÀÈÉÌÒÙ])$/i,
  );
  if (naturalLetterMatch) {
    return { type: 'letter_guess', letter: normalizeCandidateWord(naturalLetterMatch[1]!) };
  }

  // 7. Natural word guess phrases (e.g. "secondo me è TAVERNELLO", "la parola è PIADINA", "dico CARBONARA")
  const naturalWordMatch = clean.match(
    /^(?:è|e'|secondo me è|secondo me e'|secondo me|la parola è|la parola e'|la parola|dico|provo|tentativo|sarà|sara|forse è|forse e'|provo con|punto su)\s+([a-zA-ZàèéìòùÀÈÉÌÒÙ]{3,25})$/i,
  );
  if (naturalWordMatch) {
    const candidate = normalizeCandidateWord(naturalWordMatch[1]!);
    if (
      candidate.length >= 3 &&
      !CONVERSATIONAL_STOPWORDS.has(naturalWordMatch[1]!.toLowerCase())
    ) {
      return { type: 'word_guess', word: candidate };
    }
  }

  // 8. Standalone word (3-25 chars) strictly when replying directly to the bot or addressed to the bot
  if (options.isReplyToBot || options.addressed) {
    if (/^[a-zA-ZàèéìòùÀÈÉÌÒÙ]{3,25}$/i.test(clean)) {
      if (!CONVERSATIONAL_STOPWORDS.has(lower)) {
        return { type: 'word_guess', word: normalizeCandidateWord(clean) };
      }
    }
  }

  // Default: pass through to the assistant / general conversation
  return { type: 'assistant_message' };
}

const RANDOM_PAROLIERE_DOMAINS: readonly string[] = [
  'cucina regionale italiana e ingredienti',
  'scienza, fisica e scoperte moderne',
  'cinema cult, registi e generi',
  'musica, strumenti e concerti',
  'sport, atletica e stadi',
  'animali rari e biodiversità',
  'oggetti della casa e vita quotidiana',
  'storia antica, imperi e invenzioni',
  'informatica, hardware e videogioco',
  'geografia, isole, montagne e metropoli',
  'mestieri artigiani e professioni',
  'mitologia greca, romana e norrena',
  'natura, fenomeni meteo e botanica',
  'trasporti, aviazione e navigazione',
  'astronomia, pianeti e missioni spaziali',
  'architettura, monumenti e design',
  'medicina, corpo umano e psicologia',
  'economia, finanza e commercio',
  'teatro, fumetti e letteratura',
  'moda, tessuti e accessori',
  'enologia, caffè, cocktail e bevande',
  'montagna, campeggio ed escursionismo',
  'mare, pesca e creature abissali',
  'giochi da tavolo, carte e rompicapi',
  'fotografia, ottica e stampa',
  'giardinaggio, alberi e spezie',
  'burocrazia, tribunali e politica',
  'viaggi in treno, alberghi e valigie',
  'folklore italiano, sagre e feste popolari',
  'edilizia, attrezzi e fai da te',
  'chimica, minerali e metalli',
  'scuola, università ed esami',
  'animali domestici e veterinaria',
  'palestra, fitness e nutrizione',
  'spazio digitale, social media e meme',
  'orologeria, meccanica e motori',
  'pasticceria, gelateria e colazioni',
  'archeologia, fossili e dinosauri',
  'linguistica, dialetti e modi di dire',
  'sicurezza, serrature e investigazione',
  'agricoltura, vendemmia e trattori',
  'energia, elettricità e ambiente',
];

const INITIAL_LETTER_POOL = 'AAACCCBBBDDDEEEFFFGGGIILLLMMMNNNOOOPPPQRSSSTTTUVZ';

/**
 * Generates an indeterminate, creative Italian word + funny category + 3 progressive clues
 * using Cortex LLM, strictly avoiding previously played words. Falls back to the expanded
 * non-repeating curated bank if LLM is unavailable or times out.
 */
export async function generateCortexWord(
  llm?: LLMProvider,
  themeHint?: string,
  excludeWords: readonly string[] = [],
): Promise<ParoliereGameWord> {
  const normalizedExcludes = [
    ...new Set(excludeWords.map((w) => normalizeCandidateWord(w)).filter(Boolean)),
  ];
  const usedSet = new Set(normalizedExcludes);

  if (!llm || !llm.capabilities.chat) {
    return getRandomCuratedWord(usedSet);
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    const domain =
      themeHint?.trim() || RANDOM_PAROLIERE_DOMAINS[randomInt(RANDOM_PAROLIERE_DOMAINS.length)]!;
    const startLetter = INITIAL_LETTER_POOL[randomInt(INITIAL_LETTER_POOL.length)]!;
    const targetLen = 5 + randomInt(9); // 5..13
    const recentBanned = [...usedSet].slice(0, 120);

    const promptLines = [
      themeHint
        ? `Inventa una parola italiana originale e non banale per il gioco "Il Paroliere", ispirata a questo tema: "${domain}".`
        : `Inventa una parola italiana originale dal dominio "${domain}". Preferibilmente inizia con la lettera "${startLetter}" e ha circa ${targetLen} lettere (tra 5 e 14).`,
      'Sii creativo e imprevedibile: evita cliché e parole già viste di recente.',
      ...(recentBanned.length > 0
        ? [`PAROLE VIETATE (GIÀ USATE, NON RIPETERE MAI): ${recentBanned.join(', ')}.`]
        : []),
    ];

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);

      const result = await llm.jsonCompletion({
        system: [
          'Sei il banco del gioco "Il Paroliere" per una community Telegram italiana ironica e brillante.',
          'Regole rigorose per il JSON:',
          '- "word": una singola parola italiana valida e reale (senza spazi, solo lettere A-Z, da 4 a 16 caratteri).',
          '- "category": categoria ironica e descrittiva (es. "Astronomia da bar", "Gastronomia ribelle").',
          '- "difficulty": "facile" | "media" | "difficile" | "leggendaria".',
          '- "clues": esattamente 3 indizi progressivi in italiano, dal più velato al più chiaro.',
          '- "funFact": breve battuta o curiosità finale.',
          '- Non scegliere MAI nessuna parola presente nell’elenco delle parole vietate.',
        ].join('\n'),
        prompt: promptLines.join('\n'),
        schema: cortexWordSchema,
        temperature: 1.0,
        maxTokens: 700,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (result) {
        const cleanWord = normalizeCandidateWord(result.word);
        if (cleanWord.length >= 4 && cleanWord.length <= 18 && !usedSet.has(cleanWord)) {
          return {
            word: cleanWord,
            category: result.category.trim(),
            difficulty: result.difficulty ?? 'media',
            clues: result.clues.map((c) => c.trim()),
            ...(result.funFact ? { funFact: result.funFact.trim() } : {}),
          };
        }
        if (cleanWord) {
          usedSet.add(cleanWord);
          log.debug(
            { duplicateWord: cleanWord, attempt },
            'paroliere LLM returned duplicate word; retrying with expanded exclusion list',
          );
        }
      }
    } catch (err) {
      log.debug({ err, attempt }, 'cortex paroliere word generation failed');
      break;
    }
  }

  return getRandomCuratedWord(usedSet);
}

/**
 * Builds the LLM prompt for live indeterminate game commentary.
 */
function buildCommentaryPrompt(ctx: ParoliereCommentaryContext): string {
  const strikesLeft = Math.max(0, ctx.maxErrors - ctx.strikes);
  switch (ctx.event) {
    case 'letter_hit':
      return `Il giocatore ${ctx.playerHandle} ha indovinato la lettera '${ctx.letterOrWord}' (presente ${ctx.occurrences ?? 1} volte) per la parola a tema "${ctx.category}". Lettere mancanti: ${ctx.remainingLetters ?? 'alcune'}. Fagli un breve complimento sarcastico/ironico.`;
    case 'letter_miss':
      return `Il giocatore ${ctx.playerHandle} ha sbagliato lettera ('${ctx.letterOrWord}') per il tema "${ctx.category}". Errori: ${ctx.strikes}/${ctx.maxErrors} (vite rimaste: ${strikesLeft}). Sfottilo o avvertilo del pericolo in 1 frase breve.`;
    case 'word_miss':
      return `Il giocatore ${ctx.playerHandle} ha sparato a vuoto la parola "${ctx.letterOrWord}" sul tema "${ctx.category}". Non c'entra nulla! Vite rimaste: ${strikesLeft}. Prendilo in giro in 1 frase secca.`;
    case 'already_tried':
      return `Il giocatore ${ctx.playerHandle} ha riprovato la lettera '${ctx.letterOrWord}', che era GIÀ stata chiamata sul tabellone! Sfotti la sua memoria da pesce rosso in 1 frase.`;
    case 'hint_revealed':
      return `I giocatori sono bloccati sul tema "${ctx.category}" e hanno chiesto un aiutino. Fai una battuta sarcastica sulla loro difficoltà prima di dare l'indizio.`;
  }
}

/**
 * Generates dynamic, indeterminate game commentary using Cortex LLM with a tight 1.5s timeout,
 * falling back seamlessly to randomized, punchy Italian templates if LLM is offline or slow.
 */
export async function generateGameCommentary(
  ctx: ParoliereCommentaryContext,
  llm?: LLMProvider,
): Promise<string> {
  if (llm && llm.capabilities.chat) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1_500);

      const prompt = buildCommentaryPrompt(ctx);
      const res = await llm.chatCompletion({
        system: [
          'Sei la voce caustica, ironica, brillante e pungente del gioco "Il Paroliere" per una community Telegram italiana.',
          'Rispondi con UN SOLO commento breve (massimo 1-2 frasi), vivace, sarcastico e divertente.',
          'Non usare saluti, non presentarti, non usare convenevoli né elenchi.',
          'Mantieni il tono goliardico e provocatorio ma simpatico.',
        ].join('\n'),
        messages: [{ role: 'user', content: prompt }],
        temperature: 0.9,
        maxTokens: 80,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = res.text?.trim().replace(/^["']|["']$/g, '');
      if (text && text.length >= 6 && text.length <= 220) {
        return text;
      }
    } catch {
      // Fall through to rich random fallback
    }
  }

  return getRandomFallbackCommentary(ctx);
}

/**
 * Rich, diverse randomized Italian commentary pool used when LLM is unavailable or timed out.
 */
export function getRandomFallbackCommentary(ctx: ParoliereCommentaryContext): string {
  const strikesLeft = Math.max(0, ctx.maxErrors - ctx.strikes);
  const player = ctx.playerHandle ? ctx.playerHandle.replace(/^@/, '') : 'qualcuno';
  const letter = ctx.letterOrWord.toUpperCase();
  const occStr = ctx.occurrences && ctx.occurrences > 1 ? `(${ctx.occurrences} volte)` : '';

  switch (ctx.event) {
    case 'letter_hit': {
      const hitPool = [
        `🎯 Presa! La lettera <b>${letter}</b> compare ${occStr}. @${player} ha ancora qualche neurone lucido!`,
        `🔥 Ottimo colpo! Spunta la <b>${letter}</b> ${occStr}. Si comincia a intravedere la luce!`,
        `✨ Centro! La <b>${letter}</b> è presente ${occStr}. Non montarti la testa, @${player}, la strada è lunga.`,
        `⚡ Boom! La <b>${letter}</b> si incastra perfettamente ${occStr}. Grande intuizione di @${player}.`,
        `👀 C'era davvero la <b>${letter}</b> ${occStr}! @${player} legge le trame segrete del banco.`,
        `🎯 Colpito e affondato sulla <b>${letter}</b> ${occStr}! Punti meritati per @${player}.`,
      ];
      return hitPool[Math.floor(Math.random() * hitPool.length)]!;
    }
    case 'letter_miss': {
      const missPool = [
        `❌ Niente da fare: la <b>${letter}</b> non c'è! Errore per @${player}. (Vite rimaste: <b>${strikesLeft}</b>)`,
        `💨 Buco nell'acqua con la <b>${letter}</b>! @${player}, la fortuna ti ha appena girato le spalle. (Rimasti: <b>${strikesLeft}</b>)`,
        `🙅‍♂️ Nemmeno l'ombra della <b>${letter}</b>! Un passo più vicino al baratro per @${player}. (Rimasti: <b>${strikesLeft}</b>)`,
        `💀 La <b>${letter}</b> è assente ingiustificata. Sangue freddo: restano <b>${strikesLeft}</b> tentativi!`,
        `🚫 Clamoroso palo sulla <b>${letter}</b>! @${player} regala un errore al banco. (Tentativi: <b>${strikesLeft}</b>)`,
        `📉 Lettera <b>${letter}</b> non pervenuta. Concentrati @${player}, le vite stanno finendo! (Rimasti: <b>${strikesLeft}</b>)`,
      ];
      return missPool[Math.floor(Math.random() * missPool.length)]!;
    }
    case 'word_miss': {
      const word = ctx.letterOrWord.toUpperCase();
      const wordMissPool = [
        `❌ <b>${word}</b>?! Ma siete seri? Nemmeno lontanamente! Errore addebitato a @${player}. (Rimasti: <b>${strikesLeft}</b>)`,
        `🤦‍♂️ Spari nel buio totale! <b>${word}</b> non è la parola misteriosa. @${player} brucia un tentativo prezioso!`,
        `🚫 Fantasia al potere ma <b>${word}</b> è sbagliata! @${player} paga dazio: restano <b>${strikesLeft}</b> tentativi!`,
        `📉 Cantonata clamorosa con <b>${word}</b>! @${player}, posa il fiasco e riparti dalle lettere!`,
        `💨 No, <b>${word}</b> è totalmente fuori strada! Un errore sul conto di @${player}.`,
      ];
      return wordMissPool[Math.floor(Math.random() * wordMissPool.length)]!;
    }
    case 'already_tried': {
      const triedPool = [
        `⚠️ Sveglia @${player}! La lettera <b>${letter}</b> è già stata provata!`,
        `🤦‍♂️ Memoria da pesce rosso, @${player}? La <b>${letter}</b> era già sul tabellone!`,
        `⏳ Deja-vu! La lettera <b>${letter}</b> l'avete già giocata pochi minuti fa.`,
        `👀 Apri gli occhi @${player}: la <b>${letter}</b> è già comparsa tra i tentativi!`,
      ];
      return triedPool[Math.floor(Math.random() * triedPool.length)]!;
    }
    case 'hint_revealed': {
      const hintPool = [
        `💡 Visto che brancolate nel buio più totale, ecco un piccolo raggio di luce:`,
        `🧠 Troppa fatica spremersi le meningi? Va bene, ecco l'aiutino del banco:`,
        `🔎 Prima che finiate tutti i tentativi nella disperazione, eccovi una spintarella:`,
        `🎁 Regalo del banco per risollevare le sorti della partita:`,
      ];
      return hintPool[Math.floor(Math.random() * hintPool.length)]!;
    }
  }
}

/**
 * Returns a funny sarcastic comment when a round is won (asynchronous LLM with fallback).
 */
export async function getVictoryCommentAsync(
  winnerHandle: string,
  word: string,
  points: number,
  category: string,
  llm?: LLMProvider,
): Promise<string> {
  if (llm && llm.capabilities.chat) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1_500);

      const res = await llm.chatCompletion({
        system: [
          'Sei il banco sarcastico e goliardico de "Il Paroliere" su Telegram.',
          'Commenta la vittoria del giocatore in 1 o 2 frasi trionfali, spiritose e pungenti.',
          'Niente convenevoli né formule noiose.',
        ].join('\n'),
        messages: [
          {
            role: 'user',
            content: `Il giocatore ${winnerHandle} ha indovinato la parola "${word}" (tema: "${category}") vincendo ${points} punti! Fagli un breve complimento celebrativo e sarcastico.`,
          },
        ],
        temperature: 0.85,
        maxTokens: 90,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = res.text?.trim().replace(/^["']|["']$/g, '');
      if (text && text.length >= 8 && text.length <= 250) {
        return text;
      }
    } catch {
      // Fallback
    }
  }

  return getVictoryComment(winnerHandle, word, points);
}

/**
 * Returns a humorous comment when the players lose all strikes (asynchronous LLM with fallback).
 */
export async function getDefeatCommentAsync(
  word: string,
  category: string,
  llm?: LLMProvider,
): Promise<string> {
  if (llm && llm.capabilities.chat) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1_500);

      const res = await llm.chatCompletion({
        system: [
          'Sei il banco cinico de "Il Paroliere" su Telegram.',
          'I giocatori hanno perso la partita finendo tutti gli strike.',
          'Prendili in giro con 1 o 2 frasi spassose e sfacciate.',
          `Menziona chiaramente che la parola misteriosa era "${word}".`,
        ].join('\n'),
        messages: [
          {
            role: 'user',
            content: `I giocatori hanno esaurito gli errori e perso la partita sul tema "${category}". La parola segreta era "${word}". Sfottili per la sconfitta!`,
          },
        ],
        temperature: 0.85,
        maxTokens: 90,
        signal: controller.signal,
      });
      clearTimeout(timeout);

      const text = res.text?.trim().replace(/^["']|["']$/g, '');
      if (
        text &&
        text.length >= 8 &&
        text.length <= 250 &&
        text.toUpperCase().includes(word.toUpperCase())
      ) {
        return text;
      }
    } catch {
      // Fallback
    }
  }

  return getDefeatComment(word);
}

/**
 * Returns a funny sarcastic comment when a round is won (synchronous fallback).
 */
export function getVictoryComment(winnerHandle: string, word: string, points: number): string {
  const compliments = [
    `🎯 Mente superiore! ${winnerHandle} ha letto nel pensiero del banco: **${word}** (+${points} pt)!`,
    `👑 Chapeau a ${winnerHandle}! Ha beccato la parola **${word}** portandosi a casa ben ${points} punti!`,
    `⚡ Fulmineo! ${winnerHandle} non lascia scampo agli avversari e sbanca con **${word}** (+${points} pt)!`,
    `🍾 Applausi per ${winnerHandle}! Risolve il rebus con **${word}** e incassa ${points} punti sonanti!`,
  ];
  return compliments[Math.floor(Math.random() * compliments.length)]!;
}

/**
 * Returns a humorous comment when the players lose all strikes (synchronous fallback).
 */
export function getDefeatComment(word: string): string {
  const roasts = [
    `💀 Troppi errori! Il banco vince e incassa il piatto. La parola segreta era **${word}**!`,
    `📉 Disastro totale: avete finito i tentativi. La parola misteriosa era **${word}**. Sarà per la prossima!`,
    `🙈 Sipario! Nessuno ha indovinato **${word}**. Dovrò scegliere parole per bambini dell'asilo la prossima volta?`,
  ];
  return roasts[Math.floor(Math.random() * roasts.length)]!;
}
