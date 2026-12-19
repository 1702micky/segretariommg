# Sviluppo e distribuzione

La pagina iniziale è dedicata a chi usa il programma. Qui sono raccolti i riferimenti per chi lo mantiene.

## Codice dell'estensione

Chrome carica i content script nell'ordine dichiarato in `manifest.json`, nel mondo isolato dell'estensione. I file in `vendor/segretario-mmg/` sono codice del progetto, distribuito anche agli updater già installati. Si possono modificare direttamente senza generare un bundle.

| Per intervenire su | File |
| --- | --- |
| Impostazioni, identità dell'estensione, date e utilità condivise | `extension-context.js` |
| Lettura delle griglie, selezione delle righe, scrittura campi e referti estesi | `eumed-grid.js`, `eumed-fields.js`, `eumed-long-reports.js` |
| Confronto di esami, campioni, unità e scelta dal catalogo | `lab-matching.js`, `exam-resolver.js` |
| Conversioni, valori, intervalli e formati dei laboratori | `measurement-values.js`, `report-measurements.js`, `report-layouts.js` |
| Estrazione locale con Ollama e analisi di esami già prescritti | `ollama-extraction.js`, `prescribed-extraction.js` |
| Lettura di PDF e immagini, OCR locale | `local-documents.js` |
| Referti senza prescrizione: catalogo, estrazione, inserimento | `unprescribed-catalog.js`, `unprescribed-extraction.js`, `unprescribed-entry.js` |
| Prescrizione da lista | `prescription-list.js` |
| Pannello aggiornamenti | `update-panel.js` |
| Struttura e stile del pannello | `panel-view.js` |
| Posizione del pannello e trascinamento | `panel-position.js` |
| Conteggi, tempi e report diagnostico anonimo | `diagnostics.js` |
| Collegamento dei controlli, revisione clinica e coordinamento dei flussi | `segretario.js` |

La [roadmap di manutenzione](ROADMAP.md) distingue i cambi di struttura dalle modifiche che richiedono convalida clinica separata.

I file di flusso condividono lo stato dell'istanza. L'inizializzazione dell'interfaccia avviene per ultima. Per un nuovo content script aggiornare il manifest e l'elenco dei file ammessi in `.gitignore`. La build verifica che ogni script del manifest sia nel pacchetto di aggiornamento.

## Test

```powershell
node --check segretario.js
node --check background.js
node --test tests/vaadin-regression.test.cjs tests/ollama-models.test.cjs tests/diagnostics.test.cjs tests/updates.test.cjs tests/documenti-clinici.test.cjs tests/panel-shell.test.cjs
python tests/content-startup.test.py
```

## Installer e release

Il workflow `.github/workflows/tests.yml` esegue test unitari e controlli di regressione dell’installer su ogni pull request (e su richiesta manuale).

Il workflow `.github/workflows/release.yml`, a ogni push su `main`, riusa gli stessi test, poi prepara PDF.js e PaddleOCR, compila l’installer su Windows e pubblica gli asset della versione indicata in `manifest.json`. Non sovrascrive release esistenti.

Per verificare una candidata senza pubblicare, usare il workflow **Tests** o una build locale su Windows isolato. Non lanciare **Build and publish release** come collaudo: anche se avviato manualmente su un ramo, può pubblicare la release visibile agli updater.

Per una nuova versione incrementare `manifest.version` e mantenere `manifest.key`, necessario per preservare l’identità dell’estensione e la configurazione delle origini Ollama.

Build locale su Windows, con i runtime già presenti in `vendor`:

```powershell
python tools/build_installer.py
```

L’installer è una build pilota non firmata. I controlli automatici non sostituiscono il collaudo completo su Windows pulito. Consultare la [guida di installazione e collaudo](../installer/LEGGIMI-INSTALLER.md).

## Dati e file esclusi

Non caricare referti, dati dei pazienti, log clinici, copie di lavoro o backup. Usare fixture sintetiche per i test. `vendor`, `work` e `outputs` sono esclusi dal repository; gli eseguibili si distribuiscono nelle release.

## Immagini della pagina iniziale

Le immagini SVG sono illustrazioni dell’interfaccia, dichiarate come tali. Non rappresentano schermate di Eumed con dati reali. I testi vanno mantenuti coerenti con quelli dell’estensione.
