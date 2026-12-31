# Trascrizione locale (modulo opzionale, Windows x64)

Il modulo incorpora l'architettura del progetto [live_transcribe v0.1.0 di Alberto Cenzato](https://github.com/AlbertoCenzato/live_transcribe/releases/tag/v0.1.0). I modelli e le librerie mantengono le proprie licenze (Cohere Apache 2.0, Nemotron OpenMDW 1.1; vedere le rispettive schede modello e le licenze incluse).

**Nuova installazione:** selezionare la casella opzionale nel Setup per installare e scaricare i modelli. Nessuna registrazione audio parte dal Setup.

**Aggiornamento di una installazione esistente:** aggiornare normalmente l'estensione. Solo se il motore nativo non è già installato o richiede un aggiornamento, chiudere Chrome e scaricare dalla stessa release ufficiale `SegretarioMMG-Trascrizione-<version>.zip` e il relativo `.sha256`. Verificare che `Get-FileHash -Algorithm SHA256 <file.zip>` corrisponda al checksum pubblicato. Estrarre integralmente il pacchetto in una nuova cartella, aprire Windows PowerShell in quella cartella e avviare ` .\Install-Transcription.ps1 ` esplicitamente. Non disabilitare Defender o modificare le protezioni di Windows. Non usare eseguibili da altre fonti. Se Windows blocca il pacchetto, interrompere e segnalare l'errore.

L'aggiornatore standard continua ad aggiornare soltanto l'estensione: non scarica o avvia eseguibili. Installare esplicitamente il modulo soltanto la prima volta o quando viene aggiornata la parte nativa; la 0.16.122 cambia solo l’estensione, quindi il modulo già presente non richiede reinstallazione. Senza modulo l'estensione continua a funzionare. Il modulo non richiede un account amministratore per l'installazione separata. Il microfono viene aperto solo dopo la scelta esplicita nella UI.

I modelli GGUF vengono scaricati soltanto su richiesta (circa 444 MB), verificati per dimensione e SHA256, conservati in `%LOCALAPPDATA%\SegretarioMMG\models` e riutilizzati nelle versioni successive. Il download avviene prima della consultazione, nessun audio o dato paziente viene inviato. Se il modello locale non supera la verifica, non viene sovrascritto: spostarlo manualmente e riprovare.

Per deregistrare il modulo: chiudere Chrome e avviare dal pacchetto ` .\Remove-Transcription.ps1 `. I modelli e i binari versionati restano disponibili. In caso di installazione interrotta la registrazione precedente viene conservata/ripristinata; riprovare con Chrome chiuso. L'installazione di una versione piu vecchia viene rifiutata. Nessun servizio o attivita pianificata viene creato per il modulo.


## Prima prova, senza pazienti o dati reali

Prima di usare il modulo in ambulatorio, fare una prova con due persone volontarie e cartella sintetica, offline dopo aver predisposto i modelli. Provare sia CPU sia Intel Vulkan (se disponibile), annotando il tempo di avvio, il ritardo dopo una pausa e la stabilità del microfono; confrontare con il testo atteso. Includere queste frasi puramente dimostrative, non consigli terapeutici:

- A: «Ho iniziato martedì». B: «No: giovedì, non martedì»; premere Stop appena terminata la frase.
- A: «Due pezzi». B: «No, uno». Ripetere invertendo le voci e parlando in parte sovrapposti.
- A: «Un milligrammo». B: «Non dieci milligrammi». Verificare che negazioni e unità non siano omesse o invertite.

La soglia antirumore richiede due blocchi da 100 ms con voce sopra soglia: parole isolate molto brevi o appena udibili possono andare perse, e la diarizzazione non garantisce il ruolo del parlante. Nessuna prova sintetica certifica accuratezza clinica. Se la trascrizione o la bozza non è affidabile, non usarla. Alla fine annullare una seconda prova durante il flusso e verificare che sia cancellata in caso di cambio cartella.

### Elaborazione provvisoria durante la visita (0.16.122)

Seleziona in fondo alla finestra un modello Ollama locale piccolo (dimensione riportata fino a 4 GB), attiva la casella facoltativa «Analizza anche durante la visita» e premi «Prepara modello piccolo» **prima** del microfono, se desiderato. La preparazione verifica il modello con un prompt sintetico e non invia la visita. Il riconoscimento audio resta indipendente. Il programma prova ogni 120 secondi dopo 15 secondi senza nuovi segmenti conclusi, su massimo 12 nuovi segmenti / 3000 caratteri, più quattro segmenti precedenti come contesto limitato. Serve un solo modello piccolo già residente in Ollama, almeno quattro processori logici, nessun'altra richiesta dell'estensione; una sola richiesta provvisoria in corso, un thread CPU, budget di 20 secondi. Nuovo segmento o richiesta foreground interrompono il tentativo; gli errori rinviano di quattro minuti. Dopo un annullamento, la classificazione finale attende almeno cinque secondi; l’annullamento del browser non dimostra l’arresto immediato del server Ollama. Nessun caricamento volutamente avviato durante la registrazione. Il carico CPU/GPU reale e l'eventuale concorrenza esterna non sono misurati: questa è una guardia prudenziale, non una garanzia di latenza audio. In caso di problemi disattiva la casella.

Le voci possono essere attribuite manualmente durante la visita, senza deduzioni automatiche. Le categorie sono provvisorie, non testo clinico; alla fine della visita la registrazione si ferma e la bozza rimane bloccata. Dopo la revisione esplicita e «Organizza con Ollama locale», il software riusa solo il prefisso identico (testo/voce/ruolo) e valida i nuovi ID; cambio di testo, ruolo o modello invalida il lavoro precedente. Il risultato mantiene tutte le frasi e rettifiche in ordine; fallimento, testi troppo lunghi o modello indisponibile lasciano disponibile la bozza cronologica non classificata. Nessun inserimento automatico nella cartella. Cambio cartella, annullamento, errore e chiusura invalidano il lavoro provvisorio in memoria. Usare solo previo consenso, testare su dialoghi fittizi prima dell'uso reale: non è misurato un miglioramento WER né è stato verificato il carico su PC clinico.
