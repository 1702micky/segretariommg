# Benchmark trascrizione 0.16.119 — 31 dicembre 2026

**QA sintetica, non validazione clinica.** Release [v0.16.119](https://github.com/1702micky/segretariommg/releases/tag/v0.16.119) commit 93608180cdf0a9e7a1bf16dfcfc6b6285ef882d2, tree operativo 41b3f505ae7cdf035f49f1b59d4e715fce3135c9. 8 brevi visite fittizie italiane, due controlli puliti e cinque varianti di voce, modelli pubblici verificati SHA256 e inferenza offline, tre voci artificiali Piper. Nessun dato reale, microfono, invio audio o installazione in produzione. L'hardware di prova è CPU AMD EPYC cloud, non il PC clinico.

## Esito e confronto

| Motore | WER normalizzato sulle 8 visite | Concetti critici corretti (manuali) | RTF inferenza + diarizzazione | ASR su disco |
|---|---:|---:|---:|---:|
| Cohere Nano Q4_K_M attuale | 18/111 = 16,2% | 21/26 = 80,8% | 4,66 / 61,44 s = 0,076 | 334.728.224 B |
| Cohere Nano Q8_0 (solo test) | 18/111 = 16,2% | 21/26 = 80,8% | 5,52 / 61,44 s = 0,090 | 527.797.280 B |
| Faster-whisper small CPU INT8 (solo test) | 31/111 = 27,9% | 18/26 = 69,2% | 0,668 (~41,1 s) | 483.546.902 B + config/tokenizer |

WER: Levenshtein sulle parole dopo case, accenti, punteggiatura; cifre/decimali noti uniformati alle parole italiane, mg a milligrammi anche se unito al numero (5mg). Non corregge nomi di farmaci o errori lessicali. Il log originale Whisper aveva 32/111 senza split unità; la regola comune corretta produce 31/111; Q4/Q8 immutati. Criterio clinico semantico conservativo, con «Febbra» riconoscibile ma segnalato; criterio lessicale stretto Cohere 20/26. Nessuna certificazione clinica, nessuna statistica di popolazione.

RAM di processo indicativa: Q4 559 MiB, Q8 723 MiB (una visita separata ciascuno, non stessa durata); Whisper 1067 MiB massimo osservato su dieci casi. Tutti usano Nemotron diarizzazione Q8_0 108.664.384 B. I tempi riguardano inferenza sul cloud, non garantiscono prestazioni sul PC Windows o iGPU.

**Raccomandazione:** tenere Q4; Q8 è più pesante, nessun vantaggio misurato; Whisper small int8 peggiore e ~8,8× più lento con questo segmentatore corto. Non generalizzare il confronto a modelli/architetture diverse o voci umane.

| Caso | Condizione | Q4 WER | Q8 WER | Whisper WER |
|---|---|---:|---:|---:|
| 01 correzione data | pulito, frase finale | 8,3% | 16,7% | 33,3% |
| 02 febbre/dispnea | rumore 15 dB SNR | 50,0% | 50,0% | 80,0% |
| 03 farmaco e dose | velocità accelerata | 18,8% | 18,8% | 31,3% |
| 04 lateralità | sovrapposizione 280 ms | 5,9% | 5,9% | 11,8% |
| 05 valore e data | pulito, ritmo misurato | 6,7% | 6,7% | 20,0% |
| 06 informazione assente | tre voci, pause irregolari | 6,7% | 6,7% | 0,0% |
| 07 farmaco/frequenza | rumore 10 dB, ritmo rapido | 23,5% | 17,6% | 29,4% |
| 08 «No» finale | voce quieta, stop immediato | 22,2% | 22,2% | 44,4% |

## Errori significativi e controlli

Frasi fittizie dimostrative, non prescrizioni. Q4/Q8 riconoscono «giovedì, non martedì» con Piper, Whisper perde la correzione («non giochi di non matteri»). Negazione «Non ho febbre né dispnea» diventa Q4 «Non ho fatto bene di smettere» e Q8 «Non ho fatto Benedetti Smith» con Riccardo x_low, persino nel controllo pulito. Con una voce diversa Serena medium entrambi recuperano perfettamente la negazione anche nel rumore. Il TTS/voce può contribuire, non si attribuiscono con certezza gli errori a esso.

«Prendo apixaban cinque milligrammi due volte al giorno... No, due virgola cinque» conserva dose, frequenza e correzione, ma il nome del farmaco diventa «Pichavan»/«pizza van» o «a pizza ban»; non è un errore banalmente correggibile.

«Assumo metformina cinquecento milligrammi la mattina»: in rumore Q4 «Ma sono le 2500 mg», Q8 «Assumo l'Etron 1500 mg», Whisper «ma sono letto a 1500mg». Errore dose grave. Controllo pulito identico TTS: Q4/Q8 recuperano 500 mg ma distorcono metformina (WER 11,8% vs 23,5%/17,6% rumorosi); con Serena pulita entrambi WER 0%, in rumore Q4 4500 mg, Q8 1500 mg e altera pure frequenza. Whisper pulito/rumoroso 35,3%/29,4% su 07 (nessun vantaggio certo); caso 02 70%/80%. Lateralità e decimali, assenza/ignoto corretti semanticamente nei due Cohere; Whisper presenta distorsioni.

## Pipeline, diarizzazione, VAD

Actual Visit → PhraseBuffer → LocalEngine del rilascio, PCM sintetico con microfono simulato; Q4/Q8 motore transcribe-cpp 0.6.0; Whisper adattatore QA stesso Visit/PhraseBuffer e LocalDiarizer reale, faster-whisper 1.2.1 / CTranslate2 4.9.5 int8 CPU, beam 5, lingua it, temperature 0, no VAD interno, no precedente contesto, word timestamps. Non è patch operativa. Playback sintetico accelerato 4x GGUF e 1,33x Whisper; RTF è tempo effettivo inferenza.

8/8 complete per motore, 8/8 ultime frasi catturate, engine clear verificato, 0 overrun/errori; copertura temporale clip 100% in questi casi, non integrità parole. Il «No» finale del caso 08 (235 ms, 3 blocchi loud da 100 ms) è conservato da tutti. Il VAD richiede due blocchi loud: un blocco può essere scartato (test unitario già esistente), negazioni brevissime/sottosoglia possono mancare.

Etichette neutrali, non identità o ruoli. Su 29 segmenti nelle otto visite, 21 in frasi monovoce verificabili; 15 assegnati, 15/15 corretti a permutazione uno-a-uno all'interno di ciascuna visita; 9/29 neutri complessivi, 8 segmenti multi/ambigui non valutati monovoce. Variante due voci medium simili: 4/5 etichette assegnate corrette. Non validazione diarizzazione umana.

## Priorità

1. **Non introdurre correzioni automatiche di farmaci, dosi o negazioni.** Evidenziare numeri, unità, negazioni, date, lateralità, voci dubbie e parole potenzialmente cliniche per verifica esplicita sul testo originale; nessuna alternativa inventata. Doppia revisione prima di copia/salvataggio.
2. Valutare replay locale effimero **opzionale** in RAM, solo con consenso, per segmenti dubbiosi, cancellazione al cambio cartella/annullamento, niente audio su disco; scelta dell'utente e QA privacy prima di introdurlo.
3. Affinare VAD soltanto con dialoghi non clinici, includendo No breve e rumore reale; abbassare soglia può aumentare testi spurii.
4. Eventuale modello più grande/ottimizzato italiano o secondo passaggio locale mirato, senza modifica default prima dei benchmark Windows. L'API effettiva Cohere ha dichiarato vocabulary, context_prompt e initial_prompt **non supportati**: niente hotword inventate. Confidence/probabilità non sono state valutate/calibrate e non certificano la correttezza.
5. Prima dell'uso reale: test con due persone volontarie, cartella sintetica, CPU e Intel Vulkan se possibile, negazioni, dosi, frequenze, correzioni e volume basso; fermarsi se testo non affidabile.

## Evidenze recuperate e riproduzione

**Q4/Q8:** JSON grezzi, script eseguiti, manifest dei testi/posizioni e hash dei WAV presenti. Nessun audio/peso incluso (TTS può variare in rigenerazione). **Whisper:** script effettivo e summary misurato da log; il file JSON grezzo e il file grezzo RSS non sono recuperabili nel checkpoint dopo il disconnessione cloud al salvataggio, pertanto non inventati. Vedi `whisper-summary.json`, `critical-evaluation.json`, `RIPRODUZIONE.md`. Il ramo è evidenza QA, non un rilascio.
