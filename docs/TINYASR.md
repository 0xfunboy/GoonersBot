# TinyASR e Whisper in Gooneuro

Per i vocali italiani conviene provare `STT_ENGINE=auto` con entrambi i motori locali. Sul campione italiano letto TinyASR ha ridotto gli errori e il tempo di risposta. Sulle voci sintetiche brevi e multilingue Whisper base ha riconosciuto più parole. I risultati qui sotto riguardano il server di prova. Restano da misurare i messaggi spontanei in ambienti rumorosi e il cambio di lingua nella stessa frase.

## Installazione

Il [progetto TinyASR](https://github.com/dkaraush/tinyasr) fornisce il riconoscitore Rust. I [modelli Telegram](https://huggingface.co/TelegramMessenger/TinyASR) sono divisi in pacchetti per lingua e variante. Quello con l'italiano occupa circa 30,7 MiB compressi e comprende inglese, spagnolo e portoghese. La configurazione provata include anche russo e ucraino. La directory completa con i due pacchetti, Silero VAD, TinyLID ed eseguibile occupa circa 84 MiB su Linux x86-64.

Servono FFmpeg, Python 3.9 o successivo, curl, un linker di sistema e un compilatore Rust recente con edizione 2024. Prova eseguita con rustc 1.101.0. Dalla radice del progetto, con l'account che eseguirà il bot, scegliere i pacchetti e installare in una directory nuova.

```bash
python3 scripts/setup-tinyasr.py --list-packs
python3 scripts/setup-tinyasr.py --packs en-ru-uk
```

Senza `--packs` viene installato solo il pacchetto base `en-es-it-pt` con i due modelli ausiliari. Per aggiungere lingue a un'installazione esistente usare per esempio `--output vendor/tinyasr-v2 --packs en-ru-uk fr-de` e puntare `TINYASR_DIR` alla nuova directory. L'installer lascia intatte le directory già popolate. Per Whisper locale rimane disponibile `scripts/setup-voice.sh`.

Le revisioni e i valori SHA-256 sono in [manifest.json](../scripts/tinyasr/manifest.json). Il programma controlla dimensione e hash prima della decompressione e della compilazione, copia la licenza e pubblica il risultato con una rinomina atomica. Con `--cache DIR` legge soltanto file già scaricati in `DIR/up/LICENSE`, `DIR/up/src/` e gli archivi `DIR/*.gz`. La compilazione usa direttamente rustc. Il bot non scarica modelli all'avvio o durante una richiesta. Le directory di lavoro e i modelli in `vendor/` restano fuori da Git.

## Configurazione e comportamento

```dotenv
STT_ENABLED=true
STT_ENGINE=auto
STT_LANGUAGE=auto
TINYASR_DIR=vendor/tinyasr
FFMPEG_BIN=/usr/bin/ffmpeg
STT_THREADS=4
STT_TIMEOUT_MS=60000
```

L'abilitazione resta disattivata per impostazione iniziale. Il controllo di accesso per chat, il consenso delle persone coinvolte e le quote continuano ad applicarsi. L'impostazione `STT_ENGINE` seleziona il programma locale e `STT_LANGUAGE` imposta la lingua. La selezione vale al caricamento della configurazione.

| Motore | Comportamento |
|---|---|
| `auto` | Usa TinyASR quando è installato. Usa Whisper locale quando TinyASR è assente, quando manca il pacchetto della lingua rilevata o quando TinyLID assegna alla lingua un punteggio inferiore a 0,55. L'ultimo caso riguarda il rilevamento automatico e presuppone che Whisper sia disponibile. |
| `tinyasr` | Richiede l'installazione TinyASR. Segnala una lingua assente e avvisa se il riconoscimento della lingua è incerto. |
| `whisper` | Usa soltanto whisper.cpp con i percorsi `WHISPER_BIN` e `WHISPER_MODEL`. Consente il ritorno immediato alla configurazione precedente al successivo avvio. |

Il punteggio di TinyLID riguarda la lingua della finestra. Non misura la precisione delle parole. La soglia è prudenziale e richiede convalida su vocali spontanei. Un secondo tentativo locale richiede un nuovo controllo di autorizzazione. In modalità automatica, se TinyASR non trova parlato, si consulta Whisper una volta quando il PCM contiene energia sostenuta con ampiezza variabile e attraversamenti dello zero compatibili con la voce. Il filtro è euristico. Silenzio digitale, tono costante, errori del processo, dati malformati, revoca e scadenza non attivano il secondo passaggio. Resta valido il limite di tempo originale. La richiesta conta una sola volta nella quota. La modalità esterna richiede una richiesta esplicita sul proprio vocale originale in chat privata.

Rispondere con `/stt` per il riconoscimento automatico se configurato, `/stt it srt` per i sottotitoli italiani, `/trascrivi en txt` per testo inglese o `/stt 00:08` per il passaggio a otto secondi. Le lingue selezionabili nel comando sono `it`, `en`, `es`, `pt`, `ru`, `uk` e `auto`. Altri pacchetti possono essere usati dal rilevamento automatico. `/pannello` mostra la disponibilità e il motore principale.

Il processo nativo riceve PCM mono a 16 kHz su standard input. Il file originale viene scritto in una directory temporanea privata e rimosso alla fine del lavoro. Whisper può creare file temporanei nella stessa directory. I sottotitoli usano i tempi reali del motore. I lavori in coda conservano temporaneamente i segmenti e la versione del motore. Svuotare la coda prima di cambiare versione, perché la ripresa rifiuta una configurazione incompatibile. Per tornare indietro ripristinare il percorso precedente o impostare `STT_ENGINE=whisper` e verificare `/pannello` al successivo avvio.

## Prove del 30 dicembre 2026

Lingua automatica, file OGG/Opus, due processi concorrenti con due thread ciascuno sullo stesso host. Il tasso di errore per parola (WER) divide sostituzioni, inserimenti e omissioni per il numero di parole di riferimento. Il confronto usa sequenze di lettere o numeri in minuscolo e distingue cifre da numeri scritti in lettere. Le risposte vuote e le lingue non supportate contano come omissioni. Il p95 comprende decodifica e avvio dei processi locali. Con 12 esempi corrisponde al valore massimo osservato.

| Campione | Motore | Errori / parole | WER | p95 |
|---|---|---:|---:|---:|
| Italiano letto | TinyASR | 12 / 264 | 4,55% | 1,46 s |
| Italiano letto | Whisper base | 53 / 264 | 20,08% | 8,35 s |
| Italiano letto | Auto | 12 / 264 | 4,55% | 1,37 s |
| Sintesi multilingue | TinyASR | 180 / 231 | 77,92% | 1,01 s |
| Sintesi multilingue | Whisper base | 108 / 231 | 46,75% | 11,47 s |
| Sintesi multilingue | Auto | 125 / 231 | 54,11% | 7,27 s |

- **Italiano letto.** Primi 12 WAV in ordine di archivio nel test italiano di [Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/it_it), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Durata complessiva 141,66 s. Conversione individuale con FFmpeg in OGG mono libopus, riferimento dalla terza colonna di `test.tsv` abbinato per nome file. Il percorso automatico ha scelto TinyASR 12 volte su 12. Il campione è piccolo e FLEURS compare anche nella valutazione pubblica del modello.
- **Sintesi multilingue.** Parte `holdout` di [synthetic-speech.py](../scripts/synthetic-speech.py) con 21 frasi italiane, 3 inglesi, 3 spagnole e 3 silenzi. Tutti i silenzi riconosciuti. TinyASR da solo ha restituito 17 lingue non disponibili e due omissioni per mancato rilevamento del parlato. Questo riduce anche il tempo misurato. In modalità automatica non sono rimaste lingue non supportate, ma cinque frasi sono risultate prive di parlato. Sulle sole 21 clip italiane con lingua forzata il WER di TinyASR è stato 58,62% a fronte del 45,98% del precedente controllo Whisper.
- **Registrazione lunga.** I primi sei esempi italiani concatenati e ricodificati presentavano discontinuità nei tempi dei pacchetti. Il vecchio taglio di FFmpeg si fermava a 29,988 s. Contando i campioni dopo il ricampionamento, il controllo completo e quello interrotto e ripreso a 30 s producono gli stessi 16 segmenti in tre finestre, con esportazioni SRT e VTT. I 42 file singoli producono PCM identico prima e dopo la correzione.

### Ripetere il confronto

In una directory di prova con i motori installati e senza configurazione di produzione, indicare un percorso nuovo. Il generatore richiede libespeak-ng e FFmpeg. Il valutatore stampa soltanto metriche aggregate. Leggere la riga `holdout` per il confronto sintetico e mantenere separata quella `dev`.

```bash
python3 scripts/synthetic-speech.py /tmp/gooneuro-voci
pnpm evaluate:speech /tmp/gooneuro-voci tinyasr auto
pnpm evaluate:speech /tmp/gooneuro-voci vendor/models/ggml-base.bin auto
pnpm evaluate:speech /tmp/gooneuro-voci auto auto
```

Per altre prove usare solo materiale autorizzato. La directory contiene i file audio e `manifest.json`, un array di record del tipo `{"file":"000.ogg","language":"it","text":"Frase di riferimento","split":"holdout"}`. Le registrazioni di valutazione e le relative trascrizioni non sono distribuite in questo repository.

## Verifica successiva del recupero locale

Sullo stesso insieme sintetico di verifica descritto sopra, il secondo controllo in modalità automatica con lingua italiana ha recuperato 8 frasi su 21 che prima risultavano silenziose. Dei 21 esiti, 18 risultano accettati e 3 incerti. Gli errori lessicali sono passati da 102 a 73 su 174 parole. Con lingua automatica sui 27 esempi parlati multilingue sono rimaste 3 omissioni invece di 5, con 113 errori su 231 parole. I tre silenzi sono rimasti silenzi. Il campione è stato riutilizzato per confrontare la modifica e richiede convalida su parlato spontaneo indipendente. Sul server condiviso il secondo passaggio può aumentare la latenza.
