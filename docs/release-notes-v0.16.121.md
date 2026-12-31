# Segretario MMG 0.16.121 – revisione della trascrizione

Il motore locale di Alberto Cenzato, modelli GGUF e modulo nativo non cambiano. L'aggiornamento riguarda l'elaborazione del testo nell'estensione: originale sempre confrontabile, revisione per segmento, indicatori conservativi, formattazione dei soli spazi su comando. Le informazioni mediche non vengono corrette automaticamente.

Ollama propone solamente la categoria di ogni segmento rivisto con risposta JSON validata; non genera testo clinico nuovo. Il software mantiene il contenuto e l'ordine cronologico, incluse rettifiche e negazioni. Se Ollama fallisce, la bozza cronologica non classificata è disponibile su comando. Il medico verifica e copia manualmente. Nessuna scrittura in Eumed, nessuna nuova registrazione o conservazione audio.

Gli indicatori possono mancare e non consentono di ricostruire informazioni assenti dall'ASR. I [benchmark sintetici della 0.16.119](analysis/transcription-benchmark-0.16.119/RAPPORTO.md) hanno rilevato errori anche significativi su nomi di farmaci, negazioni e dosi (8 visite fittizie, Cohere Q4 WER 16,2%, 21/26 concetti critici corretti). Le nuove regressioni usano gli stessi otto output ASR per verificare segnalazione e conservazione, non misurano un miglioramento WER: il riconoscimento audio è invariato. Verificare sempre sul PC di prova con dialoghi non clinici prima dell'uso reale.

Chi ha già il modulo nativo installato aggiorna normalmente l'estensione, senza reinstallare il motore o scaricare nuovamente i modelli.
