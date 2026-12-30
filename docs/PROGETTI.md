# Spazi di progetto

Con `/progetto` puoi conservare una lista di riferimenti alle conversazioni su Telegram. Hai un solo progetto personale per ogni coppia chat e topic. Il comando usa anche gli alias `/project` e `/proyecto`.

## Esempio

1. Scrivi `/progetto crea Bilancio del viaggio`.
2. Rispondi a un tuo documento con `/progetto aggiungi file 7g`. Rispondi al tuo messaggio con un URL usando `/progetto aggiungi fonte`.
3. Per segnare la risposta del bot con il riepilogo, rispondi con `/progetto aggiungi risultato`. Usa `/progetto aggiungi promemoria` per una conferma del bot relativa a un promemoria esistente.
4. Scrivi `/progetto lista` oppure `/progetto cerca fonte`. Trovi gli ID dei messaggi, il tipo e le scadenze in UTC. Nei supergruppi puoi usare il pulsante con l’ID per tornare al messaggio, se Telegram ti permette ancora di aprirlo.
5. Con `/progetto rimuovi #104` rimuovi il riferimento al messaggio 104. Puoi anche rispondere al messaggio originale con `/progetto rimuovi`.

## Comandi

| Comando                              | Effetto                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `/progetto` o `/progetto lista`      | Mostra il progetto nel topic corrente.                                                               |
| `/progetto crea Titolo`              | Crea un progetto con un titolo da 1 a 100 caratteri.                                                 |
| `/progetto rinomina Nuovo titolo`    | Aggiorna il titolo lasciando invariati i riferimenti.                                                |
| `/progetto aggiungi [tipo] [durata]` | Richiede una risposta a un messaggio. Con lo stesso ID aggiorna tipo e durata.                       |
| `/progetto cerca testo`              | Cerca nel titolo oppure filtra per tipo o ID.                                                        |
| `/progetto rimuovi ID`               | Rimuove un riferimento.                                                                              |
| `/progetto elimina`                  | Cancella il progetto personale in questo topic. I messaggi originali e i promemoria restano intatti. |

I tipi disponibili sono `messaggio`, `file`, `fonte`, `promemoria` e `risultato`. Se ometti il tipo, il bot riconosce prima un allegato, poi un URL HTTP o HTTPS nel testo visibile e infine un messaggio generico. Puoi usare le etichette personali `risultato` e `promemoria` soltanto per risposte del bot. Il comando non crea promemoria né verifica lo stato di un lavoro.

## Accesso e conservazione

- Servono approvazione della chat o dell’utente secondo le regole del bot, consenso valido e una sessione con cronologia attiva. Le chiavi di accesso comprendono ID Telegram del proprietario, chat, topic e revisione del consenso. Anche gli amministratori gestiscono soltanto il proprio progetto.
- Puoi collegare messaggi tuoi o del bot presenti nello stesso topic. I messaggi inoltrati riconoscibili e quelli di altre persone sono esclusi. Le risposte del bot a `/progetto` sono **visibili agli altri partecipanti nella chat**. Il bot ne richiede la cancellazione dopo un minuto. Evita titoli sensibili e usa una chat privata per informazioni riservate.
- La collezione MongoDB `topic_projects` conserva titolo, chiavi di accesso, versione, ID dei messaggi, tipi e scadenze. Il comando non scarica allegati, non visita URL e non invia materiali a modelli o connettori. Una fonte resta un riferimento al messaggio Telegram. Se elimini il messaggio su Telegram il collegamento può smettere di funzionare.
- Il progetto può contenere fino a 50 riferimenti. La durata predefinita è di 7 giorni per i file e 90 per gli altri tipi. Puoi specificare da `1g` a `90g`, oppure usare il suffisso `d`. I riferimenti scaduti sono esclusi dai risultati e rimossi dal documento al successivo accesso.
- Il progetto scade 90 giorni dopo l’ultima modifica. Consultarlo non rinnova la scadenza. La rimozione fisica avviene tramite l’indice TTL di MongoDB e può subire un ritardo. Revocare il consenso con `/tos` avvia la cancellazione di tutti i progetti dell’utente in tutte le chat. Una nuova accettazione non ripristina i riferimenti precedenti.
