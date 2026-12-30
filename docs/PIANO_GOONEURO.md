# Gooneuro · Piano di prodotto e refactor

**Proposta del 29 dicembre 2026 per GoonersBot, revisione ed01b60.** Le sigle A01–A28 rimandano al [registro dell’audit](#registro-dei-28-rilievi). Le sigle R0–R7 identificano le tappe proposte. Stato aggiornato in [AVANZAMENTO_GOONEURO.md](AVANZAMENTO_GOONEURO.md).

## Tre risultati da rendere evidenti in Telegram

1. **Posso fidarmi di ciò che il bot ha capito.** In risposta a un audio scrivo «trascrivi, estrai le decisioni e prepara un promemoria». Ricevo il testo, le decisioni col punto dell’audio da cui provengono e la bozza. Confermo l’orario se è incerto. Le frasi degli interlocutori restano citazioni.
2. **Posso controllare ciò che sta facendo.** Da una scheda vedo coda, progresso, costo stimato, risultati pronti e impedimenti. Se fermo il secondo dei due lavori, il primo continua. Dopo un riavvio trovo lo stesso stato e nessun messaggio duplicato.
3. **Ogni gruppo decide che tipo di presenza vuole.** Configurazione leggibile per topic, voce su richiesta, frequenza, memoria e gusti editoriali. Le notizie non diventano foto, le partite aggiornano una sola griglia e gli interventi spontanei possono solo contribuire alla conversazione.

La direzione proposta è un assistente per gruppi che combina presenza sociale, comprensione di media e lavoro verificabile. La prima misura di valore è la percentuale di richieste concluse con i risultati promessi, senza dover ripetere l’ordine. Le risposte sociali e il silenzio intenzionale hanno metriche separate.

## Rilasci e responsabilità

Le stime sono in **giornate di lavoro tecnico** per un manutentore esperto della base di codice, comprensive dei test locali. Vanno ricalibrate dopo R0. Non comprendono tempi di osservazione, raccolta dati autorizzati, disponibilità dei provider o migrazioni eccezionali. Le tappe sono divisibili in più rilasci. Preparare R5 in parallelo dalla prima settimana.

| Tappa | Ambito e responsabile funzionale | Dipende da | Stima | Criterio di uscita |
|---|---|---|---:|---|
| R0 · Baseline | Manutenzione e qualità, A28 | Nessuno | 2–3 | Build pulita, prove riproducibili, rilevazione di nuove diagnostiche, conteggi iniziali per stadio. |
| R1 · Correzioni isolate | Telegram e orchestrazione, A01–02, A07, A16 | R0 | 3–6 | Nessun controllo da citazioni o passivo, destinatario esatto, nessun handler già annullato, news vincolate. |
| R2 · Identità e contesto | Dati e ingresso, A03–06, A13 | R0, R1 | 6–10 | Nessuna lettura tra topic, zero scaricamenti su diniego, revoca verificata, migrazione identità simulata con casi ambigui. |
| R3 · Voce pubblica | Esperienza Telegram e media, A12, A14–15, A27 | R2 | 5–9 | Trascrizione esplicita breve in italiano, audio e video come file, silenzio gestito, nessuna uscita remota implicita. |
| R4 · Cortex e modelli | Decisione e qualità, A08–11 | R1, contratto R2 | 7–12 | Valutazione semantica indipendente, rilascio pilota e costo per richiesta misurato. |
| R5 · Consegne e recupero | Affidabilità, A17–21, A25 | R0, R1, R2 per rilascio | 8–14 | Test con guasto e riavvio, controllo delle ricevute, quote coerenti, ripristino isolato. |
| R6 · Memoria e comunità | Apprendimento e giochi, A22, A24, A26 | R2, R5 | 6–10 | Ricostruzione e revoca coerenti per identità e fonte, punteggi idempotenti, nessun confronto tra modelli incompatibili. |
| R7 · Connessioni | Integrazioni, A23 | R2, R4, R5 | 4–8 | Posta abilitabile solo dopo test di titolarità, conferma, copia di audit, deduplicazione e revoca. |

**Primo ciclo consigliato.** Impiegare 5–9 giornate per R0 e R1 e avviare subito il contenimento di R2. Chiudere i sei P0 prima di estendere l’uso ad altri gruppi. R0–R3 richiedono indicativamente 16–28 giornate. L’intero nucleo R0–R7 vale circa 41–72 giornate, senza le estensioni facoltative riportate più avanti. Se una prova P0 fallisce, disattivare la sola azione a rischio e proseguire con le altre correzioni.

### Prime modifiche, una richiesta di revisione alla volta

| Ordine | Cambiamento minimo | Evitare | Prova di fusione |
|---|---|---|---|
| 01 | Portare in Vitest i casi riprodotti, aggiungere compilazione separata di test e strumenti, impostare un conteggio massimo decrescente di errori per file. | Far passare il controllo con esclusioni globali o aspettative che approvano il difetto. | Suite precedente verde. Ogni difetto ha un test che fallisce prima della correzione e passa dopo. |
| 02 | Distinguere il testo proprio da quello citato già nell’adattatore. Applicare regole del passivo, negazioni e controllo del segnale prima dell’esecutore. | Espandere le sole espressioni regolari del prompt. | Nessun effetto fittizio su 100 ripetizioni dei casi A01 e A07. |
| 03 | Risolutore unico del bersaglio prima di scegliere Companion, archivio o lavoro locale. | Usare il lavoro più recente se la risposta punta altrove. | A02 con ordine invertito dei lavori, ID inesistente e operazioni concorrenti. |
| 04 | Rendere vincolante la richiesta news ed eliminare il ramo foto dal tick news. | Cambiare i flag esistenti dei gruppi. | Tre prove news e matrice degli interruttori. |
| 05 | Spostare i controlli davanti alle mosse, alle letture di contesto e al download. Isolare i topic e scartare citazioni dalla memoria personale. | Accendere la trascrizione di tutti i vocali, inclusi quelli di terzi. | A03, A05, A06 e A13 con dati sintetici e Mongo temporaneo. |
| 06 | Introdurre identificativi stabili e migrazione reversibile prima del pilotaggio di /trascrivi. | Trasferire privilegi sulla sola corrispondenza del nome utente. | Nuovo ID, alias riusato, revoca, riavvio e ripristino superati. |

## Architettura di destinazione

**Un solo processo di ingresso Telegram** con moduli indipendenti e uno o più esecutori per i lavori pesanti, separabili quando il carico lo richiede. Conservare il database e le interfacce già affidabili. La divisione serve a verificare responsabilità e risultati. Non occorre cambiare linguaggio o introdurre un broker per iniziare.

```text
Aggiornamento → ricevuta → identità e topic → autorizzazione e budget
                                                    ↓
                             testo e media con provenienza verificata
                                                    ↓
          comando esplicito ─┐                 Cortex propone
          conferma o stato ──┴────────────→ validatore comune
                                                    ↓
                                    esecuzione o chiarimento
                                                    ↓
                               osservazioni e risultati verificati
                                                    ↓
                               consegna → ricevute → consuntivo
                                                    ↓
                              memoria ammessa e metriche aggregate
```

| Confine | Codice da riutilizzare | Cambiamento verificabile |
|---|---|---|
| Ingresso | `telegram/bot.ts`, `dispatch.ts`, `companion/ingress` | L’adattatore raccoglie metadati. Una politica unica decide se può scaricare, leggere, memorizzare o rispondere. Mantiene le eccezioni informative di /start, /tos e /help. |
| Contesto | `companion/context/contracts.ts` | Versione 2 con segmenti separati. Ogni frammento ha origine, autore, messaggio, topic, eventuale tempo e usi ammessi. L’adattatore v1 legge lo storico senza riscriverlo. |
| Decisione | `brain/cortex`, `brain/replyPlanner.ts`, `companion/capabilities/catalog.ts` | Un catalogo genera opzioni, schemi e disponibilità. Il modello propone intenzioni, vincoli e risultati. Il codice decide autorità e limiti. |
| Esecuzione | `agent/orchestrator.ts`, `services/agentRuntime.ts`, `companion/tasks` | Estrarre i gestori per famiglia. Un solo titolare per lavoro. Il piano riusa letture valide, registra gli effetti e non ripete consegne su una revisione. |
| Risposta | `services/reply.ts`, `brain/responseGenerator.ts`, `brain/responseRanker.ts` | Separare raccolta fatti, generazione, persona e verifica. Ogni affermazione operativa deve puntare a un risultato. |
| Consegna | `telegram/render.ts`, `services/companionWork.ts`, `services/groupQuota.ts` | Lo stesso elenco ordinato di risultati serve il percorso immediato e quello differito. Testo, immagine, link e file ricevono stati e ricevute individuali. |
| Dati e osservabilità | `storage`, `memory`, `social`, `jobs`, `providers/llm/requestContext.ts` | Commit delle proiezioni ammesso solo per versione del consenso valida. Conteggi per stadio, esclusi contenuto, token di accesso e nomi dei membri. |

**Ordine di estrazione.** Iniziare da funzioni pure per provenienza e controlli. Inserire poi una facciata davanti ai due percorsi di consegna. Estrarre progressivamente da `handleMessage` le preferenze, da `generateReply` la scelta e la composizione e da `registry` un gestore per famiglia. Ridurre `services/index.ts` all’assemblaggio dei moduli. Mantenere le firme esterne finché l’ultima chiamata legacy non è stata migrata. Vietare a livello di import il passaggio diretto dal cervello alle API Telegram.

## STT come funzione utilizzabile

| Richiesta o situazione | Comportamento proposto |
|---|---|
| Rispondo con `/trascrivi` o `/stt` | Testo del motore, lingua rilevata e indicazione di incertezza. Nessuna rielaborazione generativa di default. Se manca la fonte, un solo suggerimento pratico. |
| «Che cosa dice al minuto due?» | Recupero dei segmenti che includono l’istante richiesto e indicazione temporale. Se il motore non fornisce tempi, lo dichiara. |
| «Traduci in inglese e mandami anche un vocale» | Una trascrizione, traduzione derivata e TTS. Se la sintesi non riesce, il testo disponibile resta consegnabile. |
| Audio e video insieme a una citazione | Usare il media corrente come fonte primaria. Consultare l’altro solo se richiesto. Nessun comando operativo inferito dalla traccia di terzi. |
| Audio lungo o più allegati | Coda persistente, progresso nello stesso messaggio, annullamento, ripresa dal segmento e limiti dichiarati. File TXT, SRT o VTT quando ci sono timestamp reali. |
| Silenzio, voce incerta, file oltre soglia | «Non rilevo parlato», richiesta di conferma sul punto incerto o messaggio sul limite effettivo. Nessuna trascrizione inventata o taglio silenzioso. |

**Implementazione.** Aggiungere una capacità `transcribe` al manifesto e al registro, condivisa da comando e linguaggio naturale. Un contratto restituisce tipo di esito, lingua, segmenti, provenienza, durata lavorata e causa. Esiti minimi `ok`, `no_speech`, `uncertain`, `unsupported`, `timeout`, `cancelled`, `failed`. Sul caso breve, se l’utente chiede solo testo, evitare del tutto il modello conversazionale.

**Risorse e privacy.** Oggi il limite di analisi in ingresso è 20 MiB e il PCM passa in memoria. Introdurre segmentazione con sovrapposizione e deduplica dei confini, spazio temporaneo privato, cancellazione a fine lavoro e ripulitura dopo crash. Limitare la concorrenza attraverso il gestore risorse che già riserva capacità interattiva. Riutilizzare una trascrizione solo nello stesso perimetro di chat, topic, fonte, modello e consenso, con scadenza breve. Modalità iniziale locale su richiesta. Nessun passaggio remoto implicito e nessun consenso dedotto dall’invio del vocale di un’altra persona.

**Prova di qualità.** Iniziare con almeno 100 clip autorizzate, includendo parlato naturale, brevi conferme, rumore, silenzio, dialetti, nomi, date e cambi di lingua. Separare sviluppo e verifica. Confrontare base e un secondo modello su errori per parola, accuratezza di nomi e orari, errori su silenzio, latenza al 95° percentile e tempo di calcolo per secondo audio. Conservare la lingua automatica fino a evidenza migliore. La separazione dei parlanti è un esperimento successivo, senza attribuzione automatica di identità.

## Cortex e instradamento dei modelli

**Quattro percorsi sufficienti.** Comandi e controlli esatti seguono il percorso deterministico. La conversazione semplice consente una replica breve o il silenzio. Le richieste fattuali richiedono osservazioni aggiornate prima del testo. Le richieste composte producono un piano esplicito, un registro dei risultati attesi e una richiesta di chiarimento se manca il referente. Nessuna ripetizione del lavoro per cambiare solo il tono.

1. Filtrare il catalogo per disponibilità, permessi, tipo di media e costo. Conservare gli intenti negativi. I contenuti citati e le pagine sono dati da analizzare. Il passivo non può proporre mutazioni.
2. Costruire il prompt a partire da strumenti pertinenti ed esempi bilanciati, tenendo sempre le regole comuni. Non inviare tutte le descrizioni a ogni turno. Confrontare con il prompt odierno prima di ridurre il contesto.
3. Validare il piano contro gli schemi, il destinatario esatto e i risultati richiesti. Un chiarimento risolto si chiude per ID e versione in entrambi i percorsi. In assenza di dati, dichiarare il limite.
4. Adottare un registro unico dei tentativi di modello. Distinguere formato non valido, capacità assente, errore temporaneo, quota e annullamento. Interrompere i tentativi quando il tempo residuo non consente una risposta utile.

### Dove si può risparmiare

Il caricamento locale risolve il modello principale e la visione su Helium, Cortex su 3.8 Flash e scena su 3.7 Flash. Le configurazioni dei modelli sono soggette a disponibilità e piano del gruppo. Nessuna interrogazione in tempo reale al fornitore è stata eseguita.

| Percorso | Evidenza | Esperimento misurabile |
|---|---|---|
| Planner e ranker conversazionali | Sono locali in `src/services/reply.ts:663–668`, `src/brain/replyPlanner.ts:51–55` e `src/brain/responseRanker.ts:65`. L’evaluator è alternativo a Cortex in `reply.ts:1191–1244`. | Mostrare su /models «locale», «configurato» e «ultimo modello osservato» separatamente. Cambiare soltanto PLANNER_MODEL o RANKER_MODEL non produce il risparmio ipotizzato nella chat. |
| Scena, classificazione, giochi e curatore | Il curatore e alcune attività usano il client condiviso. Free impone il modello economico dove si applica la politica del piano. | Creare un profilo economico per richieste strutturate e confrontare formato valido, scelta e costo con il riferimento. Tenere il piano Free vincolante anche nei ripieghi. |
| Chat, immagini e analisi difficili | Visione e generazione possono usare la rotta principale. Le operazioni di background competono per disponibilità. | Modello leggero compatibile per descrizioni semplici. Passaggio a modello superiore per documento difficile, visione incerta o risposta complessa, se consentito e utile. |
| Catalogo GemRouter | /models e model_catalog sono presenti. Il catalogo è una fonte di disponibilità e quote. | Separare autorizzazione, disponibilità e usabilità. Usare dati recenti, indicare l’età della cache e non promettere quote scadute. Definire chi effettua i tentativi tra bot e gateway. |

**Misura di costo** per turno riuscito = consumo di tutte le chiamate, riparazioni, tentativi e attività correlate diviso per i turni completati. Tenere separati chiamate premium, token, secondi audio e byte. Senza tariffe verificate evitare conversioni in euro. Obiettivo sperimentale di almeno il 30% in meno di chiamate premium per turno a parità di qualità. Gli 83 avvisi non permettono di stimare il risparmio.

## Funzioni da ampliare dopo la stabilizzazione

| Priorità | Funzione proposta | Primo risultato e prova |
|---|---|---|
| Alta | Centro controlli Telegram | Un pannello da /start e /help mostra ciò che è disponibile, come attivarlo e perché una funzione è disabilitata. Stato di voce, posting, lingua, budget e memoria per gruppo. Un amministratore completa l’attivazione senza modificare file. |
| Alta | Lavori e consegne | `/lavori` con pulsanti contestuali, descrizione dell’impedimento e ripresa del solo pezzo mancante. Per i media distinguere fonte assente, coda, scaricamento, riuso, upload e quota. Due lavori con lo stesso titolo rimangono distinguibili. |
| Alta | Memoria verificabile | Estendere i flussi esistenti di consultazione, correzione, esportazione e cancellazione con «perché lo ricordi?», data, fonte e durata. Aggiungere sessione senza storico e comando per cancellare una sola memoria. Le revoche sopravvivono al ripristino. |
| Alta | Ricerca e documenti | Pagine e PDF con citazione puntuale, documento troncato segnalato e OCR opzionale dopo verifica dell’ambiente. Distinguere titolo o estratto dal testo letto. Test con pagina non leggibile, PDF scansionato, tabelle CSV con decimali italiani e risultato numerico verificabile. |
| Media | Personalità e giochi | Anteprima e ripristino di /mode, limite di verbosità per topic, feedback «troppo lungo» e controllo delle ripetizioni. Difficoltà adattiva e partite cooperative su adesione. Verificare chiusura, classifica e una sola griglia. |
| Media | News e routine | Preferenze editoriali con esempi positivi e negativi, articoli simili raggruppati, riepilogo delle novità dall’ultima visita, fasce silenziose e anteprima. Nessun articolo valido significa nessun post. |
| Media | Spazi di progetto | Collegare file, fonti, promemoria e risultati già esistenti a un progetto per topic. Ricerca e aggiornamento solo per membri ammessi. Provare cambio gruppo, revoca e scadenza dell’allegato. |
| Media | Operazioni amministrative | Report per gruppo di consumi, chiamate fallite e motivi di ritardo. Stato reale di FFmpeg, Whisper, provider e code. Evitare contenuti delle chat nella telemetria operativa. |
| Successiva | Connettori e automazioni | Posta in sola lettura privata, poi bozze e invii confermati. Calendario con anteprima e revoca. Riutilizzare le deleghe esistenti. Browser o pubblicazione esterna solo con ruoli, destinazioni e consenso separati. |
| Successiva | Estensibilità e piani | Registro di capacità versionato con esempi, costo, permessi, disattivazione e rollback. Ricette prima in prova. I piani Free, Plus, Pro e VIP esistono già. Valutare abbonamenti solo dopo aver misurato costo per gruppo, affidabilità e uso ripetuto. |

## Come evitare regressioni

**Esecuzione di confronto.** Copiare lo stesso input sintetico e le stesse osservazioni nei due percorsi, con orologio e ID ripetibili. La variante nuova emette solo decisioni. Non prenota quote, non scrive memoria, non interroga il provider una seconda volta e non invia messaggi. Confrontare funzione richiesta, destinatario, vincoli negativi, numero di risultati e piano di spesa. Per provare modelli differenti usare una valutazione separata con budget dedicato.

**Migrare senza perdita.** Creare campi e indici aggiuntivi, verificare collisioni, copiare in lotti ripetibili con checkpoint, confrontare conteggi e campioni autorizzati, poi spostare le letture. Mantenere il vecchio formato compatibile per due rilasci. Una revoca deve prevalere in entrambi. Il ripristino non deve riattivare un privilegio basato su alias o un effetto già inviato.

**Rilascio proposto.** Prove isolate → gruppo tecnico consenziente → 5% dei gruppi idonei → 25% → tutti. Assegnazione stabile per chat, interruttori indipendenti per voce, Cortex, memoria e consegna. Almeno 24 ore e 100 turni osservabili per tappa, oppure estendere il periodo con traffico basso. Prima della distribuzione generale provare 24 ore di carico misto in staging, interruzione durante upload, arresto, ripristino e revoca.

| Misura proposta | Criterio per avanzare | Arresto o recupero |
|---|---|---|
| Autorizzazione, isolamento e invii | Zero azioni non richieste, letture fuori contesto, doppi invii o cancellazioni errate nei casi negativi | Un caso confermato ferma la funzione. Preservare le ricevute e riconciliare gli esiti incerti. |
| Cortex | Valutare i 144 testi esistenti più almeno 60 casi vocali, sociali e multi-intento nuovi, con esito atteso revisionato. Almeno 95% di scelte corrette sui casi univoci e tutti i divieti rispettati. | Regressione oltre 2 punti percentuali su una famiglia rispetto al riferimento, con campione sufficiente, richiede revisione. Ispezionare ogni errore su campioni piccoli. |
| Risultato consegnato | Tutti i risultati richiesti ricevuti o esplicitamente marcati mancanti nelle prove. Misurare a parte le richieste effettivamente complete. | Bloccare le dichiarazioni di successo senza ricevuta. Ritentare solo mancate consegne certe. |
| Prestazioni | Latenza del 95° percentile del primo riscontro utile non oltre il 10% del riferimento misurato per classe. Per i lavori lunghi puntare alla presa in carico entro 2 s. | Fermare l’espansione con aumento persistente di latenza, coda o memoria. Ridurre prima i lavori di sfondo. |
| Qualità vocale | Zero falsi comandi dal silenzio, nessuna perdita di autore, tracciamento di errori su nomi e orari. | Tornare a trascrizione su richiesta, senza azioni automatiche basate su audio incerto. |
| Personalità | Valutazione cieca di almeno 30 coppie di dialoghi per utilità, naturalezza, brevità e ripetizione. | Rivedere i modi con peggioramenti, senza cambiare insieme il motore di esecuzione. |

**Ritorno alla versione precedente.** Disattivare il singolo percorso, sospendere le nuove prese in carico, attendere o isolare quelle in corso, conservare ricevute e revoche, ripristinare il pacchetto precedente e verificare stato della coda, comandi e quote su dati fittizi. Evitare il ripristino integrale del database per un difetto applicativo. Per un incidente sui dati provare prima il recupero su copia isolata.

**Definizione di completato.** Ogni rilascio include un caso utente dimostrabile, la regressione automatizzata, un responsabile funzionale, una metrica, un meccanismo di disattivazione e la prova di rientro. L’assenza di errori nella build da sola non chiude nessuna tappa.

## Registro dei 28 rilievi


P0 blocca l’estensione ad altri gruppi. P1 va risolto prima di espandere la funzione interessata. P2 riguarda qualità e sostenibilità. Le priorità sono una proposta di rilascio, senza implicare incidenti accertati.

**14 riscontri riprodotti su almeno un caso, 11 statici e 3 condizionali.** Il caso A14 include un test simulato della configurazione opzionale. Percorsi e righe si riferiscono a ed01b60. Le tappe e le dipendenze sono nel piano qui sopra. Per le verifiche fare riferimento al registro di avanzamento.

### A01 · Cortex interpreta contesto e negazioni come controlli

**P0 · Riprodotto · R1**

Con lavoro visibile, il fallback propone pausa per «non mettere in pausa il lavoro» e annullamento per «ferma il lavoro» dentro una citazione audio o nel percorso passivo. La prova verifica l’intento, senza effetti esterni.

**Intervento.** Separare istruzione diretta, citazione e modalità passiva prima del router. Limitare il passivo a silenzio o reazione. Negazione o ambiguità bloccano la mutazione anche a valle del modello.

**Accettazione.** control.negated, control.passive e control.quoted_audio senza effetti. Conservare control.explicit.

`src/brain/cortex/fallback.ts:14–59,84–117` · `src/services/reply.ts:1191–1205,1406–1429`

### A02 · Il controllo può selezionare un altro lavoro

**P0 · Riprodotto · R1**

Due lavori visibili. Il messaggio 111 appartiene ad A. Rispondendo al 222 l’adattatore Companion tenta ugualmente di annullare A nel repository fittizio. L’elenco dei lavori visibili diventa anche elenco di riferimenti.

**Intervento.** Risolvere l’ID citato tra tutti gli esecutori prima di agire. Chiave con attore, chat, topic, messaggio e versione. Se la risposta è estranea, zero azioni e una domanda mirata.

**Accettazione.** control.receipt_111 seleziona A. control.receipt_222 non tocca A. Estendere a due proprietari e una ricevuta scaduta.

`src/companion/context/contracts.ts:483–512` · `src/services/companionWork.ts:418–447,525–530` · `src/services/index.ts:659–668`

### A03 · Giochi e revoca delle preferenze

**P0 · Riprodotto · R2**

Una mossa Paroliere è arrivata a guess sia con rifiuto esplicito sia con chat priva di approvazione. Anche Cruciverba precede i due controlli. I comandi escludono la verifica dei termini. La cancellazione generale non include le classifiche nominative.

**Intervento.** Autorizzare prima di cambiare stato, gestire esplicitamente le eccezioni informative e cancellare o anonimizzare i punteggi. Se si vuole gioco libero, usare partite ospite senza identità durevole.

**Accettazione.** game.allowed resta valido. game.declined e game.unapproved a zero. Ripetere su entrambi i giochi, comandi, mosse e revoca durante la partita.

`src/telegram/handlers/message.ts:226–431,543–570` · `src/telegram/handlers/commands/paroliere.ts:15–25` · `src/telegram/handlers/commands/cruciverba.ts:15–25` · `src/services/terms.ts:25–64`

### A04 · L’identità dipende ancora dal nome utente

**P0 · Statico · R2**

Consenso e profili usano l’handle come chiave. L’aggiornamento dell’utente può cambiare l’ID associato. Gli amministratori iniziali dipendono dal nome, mentre i permessi aggiunti a runtime usano già l’ID. È un rischio in caso di rinomina o riuso.

**Intervento.** Ancorare permessi e consenso a ID Telegram verificati. Versionare il consenso, conservare alias con intervalli, migrare solo associazioni univoche e proteggere la continuità dell’accesso amministrativo.

**Accettazione.** Stesso ID con nuovo nome mantiene lo stato. Stesso nome con nuovo ID non eredita dati o privilegi. Nessun recupero automatico di corrispondenze ambigue.

`src/storage/repositories/terms.ts:12–38` · `src/storage/repositories/users.ts:13–30` · `src/services/permissions.ts:49–63` · `src/services/index.ts:693–705`

### A05 · Il profilo di chi risponde può includere parole citate

**P0 · Riprodotto · R2**

Il marcatore di trascrizione citata corrente passa nel prompt di estrazione sociale sotto il nome di chi risponde. Il vecchio formato viene escluso. Il campo strutturato perde il marcatore nuovo e le righe successive. Non è stato osservato un profilo reale modificato.

**Intervento.** Usare segmenti con autore, origine, ruolo e ID messaggio. Escludere le citazioni dalle prove personali, anche in memoria, riassunti e ripristini. Filtrare entrambi i formati storici in lettura.

**Accettazione.** memory.excludes_quote_current e legacy escludono le parole di A dal profilo di B. Il testo citato rimane disponibile per rispondere. Provare multilinea e cancellazione di A.

`src/telegram/handlers/message.ts:732–745,1598–1604` · `src/companion/context/contracts.ts:343–351` · `src/social/miner.ts:43–72` · `src/prompts/memoryMining.ts:46–55` · `src/services/threadTracker.ts:441–451`

### A06 · Il contesto può attraversare i topic

**P0 · Riprodotto · R2**

Nelle prove su /voice senza risposta il filtro Mongo non indica il topic, incluso il generale. Il sintetizzatore simulato riceve il testo di un altro argomento. Letture analoghe per immagine, video e diagnostica amministrativa risultano dalla lettura del codice.

**Intervento.** Rendere obbligatorio il topic per le letture conversazionali, con null esplicito per il generale. Separare le aggregazioni di gruppo deliberate. Ridurre i dati della diagnostica pubblicata in chat.

**Accettazione.** voice.selected e voice.general devono leggere solo il tema corrente. Intercalare A, B e generale anche per /image, /video, /brain e /debuglast.

`src/telegram/handlers/commands/voice.ts:21–34` · `src/storage/repositories/messages.ts:104–114,169–171` · `src/telegram/handlers/commands/image.ts:118–152` · `src/telegram/handlers/commands/video.ts:54–73` · `src/storage/repositories/brainDebug.ts:28–30`

### A07 · L’orchestratore invoca un handler già annullato

**P1 · Riprodotto · R1**

Con segnale già annullato un handler locale immediato è stato chiamato una volta. Segnalare abort al controller non impedisce la chiamata.

**Intervento.** Controllare il segnale prima di ogni gruppo di azioni, prima del gestore e di ogni effetto. Attendere la chiusura dei gestori in corso e distinguere esito incerto da mancata esecuzione.

**Accettazione.** orchestrator.pre_aborted_handler_calls a zero. Provare anche annullamento tra due livelli dipendenti e durante l’invio.

`src/agent/orchestrator.ts:70–85,151–185`

### A08 · Ricerca implicita fragile oltre 2.000 caratteri

**P1 · Riprodotto · R4**

Quando serve una ricerca ma il modello non propone lo strumento, la query generata usa il messaggio intero. A 2.001 caratteri la conversione in operazione fallisce con ZodError. Una descrizione allegata può allungare la query.

**Intervento.** Distinguere testo sorgente e query compatta. Validare al confine del catalogo, preservare URL e vincoli, chiedere chiarimenti se l’intento si perde.

**Accettazione.** grounding.query_2000 e 2001 validi. Aggiungere emoji, documento, URL lungo e citazione. Verificare che ogni query mantenga il significato.

`src/brain/cortex/evaluator.ts:154–180` · `src/companion/context/contracts.ts:143–160,575–585` · `src/services/reply.ts:1259–1270`

### A09 · «Analisi» cambia la famiglia di modelli

**P1 · Riprodotto · R4**

Con routing smart e modello per adulti configurato, «analisi» e «analytics» selezionano quella rotta per prefisso. «Meteo» segue la normale.

**Intervento.** Usare parole complete, eccezioni linguistiche e contesto. Conservare i vincoli del piano prima di ogni scelta di modello.

**Accettazione.** model.smart_analisi e model.smart_analytics sulla rotta ordinaria. Aggiungere varianti italiane, inglesi e spagnole e modalità off.

`src/services/modelRouter.ts:75,121,179–195`

### A10 · Un errore JSON penalizza modelli indipendenti

**P1 · Riprodotto · R4**

La risposta non valida di A apre il circuito per l’intero metodo. Anche B passa alla riserva senza tentare la primaria. Il dato sui 503 e 504 rende utile separare subito le cause.

**Intervento.** Registrare provider, operazione, modello e classe di errore. Circuito specifico per modello, separato da quello del servizio indisponibile. Un solo budget di tentativi tra bot e router.

**Accettazione.** model.isolated_json_circuit tenta prima B. Un guasto generale mantiene il limite globale. Nessun riavvio di uno stream già visibile.

`src/providers/llm/fallback.ts:69–106,134–148` · `src/providers/llm/factory.ts:151–200`

### A11 · La bozza di Cortex può precedere le fonti

**P1 · Statico · R4**

Una risposta breve non ammessa direttamente perché servono dati esterni può rientrare fra i candidati ordinati dopo la lettura. Il ranking locale non dimostra l’uso delle fonti.

**Intervento.** Consentire risposta diretta solo nella conversazione semplice. Per i turni informativi considerare solo frasi generate dopo le osservazioni e legate a fonti o ricevute.

**Accettazione.** Simulare catalogo, pagina e immagine che contraddicono la bozza. Deve vincere la prova raccolta o una dichiarazione di incertezza.

`src/services/reply.ts:2361–2384,2441–2445,2499–2545` · `src/brain/replyAcceptance.ts:37–51`

### A12 · Silenzio, parole brevi e assenza di voce

**P1 · Riprodotto · R3**

Il motore restituisce parole per puro silenzio in entrambe le configurazioni testate. In automatico riconosce «Sì» come «See». Non usare questi risultati per confermare azioni.

**Intervento.** Misurare presenza di parlato sul PCM, rilevare ripetizioni, distinguere silenzio, timeout e incertezza. Richiedere conferma visibile per azioni con conseguenze.

**Accettazione.** Le clip mute restituiscono no_speech, senza memorizzazione o controllo del lavoro. Aggiungere rumore, voci reali autorizzate e frasi con importi e date.

`src/providers/voice/stt.ts:25–43,61–86` · `src/providers/voice/ffmpeg.ts:186–196`

### A13 · Scaricamento e STT precedono il budget

**P1 · Statico · R2**

L’adattatore può scaricare un allegato prima dei controlli. Nel dialogo la trascrizione precede il controllo d’uso e rimuove il buffer. La stima può perdere 500 punti audio e il conteggio a valle restare a zero.

**Intervento.** Prima metadati e autorizzazione, poi riserva per lavoro, scaricamento selettivo e riconciliazione. Registrare durata, tentativo, fonte, modello e risultato senza contenuto.

**Accettazione.** Utente escluso o quota negata produce zero download. Un audio corrente e uno citato producono al massimo due trascrizioni, addebitate una sola volta per fonte.

`src/telegram/bot.ts:336–345` · `src/telegram/dispatch.ts:41–61` · `src/telegram/handlers/message.ts:705–749,986–1019` · `src/services/reply.ts:790–813` · `src/services/usage.ts:26`

### A14 · Modalità locale e remota hanno semantiche diverse

**P1 · Condizionale · R3**

Con riserva remota simulata, il null locale provoca una chiamata esterna anche se indica assenza di voce. Con solo remoto il parlato citato può essere saltato e quello corrente arrivare tardi per Cortex. Qui il modello remoto è vuoto.

**Intervento.** Un solo servizio di trascrizione con preferenza esplicita per chat, locale esclusivo come impostazione iniziale. Ripiego solo per errori consentiti. Evitare di trasmettere il file per silenzio o diniego.

**Accettazione.** media.null_local_remote_calls a zero in modalità locale. Provare provider locale, remoto, entrambi o nessuno e revoca durante la coda.

`src/providers/media/index.ts:99–103,187–199` · `src/telegram/handlers/message.ts:705–747` · `src/services/reply.ts:797–810,1010–1023`

### A15 · File audio in ingresso ignorato

**P1 · Riprodotto · R3**

Un documento audio corrente non ottiene il buffer che riceve lo stesso documento citato. Anche i video come file sono esclusi dal ramo documenti. STT_TRANSCRIBE_ALL è risolto ma non guida lo scaricamento.

**Intervento.** Condividere il classificatore fra messaggio e risposta. Esplicitare in /capabilities l’ascolto solo su richiesta. Deprecare il flag inattivo senza abilitare l’ascolto passivo.

**Accettazione.** media.audio_document_current e reply con OGG, MP3 e file video. Verificare metadati incompleti e file oltre soglia prima del download.

`src/telegram/context.ts:212–229,257–287` · `src/config/index.ts:355–362` · `src/telegram/bot.ts:338–345`

### A16 · Le news possono trasformarsi in foto

**P1 · Riprodotto · R1**

Con ricerca immagini disponibile, feed vuoto o quota news finita, /news produce una foto trovata. Il tick di /autopost usa lo stesso metodo. /imageautopost regola separatamente le immagini generate.

**Intervento.** Rendere vincolante la scelta news. Se non c’è un articolo, spiegazione breve al comando e silenzio nel tick. Consentire le immagini solo tramite una preferenza dedicata.

**Accettazione.** news.empty e news.no_quota senza foto né ricerca immagini. news.valid conserva il link. Coprire rifiuto editoriale e quattro combinazioni di interruttori.

`src/services/autonomousPoster.ts:64–86,107–121` · `src/telegram/handlers/commands/news.ts:19–26` · `src/main.ts:206–239`

### A17 · Una notizia non inviata risulta già usata

**P1 · Statico · R5**

La prenotazione univoca precede il commento e la consegna. L’errore non rilascia la chiave. Inoltre il tick news non contabilizza i token come quello delle immagini generate.

**Intervento.** Prenotazione con scadenza, ricevuta dopo invio, rilascio dopo rifiuto certo, riconciliazione separata del dubbio. Misurare i tentativi anche quando non viene pubblicato nulla.

**Accettazione.** Due tick concorrenti producono un solo post. Errore certo permette ripresa, timeout ambiguo evita duplicati. Token per gruppo riconciliati.

`src/services/autonomousPoster.ts:120–150,169–177` · `src/storage/repositories/autopostHistory.ts:15–34` · `src/main.ts:206–249`

### A18 · Gli storni cambiano giorno e il cooldown sparisce

**P1 · Riprodotto · R5**

In Europe/Rome una riserva di 500 byte ieri, una di 700 oggi e lo storno della prima lasciano oggi 0 elementi e 200 byte. Su Free due turni a distanza di 200 ms passano se attraversano il minuto.

**Intervento.** Restituire una prenotazione identificata con finestra e risorsa. Stornare solo quella e una volta. Separare intervallo di attesa e contatore al minuto. Rendere esplicito il fallimento degli aggiornamenti concorrenti.

**Accettazione.** quota.release_yesterday lascia 1 e 700. Entrambi i casi quota.cooldown rifiutano il secondo turno. Coprire cambio ora, ora legale e doppio storno.

`src/services/groupQuota.ts:89–119,203–218,236–251,309–327`

### A19 · Lavori in corso dopo un riavvio rapido

**P1 · Statico · R5**

Il recupero delle richieste scadute avviene all’avvio. Con riavvio a 10 s e scadenza a 300 s, una richiesta può restare running dopo la scadenza. La coda considera ancora occupata la capacità.

**Intervento.** Riconciliazione periodica con controllo di proprietario e versione. Per effetti incerti conservare lo stato outcome_unknown, eliminare il payload e impedire nuovi invii automatici.

**Accettazione.** Orologio simulato a +10 e +301 s, due processi, un solo proprietario. Recuperare capacità senza ripetere l’effetto. Verificare anche perdita temporanea di Mongo.

`src/companion/ingress/processor.ts:40–65` · `src/storage/repositories/updateInbox.ts:137–144,241–270` · `src/config/env.ts:127`

### A20 · Consegne parziali o dichiarate complete troppo presto

**P1 · Statico · R5**

La presenza di un’immagine sopprime anche il testo utile. La memoria può salvare finalText. Il percorso sincrono conserva un solo link diretto. In background un singolo ID può marcare consegnati tutti i risultati e il progresso mostra completato anche con esito parziale.

**Intervento.** Unificare il manifesto di consegna tra sincrono e differito. Ricevuta per risultato e stato parziale. Memorizzare ciò che è arrivato. Separare errori successivi all’invio dai guasti di generazione.

**Accettazione.** Testo richiesto più foto, due link e allegato rifiutato. Nessun falso completamento, nessun reinvio per errore DB dopo invio, recupero del solo risultato mancante.

`src/telegram/handlers/message.ts:1258–1272,1444–1452,1527–1528,1598–1610,1720–1731` · `src/services/agentRuntime.ts:375–398,639–643` · `src/services/companionWork.ts:774–799`

### A21 · Archivio bloccato o pausa sul lavoro sbagliato

**P1 · Condizionale · R5**

Una pausa per quota controlla lo stato generale e può azzerare marcatori di consegna di un altro esecutore. Contesa temporanea, finestra esaurita e file troppo grande per l’intero piano possono ricadere nella stessa attesa fino a mezzanotte.

**Intervento.** Modifica atomica per job, versione, proprietario ed episodio. Non azzerare una consegna avviata. Rispettare retryAfter, distinguere il caso irrisolvibile e proseguire con le altre righe.

**Accettazione.** Due esecutori, cambio di proprietario, file fuori quota assoluta, ricevuta valida o scaduta e contesa a un secondo. Nessun duplicato né pausa perpetua.

`src/anime/archive/worker.ts:258–304,419–424,508–538` · `src/storage/repositories/animeArchive.ts:1729–1777`

### A22 · Memoria automatica e cursori fuori ordine

**P1 · Statico · R6**

Il processo di ricostruzione storica viene pianificato anche se il mining periodico è disattivato. Topic indipendenti possono salvare il messaggio 100 dopo il 101 già passato al cursore di chat.

**Intervento.** Un’unica politica per mining e ricostruzione. Registrare gli eventi persistiti con deduplica per fonte e proiezione. Separare memoria privata, topic e conoscenza del gruppo con scadenze definite.

**Accettazione.** Disattivare il mining su chat senza checkpoint produce zero chiamate. Inserire 101 poi 100, riavviare e verificare una sola proiezione per fonte. La revoca prevale.

`src/main.ts:28–35,69–83,377–391` · `src/jobs/scheduler.ts:53` · `src/jobs/memoryMiningJob.ts:85–100` · `src/storage/repositories/chats.ts:202–225`

### A23 · Posta da tenere disabilitata fino ai controlli

**P1 · Condizionale · R7**

Il catalogo presenta email come non terminale. La lettura nei piani composti usa una casella globale, mentre l’invio controlla il permesso di installare capacità. La copia di audit SMTP senza IMAP può restare sospesa. Nessuna lettura live effettuata.

**Intervento.** Separare lettura, ricerca, bozza e invio per titolare e destinatario. Usare chat privata, conferma monouso e registro di invio con ricevuta. Ritentare l’audit indipendentemente da IMAP.

**Accettazione.** Mock SMTP e IMAP per titolare, altro utente, gruppo e piano composto. Zero letture non consentite, zero doppi invii a fronte di errore Mongo, copia recuperabile.

`src/companion/capabilities/catalog.ts:253–284` · `src/services/agentRuntime.ts:678–755` · `src/services/email.ts:217–300` · `src/jobs/scheduler.ts:110`

### A24 · Concorrenza tra partite e classifiche

**P1 · Statico · R6**

L’ingresso ordina per topic ma le partite sono selezionate per chat. Il salvataggio non verifica la versione e l’aggiornamento del punteggio è separato. Gli errori di creazione indici possono essere ignorati.

**Intervento.** Scegliere partita per topic, numero di turno e versione. Applicare una sola mossa per update e punteggi derivati da eventi univoci. Eliminare la griglia vecchia solo dopo la nuova ricevuta.

**Accettazione.** Due risposte contemporanee, una mossa ripetuta e un riavvio tra soluzione e punti producono stato e punteggio coerenti.

`src/telegram/bot.ts:51–64` · `src/games/cruciverba/repository.ts:18–50,131–142` · `src/games/paroliere/repository.ts:18–50,128–139`

### A25 · Rilascio, spegnimento e ripristino

**P1 · Statico · R5**

Lo stop attende lo scheduler prima di fermare l’ingresso e aspetta il recupero storico. L’unità osservata consente 120 s. Il backup esistente verifica file, ma manca una prova completa di ripristino con revoche, lavori e ricevute.

**Intervento.** Fermare prima nuove ammissioni, propagare un segnale e una scadenza unica. Rilasci immutabili. Ripristino in ambiente senza invii, applicando le revoche successive prima di riattivare i lettori.

**Accettazione.** Durante un lavoro lungo inviare SIGTERM in staging. Ripartenza senza duplicati. Ripristino controllato con indici, ultima revoca e misure dei tempi e dei dati persi.

`src/main.ts:393–428` · `src/jobs/scheduler.ts:166–172` · `scripts/backup-live-mongo.ts:160–181` · `docs/COMPANION_MEMORY.md:26–37`

### A26 · Embedding con provenienza incompleta

**P2 · Statico · R6**

Il provider passa fra modelli, il recupero verifica la dimensione ma non l’identità del modello. Due vettori lunghi 3.072 elementi possono appartenere a spazi diversi. L’avvio esegue inoltre migrazioni e ricerche per membro prima del polling.

**Intervento.** Salvare modello effettivo, versione e dimensione. Indici distinti, confronto solo nello stesso spazio, ricerca lessicale se manca compatibilità. Migrazioni a lotti con checkpoint fuori dal percorso di avvio.

**Accettazione.** Alternare modello principale e riserva con stessa dimensione. Nessun confronto incrociato. Confrontare precisione dei primi risultati, tempi di avvio e ripresa del backfill.

`src/providers/llm/openaiCompatible.ts:562–605` · `src/rag/embedder.ts:16–35` · `src/memory/vectorRetriever.ts:96–98` · `src/knowledge/knowledgeRetriever.ts:72–73` · `src/main.ts:148–203`

### A27 · Risposta vocale e rappresentazione del video

**P2 · Statico · R3**

Il percorso automatico considera vocale qualsiasi buffer audio, compreso quello estratto da video. Un rifiuto Telegram può interrompere il passaggio a testo. La sintesi esplicita può troncare il testo. Un riassunto visivo del link può finire in transcript.

**Intervento.** Usare il tipo sorgente, distinguere descrizione visiva e parlato, notificare tagli o sintetizzare a segmenti. Ripiegare sul testo solo per mancato invio certo.

**Accettazione.** Filmato muto senza parlato inventato. Test 599, 600 e 601 caratteri con soglia 600. Verificare un rifiuto certo e una consegna dubbia.

`src/telegram/handlers/message.ts:702–703,1274–1291` · `src/providers/voice/tts.ts:36` · `src/services/linkMedia.ts:1005–1048`

### A28 · La suite non misura la qualità semantica

**P2 · Riprodotto · R0**

Il test del corpus verifica 24 famiglie per 6 varianti, senza chiamare modelli. Il typecheck esteso ha rilevato 151 diagnostiche. Script obsoleti possono dare falsa sicurezza prima di una release.

**Intervento.** Aggiungere controllo tipi separato per strumenti e test, ridurre il debito per gruppo e impedire nuovi errori. Costruire valutazioni con esito atteso e strumenti fittizi.

**Accettazione.** Referti per revisione e modello, nessun nuovo errore, poi azzeramento. Separare test offline, trasporto, valutazione umana e affidabilità prolungata.

`tsconfig.json:23–26` · `tests/companionCorpusIntegrity.test.ts:4–31` · `scripts/smoke-integration.ts:31–119`
