# Roadmap di manutenzione di Segretario MMG

Obiettivo: rendere più facile modificare e collaudare un componente senza cambiare il risultato negli altri. Dividere un file non è, da solo, un risparmio di CPU o memoria. L'installazione in uso e la release disponibile vanno verificate separatamente a ogni distribuzione.

## Prima tappa: pannello e diagnostica

La base 0.16.82 aveva 6.212 righe in `segretario.js`, oltre ai moduli già separati per PDF/OCR, griglie, catalogo, misure e Ollama. Nella candidata 0.16.83 il coordinatore ne ha 5.587. I tre moduli nuovi fanno parte dello stesso pacchetto, senza dipendenze aggiuntive:

- **Pannello:** stesso HTML/CSS e stesso punto di montaggio; gli eventi dei flussi restano nel coordinatore.
- **Posizione:** stesso trascinamento, distinzione fra click e spostamento, stessa chiave locale con sole coordinate.
- **Diagnostica:** stessa selezione di indicatori numerici e booleani e limite di 300 eventi; nessuna acquisizione o trasmissione nuova. La versione di debug è ora letta dal manifest.

Non sono cambiati prompt, unità e conversioni cliniche, abbinamenti al catalogo, selettori Eumed, criteri di scrittura, conferme o salvataggio. Identità e permessi dell’estensione, Ollama locale e `think: false` restano invariati. Vedi mappa e comandi di test in [Sviluppo](SVILUPPO.md).

## Passi successivi

1. **Separare revisione e gestione documenti per flusso.** Dividere prima la presentazione e i risultati dal collegamento alla cartella, senza trasferire lo stato in variabili globali. Verificare cambio cartella, annullamento, rientro e risposte tardive. Per i consensi includere un PDF sintetico multipagina e il confronto tra visualizzazione ed esportazione.
2. **Isolare il confronto fra parser e IA.** Portare le sole trasformazioni deterministiche in funzioni con input e output espliciti. Replay delle stesse fixture sintetiche prima/dopo: uguali valori, unità, date, intervalli, decisioni d’ambiguità e motivi di rifiuto. Non accorpare a un refactoring un cambiamento alle regole cliniche.
3. **Rendere esplicito il confine Eumed.** Mantenere separati lettura, proposta, scrittura locale, conferma manuale e salvataggio. Testare la sospensione quando paziente o vista cambiano, i risultati duplicati, un errore a metà operazione e la cancellazione. Nessun dato reale o invio clinico per collaudare.
4. **Ottimizzare solo ciò che si misura.** Profilare con materiale sintetico tempo di apertura, parse/OCR, uso di memoria e richieste al modello. Separare tempi a freddo e a caldo. Non alzare la velocità riducendo i controlli o confondendo prestazioni del browser, del parser e del modello.

## Prima di distribuire

Verificare ci siano baseline e test verdi, inclusa la partenza di tutti i content script su una pagina artificiale. Sul Windows di destinazione verificare la versione e le differenze dai file ufficiali, conservare le modifiche locali e usare l’updater soltanto dopo che Chrome è stato chiuso normalmente. La pubblicazione su `main` avvia la pipeline di rilascio: verificare separatamente il risultato di GitHub Actions e gli asset di aggiornamento e installazione. Una candidata in un ramo non è una release pubblicata e non aggiorna chi usa l'estensione.
