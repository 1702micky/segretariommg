# Segretario MMG

Estensione per Google Chrome che aiuta i medici a lavorare in **Eumed**. Legge referti, liste di esami e documenti specialistici, prepara proposte da controllare e usa Ollama sul computer per le funzioni di intelligenza artificiale.

[Installazione](#installazione) · [Aggiungere l’estensione a Chrome](#aggiungere-lestensione-a-chrome) · [Primo avvio](#primo-avvio) · [Funzioni](#funzioni) · [Aggiornamenti](#gli-aggiornamenti) · [Domande frequenti](#domande-frequenti)

> **Versione pilota 0.16.122.** **Installer e aggiornamento**. La [release 0.16.122](https://github.com/1702micky/segretariommg/releases/tag/v0.16.122) contiene il Setup Windows, il pacchetto di aggiornamento, il modulo opzionale di trascrizione e i rispettivi checksum. [Note di rilascio della 0.16.122](docs/release-notes-v0.16.122.md) · [Note 0.16.121](docs/release-notes-v0.16.121.md) · [Note 0.16.120](docs/release-notes-v0.16.120.md) · [Verifiche della trascrizione 0.16.119](docs/release-notes-v0.16.119.md).

## Installazione

| Situazione | Come procedere |
| --- | --- |
| PC nuovo, senza Segretario MMG | [Scarica il Setup Windows](#pc-nuovo). |
| I file sono già installati in Windows, ma Segretario MMG manca in Chrome | [Aggiungi l’estensione al profilo Chrome che usi per Eumed](#aggiungere-lestensione-a-chrome). |
| Segretario MMG è già presente in Chrome | [Aggiorna la copia installata](#gli-aggiornamenti). Non serve aggiungerla di nuovo. |

### PC nuovo

La configurazione prevista comprende Windows a 64 bit, Google Chrome, i file dell’estensione, il programma di aggiornamento e, per l’IA, Ollama con un modello locale. Lo ZIP di aggiornamento e gli archivi **Source code** di GitHub non installano questi componenti.

[Scarica SegretarioMMG-Setup-0.16.122.exe](https://github.com/1702micky/segretariommg/releases/download/v0.16.122/SegretarioMMG-Setup-0.16.122.exe). È un installer pilota non firmato, sottoposto a scansione antivirus prima della pubblicazione. Prima prova su Windows di test, senza dati clinici; se Defender rileva una minaccia, interrompi e segnala il nome esatto. Non disattivare le protezioni di Windows. [Dettagli sulla distribuzione Windows](docs/verifica-installer-windows.md).

### Trascrizione locale della visita (opzionale)

Nella nuova installazione, il Setup propone l’opzione separata (non selezionata di default); chi aggiorna l’estensione e non ha ancora il motore deve installare esplicitamente il [modulo Trascrizione 0.16.122](https://github.com/1702micky/segretariommg/releases/download/v0.16.122/SegretarioMMG-Trascrizione-0.16.122.zip) seguendo la [guida Windows](docs/trascrizione-installazione.md). Se il modulo è già installato, la 0.16.122 non richiede reinstallarlo né riscaricare i modelli. L’updater ordinario non avvia né scarica programmi. La nuova analisi provvisoria di Ollama, facoltativa, lavora in pause ogni due minuti su piccoli blocchi; prepara il modello prima della registrazione e verifica comunque tutto a fine visita. Il modulo riceve soltanto audio dal microfono dopo l’avvio esplicito, non invia audio a Internet e non conserva registrazioni su disco. I modelli GGUF vengono predisposti prima della visita e restano disponibili per i successivi aggiornamenti.

Apri una singola cartella Eumed e scegli **Trascrivi visita (locale)**. Informa il paziente, avvia e termina la registrazione dal pannello dedicato; confronta originale ASR e testo rivisto per ogni segmento e attribuisci le voci solo se le riconosci. Gli indicatori segnalano possibili dati critici da verificare, non correggono il testo. La bozza cronologica è disponibile senza IA; Ollama locale propone soltanto sezioni per i segmenti già rivisti, senza riscrivere il contenuto clinico. Rivedi la bozza, copiala e salvala personalmente nella cartella corretta. Nessuna scrittura automatica in Eumed. Cambiare cartella o chiudere la finestra annulla il collegamento e cancella il testo dalla finestra. CPU consigliata come prima prova; Intel Vulkan opzionale, da verificare sul PC. Il modulo è sperimentale, da validare con dialoghi non clinici prima dell’uso reale. La segmentazione scarta parole/rumori che non superano due blocchi audio da 100 ms; parole a bassa voce o brevissime possono mancare. Non usare il testo come verbale integrale: verificare soprattutto negazioni, dosi, frequenze e unità.

Porting del progetto [live_transcribe v0.1.0, Alberto Cenzato](https://github.com/AlbertoCenzato/live_transcribe/releases/tag/v0.1.0); sorgenti originali e attribuzione in `third_party/live_transcribe`.

### Aggiungere l’estensione a Chrome

**Questo passaggio è manuale.** Seguilo se il programma è già installato in Windows. Nella cartella di installazione standard trovi `manifest.json` e la guida `COME-INIZIARE.txt`.

1. Apri **Google Chrome** con il profilo che usi per accedere a Eumed.
2. Copia `chrome://extensions` nella barra degli indirizzi e premi **Invio**.
3. Attiva **Modalità sviluppatore** in alto a destra e lasciala attiva.
4. Cerca **Segretario MMG**. Se c’è già, verifica che sia attivo e passa al [primo avvio](#primo-avvio). Mantieni una sola copia attiva.
5. Se manca, fai clic su **Carica estensione non pacchettizzata** in alto a sinistra.
6. Nella finestra di Windows seleziona la cartella **`C:\AI\segretario-mmg-extension`** e premi **Seleziona cartella**. Scegli la cartella che contiene `manifest.json`, senza aprire il file.
7. Controlla che la scheda **Segretario MMG** sia visibile e attiva. L’ID previsto è `nmhikenlhbfgbohbfbjamjmhcfmeclfa`.

Chrome legge i file da quella cartella. **Non spostarla e non eliminarla.** Se hai già eseguito la procedura di riparazione per un conflitto di ID, usa la cartella separata indicata dalla procedura (`Chrome-Extension`).

[Guida di Chrome al caricamento di un’estensione locale](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world?hl=it)

## Primo avvio

1. Apri [Eumed](https://medici.eumedweb.com/) o ricarica la scheda se era già aperta, dopo aver salvato eventuali lavori in corso.
2. Premi **MMG** nella pagina. Puoi anche aprire il pannello dall’icona di **Segretario MMG** nel menu Estensioni di Chrome.
3. Controlla la versione nella schermata iniziale. Se è disponibile un [aggiornamento](#gli-aggiornamenti), completalo prima di iniziare.
4. Con Ollama in esecuzione, premi **Aggiorna elenco** e scegli un modello locale. Il profilo Chrome ricorda la scelta. Per le funzioni IA che leggono immagini scegli un modello con supporto visivo.

**Prova senza inserire dati.** Scegli **Prescrivi esami da lista**, incolla l’elenco di esempio e avvia l’analisi.

```text
Glicemia
Creatinina
Emocromo
```

Confronta le voci riconosciute con l’elenco e fermati all’anteprima. Per questa prova non occorre trasferire dati in Eumed né inviare una prescrizione.

## Funzioni

| Attività | Quando usarla |
| --- | --- |
| **Referto già prescritto** | Gli esami sono già presenti in Eumed. Confronta i risultati letti con le righe da compilare. |
| **Referto non prescritto** | Mancano le righe degli esami. Verifica le associazioni con il catalogo prima di crearle. |
| **Prescrivi esami da lista** | Parti da testo, PDF o foto di una lista, anche con croci e spunte. Controlla quali esami sono stati selezionati. |
| **Documento specialistico** | Da una lettera, un referto o un testo del diario ottieni una proposta di nota, indicazioni, problemi con possibili codici ICD-9 ed esami richiesti. |
| **Consensi RM e mezzo di contrasto** | Verifica i dati proposti per i campi del modulo PDF. Le risposte da confermare richiedono una scelta esplicita. [Guida ai moduli RM](docs/CONSENSI-RM.md). |
| **Revisione clinica** | Dalla dashboard del paziente fai una domanda sui dati visibili, per esempio sull’andamento di un valore nel tempo. Controlla le fonti che accompagnano la risposta. |

### Moduli PDF senza campi interattivi

Per i moduli con testo digitale, controlla le proposte direttamente sulla pagina. Premi **Seleziona caselle (X)** e, se necessario, **Ingrandisci 2×**. Fai clic su una casella azzurra per aggiungere una X e clicca di nuovo per toglierla. Le caselle grigie sono bloccate. Verifica le risposte prima di scaricare la copia. [Dettagli su creatininemia, VFG e moduli già compilati](docs/CONSENSI-RM.md).

Prima di caricare il modulo mostra **Dati fisiologici** e **Accertamenti** in Eumed. Controlla il peso, la creatinina e il VFG proposti. Peso univoco in kg e data odierna del medico sono automatici negli spazi riconosciuti. Se per creatinina o VFG mancano data o unità, verificale alla fonte e usa **Conferma e ricalcola** prima di aggiungere crocette o firma.

### Se il modulo rimane vuoto

In **Consensi RM e mezzo di contrasto**, carica il PDF e attendi la fine di **Leggi modulo e cartella**. Premi **Scarica diagnostica modulo (.txt)** anche se non compare nessuna proposta. Il report distingue testo e spazi riconosciuti per pagina, disponibilità dei campi in Eumed e motivi delle esclusioni. Controlla il file prima di condividerlo. Non allegare il modulo del paziente.

### Dal documento a Eumed

- **Referti e liste.** Incolla il testo o carica un PDF, un JPEG o un PNG. Per i risultati controlla in particolare data, unità, valori e intervalli. Esami composti come emocromo e urine possono essere gestiti come referti estesi.
- **Esami da una lettera specialistica.** Apri *Accertamenti* nella cartella corretta. Verifica condizioni e scadenze, seleziona le voci associate al catalogo e premi **Porta i selezionati a Prescrivi esami da lista**. Controlla anche gli esami rimasti senza corrispondenza.
- **Stampa prospetto farmaci** in Revisione clinica apre i farmaci visibili, comprese le prescrizioni non continuative. È sufficiente la colonna **Farmaco / presidio sanitario** o **Farmaco**. Data di prescrizione, posologia e quantità vengono lette per nome quando sono disponibili, in qualsiasi ordine. Il prospetto adatta le righe e il testo a una sola facciata. Con elenchi lunghi controlla la leggibilità del PDF prima di consegnarlo. In alto riporta nome e cognome del paziente e data di generazione del PDF. Se il nominativo non è verificabile, completalo a mano. Verifica le righe, elimina quelle da escludere e inserisci compresse (anche 1/2 o 1/3) e note. Stampa A4 scarica il PDF nella metà superiore del foglio verticale, Stampa A5 usa il foglio orizzontale. **A4 per A5 verticale** ruota il prospetto di 90° in senso orario e lo centra in alto sul PDF A4, in uno spazio di 148 × 210 mm. Questa opzione è pensata per il caricamento centrale di un foglio A5 dal lato corto. Verifica che la stampante accetti questo caricamento senza ridimensionare o spostare la stampa. Stampa in dimensioni effettive. La bozza si cancella alla rilettura o al cambio di cartella o modalità.
- **Revisione clinica.** Verifica quali sezioni sono state lette. Se chiedi informazioni su un farmaco, specificane il nome. Ripeti la lettura quando cambia la cartella o vengono modificati i dati.

**Prima di inserire**, verifica paziente, documento originale e anteprima. Durante l’inserimento tieni Eumed in primo piano e lascia liberi i campi interessati. Alla fine controlla il risultato nel gestionale. Se l’operazione si interrompe, verifica le righe già compilate prima di riprovare.

## Gli aggiornamenti

1. Nella schermata iniziale premi **Verifica aggiornamenti**. Controlla la versione installata e quella disponibile su GitHub.
2. Salva il lavoro in corso e scegli **Apri Aggiorna-Segretario**. Se la finestra non compare, usa il collegamento **Aggiorna-Segretario** sul desktop.
3. **Chiudi completamente Chrome**, comprese le finestre degli altri profili. Premi **Invio** nella finestra di aggiornamento quando richiesto.
4. Attendi il messaggio finale. Il programma verifica il pacchetto, crea un backup e aggiorna i file. Riapri Chrome e controlla la versione nel pannello MMG.

Se il controllo automatico è attivo, viene eseguito all’accesso a Windows e ogni ora. Con Chrome aperto l’installazione viene rimandata. Ollama, i modelli e il programma di aggiornamento si gestiscono separatamente.

[Pacchetto ufficiale 0.16.122 per l’updater](https://github.com/1702micky/segretariommg/releases/download/v0.16.122/segretario-mmg-update.zip) · Per applicarlo usa **Aggiorna-Segretario**. Evita di estrarre lo ZIP sopra i file installati.

## Domande frequenti

### Il pulsante MMG non compare in Eumed

Verifica di essere su `medici.eumedweb.com` nel profilo Chrome corretto. Apri `chrome://extensions`, controlla che **Segretario MMG** sia attivo e ricarica la pagina di Eumed quando non ci sono operazioni in corso. Se la scheda dell’estensione manca, [aggiungila a Chrome](#aggiungere-lestensione-a-chrome).

### Chrome segnala che manca il manifest

Controlla in Esplora file che la cartella scelta contenga direttamente `manifest.json`. Se mancano i file dell’installazione, consulta [PC nuovo](#pc-nuovo).

### Ollama non risponde o la lista dei modelli è vuota

Avvia Ollama sul PC e premi **Aggiorna elenco**. Se Ollama risponde ma l’elenco resta vuoto, verifica di aver installato almeno un modello locale. I modelli cloud sono esclusi dal selettore.

### Dove vengono elaborati i documenti?

L’analisi IA usa Ollama sul PC. Eumed opera online. Il controllo delle versioni contatta GitHub e i download di aggiornamenti e modelli richiedono Internet.

### Come segnalo un problema?

Apri una [segnalazione pubblica su GitHub](https://github.com/1702micky/segretariommg/issues/new/choose) con versione, funzione usata, passaggi, risultato atteso e risultato ottenuto. Riproduci il problema con **dati inventati**. Se disponibile, usa **Scarica report diagnostico (.txt)** e controllane il contenuto prima di condividerlo.

Non pubblicare referti, schermate di cartelle cliniche, log clinici o dati personali. I log locali di installazione e aggiornamento si trovano in `%LOCALAPPDATA%\SegretarioMMG`.

## Come si disinstalla

1. In `chrome://extensions` premi **Rimuovi** sulla scheda di Segretario MMG. Chiudi completamente Chrome.
2. In **Impostazioni di Windows → App → App installate** cerca **Segretario MMG** e scegli **Disinstalla**. Puoi anche usare **Disinstalla Segretario MMG** dal menu Start.
3. Conferma con l’account usato per l’installazione e riavvia Ollama o Windows per applicare le modifiche.

La disinstallazione conserva Ollama, i modelli, i backup, i log e i file aggiunti manualmente. I dati in Eumed restano invariati.

---

[Tutte le versioni](https://github.com/1702micky/segretariommg/releases) · [Informazioni per sviluppatori](docs/SVILUPPO.md)
