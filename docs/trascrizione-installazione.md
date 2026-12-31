# Trascrizione locale (modulo opzionale, Windows x64)

Il modulo incorpora l'architettura del progetto [live_transcribe v0.1.0 di Alberto Cenzato](https://github.com/AlbertoCenzato/live_transcribe/releases/tag/v0.1.0). I modelli e le librerie mantengono le proprie licenze (Cohere Apache 2.0, Nemotron OpenMDW 1.1; vedere le rispettive schede modello e le licenze incluse).

**Nuova installazione:** selezionare la casella opzionale nel Setup per installare e scaricare i modelli. Nessuna registrazione audio parte dal Setup.

**Aggiornamento di una installazione esistente:** aggiornare normalmente l'estensione, chiudere Chrome e scaricare dalla stessa release ufficiale `SegretarioMMG-Trascrizione-<version>.zip` e il relativo `.sha256`. Verificare che `Get-FileHash -Algorithm SHA256 <file.zip>` corrisponda al checksum pubblicato. Estrarre integralmente il pacchetto in una nuova cartella, aprire Windows PowerShell in quella cartella e avviare ` .\Install-Transcription.ps1 ` esplicitamente. Non disabilitare Defender o modificare le protezioni di Windows. Non usare eseguibili da altre fonti. Se Windows blocca il pacchetto, interrompere e segnalare l'errore.

L'aggiornatore standard continua ad aggiornare soltanto l'estensione: non scarica o avvia eseguibili. Il nuovo modulo va aggiornato esplicitamente con il pacchetto della release. Senza modulo l'estensione continua a funzionare. Il modulo non richiede un account amministratore per l'installazione separata. Il microfono viene aperto solo dopo la scelta esplicita nella UI.

I modelli GGUF vengono scaricati soltanto su richiesta (circa 444 MB), verificati per dimensione e SHA256, conservati in `%LOCALAPPDATA%\SegretarioMMG\models` e riutilizzati nelle versioni successive. Il download avviene prima della consultazione, nessun audio o dato paziente viene inviato. Se il modello locale non supera la verifica, non viene sovrascritto: spostarlo manualmente e riprovare.

Per deregistrare il modulo: chiudere Chrome e avviare dal pacchetto ` .\Remove-Transcription.ps1 `. I modelli e i binari versionati restano disponibili. In caso di installazione interrotta la registrazione precedente viene conservata/ripristinata; riprovare con Chrome chiuso. L'installazione di una versione piu vecchia viene rifiutata. Nessun servizio o attivita pianificata viene creato per il modulo.
