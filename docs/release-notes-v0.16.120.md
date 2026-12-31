# Segretario MMG 0.16.120 — risposta Ollama completa

Il controllo aggiuntivo si applica alla creazione della bozza dal dialogo manualmente rivisto, usando il solo endpoint Ollama locale. Malformazioni dello stream NDJSON, interruzione prima di un evento finale valido, limite di generazione e risposte troppo lunghe rendono indisponibile la bozza. Sono conservati i controlli di consenso, revisione del dialogo e della bozza, copia manuale e cancellazione al cambio cartella; non viene aggiunta alcuna operazione di scrittura clinica automatica.

## Test sintetici
- 26 scenari Node integrati su binding, bridge, UI e vero parser background, con porte Chrome/host, DOM, microfono, clipboard e risposte Ollama simulati. Comprendono cinque visite fittizie (negazioni/correzioni, dosi e misure, voci incerte, testo avversario trattato come dato, separazione anamnesi/obiettivo), rifiuto della bozza incompleta, cambio paziente durante l’elaborazione, arresto e copia esplicita.
- Cinque nuovi test host Python verificano pausa prolungata, stop prima di aprire il microfono, coda audio piena, timeout heartbeat e timeout di stop.
- Non sono test di accuratezza dell’inferenza ASR o Ollama, non utilizzano pazienti o cartelle reali. Consultare le [verifiche e i limiti della 0.16.119](release-notes-v0.16.119.md).

## Aggiornamento
L’updater ordinario conserva il suo perimetro: aggiorna soltanto l’estensione. Il modulo già installato dalla 0.16.119 resta compatibile; non occorre reinstallare i modelli. Per installazioni nuove o modulo assente è disponibile il pacchetto della nuova release, dopo build e scansioni approvate. Nessuna modifica alle protezioni di Windows.
