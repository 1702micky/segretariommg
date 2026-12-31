Segretario MMG 0.16.122 – elaborazione incrementale locale

Il riconoscimento audio GGUF di Alberto e il modulo nativo rimangono invariati. Nuova analisi facoltativa durante la registrazione: ogni due minuti valuta piccoli blocchi e solo in pausa, con modello locale piccolo già residente. Preparazione esplicita prima del microfono; un'unica elaborazione per volta, un thread CPU, budget breve, rinvio quando non disponibile e annullamento su nuova frase o richiesta in primo piano. Non viene misurato il carico reale CPU/GPU: la guardia non garantisce assenza di interferenze sul PC.

Categorie provvisorie, non riscrittura clinica. Ruoli scelti manualmente; cambi di testo, ruolo o modello azzerano l'analisi precedente. Dopo Stop e revisione, «Organizza con Ollama locale» ricompone solo i segmenti esattamente invariati e quelli nuovi/da rivedere, con riferimenti e ordine originali; nessuna copia o scrittura automatica. Se non riesce, resta disponibile la bozza cronologica. Tutto il testo resta in memoria di sessione e l'unico endpoint IA è Ollama loopback. Non richiede reinstallazione del modulo già presente.

I test simulano le visite, il timer, i guasti e la revisione; non costituiscono benchmark di inferenza concorrente su Windows. Gli errori ASR descritti nei benchmark sintetici rimangono possibili. Verificare sempre con dialoghi fittizi prima dell'uso clinico.

Chiudi Chrome e usa l’updater ufficiale. Non disabilitare le protezioni Windows in caso di rilevamento antivirus.
