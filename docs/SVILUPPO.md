# Sviluppo e distribuzione

La pagina iniziale è dedicata a chi usa il programma. Qui sono raccolti i riferimenti per chi lo mantiene.

## Codice dell'estensione

Chrome carica in ordine i tre script dichiarati in `manifest.json`. In `vendor/segretario-mmg/` si trova codice del progetto: questa posizione permette anche agli updater già installati di distribuirlo.

- `lab-matching.js` contiene le funzioni pure per nomi e sinonimi degli esami, campioni, unità e punteggio di corrispondenza.
- `update-panel.js` contiene il markup del pannello aggiornamenti, gli eventi e gli stati di attesa ed errore.
- `segretario.js` collega i due moduli al resto dell'interfaccia e gestisce i flussi Eumed.

I test Node importano i due moduli direttamente. Per verificare anche la loro integrazione, eseguire tutti i test con `node --test tests/*.test.cjs` (Node 22).

## Test

```powershell
node --check segretario.js
node --check background.js
node --test tests/vaadin-regression.test.cjs tests/ollama-models.test.cjs tests/diagnostics.test.cjs
```

## Installer e release

Il workflow `.github/workflows/tests.yml` esegue test unitari e controlli di regressione dell’installer su ogni pull request (e su richiesta manuale).

Il workflow `.github/workflows/release.yml`, a ogni push su `main`, riusa gli stessi test, poi prepara PDF.js e PaddleOCR, compila l’installer su Windows e pubblica gli asset della versione indicata in `manifest.json`. Non sovrascrive release esistenti.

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
