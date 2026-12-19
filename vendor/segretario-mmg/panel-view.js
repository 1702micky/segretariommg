const SegretarioPanelView = (() => {
  "use strict";

  function mount(document, updateMarkup) {
    const host = document.createElement("div");
    host.id = "segretario-mmg-host";

    Object.assign(host.style, {
      position: "fixed",
      top: "70px",
      right: "18px",
      zIndex: "2147483647"
    });

    document.body.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
<style>
* {
  box-sizing: border-box;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
}

.panel {
  display: none;
  width: min(470px, calc(100vw - 20px));
  max-height: calc(100vh - 90px);
  background: white;
  border: 1px solid #999;
  border-radius: 10px;
  box-shadow: 0 8px 30px rgba(0,0,0,.28);
  color: #222;
  overflow: hidden;
}

.header {
  background: #30343b;
  color: white;
  padding: 10px 12px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: move;
}

.title {
  font-size: 15px;
  font-weight: 700;
}

.subtitle {
  font-size: 10px;
  opacity: .78;
  margin-top: 2px;
}

.close {
  background: transparent;
  color: white;
  border: 0;
  font-size: 20px;
  cursor: pointer;
}

.content {
  padding: 12px;
  max-height: calc(100vh - 145px);
  overflow-y: auto;
}

textarea {
  width: 100%;
  height: 210px;
  resize: vertical;
  border: 1px solid #aaa;
  border-radius: 6px;
  padding: 9px;
  font-family: Consolas, monospace;
  font-size: 12px;
}

.hint {
  font-size: 10px;
  color: #666;
  line-height: 1.45;
  margin-top: 6px;
}

.mode-chooser {
  padding: 4px 0 2px;
}

.mode-title {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 8px;
}

.mode-subtitle {
  font-size: 10px;
  color: #666;
  line-height: 1.4;
  margin-bottom: 10px;
}

.workflow-pane { font-size:11px; line-height:1.45; text-align:left; }
.workflow-pane h3, .workflow-pane h4 { font-size:12px; margin:10px 0 6px; }
.workflow-pane p { margin:4px 0; }
.workflow-pane section.row { margin-top:8px; }
.workflow-pane details { margin:6px 0; }
.workflow-pane summary { cursor:pointer; font-weight:600; }
#clinicalSummary > details { padding:8px; border-radius:5px; background:#f3f4f5; }
.workflow-pane blockquote { margin:5px 0; padding-left:8px; border-left:2px solid #aeb4ba; overflow-wrap:anywhere; }
.workflow-pane label[for] { display:block; font-weight:600; margin:6px 0 3px; }
.workflow-pane input:not([type=checkbox]):not([type=file]), .workflow-pane select {
  width:100%; color:#202326; background:#fff; border:1px solid #aaa; border-radius:6px;
  padding:7px; font-size:11px; margin:2px 0 5px;
}
.workflow-pane input[type=checkbox] { margin:0 3px 0 0; vertical-align:middle; }
.workflow-pane textarea { height:auto; min-height:64px; display:block; }
#visitText { min-height:116px; }
#clinicalInteraction { margin:10px 0; }
.workflow-pane .row > .action, .workflow-pane section > .action { margin-top:6px; }
.workflow-pane .result-links { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
.workflow-pane .status-message:empty { display:none; }
.workflow-pane a { color:#14572f; font-weight:600; }
.workflow-pane .mode-model { display:block; color:#666; }
.mode-buttons {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
}

.mode-choice {
  border: 1px solid #aeb4ba;
  border-radius: 7px;
  background: #f5f6f7;
  padding: 12px 10px;
  cursor: pointer;
  text-align: left;
  font-size: 12px;
  font-weight: 700;
}

.mode-choice small {
  display: block;
  font-size: 10px;
  font-weight: 400;
  color: #666;
  margin-top: 3px;
}

.mode-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #eef1f3;
  font-size: 10px;
}

.mode-back {
  border: 0;
  background: transparent;
  text-decoration: underline;
  cursor: pointer;
  font-size: 10px;
}

.buttons {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 7px;
  margin-top: 10px;
}

.action {
  border: 0;
  border-radius: 6px;
  padding: 9px;
  cursor: pointer;
  font-size: 11px;
  font-weight: 700;
  background: #e2e4e7;
  color: #202326;
}

.action-primary {
  grid-column: span 2;
  background: #16813d;
  color: white;
  font-size: 14px;
  padding: 13px 9px;
}

.action-confirm {
  background: #dcefe3;
  color: #14572f;
}

button:disabled {
  opacity: .35;
  cursor: not-allowed;
}

.file-row {
  display: grid;
  grid-template-columns: 1fr;
  gap: 6px;
  margin-top: 8px;
}

.file-pick {
  background: #f4f5f6;
  border: 1px solid #bbb;
  border-radius: 6px;
  padding: 8px;
  cursor: pointer;
  font-size: 11px;
  font-weight: 700;
}

.file-state {
  min-height: 14px;
  font-size: 10px;
  color: #666;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.clear-action {
  width: 100%;
  margin-top: 7px;
  padding: 6px;
  background: white;
  border: 1px solid #ccc;
  border-radius: 6px;
  cursor: pointer;
}

.status {
  border-top: 1px solid #ddd;
  margin-top: 12px;
  padding-top: 10px;
}

.status-title {
  font-size: 12px;
  font-weight: 700;
  margin-bottom: 7px;
}

.row {
  padding: 8px;
  margin-bottom: 7px;
  border-radius: 5px;
  background: #f3f4f5;
  font-size: 11px;
  line-height: 1.45;
}

.ok { border-left: 4px solid #39875b; }
.warning { border-left: 4px solid #d49a22; }
.error { border-left: 4px solid #b94040; }

.main-value {
  margin-top: 3px;
  font-size: 12px;
}

.range {
  display: block;
  margin-top: 5px;
}

.small {
  display: block;
  color: #666;
  font-size: 10px;
  margin-top: 4px;
}

.convert {
  display: block;
  margin-top: 5px;
  font-weight: 600;
}

.evidence {
  display: block;
  color: #666;
  font-size: 10px;
  font-style: italic;
  margin-top: 4px;
}

.summary {
  background: #eceff1;
  border-radius: 5px;
  padding: 8px;
  margin-top: 8px;
  font-size: 11px;
  line-height: 1.45;
}

.busy {
  opacity: .68;
}

#launcher {
  display: block;
  border: 0;
  border-radius: 20px;
  padding: 9px 14px;
  background: #30343b;
  color: white;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 5px 18px rgba(0,0,0,.28);
}
</style>

<button id="launcher">MMG</button>

<div class="panel" id="panel">
  <div class="header" id="header">
    <div>
      <div class="title">SEGRETARIO MMG</div>
      <div class="subtitle">
        Referti e liste di esami · elaborazione sul computer
      </div>
    </div>
    <button class="close" id="close">×</button>
  </div>

  <div class="content" id="content">
    <div class="mode-chooser" id="modeChooser">
      ${updateMarkup}
      <div class="mode-title">Cosa vuoi fare?</div>
      <div class="mode-subtitle">
        Apri in Eumed la sezione in cui vuoi lavorare, poi scegli un'attività.
      </div>
      <div style="margin:12px 0;padding:10px;background:#f3f4f5;border-radius:6px">
        <label for="aiModelSelect"><b>Modello IA</b></label>
        <div style="display:flex;gap:6px;margin-top:6px">
          <select id="aiModelSelect" disabled style="flex:1;min-width:0;padding:7px" aria-describedby="aiModelStatus">
            <option>Caricamento modelli…</option>
          </select>
          <button id="aiModelRefresh" type="button">Aggiorna elenco</button>
        </div>
        <div id="aiModelStatus" class="small" role="status" aria-live="polite">Ricerca dei modelli installati in Ollama…</div>
        <div class="small">La scelta vale per tutte le modalità e viene ricordata in questo profilo Chrome.</div>
      </div>
      <div class="mode-buttons">
        <button class="mode-choice" id="modeVisit" type="button">
          DOCUMENTO SPECIALISTICO
          <small>Ricava una nota per il diario, indicazioni e problemi riportati.</small>
        </button>
        <button class="mode-choice" id="modeConsent" type="button">
          CONSENSI RM E MEZZO DI CONTRASTO
          <small>Compila i campi del modulo o posiziona il testo sulla pagina.</small>
        </button>
        <button class="mode-choice" id="modeClinical" type="button">
          REVISIONE CLINICA
          <small>Apri la dashboard per verificare terapia e prescrizioni visibili.</small>
        </button>
        <button class="mode-choice" id="modePrescribed" type="button">
          REFERTO GIÀ PRESCRITTO
          <small>Apri Registrazione esiti → Inserimento da prescrizioni.</small>
        </button>
        <button class="mode-choice" id="modeUnprescribed" type="button">
          REFERTO NON PRESCRITTO
          <small>Apri Registrazione esiti → Inserimento senza prescrizioni.</small>
        </button>
        <button class="mode-choice" id="modePrescriptionList" type="button">
          PRESCRIVI ESAMI DA LISTA
          <small>Apri Accertamenti, non Dashboard. Puoi incollare una lista o caricare un file.</small>
        </button>
      </div>
    </div>

    <section id="documentView" class="workflow-pane" hidden>
      <div class="mode-bar">
        <span><b id="documentTitle"></b><span id="documentModel" class="mode-model"></span></span>
        <button id="documentBack" class="mode-back" type="button">Cambia modalità</button>
      </div>
      <div id="visitControls">
        <label for="visitText">Testo della lettera o del diario</label>
        <textarea id="visitText" rows="5" placeholder="Incolla il testo oppure carica un documento"></textarea>
      </div>
      <div class="file-row">
        <button id="documentFileButton" class="file-pick" type="button">CARICA PDF / JPEG / PNG</button>
        <input id="documentFile" type="file" hidden>
        <div id="documentFileStatus" class="file-state"></div>
      </div>
      <div class="buttons">
        <button id="documentRun" class="action action-primary" type="button"></button>
        <button id="documentOcrFast" class="action" type="button">LETTURA RAPIDA</button>
        <button id="documentOcrSlow" class="action" type="button">LETTURA CON IA</button>
      </div>
      <button id="documentClear" class="clear-action" type="button">Pulisci</button>
      <div class="status">
        <div class="status-title">Stato</div>
        <div id="documentStatus" class="summary status-message" role="status" aria-live="polite"></div>
        <div id="documentResult"></div>
      </div>
    </section>
    <section id="clinicalView" class="workflow-pane" hidden>
      <div class="mode-bar"><b>Revisione clinica</b><button id="clinicalBack" class="mode-back" type="button">Cambia modalità</button></div>
      <div id="clinicalSummary"></div>
      <div id="clinicalInteraction" class="status" hidden>
        <label for="clinicalQuestion">Domanda sulla dashboard</label>
        <textarea id="clinicalQuestion" rows="2" maxlength="1200" placeholder="Es. Come sono cambiate le pressioni registrate? Quali dati aiutano a rivalutare Omnic?"></textarea>
        <div class="buttons"><button id="clinicalAsk" class="action action-primary" type="button">Approfondisci con IA locale</button></div>
        <div id="clinicalAnswer" class="summary status-message" role="status" aria-live="polite"></div>
      </div>
      <button id="clinicalRefresh" class="clear-action" type="button">Rileggi dashboard</button>
    </section>
    <div id="workflowMain" style="display:none">
      <div class="mode-bar">
        <span id="modeLabel"></span>
        <button id="changeMode" class="mode-back" type="button">Cambia modalità</button>
      </div>

    <textarea
      id="input"
      placeholder="Incolla qui il testo copiato dal referto..."
    ></textarea>

    <div class="file-row">
      <button id="fileButton" class="file-pick" type="button">
        CARICA PDF / JPEG / PNG
      </button>
      <input
        id="fileInput"
        type="file"
        accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
        hidden
      >
      <div id="fileStatus" class="file-state"></div>
    </div>

    <div class="hint">
      Preferenze: creatinina → mg/dL · FT3/FT4 → pmol/L ·
      HbA1c → mmol/mol · calcio/lipidi → mg/dL.
      <br>
      I limiti di riferimento vengono compilati quando entrambi sono chiaramente indicati.
      
    </div>

    <div class="buttons">
      <button class="action action-primary" id="auto">INSERISCI VALORI IN AUTOMATICO</button>
      <button class="action" id="ocrFast">LETTURA RAPIDA</button>
      <button class="action" id="ocrSlow">LETTURA CON IA</button>
      <button class="action" id="extract">TROVA CORRISPONDENZE</button>
      <button class="action action-confirm" id="compile" disabled>INSERISCI VALORI</button>
    </div>

    <button id="clear" class="clear-action">Pulisci</button>

    <div class="status">
      <div class="status-title">Stato</div>
      <div id="results">Incolla un referto.</div>
      <button id="downloadDiagnostics" type="button" style="width:100%;margin-top:10px;padding:8px">Scarica report diagnostico (.txt)</button>
      <div class="small">Da allegare alle segnalazioni insieme ai valori del referto anonimizzati. Il report contiene tempi e conteggi, non il testo del referto.</div>
    </div>
    </div>
  </div>
</div>
`;
    return { host, shadow };
  }

  return Object.freeze({ mount });
})();
