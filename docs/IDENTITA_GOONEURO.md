# Passaggio agli ID Telegram

Prima del rilascio, esportare un backup verificato. Eseguire la verifica su una copia isolata con `MONGO_URI`, `MONGO_DB`, `ADMIN_HANDLES` e `ALLOWED_HANDLES` forniti dall’ambiente del processo. Lo script non carica file di configurazione e non avvia il bot.

```sh
node --import tsx scripts/identity-migration.ts --report /percorso/privato/candidati.json
```

Per impostazione predefinita il database è in sola lettura. Il terminale mostra soltanto conteggi ed esiti aggregati. Il file opzionale viene creato con permessi 0600, rifiuta la sovrascrittura e contiene ID candidati associati alla posizione nelle due liste, a partire da 1. Il campo `needsReview` include gli estremi dei blocchi non attribuibili automaticamente, compreso il nome storico. Verificarli con i titolari tramite un canale già noto, conservare il report fuori dal repository e cancellarlo dopo la verifica. Un candidato richiede almeno due archivi concordi e nessuna osservazione in conflitto. L'assenza di prove non dimostra l'identità di un titolare.

## Configurazione prima di attivare il bot

- Impostare `ADMIN_TELEGRAM_IDS` con gli ID numerici positivi verificati, separati da virgole. Controllare che sia presente almeno un operatore raggiungibile. Le concessioni dinamiche esistenti in `bot_admins` rimangono valide per ID. `ADMIN_HANDLES` serve per il contatto pubblico. In presenza di operatori configurati o di una lista storica, il candidato arresta l’avvio prima del polling se nessun ID amministrativo risulta valido e libero da ban. Il contatto pubblico non concede privilegi.
- Impostare `ALLOWED_TELEGRAM_IDS` per mantenere l'accesso ristretto. Una vecchia lista restrittiva `ALLOWED_HANDLES` senza ID impedisce l’avvio del candidato. L’asterisco equivale alla lista libera. Se entrambe sono vuote, questo filtro non limita gli utenti. Le approvazioni di chat e account rimangono separate.
- Preparare l'elenco dei ban attivi. Verificare i casi dubbi con i titolari e applicare i blocchi prima di riaprire l’accesso. I ban per solo nome non hanno più effetto. Gli ID non sono stampati nei log di migrazione.

## Trasferimento dei blocchi e importazione facoltativa dei consensi

A bot fermo, dopo aver esaminato il report, si possono importare blocchi e consensi storici con due opzioni indipendenti.

```sh
node --import tsx scripts/identity-migration.ts --apply-bans --apply-consents
```

Il comando inserisce soltanto record mancanti. Non concede mai privilegi, non sovrascrive decisioni per ID e non cancella le fonti. Scarta le associazioni dubbie. Fra alias dello stesso ID prevalgono le revoche e il blocco più lungo. Le revoche importate sono in attesa di pulizia alla partenza. Senza importazione dei consensi, o in caso di incertezza sulla storia dei nomi utente, richiedere un nuovo consenso Telegram. Le versioni del consenso e le revisioni proteggono il recupero dei dati. Le cancellazioni interrotte restano bloccanti fino al completamento.

Per i ban verificati manualmente creare un file JSON privato costituito da un array delle voci corrispondenti di `needsReview`. Conservare i campi `source`, `handle`, `from`, `until` e aggiungere a ciascuna voce il solo `telegramId` numerico positivo verificato. Applicare separatamente i ban con `--apply-bans --ban-decisions /percorso/privato/decisioni.json`. Una decisione non più corrispondente a un blocco pendente interrompe il trasferimento. Il comando lascia invariato il ban numerico già registrato. Se la sua durata è inferiore al blocco storico la migrazione resta sospesa e va verificata. Dopo aver verificato la durata, il comando registra in `legacy_ban_transfers` la ricevuta per quella specifica versione del blocco. Includere la raccolta nei backup con `bans`. Una successiva revoca per ID resta valida anche ripetendo il trasferimento.

## Verifiche prima della promozione o del rientro

Fornire alla verifica le stesse variabili di produzione per le liste, compresi gli ID verificati. Usare un database isolato aggiornato per la prova generale e ripetere i controlli in sola lettura prima del passaggio effettivo. I due comandi sono alternativi e rifiutano le opzioni di scrittura.

```sh
node --import tsx scripts/identity-migration.ts --check
node --import tsx scripts/identity-migration.ts --check-rollback
```

- `--check` richiede un operatore per ID non bannato, una lista numerica se quella storica è restrittiva e nessun ban attivo in attesa di trasferimento. Il candidato rifiuta il polling in presenza di ban storici ancora da classificare. Controllare anche la copertura di ciascun operatore e utente autorizzato nel rapporto privato. Verificare che un operatore sia effettivamente raggiungibile su Telegram.
- `--check-rollback` controlla soltanto il consenso. Blocca il rientro per una cancellazione pendente o un’accettazione storica in conflitto con una revoca per ID. La versione per ID revoca prima l’accesso, poi aggiorna gli alias verificati prima di cancellare i dati e di nuovo alla fine. In caso di interruzione, completare la pulizia con la versione per ID e rieseguire la verifica. La verifica del consenso da sola non certifica l’idoneità della versione storica per amministratori e ban.
- Il codice di uscita 2 indica un controllo bloccante. Il codice 1 indica un errore operativo. Entrambi richiedono di fermare il passaggio.

## Archivio delle approvazioni

Impostare `APPROVED_STORE_PATH` su un percorso assoluto persistente, esterno alle directory versionate. I percorsi relativi sono risolti rispetto alla radice che contiene `dist`. Prima di cambiare radice, conservare o trasferire il JSON e il file adiacente con suffisso `.initialized`. Se mancano entrambi il programma riconosce una prima installazione e applica i valori iniziali. In presenza del solo marcatore o di dati illeggibili l’avvio si ferma. Ripristinare la coppia verificata, senza cancellare il marcatore per forzare un nuovo avvio. Il processo conferma le modifiche solo dopo la sostituzione atomica del JSON. Mantenere un solo processo che scrive le approvazioni.

## Identità in uso

Il primo accesso accettato crea il profilo per ID, conserva gli intervalli degli alias e importa i contatori del mese dagli alias attribuibili. Un nome riutilizzato riceve un riferimento interno isolato. I contatori e i nuovi eventi usano `telegram:<id>`. Per annullare una distribuzione conservare le revoche e le scelte successive al backup, mantenere il controllo per ID e non riabilitare il vecchio controllo per nome. Verificare rinomina, collisione, ruolo amministrativo, blocchi e rifiuto prima di riaprire il traffico.

## Uso della memoria

- `/facts [@utente] [pagina]` mostra fino a cinque ricordi della chat e del topic correnti con data UTC, origine, eventuali ID dei messaggi, durata e comando di cancellazione. Le voci persistenti non hanno una scadenza automatica. Nei messaggi diretti il titolare vede anche i propri ricordi Companion dello stesso ambito. I profili Companion privati non sono pubblicati nel gruppo.
- `/forget <ID>` elimina un solo ricordo. Usa l'ID completo mostrato da `/facts`, incluso l'eventuale prefisso `personale:`. In risposta a un messaggio, `/forget` agisce sulla memoria derivata da quella fonte. Il controllo usa l'ID Telegram dell'autore. Un amministratore può gestire la lore del gruppo. `/clearfacts` cancella la lore personale nel topic corrente e, nel canale generale, anche il relativo profilo sociale.
- `/sessione privata` sospende lo storico per il proprio ID, solo in quella chat e in quel topic. La preferenza resta attiva fino a `/sessione normale` o revoca del consenso. `/sessione stato` mostra la scelta. È disponibile anche `/session private|normal|status`. La modalità risponde soltanto al testo diretto, senza strumenti, allegati o memoria conversazionale. Le risposte sono visibili nella chat Telegram. Il testo corrente è inviato al modello. La coda tecnica contiene il messaggio durante l'elaborazione e lo rimuove al termine. Restano le ricevute di consegna, identificatori opachi delle fonti da escludere, la preferenza e i dati di consumo. L'opzione non elimina lo storico precedente.

## Ricostruzione e manutenzione

`MEMORY_MINING_ENABLED=false` disabilita sia le estrazioni periodiche sia la ricostruzione automatica via modello. `LEGACY_MAINTENANCE_ENABLED=false` disabilita il passaggio locale sui fatti storici e sulle presenze. Il passaggio viene eseguito dopo l'avvio del polling. Riprende da `maintenance_checkpoints` a lotti di 100 record. La pulizia di una revoca interrotta ha precedenza sull'avvio dei lettori.

Le ricerche semantiche confrontano soltanto vettori con modello effettivo, versione e dimensione uguali. Per i dati precedenti rimane disponibile la ricerca lessicale. Lo script `scripts/backfillEmbeddings.ts` effettua una richiesta di verifica al provider e riprende dalle righe ancora incompatibili, a lotti di 64. Si ferma se cambia modello durante il lavoro, se il provider non risponde o se il lotto non avanza. Ogni aggiornamento verifica che la fonte sia ancora attuale.

Per verificare le integrazioni su dati sintetici, impostare `GOONEURO_TEST_MONGOD` sul percorso assoluto di un eseguibile locale e lanciare `vitest run tests/identityAndRoundsMongo.test.ts --maxWorkers=1 --minWorkers=1`. I test avviano un server su loopback con una directory temporanea, verificano il percorso assegnato e lo rimuovono al termine. Non utilizzano la stringa di connessione dell'applicazione.
