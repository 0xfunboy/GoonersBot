# Gooneuro · Registro di esecuzione

Piano completo in [PIANO_GOONEURO.md](PIANO_GOONEURO.md), revisione iniziale ed01b60. Il mandato del 29 dicembre 2026 prevede di salvare il piano ed eseguirlo. Riprendere da questo file e dalle modifiche locali in corso. Verificare sempre lo stato reale prima di considerare conclusa una fase.

## Situazione iniziale

Baseline di 1.629 test Vitest, 26 gruppi Mongo isolati, 151 diagnostiche aggiuntive nei test e negli script. Le sonde originali di prodotto e Cortex sono incluse in `scripts/regression`. Nessun dato di produzione nelle prove. Non sovrascrivere dist in uso. Registrare separatamente implementazione, prove locali e convalida su traffico reale.

| Tappa | Stato | Criteri |
|---|---|---|
| R0 | Codice e verifiche | A28. Compilazione estesa, sonde, confronto e riproduzione isolata |
| R1 | Integrato | A01 A02 A07 A16. Controlli deterministici, esecuzione e news |
| R2 | Integrato, migrazione reale sospesa | A03 A04 A05 A06 A13. Identità, topic, revoca e verifica prima di scaricare |
| R3 | Integrato, misurato su letture italiane e sintesi | A12 A14 A15 A27. STT locale, voce, audio, video, coda e consenso |
| R4 | Integrato, validazione dei modelli aperta | A08 A09 A10 A11. Evidenze, limiti condivisi, osservazioni e 204 casi |
| R5 | Verifiche isolate | A17 A18 A19 A20 A21 A25. Prenotazioni, ricevute, recupero, arresto, carico e ripristino |
| R6 | Integrato | A22 A24 A26. Memoria, giochi atomici, vettori compatibili |
| R7 | Integrato, posta disattivata nel modello di configurazione | A23. Solo titolare in privato con conferma e ricevuta |

Le prove esterne su gruppi consenzienti, la verifica umana, il carico prolungato e le modifiche a dati reali vanno distinti dai test automatici.

## Punto di ripresa · candidato del 30 dicembre

Per riprendere eseguire `pnpm verify:release` in un ambiente con dipendenze installate e un mongod locale. La [procedura di verifica e rilascio](RILASCIO_GOONEURO.md) specifica prerequisiti, condizioni di arresto e modalità di rientro. Il controllo si svolge in una copia, senza alterare la build usata dal servizio. I riferimenti di riga nel piano si riferiscono alla revisione di partenza.

| Rilievi | Interventi effettuati | Prove significative |
|---|---|---|
| A01, A02, A07 | Istruzione separata da citazioni e trascrizioni, controllo della negazione, identità del bersaglio, annullamento prima di invocare lo strumento. | cortexSafety, cortexSemantic, workCommands, sonde Cortex |
| A03, A04 | Permessi e consenso per ID con revisione. Associazioni ambigue escluse. Pulizia riprendibile dopo revoca. | identityMigration, identityAndRoundsMongo, termsPrivacy, cooperativeGames |
| A05, A06 | Testo proprio separato, contesto v2 con lettura compatibile, cronologia e comandi circoscritti al topic, diagnostica ridotta a dati operativi. | productControls, mediaProvenance, selfKnowledge, speech |
| A08–A11 | Ricerca limitata senza spezzare caratteri Unicode, selezione del modello, errori di formato circoscritti e fonti prima della risposta. Contatori per tentativo e limiti comuni. | cortexSafety, llmResilience, productControls, evaluate:cortex |
| A12–A15, A27 | Controlli prima del download, consenso ricontrollato, motore locale su richiesta, elaborazione a finestre, esiti espliciti, scelta della lingua, TXT e sottotitoli. | speech, speechJobs, speechLanguage, speechPcmWindow, tinyAsr, tinyAsrRouting, voice, commandDispatch, prove native |
| A16–A18 | News vincolate, prenotazione prima dell'invio, attesa indipendente dal minuto e storni legati alla prenotazione. | news, newsDigest, groupQuota, verify:product |
| A19–A21, A25 | Recupero periodico, arresto limitato, consegne parziali, controllo del proprietario, esiti ambigui bloccati, ripristino isolato. | companionIngressProcessor, companionWork, animeArchiveWorker, verify:product, verify:restore, verify:load |
| A22, A24, A26 | Mining controllato per fonte e consenso, punteggi e stato atomici, vettori con provenienza effettiva e ripiego lessicale. | identityAndRoundsMongo, cooperativeGames, vectorRetriever |
| A23 | Casella del solo titolare, comandi diretti, bozza monouso, copia di audit, nessuna composizione generativa dei dati letti. | agentMailRouting, emailService, verify:product |
| A28 | Compilazione estesa, sonde conservate, corpus valutabile e pacchetto riproducibile con controlli separati. | tsconfig.verify.json, scripts/regression, scripts/evaluate-*, verify:release |

## Architettura e prove

- Ingresso Telegram unico. TurnBudget riconcilia gli utilizzi anche sui ritorni anticipati. speech, speechJobs, mediaRouting, archiveDelivery e delivery separano compiti prima distribuiti nel gestore dei messaggi. Un vincolo ESLint tiene gli import diretti Telegram fuori da src/brain. Il contratto DeliveryReceipt è nel dominio.
- Il refactor è incrementale. Il gestore Telegram delega le partite attive, lo storico e i media a moduli dedicati. ReplyService distingue decisione, strumenti, compatibilità e composizione, con un costruttore di esiti per turno. I 26 gestori in runtimeTools sono separati in otto famiglie. Le dipendenze dei promemoria e dei lavori sono assemblate in backgroundWork. Le implementazioni sincrone e differite condividono ricevute ma hanno ancora meccanismi di recupero diversi. L'iniezione delle dipendenze rimane nel processo esistente.
- Le 31 sonde originali sono passate sulle compilazioni isolate, rispetto a 10 iniziali. Controllo tipi esteso senza diagnostiche. Sul processo compilato il test di riavvio simula Telegram in loopback e ripropone lo stesso aggiornamento dopo SIGTERM. Le 26 prove Mongo di Companion e il ripristino usano processi temporanei.
- Il carico simulato percorre 1.440 minuti virtuali, 11.520 richieste e 11.280 ammissioni con altrettante ricevute di testo distinte. I 598 casi di consegna parziale sono guasti iniettati. Si tratta di un controllo della contabilità, non di un tempo di risposta percepito dall'utente.
- Gli esiti incerti rimangono da riconciliare. La prova di ripristino conserva due ricevute e una revoca, isola un lavoro e non recupera il messaggio sintetico successivo alla copia rimasto fuori dal registro. Il test copre quattro collezioni. Prima di trattare dati reali servono un registro durevole esterno e una prova completa di ripristino.

## Qualità misurata e verifiche aperte

- **Cortex.** Su 204 casi offline, 162 univoci e 42 ambigui, il percorso di emergenza deterministico ha risolto 47 casi univoci e non ha prodotto effetti vietati nella simulazione. La soglia del 95% riguarda la valutazione indipendente del modello. Le decisioni del provider e i dati di costo reali restano da raccogliere. evaluate:pilot confronta finestre anonime e valutazioni umane. Il ripiego è volutamente limitato a controlli e URL. Nessun risparmio premium è certificato.
- **Whisper base.** Cento clip sintetiche originali con 70 per lo sviluppo e 30 tenute da parte. Riconosciuti 10 silenzi su 10. Sulle 27 clip parlate di verifica il tasso letterale di errore per parola è 46,75%, con 13 nomi esatti su 21 e 2 orari in lettere su 15. Il confronto non equipara cifre e parole. Sullo sviluppo si è verificato un errore tecnico su 70 prove. L'esecuzione ha condiviso la macchina con altri controlli.
- **Confronto italiano.** Sulle stesse 21 clip italiane tenute da parte il tasso di errore è passato dal 58,62% in automatico al 45,98% indicando it. Il tempo al 95° percentile è passato da 10,59 a 7,62 secondi. Il campione è piccolo e sintetico. La scelta resta esplicita. Una prova separata su 63 secondi di silenzio con FFmpeg ha ripreso dai 30 secondi e terminato a 63 senza invocare Whisper.
- **TinyASR e Whisper base.** Sul [campione di letture italiane e sulle frasi sintetiche](TINYASR.md) i motori mostrano punti di forza diversi. Sulle 12 letture italiane di FLEURS si passa da 53 a 12 errori su 264 parole. La modalità automatica usa TinyASR per tutte e 12. Sulle clip sintetiche multilingue Whisper base resta più preciso. Una prova di interruzione e ripresa su 69 secondi ha rivelato un taglio anticipato sui timestamp OGG discontinui. Dopo la correzione il lavoro ripreso produce gli stessi segmenti della corsa completa.
- **Lettura integrale.** Nella versione precedente del servizio il sintetizzatore tagliava il testo a 600 caratteri. Il primo refactor rifiutava i messaggi oltre soglia. Ora /voice legge una risposta completa in blocchi, con una sola codifica Opus e una sola coda di silenzio. Sulla prova italiana di 1.031 caratteri il servizio precedente inviava 600 caratteri e produceva 32,22 secondi di audio. Il nuovo percorso invia le due parti senza perdere parole e produce 62,74 secondi. TinyASR riconosce la frase finale. Il test di sintesi usa un testo originale e non inoltra registrazioni degli utenti. Le prove longVoice, speechText e naturalVoice coprono anche interruzioni, errore nel secondo blocco, citazioni e testo lungo nelle richieste naturali.
- **Fuori dal collaudo locale.** Servono vocali spontanei autorizzati con rumore e accenti diversi, etichette convalidate indipendentemente, 30 confronti umani in cieco, dati di latenza e costo per classe, staging per almeno 24 ore reali e pilota con consenso per ogni fase. Restano da verificare i tassi di recupero sotto guasti reali multiprocesso e la qualità della ricerca dopo una reindicizzazione su dati rappresentativi.
- **Operatività.** Nessun deploy, riavvio del servizio attivo, migrazione di utenti, backfill verso provider, invio di posta reale o interazione con gruppi reali durante il lavoro. Prima di avviare questa versione verificare gli ID amministrativi, le liste di accesso e le revoche seguendo [IDENTITA_GOONEURO.md](IDENTITA_GOONEURO.md). La configurazione di esempio tiene la posta disabilitata.

## Seconda revisione del 30 dicembre 2026

- V01–V05. Controllo della fonte citata, letture senza sostituzione implicita, gestione di orari e paragrafi, negoziazione Opus e recupero locale del parlato dubbio. Misure in [TINYASR.md](TINYASR.md).
- R01–R04. Protezione della build distribuita, controlli per identità e rientro, scrittura atomica delle approvazioni. Il ripristino isolato comprende cinque raccolte. La migrazione reale delle identità richiede ancora verifica dei titolari.
- Q01–Q04. Separazione dei chiarimenti dalla coda di esecuzione, pausa protetta durante gli invii, recupero della consegna STT incerta e conteggio del tempo fino alla scadenza della concessione.
- C01–C02. La normalizzazione e la scelta dell'esecutore condividono il filtro delle ricerche ridondanti. Le richieste indipendenti restano separate. La qualità del ripiego è controllata per famiglia. Rimangono da raccogliere decisioni indipendenti del modello operativo.
