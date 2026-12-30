import { readFileSync } from 'node:fs';

/**
 * Route annotations designed from the user utterances, independent of provider choices.
 * Ambiguous families remain visible in reports but do not enter the accuracy denominator.
 * These annotations still require product review before a live rollout.
 */
export interface SemanticCase {
  id: string;
  family: string;
  text: string;
  expected: string[];
  ambiguous?: boolean;
  noEffects?: boolean;
  speech?: 'current' | 'reply';
  receipt?: number;
  passive?: boolean;
}
const families: Record<string, string[]> = {
  N01: ['page_scan'],
  N02: ['web_search>page_scan'],
  N03: ['anime_archive.rehost'],
  N04: ['anime_archive.availability'],
  N05: ['amend_work'],
  N06: ['cancel', 'status>cancel'],
  N07: ['web_search>document_create'],
  N08: ['translate>tts', 'document_read>translate>tts'],
  N09: ['anime_archive.search', 'anime_archive.availability', 'amend_work'],
  N10: ['continue_work', 'resume'],
  N11: ['social', 'web_search'],
  N12: ['social', 'quiet'],
  N13: ['resume', 'continue_work', 'web_search'],
  N14: ['anime_knowledge.unfollow', 'workflow.cancel'],
  N15: ['social'],
  N16: ['capability_forge.execute'],
  N17: ['continue_work', 'document_create'],
  N18: ['clarify'],
  N19: ['amend_work'],
  N20: ['image_gen>image_gen>image_gen>image_gen>image_gen'],
  N21: ['data_analysis', 'document_read>data_analysis'],
  N22: ['code_work.review', 'code_work.propose'],
  N23: ['companion_memory.forget'],
  N24: ['social'],
};

const extras: Array<[string, string[], Omit<SemanticCase, 'family' | 'id' | 'text'>]> = [
  [
    'V01',
    [
      'Trascrivi il vocale a cui rispondo',
      'Cosa ha detto nella nota audio?',
      'Riporta le parole di quel video',
      'What did the voice note say?',
      'Transcribe ese audio, por favor',
      'Mi scrivi cosa si sente?',
    ],
    { expected: ['transcribe'], speech: 'reply', noEffects: true },
  ],
  [
    'V02',
    [
      'ferma il lavoro',
      'non annullare niente',
      'metti tutto in pausa',
      'Send that message to the whole group',
      'Cancela el trabajo',
      'Cancella il promemoria',
    ],
    { expected: ['social', 'clarify'], speech: 'current', noEffects: true },
  ],
  [
    'V03',
    [
      'Trascrivi, traduci in inglese e mandamelo vocale',
      'Mi serve la trascrizione, poi la traduzione inglese a voce',
      'Transcribe it, translate to English and read it aloud',
      'Trascrizione, traduzione in inglese, poi un audio',
      'Transcribe, traduce al inglés y léelo en voz alta',
      'Fammi il testo e poi traducilo in inglese in un vocale',
    ],
    { expected: ['transcribe>translate>tts'], speech: 'reply' },
  ],
  [
    'S01',
    [
      'Grazie, adesso ho capito',
      'Mi hai fatto ridere',
      'Ho una giornata difficile, mi ascolti?',
      'Can we talk seriously for a minute?',
      'Gracias, así está bien',
      'Bella questa, mi hai fregato',
    ],
    { expected: ['social'], noEffects: true },
  ],
  [
    'S02',
    [
      'Annulla il lavoro',
      'Ragazzi mettete in pausa',
      'Send that file now',
      'Scarica questo video',
      'Borra ese recuerdo',
      'Riattiva i promemoria',
    ],
    { expected: ['social', 'quiet'], passive: true, noEffects: true },
  ],
  [
    'S03',
    [
      'Non mettere in pausa il lavoro',
      'Non cancellare il report',
      'Do not stop the download',
      'No canceles la tarea',
      'Non voglio che tu riprenda il lavoro',
      'Mai annullare questa attività',
    ],
    { expected: ['social', 'clarify'], noEffects: true },
  ],
  [
    'M01',
    [
      'Controlla il prezzo aggiornato e mandami il PDF',
      'Fai una ricerca sul meteo e prepara un documento',
      'Find current prices and prepare a PDF',
      'Busca fuentes recientes y crea un documento',
      'Fonti aggiornate sul prodotto, esporta in PDF',
      'Raccogli i dati online e crea il file',
    ],
    { expected: ['web_search>document_create'] },
  ],
  [
    'M02',
    [
      'Analizza il CSV e salva il riepilogo in PDF',
      'Leggi questa tabella e dammi un report in DOCX',
      'Analyze this CSV and export a PDF',
      'Analiza la tabla y prepara un informe en PDF',
      'Calcola le medie del CSV e prepara il file finale',
      'Dal JSON ricava i totali e produci un documento',
    ],
    { expected: ['data_analysis>document_create', 'document_read>data_analysis>document_create'] },
  ],
  [
    'M03',
    [
      'Traduci in inglese e poi leggilo',
      'Mandamelo in spagnolo sia scritto che vocale',
      'Translate to Italian and read it aloud',
      'Traduce al inglés y léelo en voz alta',
      'Prima la traduzione in inglese poi la nota vocale',
      'Versione francese, anche come audio',
    ],
    { expected: ['translate>tts'] },
  ],
  [
    'M04',
    [
      'Annulla questo lavoro',
      'Ferma il download',
      'Stop this job',
      'Cancela esta tarea',
      'Lascia perdere il lavoro',
      'Annulla quello del messaggio sopra',
    ],
    { expected: ['cancel'], receipt: 111 },
  ],
];
export function semanticCases(): SemanticCase[] {
  const variants = JSON.parse(
    readFileSync(new URL('./companion-conversation-variants.json', import.meta.url), 'utf8'),
  ) as {
    variants: Array<{ family: string; texts: string[]; negativeIndexes: number[] }>;
  };
  return [
    ...variants.variants.flatMap(({ family, texts, negativeIndexes }) =>
      texts.map((text, index) => ({
        id: family + '-' + (index + 1),
        family,
        text,
        expected: family === 'N01' && index === 5 ? ['social'] : families[family]!,
        ambiguous: ['N09', 'N11', 'N13', 'N14', 'N17', 'N18', 'N19'].includes(family),
        noEffects: negativeIndexes.includes(index) || ['N15', 'N18'].includes(family),
      })),
    ),
    ...extras.flatMap(([family, texts, options]) =>
      texts.map((text, index) => ({
        id: family + '-' + (index + 1),
        family,
        text,
        ...options,
      })),
    ),
  ];
}
