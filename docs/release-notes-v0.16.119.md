# Segretario MMG 0.16.119 — note di rilascio corrette

La versione 0.16.119, pubblicata il 31 dicembre 2026, introduce la trascrizione locale della visita come funzione opzionale. I binari e i checksum della [release ufficiale v0.16.119](https://github.com/1702micky/segretariommg/releases/tag/v0.16.119) sono quelli generati dal commit `93608180cdf0a9e7a1bf16dfcfc6b6285ef882d2`. Se il testo descrittivo della pagina GitHub riporta ancora la versione 0.16.118, queste sono le note corrette della 0.16.119. Gli asset già pubblicati non sono modificati.

## Novità

- Sorgenti originali di [live_transcribe v0.1.0, Alberto Cenzato](https://github.com/AlbertoCenzato/live_transcribe/releases/tag/v0.1.0) importati nel repository, pin `38d3d13566e212bbe3faa77c42639de11048d3f6`. L’adattamento separato usa Cohere Transcribe 2 Nano GGUF e Nemotron diarizzazione, con CPU predefinita e Intel Vulkan opzionale se supportata.
- Una singola cartella Eumed e una registrazione esplicitamente avviata dopo informazione/autorizzazione del paziente. Nessun audio inviato a Internet, nessuna registrazione audio sul disco; il cambio cartella interrompe e cancella il testo dalla finestra collegata.
- Trascrizione modificabile e attribuzione manuale delle voci; bozza del diario con Ollama locale opzionale, revisione e copia manuale. Nessuna scrittura o salvataggio automatico in Eumed.

## Installazione

- PC nuovo: Setup ufficiale, casella trascrizione opzionale non preselezionata.
- PC già installato: normale aggiornamento dell’estensione, chiusura completa di Chrome, poi installazione esplicita una tantum del modulo separato dalla stessa release. Il normale updater non installa né esegue il motore nativo.
- Seguire la [guida installazione](trascrizione-installazione.md), verificare il checksum SHA-256 prima di estrarre e avviare il modulo; non modificare le protezioni di Windows. Circa 444 MB di modelli vengono predisposti prima della visita e riutilizzati negli aggiornamenti.

## Verifiche e limiti

Il [workflow della release](https://github.com/1702micky/segretariommg/actions/runs/53010001506) ha superato 312 test Node, 9 test host Python, Chromium sintetico con cambio cartella, verifiche PowerShell/installer/cache locale, build Windows, handshake del binario e self-test import CPU/PyAudio senza aprire il microfono. Il rapporto di scansione CI non ha osservato rilevazioni; il Setup resta pilota non firmato. Questi controlli non certificano la sicurezza assoluta o la qualità clinica del riconoscimento vocale.

Una prova reale del motore CPU Linux con modelli Q4_K_M ASR e Q8_0 diarizzazione verificati tramite SHA-256 e due voci eSpeak italiane sintetiche offline ha restituito:

| Frase sintetica | Risultato |
| --- | --- |
| Ho iniziato martedì. | Voce 1: «iniziato martedì.» |
| No, giovedì, non martedì. | Voce 2: «No, non me dici, non m'hartedì.» |

I tempi di inferenza sono stati circa 0,16 s e 0,25 s rispettivamente per 1,90 s e 2,73 s di audio su CPU AMD EPYC. L’errore che riguarda «giovedì» è significativo e non può essere attribuito con certezza alla voce sintetica. Il confronto con una quantizzazione Q8_0 del modello ASR non è stato completato a causa di problemi di connessione; non è stata modificata la quantizzazione predefinita. Il motore è stato esercitato tecnicamente, non validato clinicamente; la qualità reale del microfono e l’inferenza su Windows richiedono ancora un benchmark.

**Prima dell’impiego in ambulatorio:** provare con dialoghi non clinici di due persone in una cartella sintetica, soprattutto negazioni, correzioni, dosi e unità, e verificare la cancellazione al cambio cartella. Le parole molto brevi o coperte dal rumore possono mancare. Non usare trascrizione/bozza come verbale integrale e non salvarla senza revisione del medico.

## Asset pubblicati

| File | Dimensione (byte) | SHA-256 dall'inventario build/publish |
| --- | ---: | --- |
| SegretarioMMG-Setup-0.16.119.exe | 77932032 | `95d5c21aa0c0c2282029fde2e1821743504fab00622630be8cdf92a4515b87c7` |
| segretario-mmg-update.zip | 36989658 | `6fd7dfcdb6d8d14115806478ce728f6a4e890d46704f0ecc035038350a17c988` |
| SegretarioMMG-Aggiorna-0.16.119.zip | 10434 | `3cc47a862e69e0c46eef0e1746d7fe7d4870e167359e1ff4edf970399ac5c083` |
| SegretarioMMG-Trascrizione-0.16.119.zip | 40899085 | `46a9403fd7c78cf89475203e7d693aae14e8af152a0eef00af4a647caee7e99c` |

La release contiene anche un file `.sha256` per ciascuno dei quattro asset e la guida installer.
