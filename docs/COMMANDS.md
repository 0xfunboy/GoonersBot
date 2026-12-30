# GoonersBot command reference

> GENERATED FILE — update `src/telegram/handlers/commands/helpCatalog.ts` or the command registry, then run `pnpm docs:commands`.

Static commands: **67**. Capability Forge may install additional dynamic commands at runtime; use `/capabilities` for built-in readiness and installed recipes.

Access model: `admin` means group administrator **or** bot admin; `bot admin` means either a bootstrap/root ID from `ADMIN_TELEGRAM_IDS` or a runtime grant persisted by immutable Telegram user ID; `learn admin` means bot admin or an immutable local-development admin ID. Except for `/start`, `/tos`/`/terms`, and `/help`, commands also pass through the approval gate.

Anime note: `/anime` is the release/catalog command. AnimeUnity/HentaiSaturn availability, single-episode rehost, and current-season bulk rehost are natural-language `anime_archive` actions rather than separate slash commands. Archive delivery preserves the source and enforces one episode = one Telegram file.

## Italiano

Riferimento completo dei comandi statici registrati da GoonersBot. Le sintassi e gli alias qui sotto sono generati dalla stessa codebase usata dal runtime.

### Chat e configurazione

#### `/pannello`

Controlla voce, media, memoria, automazioni e quote del gruppo.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/panel`

#### `/start`

Riattiva GoonersBot nella chat. Richiede un admin della chat o un bot admin configurato.

- **Accesso:** admin
- **Alias registrati:** `/avvia`

#### `/stop`

Mette GoonersBot in stato stopped nella chat; i normali turni non vengono più gestiti finché non usi /start.

- **Accesso:** admin
- **Alias registrati:** `/ferma`

#### `/addmode <descrizione>`

Crea una modalità custom per questa chat; il nome viene derivato dalla prima frase della descrizione.

- **Accesso:** admin
- **Alias registrati:** `/aggiungimodalita`

#### `/agenda [vedi|ics|annulla]`

In privato mostra i promemoria personali, esporta la prossima occorrenza in un file ICS o annulla.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/calendario`, `/calendar`

#### `/autoengage`

Attiva/disattiva le risposte spontanee quando il bot non viene menzionato direttamente; restano soggette alle quote della chat.

- **Accesso:** admin
- **Alias registrati:** `/autointerventi`

#### `/autopost [stato|orari|preferisci|escludi]`

Attiva/disattiva i post autonomi periodici di news della chat (separato dalle immagini generate).

- **Accesso:** admin
- **Alias registrati:** `/autopubblica`

#### `/conversationtracker`

Attiva/disattiva il tracking passivo della conversazione usato per contesto e memoria di lavoro della chat.

- **Accesso:** admin
- **Alias registrati:** `/tracciaconversazione`

#### `/deletemode`

Apre la tastiera delle modalità della chat che possono essere eliminate.

- **Accesso:** admin
- **Alias registrati:** `/eliminamodalita`

#### `/imageautopost`

Attiva/disattiva la pubblicazione autonoma di immagini generate in questa chat (indipendente da /autopost).

- **Accesso:** admin
- **Alias registrati:** `/autoimmagini`, `/imgautopost`

#### `/language`

Apre il selettore lingua della chat. Le risposte localizzate seguono la lingua salvata per la chat.

- **Accesso:** admin
- **Alias registrati:** `/lingua`

#### `/lavori`

Mostra gli ultimi otto lavori in background in questo topic. Apri i dettagli, metti in pausa, riprendi o annulla il lavoro selezionato.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/tasks`

#### `/linkmedia`

Attiva/disattiva il rehost automatico dei link media supportati pubblicati in chat. Non controlla l’archive anime, che ha un percorso separato.

- **Accesso:** admin
- **Alias registrati:** `/medialink`

#### `/mode [info|list|preview|undo|length|edit ...]`

Apre la tastiera delle modalità (admin) oppure mostra e modifica le istruzioni: /mode info [nome], /mode list, /mode edit <nome> | <istruzioni> (admin).

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/modalita`

#### `/modedesc [nome]`

Mostra chi ha creato/modificato/attivato una modalità (attiva o per nome), quando e le sue istruzioni.

- **Accesso:** utente/chat approvata
- **Alias registrati:** —

#### `/reset`

Azzera la memoria della conversazione corrente. Non cancella lore/fatti persistenti: per quelli usa /clearfacts o /forget.

- **Accesso:** admin
- **Alias registrati:** `/reimposta`

#### `/tos | /terms`

Mostra i termini con pulsanti per accettare o revocare. È disponibile anche prima dell’approvazione; il prompt scade dopo circa un minuto.

- **Accesso:** chiunque
- **Alias registrati:** `/terms`, `/termini`

#### `/help [it|en|es]`

Mostra il riferimento completo dei comandi registrati. Senza argomento usa IT/EN/ES della chat (altre lingue cadono su EN); it/en/es forza solo la lingua dell’help.

- **Accesso:** chiunque
- **Alias registrati:** `/aiuto`

### Memoria e community

#### `/clearfacts [@utente]`

Scade/cancella la memoria persistente del soggetto e dimentica anche il relativo profilo sociale. Puoi farlo su te stesso; sugli altri serve admin.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/cancellafatti`

#### `/cruciverba [nuova tema|1O parola|indizio|top|stop]`

Cruciverba AI con griglia JPG, definizioni O/V e classifica. /c nuova --coop --auto · /c entra · /c esci · /c squadra.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/c`

#### `/facts [@utente] [pagina]`

Mostra data, fonte, durata e ID dei ricordi di questo topic. Solo gli amministratori possono consultare la lore di un altro utente.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/fatti`, `/memory`, `/memoria`

#### `/forget (in reply) | /forget <memoryId>`

Rispondi a un messaggio per dimenticarne i ricordi o usa l’ID di /facts per cancellarne uno. Per i ricordi altrui serve un amministratore.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/dimentica`, `/cancella`, `/scorda`

#### `/halloffame`

Compila la Hall of Fame del gruppo: le migliori perle, citazioni memorabili e deliri della community.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/bestof`, `/perle`, `/topquotes`

#### `/introduce <chi sei>`

Salva una tua auto-presentazione come lore durevole di tipo ruolo, attribuita al tuo handle.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/presentati`

#### `/lore`

Mostra fino a 5 elementi di lore attiva più rilevanti per il gruppo.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/storia`

#### `/paroliere [lettera|parola|indizio|top|stop]`

Gioco del Paroliere con parole AI non ripetitive, indizi e classifica. /p nuova --coop --auto · /p entra · /p esci · /p squadra.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/p`

#### `/progetto [crea|rinomina|aggiungi|lista|cerca|rimuovi|elimina]`

Un progetto personale per topic. Usa /progetto crea Titolo, poi rispondi a un messaggio tuo o del bot con /progetto aggiungi file 7g. Puoi scegliere messaggio, file, fonte, promemoria o risultato. Cerca per tipo, titolo o ID. Rimuovi con /progetto rimuovi ID. Salva solo i riferimenti.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/project`, `/proyecto`

#### `/sessione [privata|normale|stato]`

Attiva la modalità senza storico per te in questo topic. Solo testo diretto, nessuna memoria o strumento. Il messaggio passa al modello. Restano preferenza, ricevute tecniche e consumi.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/session`

#### `/community`

Mostra una sintesi privacy-safe della memoria sociale: copertura membri attivi, facet, running joke/norme e temi pubblici, senza score relazionali privati.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/social`, `/comunita`

### Media e AI

#### `/disegna <prompt>`

Come /genera, ma forza il profilo/brief manga mantenendo il routing e i controlli media normali.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/draw`, `/sketch`, `/manga`, `/illustra`

#### `/genera <prompt>`

Genera un’immagine originale dal prompt usando il planner immagini e il backend disponibile; consuma la quota immagini della chat.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/image`, `/img`, `/generate`, `/foto`, `/pic`, `/picture`

#### `/generavideo <prompt>`

Genera un breve video text-to-video, lo prepara per Telegram e lo invia in chat. È soggetto a quota e rate limit del provider video.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/video`, `/genvideo`, `/generavideo`, `/vid`, `/clip`, `/animazione`, `/genclip`

#### `/gif [ricerca|rotante|reverse|in risposta]`

Cerca e invia GIF animate, crea GIF rotanti da immagini (gif rotante) o converte video in GIF.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/g`

#### `/news [anteprima|novità]`

Pubblica una notizia RSS con fonte. Anteprima lascia libero l’articolo. Novità riepiloga i post confermati nel topic.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/nuovo`, `/notizie`

#### `/play <brano o URL> | reply + /play`

Cerca il brano su YouTube (o usa un URL), estrae l’audio entro il limite configurato e lo invia come nota vocale. Senza argomenti usa il testo citato.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/suona`, `/riproduci`, `/reproduce`, `/music`, `/musica`, `/song`, `/brano`

#### `/posta elenco|leggi|cerca|bozza|conferma|annulla`

Leggi la posta o prepara una bozza privata. Conferma entro 10 minuti. Solo il titolare della casella.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/mail`

#### `/sing <brano o URL> | reply + /sing`

Stesso motore di /play, con alias orientati alle richieste musicali/cantate.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/canta`, `/cantami`, `/cantame`

#### `/translate <lingua> (in reply)`

Traduce il testo del messaggio citato nella lingua richiesta, rilevando automaticamente la lingua sorgente e preservando tono, slang e volgarità.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/traduci`, `/trad`, `/trans`

#### `/trascrivi [it|en|es|pt|ru|uk|auto] [txt|srt|vtt|mm:ss]`

Rispondi a un vocale, audio o video fino a 20 MiB. Trascrizione locale con lingua e avviso di incertezza. I sottotitoli richiedono tempi reali. Solo in privato, /trascrivi remoto invia al fornitore esterno il tuo vocale originale.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/stt`, `/transcribe`

#### `/vision + foto/video oppure in reply`

Analizza una foto allegata/citata o un frame estratto da un video e restituisce la descrizione del modello vision.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/visione`

#### `/voice (in reply o da solo)`

Legge per intero il messaggio o la didascalia a cui rispondi in un unico vocale. Senza risposta legge l’ultimo messaggio disponibile nel topic.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/voce`

### Anime

#### `/anime <titolo>`

Interroga il catalogo anime per stato/uscite e prossimo episodio. Non prova che un episodio sia scaricabile: il rehost AnimeUnity/HentaiSaturn è un’action naturale separata.

- **Accesso:** utente/chat approvata
- **Alias registrati:** —

#### `/follow <titolo>`

Segue una serie in questa chat/topic e abilita le notifiche quando un nuovo episodio viene osservato dalle sorgenti supportate.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/segui`

#### `/following`

Elenca tutte le serie seguite nella chat e, quando disponibile, l’ultimo episodio già notificato.

- **Accesso:** utente/chat approvata
- **Alias registrati:** —

#### `/unfollow <titolo>`

Rimuove dalla chat la sottoscrizione alla serie indicata.

- **Accesso:** utente/chat approvata
- **Alias registrati:** —

### Stato e diagnostica

#### `/botinfo`

Mostra identità pubblica, autore e tecnologia dichiarata del progetto; esclude credenziali ed endpoint operativi sensibili.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/aboutbot`, `/infobot`, `/status`, `/info`

#### `/capabilities`

Mostra le capacità naturali eseguibili, la readiness runtime e le recipe persistenti installate dal Capability Forge.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/skills`, `/capacita`

#### `/id [@utente|telegram-id] oppure reply + /id`

Mostra l’identità Telegram deterministica in YAML: ID numerico raw, username e nome. Senza argomento mostra te stesso; in reply usa l’autore citato. Non usa LLM.

- **Accesso:** utente/chat approvata
- **Alias registrati:** —

#### `/models`

Mostra il catalogo live di GemRouter con disponibilità, permessi e quote residue più i ruoli locali configurati (con fallback locale se il gateway non risponde), senza endpoint, API key o altri segreti.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/modelli`

#### `/quota`

Mostra piano, quote e consumi interni correnti della chat senza spendere un turno conversazionale LLM.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/quotas`, `/quote`

#### `/usage`

Mostra il consumo personale registrato nel periodo e il relativo limite utente.

- **Accesso:** utente/chat approvata
- **Alias registrati:** `/utilizzo`

### Amministrazione e sviluppo

#### `/admin @utente | reply + /admin`

Bot-admin only. Promuove un utente a bot admin persistendo l’autorità sul Telegram user ID immutabile; username/nome restano solo metadata.

- **Accesso:** bot admin
- **Alias registrati:** —

#### `/admins`

Bot-admin only. Elenca root admin bootstrap e grant runtime persistite per Telegram user ID.

- **Accesso:** bot admin
- **Alias registrati:** —

#### `/approve [id]`

Bot-admin only. Approva una chat o un utente: ID negativo = chat, positivo = utente; approvare una chat la avvia e abilita anche il tracking conversazione, mentre autoengage resta opt-in. Senza ID dentro un gruppo approva la chat corrente.

- **Accesso:** bot admin
- **Alias registrati:** `/approva`

#### `/approved`

Bot-admin only. Elenca chat e utenti approvati e, per le chat, mostra anche stato membership/audit e started/stopped.

- **Accesso:** bot admin
- **Alias registrati:** `/approvati`

#### `/ban @utente [secondi] | reply + /ban [secondi]`

Bot-admin only. Banna un handle direttamente o l’autore del messaggio citato; la durata è opzionale, 0 significa permanente.

- **Accesso:** bot admin
- **Alias registrati:** `/banna`

#### `/brain`

Admin debug: mostra in forma leggibile l’ultimo turno del brain (scene, Cortex, tool, piano, fonti, memoria, stile). Richiede BRAIN_DEBUG_ENABLED.

- **Accesso:** admin
- **Alias registrati:** `/cervello`

#### `/debuglast`

Admin debug: restituisce un dump JSON compatto dell’ultimo turno del brain, troncato per Telegram. Richiede BRAIN_DEBUG_ENABLED.

- **Accesso:** admin
- **Alias registrati:** `/debugultimo`

#### `reply + /del`

Admin only. Cancella il messaggio del bot a cui rispondi ed elimina il comando stesso per tenere pulita la chat.

- **Accesso:** admin
- **Alias registrati:** —

#### `/learn <richiesta> | status [job] | code <obiettivo> | diff <job> [pagina] | apply <job> <sha12> | cancel <job>`

Learn-admin only. Ricerca/installa capacità read-only oppure avvia sviluppo locale revisionabile. I job codice si controllano con status/diff, si applicano solo con hash esplicito e non fanno deploy/restart live.

- **Accesso:** learn admin
- **Alias registrati:** `/impara`

#### `/nsfw [off|base|smart|on]`

Mostra o cambia il routing NSFW della chat: off disabilita il modello NSFW, base lo usa per tutta la chat, smart decide per messaggio; on è alias di base.

- **Accesso:** admin
- **Alias registrati:** —

#### `/profile [free|plus|pro]`

Solo gruppi/admin. Senza argomento mostra il piano quote e i contatori; con free, plus o pro cambia il piano della chat.

- **Accesso:** admin
- **Alias registrati:** `/plan`, `/piano`, `/groupplan`, `/groupquota`, `/profilo`

#### `/setfact [@utente] <fatto/lore>`

Inserisce manualmente lore persistente. Con @utente la associa a quella persona; senza handle la salva come lore del gruppo.

- **Accesso:** admin
- **Alias registrati:** `/impostafatto`, `/remember`, `/ricorda`

#### `/socialstatus`

Admin diagnostics della memoria sociale: conteggi e lifecycle di facet, relazioni, joke, norme e versione; non espone i punteggi relazionali privati.

- **Accesso:** admin
- **Alias registrati:** `/communitystatus`, `/statosociale`

#### `/unadmin @utente | reply + /unadmin`

Bot-admin only. Revoca una grant runtime basata su Telegram ID. I root admin bootstrap definiti in ADMIN_TELEGRAM_IDS non sono revocabili da Telegram.

- **Accesso:** bot admin
- **Alias registrati:** —

#### `/unapprove [id]`

Bot-admin only. Revoca un’approvazione usando le stesse regole ID di /approve; senza ID in gruppo agisce sulla chat corrente.

- **Accesso:** bot admin
- **Alias registrati:** `/disapprova`

#### `/unban @utente | reply + /unban`

Bot-admin only. Revoca il ban di un handle indicato o dell’autore del messaggio in reply.

- **Accesso:** bot admin
- **Alias registrati:** `/sbanna`

## English

Complete reference for the static commands registered by GoonersBot. Syntax and aliases below are generated from the same codebase used at runtime.

### Chat & configuration

#### `/panel`

Check voice, media, memory, posting and group limits.

- **Access:** approved user/chat
- **Registered aliases:** `/panel`

#### `/start`

Wake GoonersBot in the current chat. Requires a group admin or configured bot admin.

- **Access:** admin
- **Registered aliases:** `/avvia`

#### `/stop`

Put GoonersBot in the stopped state for this chat; normal turns stay disabled until /start.

- **Access:** admin
- **Registered aliases:** `/ferma`

#### `/addmode <description>`

Create a custom mode for this chat; its name is derived from the first sentence of the description.

- **Access:** admin
- **Registered aliases:** `/aggiungimodalita`

#### `/calendar [preview|ics|cancel]`

In private chat, preview a reminder, export its next occurrence as ICS or cancel it.

- **Access:** approved user/chat
- **Registered aliases:** `/calendario`, `/calendar`

#### `/autoengage`

Toggle spontaneous replies when the bot is not directly addressed; group quotas still apply.

- **Access:** admin
- **Registered aliases:** `/autointerventi`

#### `/autopost [stato|orari|preferisci|escludi]`

Toggle scheduled autonomous news posts for the chat (separate from generated images).

- **Access:** admin
- **Registered aliases:** `/autopubblica`

#### `/conversationtracker`

Toggle passive conversation tracking used for chat context and working memory.

- **Access:** admin
- **Registered aliases:** `/tracciaconversazione`

#### `/deletemode`

Open the keyboard of chat modes that can be deleted.

- **Access:** admin
- **Registered aliases:** `/eliminamodalita`

#### `/imageautopost`

Toggle scheduled autonomous generated-image posts for this chat (independent from /autopost).

- **Access:** admin
- **Registered aliases:** `/autoimmagini`, `/imgautopost`

#### `/language`

Open the chat-language picker. Localized responses follow the language stored for the chat.

- **Access:** admin
- **Registered aliases:** `/lingua`

#### `/tasks`

Show your last eight background tasks in this topic. View details, pause, resume or cancel the selected task.

- **Access:** approved user/chat
- **Registered aliases:** `/tasks`

#### `/linkmedia`

Toggle automatic rehosting of supported media links posted in chat. Anime archive delivery uses a separate path.

- **Access:** admin
- **Registered aliases:** `/medialink`

#### `/mode [info|list|preview|undo|length|edit ...]`

Open the mode picker (admin), inspect instructions with /mode info [name] or /mode list, or update a custom mode with /mode edit <name> | <instructions> (admin).

- **Access:** approved user/chat
- **Registered aliases:** `/modalita`

#### `/modedesc [name]`

Show who created/edited/activated a mode (active or by name), when it happened, and what is configured.

- **Access:** approved user/chat
- **Registered aliases:** —

#### `/reset`

Reset the current conversation memory. It does not erase durable lore/facts; use /clearfacts or /forget for those.

- **Access:** admin
- **Registered aliases:** `/reimposta`

#### `/terms | /tos`

Show the terms with accept/revoke buttons. Available even before approval; the prompt expires after about one minute.

- **Access:** anyone
- **Registered aliases:** `/terms`, `/termini`

#### `/help [it|en|es]`

Show the complete registered-command reference. With no argument it follows an IT/EN/ES chat language (other languages fall back to EN); it/en/es overrides only help.

- **Access:** anyone
- **Registered aliases:** `/aiuto`

### Memory & community

#### `/clearfacts [@user]`

Expire the subject’s durable memory and forget the related social profile too. You can clear yourself; clearing others requires admin.

- **Access:** approved user/chat
- **Registered aliases:** `/cancellafatti`

#### `/cruciverba [new theme|1O word|hint|top|stop]`

AI crossword with JPG grid, O/V clues and leaderboard. /c nuova --coop --auto · /c entra · /c esci · /c squadra.

- **Access:** approved user/chat
- **Registered aliases:** `/c`

#### `/facts [@user] [page]`

Show date, source, retention and ID for memories in this topic. Only administrators can view another member’s lore.

- **Access:** approved user/chat
- **Registered aliases:** `/fatti`, `/memory`, `/memoria`

#### `/forget (as reply) | /forget <memoryId>`

Reply to forget memories from a message or pass an ID from /facts to erase one memory. Removing another person’s lore requires an administrator.

- **Access:** approved user/chat
- **Registered aliases:** `/dimentica`, `/cancella`, `/scorda`

#### `/halloffame`

Compile the group Hall of Fame: top highlights, memorable quotes, and comic community awards.

- **Access:** approved user/chat
- **Registered aliases:** `/bestof`, `/perle`, `/topquotes`

#### `/introduce <who you are>`

Store your self-introduction as durable role lore attached to your handle.

- **Access:** approved user/chat
- **Registered aliases:** `/presentati`

#### `/lore`

Show up to 5 top active group-lore items.

- **Access:** approved user/chat
- **Registered aliases:** `/storia`

#### `/paroliere [letter|word|hint|top|stop]`

Paroliere word game with non-repeating AI words, hints and leaderboard. /p nuova --coop --auto · /p entra · /p esci · /p squadra.

- **Access:** approved user/chat
- **Registered aliases:** `/p`

#### `/project [new|rename|add|list|find|remove|delete]`

One personal project per topic. Use /project new Title, then reply to your own message or the bot using /project add file 7d. Choose message, file, source, reminder or result. Search by type, title or ID. Use /project remove ID. Only references are stored.

- **Access:** approved user/chat
- **Registered aliases:** `/project`, `/proyecto`

#### `/session [private|normal|status]`

Turn off history for yourself in this topic. Direct text only, without memory or tools. The model receives your message. Settings, delivery receipts and usage counts remain.

- **Access:** approved user/chat
- **Registered aliases:** `/session`

#### `/community`

Show a privacy-safe social-memory summary: active-member coverage, facets, running jokes/norms, and public themes, without private relationship scores.

- **Access:** approved user/chat
- **Registered aliases:** `/social`, `/comunita`

### Media & AI

#### `/draw <prompt>`

Like /image, but forces the manga profile/brief while keeping normal media routing and checks.

- **Access:** approved user/chat
- **Registered aliases:** `/draw`, `/sketch`, `/manga`, `/illustra`

#### `/image <prompt>`

Generate an original image from the prompt using the image planner and available backend; spends the chat image quota.

- **Access:** approved user/chat
- **Registered aliases:** `/image`, `/img`, `/generate`, `/foto`, `/pic`, `/picture`

#### `/video <prompt>`

Generate a short text-to-video clip, prepare it for Telegram, and send it to chat. Subject to quota and video-provider rate limits.

- **Access:** approved user/chat
- **Registered aliases:** `/video`, `/genvideo`, `/generavideo`, `/vid`, `/clip`, `/animazione`, `/genclip`

#### `/gif [search|spin|reverse|in reply]`

Search and send animated GIFs, create spinning GIFs from images, or convert videos to GIFs.

- **Access:** approved user/chat
- **Registered aliases:** `/g`

#### `/news [preview|novita]`

Post a sourced RSS story, preview it or use novita for confirmed posts in this topic.

- **Access:** approved user/chat
- **Registered aliases:** `/nuovo`, `/notizie`

#### `/play <track or URL> | reply + /play`

Search YouTube for the track (or use a URL), extract audio within the configured limit, and send a voice note. With no args it uses replied text.

- **Access:** approved user/chat
- **Registered aliases:** `/suona`, `/riproduci`, `/reproduce`, `/music`, `/musica`, `/song`, `/brano`

#### `/mail elenco|leggi|cerca|bozza|conferma|annulla`

Confirm or cancel a private draft within 10 minutes. Mailbox owner only.

- **Access:** approved user/chat
- **Registered aliases:** `/mail`

#### `/sing <track or URL> | reply + /sing`

Same engine as /play, with aliases phrased for song/singing requests.

- **Access:** approved user/chat
- **Registered aliases:** `/canta`, `/cantami`, `/cantame`

#### `/translate <language> (as reply)`

Translate the replied message into the requested language, auto-detecting the source language while preserving tone, slang, and vulgarity.

- **Access:** approved user/chat
- **Registered aliases:** `/traduci`, `/trad`, `/trans`

#### `/transcribe [it|en|es|pt|ru|uk|auto] [txt|srt|vtt|mm:ss]`

Reply to a voice note, audio or video up to 20 MiB for a local transcript with language and uncertainty warnings. Subtitles require real timestamps. In private chat only, /transcribe remote sends your original voice note to the external provider.

- **Access:** approved user/chat
- **Registered aliases:** `/stt`, `/transcribe`

#### `/vision + photo/video or as reply`

Analyze an attached/replied photo or a frame extracted from video and return the vision-model description.

- **Access:** approved user/chat
- **Registered aliases:** `/visione`

#### `/voice (as reply or alone)`

Read the entire quoted message or caption in one voice note. Used alone, read the latest available message in this topic.

- **Access:** approved user/chat
- **Registered aliases:** `/voce`

### Anime

#### `/anime <title>`

Query the anime catalog for release status and next episode. It does not prove an episode is downloadable; AnimeUnity/HentaiSaturn rehost is a separate natural-language action.

- **Access:** approved user/chat
- **Registered aliases:** —

#### `/follow <title>`

Follow a series in this chat/topic and enable notifications when a new episode is observed on supported sources.

- **Access:** approved user/chat
- **Registered aliases:** `/segui`

#### `/following`

List all series followed in the chat and, when available, the last episode already notified.

- **Access:** approved user/chat
- **Registered aliases:** —

#### `/unfollow <title>`

Remove this chat’s subscription to the named series.

- **Access:** approved user/chat
- **Registered aliases:** —

### Status & diagnostics

#### `/botinfo`

Show the project’s public identity, author, and declared technology; operational credentials/endpoints are excluded.

- **Access:** approved user/chat
- **Registered aliases:** `/aboutbot`, `/infobot`, `/status`, `/info`

#### `/capabilities`

Show executable natural-language capabilities, runtime readiness, and persistent recipes installed by Capability Forge.

- **Access:** approved user/chat
- **Registered aliases:** `/skills`, `/capacita`

#### `/id [@user|telegram-id] or reply + /id`

Show deterministic Telegram identity as YAML: raw numeric ID, username, and name. With no argument it shows you; as a reply it targets the replied author. No LLM is used.

- **Access:** approved user/chat
- **Registered aliases:** —

#### `/models`

Show the live GemRouter catalog with availability, permissions, and remaining quotas plus locally configured roles (falling back to local config if unavailable), without endpoints, API keys, or other secrets.

- **Access:** approved user/chat
- **Registered aliases:** `/modelli`

#### `/quota`

Show the chat’s current plan, internal quotas, and consumption without spending an LLM conversation turn.

- **Access:** approved user/chat
- **Registered aliases:** `/quotas`, `/quote`

#### `/usage`

Show your recorded usage for the current period and your user limit.

- **Access:** approved user/chat
- **Registered aliases:** `/utilizzo`

### Administration & development

#### `/admin @user | reply + /admin`

Bot-admin only. Promote a user to bot admin, persisting authority on the immutable Telegram user ID; username/name are metadata only.

- **Access:** bot admin
- **Registered aliases:** —

#### `/admins`

Bot-admin only. List bootstrap root admins and runtime grants persisted by Telegram user ID.

- **Access:** bot admin
- **Registered aliases:** —

#### `/approve [id]`

Bot-admin only. Approve a chat or user: negative ID = chat, positive ID = user; approving a chat also starts it and enables conversation tracking, while autoengage stays opt-in. With no ID inside a group it approves the current chat.

- **Access:** bot admin
- **Registered aliases:** `/approva`

#### `/approved`

Bot-admin only. List approved chats/users and, for chats, membership/audit plus started/stopped state.

- **Access:** bot admin
- **Registered aliases:** `/approvati`

#### `/ban @user [seconds] | reply + /ban [seconds]`

Bot-admin only. Ban a handle directly or the author of the replied message; duration is optional and 0 means permanent.

- **Access:** bot admin
- **Registered aliases:** `/banna`

#### `/brain`

Admin debug: show a readable summary of the last brain turn (scene, Cortex, tools, plan, sources, memory, style). Requires BRAIN_DEBUG_ENABLED.

- **Access:** admin
- **Registered aliases:** `/cervello`

#### `/debuglast`

Admin debug: return a compact JSON dump of the last brain turn, bounded for Telegram. Requires BRAIN_DEBUG_ENABLED.

- **Access:** admin
- **Registered aliases:** `/debugultimo`

#### `reply + /del`

Admin only. Deletes the replied-to bot message and deletes the command itself to keep the chat clean.

- **Access:** admin
- **Registered aliases:** —

#### `/learn <request> | status [job] | code <goal> | diff <job> [page] | apply <job> <sha12> | cancel <job>`

Learn-admin only. Research/install read-only capabilities or start reviewable local development. Code jobs use status/diff, apply only with an explicit hash, and never deploy/restart live.

- **Access:** learn admin
- **Registered aliases:** `/impara`

#### `/nsfw [off|base|smart|on]`

Show or change chat NSFW routing: off disables the NSFW model, base uses it for the whole chat, smart routes per message; on aliases base.

- **Access:** admin
- **Registered aliases:** —

#### `/profile [free|plus|pro]`

Groups/admin only. With no argument show quota plan/counters; with free, plus, or pro change the chat plan.

- **Access:** admin
- **Registered aliases:** `/plan`, `/piano`, `/groupplan`, `/groupquota`, `/profilo`

#### `/setfact [@user] <fact/lore>`

Manually insert durable lore. With @user it targets that person; without a handle it becomes group lore.

- **Access:** admin
- **Registered aliases:** `/impostafatto`, `/remember`, `/ricorda`

#### `/socialstatus`

Admin social-memory diagnostics: counts/lifecycle for facets, relationships, jokes, norms, and version; private relationship scores stay hidden.

- **Access:** admin
- **Registered aliases:** `/communitystatus`, `/statosociale`

#### `/unadmin @user | reply + /unadmin`

Bot-admin only. Revoke a runtime Telegram-ID grant. Bootstrap root admins from ADMIN_TELEGRAM_IDS cannot be revoked from Telegram.

- **Access:** bot admin
- **Registered aliases:** —

#### `/unapprove [id]`

Bot-admin only. Revoke approval using the same ID rules as /approve; with no ID in a group it targets the current chat.

- **Access:** bot admin
- **Registered aliases:** `/disapprova`

#### `/unban @user | reply + /unban`

Bot-admin only. Remove the ban for a supplied handle or the author of the replied message.

- **Access:** bot admin
- **Registered aliases:** `/sbanna`

## Español

Referencia completa de los comandos estáticos registrados por GoonersBot. La sintaxis y los alias se generan desde la misma codebase usada en runtime.

### Chat y configuración

#### `/panel`

Consulta voz, multimedia, memoria, automatizaciones y límites del grupo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/panel`

#### `/start`

Reactiva GoonersBot en el chat actual. Requiere un admin del grupo o un admin del bot configurado.

- **Acceso:** admin
- **Alias registrados:** `/avvia`

#### `/stop`

Pone GoonersBot en estado stopped para este chat; los turnos normales quedan desactivados hasta /start.

- **Acceso:** admin
- **Alias registrados:** `/ferma`

#### `/addmode <descripción>`

Crea un modo personalizado para este chat; el nombre se deriva de la primera frase de la descripción.

- **Acceso:** admin
- **Alias registrados:** `/aggiungimodalita`

#### `/agenda [preview|ics|cancel]`

En privado consulta un recordatorio, exporta la próxima fecha en ICS o cancélalo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/calendario`, `/calendar`

#### `/autoengage`

Activa/desactiva respuestas espontáneas cuando el bot no es mencionado directamente; siguen sujetas a las cuotas del chat.

- **Acceso:** admin
- **Alias registrados:** `/autointerventi`

#### `/autopost [stato|orari|preferisci|escludi]`

Activa/desactiva las publicaciones autónomas de noticias del chat (separado de las imágenes generadas).

- **Acceso:** admin
- **Alias registrados:** `/autopubblica`

#### `/conversationtracker`

Activa/desactiva el seguimiento pasivo de la conversación usado para contexto y memoria de trabajo.

- **Acceso:** admin
- **Alias registrados:** `/tracciaconversazione`

#### `/deletemode`

Abre el teclado de modos del chat que se pueden eliminar.

- **Acceso:** admin
- **Alias registrados:** `/eliminamodalita`

#### `/imageautopost`

Activa/desactiva la publicación autónoma de imágenes generadas en este chat (independiente de /autopost).

- **Acceso:** admin
- **Alias registrados:** `/autoimmagini`, `/imgautopost`

#### `/language`

Abre el selector de idioma del chat. Las respuestas localizadas usan el idioma guardado para el chat.

- **Acceso:** admin
- **Alias registrados:** `/lingua`

#### `/lavori`

Muestra tus ocho tareas recientes en segundo plano en este tema. Consulta los detalles, pausa, reanuda o cancela la tarea seleccionada.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/tasks`

#### `/linkmedia`

Activa/desactiva la resubida automática de enlaces multimedia compatibles publicados en el chat. El archivo de anime usa una ruta separada.

- **Acceso:** admin
- **Alias registrados:** `/medialink`

#### `/mode [info|list|preview|undo|length|edit ...]`

Abre el selector de modos (admin), muestra instrucciones con /mode info [nombre] o /mode list, o edita un modo con /mode edit <nombre> | <instrucciones> (admin).

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/modalita`

#### `/modedesc [nombre]`

Muestra quién creó/editó/activó un modo (activo o por nombre), cuándo y sus instrucciones.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** —

#### `/reset`

Reinicia la memoria de la conversación actual. No borra lore/datos persistentes; usa /clearfacts o /forget para eso.

- **Acceso:** admin
- **Alias registrados:** `/reimposta`

#### `/terms | /tos`

Muestra los términos con botones para aceptar o revocar. Está disponible incluso antes de la aprobación; el mensaje caduca tras aproximadamente un minuto.

- **Acceso:** cualquiera
- **Alias registrados:** `/terms`, `/termini`

#### `/help [it|en|es]`

Muestra la referencia completa de comandos registrados. Sin argumento sigue IT/EN/ES del chat (otros idiomas usan EN); it/en/es cambia solo el idioma de la ayuda.

- **Acceso:** cualquiera
- **Alias registrados:** `/aiuto`

### Memoria y comunidad

#### `/clearfacts [@usuario]`

Caduca/borra la memoria persistente del sujeto y también olvida su perfil social. Puedes hacerlo contigo mismo; para otros hace falta admin.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/cancellafatti`

#### `/cruciverba [nueva tema|1O palabra|pista|top|stop]`

Crucigrama IA con cuadrícula JPG, pistas O/V y ranking. /c nuova --coop --auto · /c entra · /c esci · /c squadra.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/c`

#### `/facts [@usuario] [página]`

Muestra fecha, origen, duración e ID de recuerdos en este tema. Solo los administradores pueden consultar datos de otro usuario.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/fatti`, `/memory`, `/memoria`

#### `/forget (en respuesta) | /forget <memoryId>`

Responde a un mensaje o indica un ID de /facts para borrar un recuerdo. Para datos de otros se requiere un administrador.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/dimentica`, `/cancella`, `/scorda`

#### `/halloffame`

Compila el Hall of Fame del grupo: mejores citas memorables y delirios cómicos de la comunidad.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/bestof`, `/perle`, `/topquotes`

#### `/introduce <quién eres>`

Guarda tu presentación personal como lore persistente de tipo rol asociada a tu usuario.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/presentati`

#### `/lore`

Muestra hasta 5 elementos principales de lore activa del grupo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/storia`

#### `/paroliere [letra|palabra|pista|top|stop]`

Juego Paroliere con palabras IA sin repetir, pistas y ranking. /p nuova --coop --auto · /p entra · /p esci · /p squadra.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/p`

#### `/proyecto [crear|renombrar|añadir|lista|buscar|quitar|eliminar]`

Un proyecto personal por tema. Usa /proyecto crear Título y responde a un mensaje tuyo o del bot con /proyecto añadir archivo 7d. Puedes guardar referencias a mensajes, archivos, fuentes, recordatorios o resultados. Busca por tipo, título o ID. Usa /proyecto quitar ID.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/project`, `/proyecto`

#### `/session [private|normal|status]`

Desactiva el historial solo para ti en este tema. El modelo recibe el texto directo sin memoria ni herramientas. Se conservan ajustes, recibos técnicos y consumo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/session`

#### `/community`

Muestra un resumen privacy-safe de la memoria social: cobertura de miembros activos, facets, bromas/normas y temas públicos, sin scores relacionales privados.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/social`, `/comunita`

### Multimedia e IA

#### `/draw <prompt>`

Como /image, pero fuerza el perfil/brief manga manteniendo el enrutado y los controles multimedia normales.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/draw`, `/sketch`, `/manga`, `/illustra`

#### `/image <prompt>`

Genera una imagen original a partir del prompt usando el planificador de imágenes y el backend disponible; consume la cuota de imágenes del chat.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/image`, `/img`, `/generate`, `/foto`, `/pic`, `/picture`

#### `/video <prompt>`

Genera un vídeo corto text-to-video, lo prepara para Telegram y lo envía al chat. Está sujeto a cuota y límites del proveedor de vídeo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/video`, `/genvideo`, `/generavideo`, `/vid`, `/clip`, `/animazione`, `/genclip`

#### `/gif [buscar|rotar|reverse|en respuesta]`

Busca y envía GIFs animados, crea GIFs rotatorios desde imágenes o convierte videos a GIF.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/g`

#### `/news [preview|novita]`

Publica una noticia RSS con fuente, previsualízala o usa novita para ver las noticias de este tema.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/nuovo`, `/notizie`

#### `/play <canción o URL> | respuesta + /play`

Busca la canción en YouTube (o usa una URL), extrae el audio dentro del límite configurado y lo envía como nota de voz. Sin argumentos usa el texto citado.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/suona`, `/riproduci`, `/reproduce`, `/music`, `/musica`, `/song`, `/brano`

#### `/posta elenco|leggi|cerca|bozza|conferma|annulla`

Confirma o cancela un borrador privado en 10 minutos. Solo el titular del buzón.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/mail`

#### `/sing <canción o URL> | respuesta + /sing`

Mismo motor que /play, con alias orientados a peticiones de canciones/canto.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/canta`, `/cantami`, `/cantame`

#### `/translate <idioma> (en respuesta)`

Traduce el mensaje citado al idioma pedido, detectando automáticamente el idioma de origen y conservando tono, jerga y vulgaridad.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/traduci`, `/trad`, `/trans`

#### `/stt [it|en|es|pt|ru|uk|auto] [txt|srt|vtt|mm:ss]`

Responde a un audio o vídeo de hasta 20 MiB para una transcripción local con idioma y avisos de incertidumbre. Los subtítulos requieren tiempos reales. Solo en privado, /stt remoto envía tu mensaje de voz original al proveedor externo.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/stt`, `/transcribe`

#### `/vision + foto/vídeo o en respuesta`

Analiza una foto adjunta/citada o un fotograma extraído de un vídeo y devuelve la descripción del modelo de visión.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/visione`

#### `/voice (en respuesta o solo)`

Lee el mensaje o pie de foto completo al que respondes en una sola nota de voz. Sin respuesta lee el último mensaje disponible del tema.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/voce`

### Anime

#### `/anime <título>`

Consulta el catálogo de anime para estado/estrenos y próximo episodio. No demuestra que un episodio sea descargable; el rehost AnimeUnity/HentaiSaturn es una acción natural separada.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** —

#### `/follow <título>`

Sigue una serie en este chat/topic y activa avisos cuando se observa un nuevo episodio en las fuentes compatibles.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/segui`

#### `/following`

Lista todas las series seguidas en el chat y, cuando está disponible, el último episodio ya notificado.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** —

#### `/unfollow <título>`

Elimina del chat la suscripción a la serie indicada.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** —

### Estado y diagnóstico

#### `/botinfo`

Muestra la identidad pública, autor y tecnología declarada del proyecto; excluye credenciales y endpoints operativos sensibles.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/aboutbot`, `/infobot`, `/status`, `/info`

#### `/capabilities`

Muestra capacidades ejecutables en lenguaje natural, disponibilidad del entorno y recetas persistentes instaladas por Capability Forge.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/skills`, `/capacita`

#### `/id [@usuario|telegram-id] o respuesta + /id`

Muestra la identidad Telegram determinista en YAML: ID numérico raw, username y nombre. Sin argumento te muestra a ti; como respuesta usa al autor citado. No usa LLM.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** —

#### `/models`

Muestra el catálogo en vivo de GemRouter con disponibilidad, permisos y cuotas restantes más los roles configurados localmente (con respaldo local si no responde), sin endpoints, API keys ni otros secretos.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/modelli`

#### `/quota`

Muestra el plan, cuotas internas y consumo actuales del chat sin gastar un turno conversacional LLM.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/quotas`, `/quote`

#### `/usage`

Muestra tu uso registrado en el periodo actual y tu límite de usuario.

- **Acceso:** usuario/chat aprobado
- **Alias registrados:** `/utilizzo`

### Administración y desarrollo

#### `/admin @usuario | respuesta + /admin`

Solo admin del bot. Promueve un usuario a admin del bot persistiendo la autoridad sobre el Telegram user ID inmutable; username/nombre son solo metadata.

- **Acceso:** admin del bot
- **Alias registrados:** —

#### `/admins`

Solo admin del bot. Lista los root admins bootstrap y los permisos runtime persistidos por Telegram user ID.

- **Acceso:** admin del bot
- **Alias registrados:** —

#### `/approve [id]`

Solo admin del bot. Aprueba un chat o usuario: ID negativo = chat, positivo = usuario; aprobar un chat también lo inicia y activa el tracking de conversación, mientras autoengage sigue siendo opcional. Sin ID dentro de un grupo aprueba el chat actual.

- **Acceso:** admin del bot
- **Alias registrados:** `/approva`

#### `/approved`

Solo admin del bot. Lista chats/usuarios aprobados y, para los chats, estado de membresía/auditoría y started/stopped.

- **Acceso:** admin del bot
- **Alias registrados:** `/approvati`

#### `/ban @usuario [segundos] | respuesta + /ban [segundos]`

Solo admin del bot. Banea un usuario directamente o al autor del mensaje citado; la duración es opcional y 0 significa permanente.

- **Acceso:** admin del bot
- **Alias registrados:** `/banna`

#### `/brain`

Debug de admin: muestra un resumen legible del último turno del brain (scene, Cortex, herramientas, plan, fuentes, memoria y estilo). Requiere BRAIN_DEBUG_ENABLED.

- **Acceso:** admin
- **Alias registrados:** `/cervello`

#### `/debuglast`

Debug de admin: devuelve un volcado JSON compacto del último turno del brain, limitado para Telegram. Requiere BRAIN_DEBUG_ENABLED.

- **Acceso:** admin
- **Alias registrados:** `/debugultimo`

#### `respuesta + /del`

Solo admin. Elimina el mensaje del bot al que respondes y también el propio comando para mantener limpio el chat.

- **Acceso:** admin
- **Alias registrados:** —

#### `/learn <solicitud> | status [job] | code <objetivo> | diff <job> [página] | apply <job> <sha12> | cancel <job>`

Solo learn-admin. Investiga/instala capacidades de solo lectura o inicia desarrollo local revisable. Los jobs de código usan status/diff, se aplican solo con hash explícito y nunca despliegan/reinician producción.

- **Acceso:** learn admin
- **Alias registrados:** `/impara`

#### `/nsfw [off|base|smart|on]`

Muestra o cambia el enrutado NSFW del chat: off desactiva el modelo NSFW, base lo usa para todo el chat, smart decide por mensaje; on equivale a base.

- **Acceso:** admin
- **Alias registrados:** —

#### `/profile [free|plus|pro]`

Solo grupos/admin. Sin argumento muestra el plan de cuotas y contadores; con free, plus o pro cambia el plan del chat.

- **Acceso:** admin
- **Alias registrados:** `/plan`, `/piano`, `/groupplan`, `/groupquota`, `/profilo`

#### `/setfact [@usuario] <dato/lore>`

Inserta lore persistente manualmente. Con @usuario se asocia a esa persona; sin usuario se guarda como lore del grupo.

- **Acceso:** admin
- **Alias registrados:** `/impostafatto`, `/remember`, `/ricorda`

#### `/socialstatus`

Diagnóstico admin de memoria social: conteos/lifecycle de facets, relaciones, bromas, normas y versión; los scores relacionales privados permanecen ocultos.

- **Acceso:** admin
- **Alias registrados:** `/communitystatus`, `/statosociale`

#### `/unadmin @usuario | respuesta + /unadmin`

Solo admin del bot. Revoca un permiso runtime basado en Telegram ID. Los root admins bootstrap de ADMIN_TELEGRAM_IDS no pueden revocarse desde Telegram.

- **Acceso:** admin del bot
- **Alias registrados:** —

#### `/unapprove [id]`

Solo admin del bot. Revoca una aprobación usando las mismas reglas de ID que /approve; sin ID en un grupo actúa sobre el chat actual.

- **Acceso:** admin del bot
- **Alias registrados:** `/disapprova`

#### `/unban @usuario | respuesta + /unban`

Solo admin del bot. Quita el ban a un usuario indicado o al autor del mensaje citado.

- **Acceso:** admin del bot
- **Alias registrados:** `/sbanna`
