import { randomInt } from 'node:crypto';
import type { CruciverbaCandidate } from './types.js';
import { normalizeCrosswordWord } from './layout.js';

export interface CruciverbaThemePack {
  theme: string;
  entries: readonly CruciverbaCandidate[];
}

export const CURATED_CRUCIVERBA_THEMES: readonly CruciverbaThemePack[] = [
  {
    theme: 'Cucina Italiana',
    entries: [
      { word: 'PASTA', clue: 'Il pilastro della tavola italiana, spesso al dente' },
      { word: 'PIZZA', clue: 'Margherita o Diavola, nasce a Napoli' },
      { word: 'PESTO', clue: 'Salsa ligure verde a base di basilico e pinoli' },
      { word: 'OLIO', clue: 'Extravergine d’oliva, l’oro liquido mediterraneo' },
      { word: 'AGLIO', clue: 'Insaporisce il soffritto e scaccia i vampiri' },
      { word: 'BASILICO', clue: 'Erba aromatica regina del sugo al pomodoro' },
      { word: 'RICOTTA', clue: 'Latticino soffice usato nel ripieno dei cannoli' },
      { word: 'LASAGNA', clue: 'Pasta a strati al forno con ragù e besciamella' },
      { word: 'RISOTTO', clue: 'Riso mantecato col brodo, celebre alla milanese' },
      { word: 'CANNOLO', clue: 'Cialda croccante siciliana piena di crema dolce' },
      { word: 'FOCACCIA', clue: 'Pane basso ligure con olio e sale grosso' },
      { word: 'TIRAMISU', clue: 'Dolce al cucchiaio con savoiardi, caffè e mascarpone' },
      { word: 'CAFFE', clue: 'Espresso bollente al bancone del bar' },
      { word: 'TORTA', clue: 'Dolce rotondo da compleanno con le candeline' },
      { word: 'SALAME', clue: 'Insaccato stagionato tagliato a fette' },
      { word: 'FORMAGGIO', clue: 'Deriva dal latte, ottimo grattugiato o a tocchetti' },
      { word: 'FARINA', clue: 'Polvere bianca per fare pane e dolci' },
      { word: 'PEPE', clue: 'Spezia nera che si macina spesso sulla carbonara' },
      { word: 'LIMONE', clue: 'Agrume giallo dal succo aspro' },
      { word: 'MELA', clue: 'Il frutto che toglie il medico di torno' },
    ],
  },
  {
    theme: 'Scienza e Spazio',
    entries: [
      { word: 'ATOMO', clue: 'Unità fondamentale della materia chimica' },
      { word: 'STELLA', clue: 'Astro che brilla di luce propria come il Sole' },
      { word: 'LUNA', clue: 'L’unico satellite naturale della Terra' },
      { word: 'MARTE', clue: 'Il pianeta rosso, meta dei rover NASA' },
      { word: 'ORBITA', clue: 'Traiettoria curva di un pianeta attorno al Sole' },
      { word: 'COMETA', clue: 'Corpo ghiacciato con la coda luminosa' },
      { word: 'PIANETA', clue: 'Corpo celeste che ruota attorno a una stella' },
      { word: 'LASER', clue: 'Fascio di luce coerente e concentrato' },
      { word: 'GALASSIA', clue: 'Immenso sistema di stelle come la Via Lattea' },
      { word: 'RAZZO', clue: 'Veicolo propulso per i lanci spaziali' },
      { word: 'ACQUA', clue: 'Molecola H2O indispensabile alla vita' },
      { word: 'CLIMA', clue: 'Media delle condizioni meteo di una regione' },
      { word: 'FORZA', clue: 'In fisica si misura in newton' },
      { word: 'ENERGIA', clue: 'Capacità di compiere un lavoro fisico' },
      { word: 'TERRA', clue: 'Il terzo pianeta del sistema solare' },
      { word: 'SOLE', clue: 'La stella al centro del nostro sistema' },
      { word: 'NEBBIA', clue: 'Nube bassa che riduce la visibilità' },
      { word: 'ONDA', clue: 'Propagazione di energia nell’acqua o nell’aria' },
      { word: 'MASSA', clue: 'Quantità di materia di un corpo, in kg' },
      { word: 'GAS', clue: 'Stato della materia privo di forma fissa' },
    ],
  },
  {
    theme: 'Cinema e TV',
    entries: [
      { word: 'ATTORE', clue: 'Interpreta un ruolo davanti alla cinepresa' },
      { word: 'REGISTA', clue: 'Grida “Ciak, si gira!” sul set' },
      { word: 'OSCAR', clue: 'La celebre statuetta dorata di Hollywood' },
      { word: 'SCENE', clue: 'Si montano e si tagliano prima dell’uscita in sala' },
      { word: 'TRAMA', clue: 'La storia raccontata in un film o libro' },
      { word: 'SERIE', clue: 'Racconto TV diviso in stagioni ed episodi' },
      { word: 'SALA', clue: 'Il locale con lo schermo gigante e i popcorn' },
      { word: 'DRAMA', clue: 'Genere serio ricco di tensione emotiva' },
      { word: 'CAMERA', clue: 'La macchina che riprende le inquadrature' },
      { word: 'CAST', clue: 'L’insieme degli interpreti di un film' },
      { word: 'COLORE', clue: 'Mancava nei film in bianco e nero' },
      { word: 'TRAILER', clue: 'Breve anteprima promozionale di un film' },
      { word: 'SCRIPT', clue: 'La sceneggiatura letta dagli attori' },
      { word: 'SUONO', clue: 'Dialoghi, effetti e colonna sonora' },
      { word: 'EROE', clue: 'Il protagonista coraggioso dell’avventura' },
      { word: 'MUSICA', clue: 'Morricone ne compose di indimenticabili' },
      { word: 'MODA', clue: 'Cura costumi e stile sul red carpet' },
      { word: 'CINEMA', clue: 'La settima arte nata coi fratelli Lumière' },
      { word: 'DIVA', clue: 'Celebre attrice dal grande carisma' },
      { word: 'SET', clue: 'Il luogo dove si girano le riprese' },
    ],
  },
  {
    theme: 'Natura e Animali',
    entries: [
      { word: 'LEONE', clue: 'Il re felino della savana africana' },
      { word: 'TIGRE', clue: 'Grande felino asiatico dal manto striato' },
      { word: 'AQUILA', clue: 'Rapace maestoso dalla vista acutissima' },
      { word: 'DELFINO', clue: 'Cetaceo intelligente e acrobatico' },
      { word: 'LUPO', clue: 'Canide selvatico che ulula alla luna' },
      { word: 'VOLPE', clue: 'Animale noto per la sua furbizia' },
      { word: 'ORSO', clue: 'Grande mammifero che va in letargo d’inverno' },
      { word: 'CERVO', clue: 'Ungulato dei boschi con palchi ramificati' },
      { word: 'RANA', clue: 'Anfibio verde che gracida nello stagno' },
      { word: 'API', clue: 'Insetti operosi che producono il miele' },
      { word: 'BOSCO', clue: 'Ampia distesa di alberi selvatici' },
      { word: 'FIORE', clue: 'Sboccia in primavera con petali colorati' },
      { word: 'RAME', clue: 'Colore rossastro delle foglie in autunno' },
      { word: 'ALBERO', clue: 'Pianta con tronco, rami e chioma' },
      { word: 'FIUME', clue: 'Corso d’acqua dolce che scorre verso il mare' },
      { word: 'MARE', clue: 'Grande distesa d’acqua salata' },
      { word: 'VENTO', clue: 'Aria in movimento tra alta e bassa pressione' },
      { word: 'NEVE', clue: 'Precipitazione bianca e soffice d’inverno' },
      { word: 'ISOLA', clue: 'Terra completamente circondata dal mare' },
      { word: 'LAGO', clue: 'Specchio d’acqua circondato dalla terraferma' },
    ],
  },
  {
    theme: 'Tecnologia e Web',
    entries: [
      { word: 'CODICE', clue: 'Istruzioni scritte dai programmatori' },
      { word: 'SERVER', clue: 'Computer sempre acceso che ospita servizi' },
      { word: 'RETE', clue: 'Collega insieme milioni di dispositivi' },
      { word: 'MOUSE', clue: 'Il “topo” che muove il puntatore sullo schermo' },
      { word: 'CLOUD', clue: 'Archiviazione dati remota su “nuvola”' },
      { word: 'LINUX', clue: 'Sistema operativo open source col pinguino' },
      { word: 'DATI', clue: 'Informazioni grezze elaborate dal computer' },
      { word: 'CHIP', clue: 'Minuscolo circuito integrato in silicio' },
      { word: 'PIXEL', clue: 'Il puntino minimo che compone un’immagine' },
      { word: 'AUDIO', clue: 'Segnale sonoro di video e chiamate' },
      { word: 'VIDEO', clue: 'Sequenza di fotogrammi in movimento' },
      { word: 'MODEM', clue: 'Dispositivo di casa per la connessione Internet' },
      { word: 'ROBOT', clue: 'Macchina programmabile che esegue compiti' },
      { word: 'TOKEN', clue: 'Piccola unità testuale elaborata dai modelli AI' },
      { word: 'EMAIL', clue: 'Posta elettronica inviata via Internet' },
      { word: 'LINK', clue: 'Collegamento cliccabile tra pagine web' },
      { word: 'APP', clue: 'Applicazione installata sullo smartphone' },
      { word: 'CACHE', clue: 'Memoria veloce per non ripetere calcoli' },
      { word: 'PORTA', clue: 'Numero logico su cui ascolta un servizio TCP' },
      { word: 'BUG', clue: 'Errore inatteso nascosto in un programma' },
    ],
  },
  {
    theme: 'Geografia e Viaggi',
    entries: [
      { word: 'ROMA', clue: 'La Città Eterna, capitale d’Italia' },
      { word: 'MILANO', clue: 'Metropoli lombarda della moda e del Duomo' },
      { word: 'NAPOLI', clue: 'Ai piedi del Vesuvio, culla della pizza' },
      { word: 'VENEZIA', clue: 'La Serenissima costruita sulla laguna' },
      { word: 'TORINO', clue: 'Città della Mole Antonelliana e del gianduiotto' },
      { word: 'PARIGI', clue: 'La Ville Lumière con la Torre Eiffel' },
      { word: 'LONDRA', clue: 'Capitale britannica sul fiume Tamigi' },
      { word: 'TOKYO', clue: 'Immense luci e metropoli capitale del Giappone' },
      { word: 'ALPI', clue: 'La catena montuosa a nord dell’Italia' },
      { word: 'PO', clue: 'Il fiume più lungo d’Italia' },
      { word: 'MAPPA', clue: 'Aiuta a orientarsi prima di partire' },
      { word: 'TRENO', clue: 'Viaggia sui binari tra stazioni' },
      { word: 'AEREO', clue: 'Mezzo veloce che decolla dalla pista' },
      { word: 'NAVE', clue: 'Solca mari e oceani trasportando passeggeri' },
      { word: 'PORTO', clue: 'Approdo riparato per barche e traghetti' },
      { word: 'SABBIA', clue: 'Copre spiagge estive e grandi deserti' },
      { word: 'MONTE', clue: 'Rilievo naturale più alto di una collina' },
      { word: 'NORD', clue: 'Il punto cardinale indicato dalla bussola' },
      { word: 'EST', clue: 'La direzione da cui sorge il sole' },
      { word: 'VISTI', clue: 'Permessi timbrati sul passaporto' },
    ],
  },
  {
    theme: 'Musica e Spettacolo',
    entries: [
      { word: 'PIANO', clue: 'Ha tasti bianchi e neri da suonare a due mani' },
      { word: 'VIOLA', clue: 'Strumento ad arco leggermente più grande del violino' },
      { word: 'ARPA', clue: 'Strumento a corde triangolare dal suono celestiale' },
      { word: 'FLAUTO', clue: 'Strumento a fiato dolce o traverso' },
      { word: 'TROMBA', clue: 'Ottone squillante re delle fanfare e del jazz' },
      { word: 'RITMO', clue: 'Scandisce la cadenza di una canzone' },
      { word: 'NOTA', clue: 'Do, Re, Mi, Fa, Sol, La, Si' },
      { word: 'CORO', clue: 'Gruppo di voci che cantano insieme' },
      { word: 'OPERA', clue: 'Teatro cantato celebre alla Scala' },
      { word: 'ROCK', clue: 'Genere musicale nato con chitarre elettriche' },
      { word: 'JAZZ', clue: 'Genere nato a New Orleans basato sull’improvvisazione' },
      { word: 'PALCO', clue: 'La pedana rialzata dove si esibiscono gli artisti' },
      { word: 'DISCO', clue: 'Un tempo era in vinile nero a 33 giri' },
      { word: 'VOCE', clue: 'Lo strumento naturale del cantante' },
      { word: 'BASSO', clue: 'Strumento a quattro corde che regge il groove' },
      { word: 'CANTO', clue: 'L’arte di produrre melodie con la voce' },
      { word: 'TEMPO', clue: 'Lo misura il metronomo in battiti al minuto' },
      { word: 'SUONO', clue: 'Vibrazione che arriva alle orecchie' },
      { word: 'BAND', clue: 'Gruppo musicale moderno' },
      { word: 'LIVE', clue: 'Concerto suonato dal vivo davanti al pubblico' },
    ],
  },
  {
    theme: 'Vita Quotidiana',
    entries: [
      { word: 'CASA', clue: 'Il posto dove torni la sera e togli le scarpe' },
      { word: 'PORTA', clue: 'Si apre con la chiave quando rientri' },
      { word: 'LETTO', clue: 'Mobile amato soprattutto la mattina presto' },
      { word: 'SEDIA', clue: 'Ha quattro gambe e uno schienale' },
      { word: 'TAZZA', clue: 'Si riempie di tè, latte o caffè a colazione' },
      { word: 'LIBRO', clue: 'Oggetto fatto di pagine da sfogliare' },
      { word: 'PENNA', clue: 'Serve per scrivere appunti su carta' },
      { word: 'SCALA', clue: 'Collega un piano all’altro di un palazzo' },
      { word: 'CARTA', clue: 'Foglio bianco su cui si scrive o stampa' },
      { word: 'ORARIO', clue: 'Indica quando passa il treno o inizia la lezione' },
      { word: 'TASCA', clue: 'Piccolo vano cucito nei pantaloni' },
      { word: 'STRADA', clue: 'Via cittadina asfaltata per auto e pedoni' },
      { word: 'PONTE', clue: 'Permette di attraversare un fiume o una valle' },
      { word: 'TAVOLO', clue: 'Ci si riunisce attorno per cenare' },
      { word: 'VETRO', clue: 'Materiale trasparente delle finestre' },
      { word: 'LUCE', clue: 'Si accende con l’interruttore al buio' },
      { word: 'CHIAVE', clue: 'Piccolo oggetto metallico che apre serrature' },
      { word: 'PIATTO', clue: 'Accoglie pasta o secondo a tavola' },
      { word: 'VASO', clue: 'Contiene fiori sul balcone o sul tavolo' },
      { word: 'GIORNO', clue: 'Dura ventiquattro ore precise' },
    ],
  },
];

export function pickFallbackCruciverbaCandidates(
  themeHint?: string,
  excludeWords: Iterable<string> = [],
): { theme: string; candidates: CruciverbaCandidate[] } {
  const excludedSet = new Set([...excludeWords].map(normalizeCrosswordWord).filter(Boolean));
  const hint = themeHint?.trim().toLowerCase();

  let selectedPack: CruciverbaThemePack | undefined;
  if (hint) {
    selectedPack = CURATED_CRUCIVERBA_THEMES.find((pack) =>
      pack.theme.toLowerCase().includes(hint),
    );
  }
  if (!selectedPack) {
    // Score packs by unused entries so repeated games rotate across fresh themes.
    const ranked = CURATED_CRUCIVERBA_THEMES.map((pack) => ({
      pack,
      unused: pack.entries.filter((e) => !excludedSet.has(normalizeCrosswordWord(e.word))).length,
    })).sort((a, b) => b.unused - a.unused);
    const maxUnused = ranked[0]?.unused ?? 0;
    const topPacks = ranked.filter((r) => r.unused >= Math.max(8, maxUnused - 3));
    const pool = topPacks.length > 0 ? topPacks : ranked;
    selectedPack = pool[randomInt(pool.length)]!.pack;
  }

  const unusedFromPack = selectedPack.entries.filter(
    (entry) => !excludedSet.has(normalizeCrosswordWord(entry.word)),
  );
  // Top up with unused words from other themes so the layout engine always has plenty of overlaps.
  const extras = CURATED_CRUCIVERBA_THEMES.filter((pack) => pack !== selectedPack)
    .flatMap((pack) => pack.entries)
    .filter((entry) => !excludedSet.has(normalizeCrosswordWord(entry.word)));

  const combined =
    unusedFromPack.length >= 12
      ? [...unusedFromPack, ...extras.slice(0, 10)]
      : [...unusedFromPack, ...extras];

  // If virtually everything has been played, allow recycling older words.
  const candidates =
    combined.length >= 12
      ? combined
      : [...selectedPack.entries, ...CURATED_CRUCIVERBA_THEMES[0]!.entries];

  return {
    theme: themeHint?.trim() || selectedPack.theme,
    candidates,
  };
}
