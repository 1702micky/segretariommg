"""Load every declared content script in Chrome on a synthetic, offline page."""
import html
import json
import os
import subprocess
import shutil
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))
scripts = "\n".join(
    f'<script src="{html.escape((ROOT / script).as_uri())}"></script>'
    for script in manifest["content_scripts"][0]["js"]
)
page = """<!doctype html><meta charset="utf-8"><body>
<script>
const scriptErrors = [];
document.body.innerHTML += '<div class="info-paziente"><span class="info-paziente-title">Cartella sintetica A</span></div>';
window.addEventListener("error", event => scriptErrors.push(event.message || "script load failed"), true);
const transcriptionPorts = [];
chrome.runtime = {
  id: "synthetic", getManifest: () => ({version: "0.0.1"}), getURL: path => path,
  onMessage: {addListener() {}},
  connect({name}) {
    if(name !== "segretario-transcribe-binding-v1") throw Error("Unexpected synthetic port");
    const messages=[], disconnects=[];
    const p={sent:[],closed:false,onMessage:{addListener:fn=>messages.push(fn)},onDisconnect:{addListener:fn=>disconnects.push(fn)},
      postMessage(m){if(this.closed) throw Error("closed");this.sent.push(m);if(m.type==="bind")messages.forEach(fn=>fn({type:"bound"}));},
      disconnect(){if(!this.closed){this.closed=true;disconnects.forEach(fn=>fn());}}};
    transcriptionPorts.push(p);return p;
  },
  sendMessage(message, callback) {
    callback({ok: true, models: [], update: {state: "current", checkedAt: 1}});
  }
};
chrome.storage = {local: {get: async () => ({}), set: async () => {}}};
window.fetch = async () => ({ok: true, json: async () => ({entries: []})});
</script>
""" + scripts + """
<script>
setTimeout(async () => {
  // Synthetic Vaadin form. The menu shifts the input beyond the caption midpoint.
  const layout = document.createElement("div");
  layout.className = "v-gridlayout";
  layout.style.display = "flex";
  layout.innerHTML = `
    <div class="v-gridlayout-slot">
      <div class="v-caption" id="exam-caption" for="exam-widget">
        <span class="v-captiontext" style="display:inline-block;width:80px">Accertamento</span><span>*</span>
      </div>
      <div id="exam-widget" class="v-customcomponent" aria-labelledby="exam-caption" style="display:flex">
        <div role="menubar" style="width:49px"></div>
        <div class="v-filterselect"><input class="v-filterselect-input"></div>
      </div>
    </div>
    <div class="v-gridlayout-slot">
      <div class="v-caption" id="date-caption" for="date-input"><span class="v-captiontext">Data</span></div>
      <div class="v-datefield"><input id="date-input" aria-labelledby="date-caption" class="v-datefield-textfield"></div>
    </div>`;
  for (const [id, label, field] of [
    ["value", "Valore", '<input class="v-textfield">'],
    ["min", "Minimo", '<input class="v-textfield">'],
    ["max", "Massimo", '<input class="v-textfield">'],
    ["result", "Risultato", '<input class="v-filterselect-input">'],
    ["report", "Referto", '<textarea class="v-textarea"></textarea>']
  ]) {
    layout.insertAdjacentHTML("beforeend", `<div class="v-gridlayout-slot">
      <div class="v-caption" for="test-${id}"><span class="v-captiontext">${label}</span></div>
      <div id="test-${id}">${field}</div></div>`);
  }
  document.body.append(layout);
  const exam = layout.querySelector(".v-filterselect-input");
  const form = getNonPrescribedForm();
  if (form.accertamento !== exam || form.date !== layout.querySelector("#date-input")) return;
  for (const key of ["value", "min", "max", "result", "report"]) {
    if (form[key] !== layout.querySelector(`#test-${key} > *`)) return;
  }
  const duplicate = exam.cloneNode();
  exam.after(duplicate);
  if (getNonPrescribedForm().accertamento) return;
  duplicate.remove();
  layout.querySelector(".v-caption").setAttribute("for", "date-input");
  if (getNonPrescribedForm().accertamento) return;
  layout.querySelector(".v-caption").removeAttribute("for");
  if (getNonPrescribedForm().accertamento !== exam) return;
  layout.querySelector("#exam-widget").removeAttribute("aria-labelledby");
  exam.setAttribute("aria-labelledby","exam-caption");
  if (getNonPrescribedForm().accertamento !== exam) return;
  exam.setAttribute("aria-labelledby","date-caption");
  if (getNonPrescribedForm().accertamento) return;
  exam.removeAttribute("aria-labelledby");
  if (getNonPrescribedForm().accertamento !== exam) return;
  const save = document.createElement("button");
  save.className = "v-button primary icon-only";
  save.textContent = "Salva";
  document.body.append(save);
  if (findExactNonPrescribedLocalSave(form.report)) return;
  const local = save.cloneNode(true);
  layout.append(local);
  if (findExactNonPrescribedLocalSave(form.report) !== local) return;
  layout.append(local.cloneNode(true));
  if (findExactNonPrescribedLocalSave(form.report)) return;
  save.remove();
  layout.remove();

  const grid = document.createElement("div");
  grid.className = "v-grid";
  grid.innerHTML = `
    <table><thead class="v-grid-header"><tr><th>Accertamento</th><th>Minimo</th><th>Valore</th></tr></thead>
    <tbody class="v-grid-body"><tr class="v-grid-row-focused">
      <td class="v-grid-cell">TEST</td><td class="v-grid-cell" id="test-minimum">2</td>
      <td class="v-grid-cell" id="test-value">5</td></tr></tbody></table>
    <div class="v-grid-editor">
      <div class="v-grid-editor-cells frozen"><div></div></div>
      <div class="v-grid-editor-cells">
        <div class="numeric-field"><input class="v-textfield"></div>
        <div class="numeric-field"><input class="v-textfield"></div>
      </div>
    </div>`;
  document.body.append(grid);
  const row = grid.querySelector("tbody tr");
  const [minimum, value] = grid.querySelectorAll("input");
  const editor = () => examEditorForCell(row, "TEST", CONFIG.valueColumn);
  if (editor() !== value || examEditorForCell(row, "TEST", CONFIG.minColumn) !== minimum) return;
  row.className = "";
  value.id = "value-editor";
  row.cells[2].setAttribute("aria-owns", value.id);
  if (editor() !== value) return;
  row.cells[2].removeAttribute("aria-owns");
  value.setAttribute("aria-labelledby", "test-value");
  if (editor() !== value) return;
  value.setAttribute("aria-labelledby", "test-minimum");
  if (editor()) return;
  row.cells[2].append(value.parentElement);
  if (editor()) return;
  value.removeAttribute("aria-labelledby");
  if (editor() !== value) return;
  grid.remove();

  const request = document.createElement("div");
  request.className = "v-horizontallayout v-layout v-horizontal";
  request.innerHTML = `
    <input class="v-filterselect-input"><input aria-label="Accertamento" class="v-filterselect-input">
    <div class="v-slot-esenzione-prescrizione"><input class="v-filterselect-input"></div>
    <input aria-label="Priorità" class="v-filterselect-input">
    <div class="v-slot-friendly"><button role="button" class="v-button-friendly">Aggiungi</button></div>`;
  document.body.append(request);
  const entry = getPrescriptionListForm();
  if (entry.accertamento !== request.querySelector("[aria-label=Accertamento]") ||
      entry.confirm !== request.querySelector("button") || !entry.priority || !entry.exemption) return;
  entry.confirm.after(entry.confirm.cloneNode(true));
  if (getPrescriptionListForm().confirm) return;
  request.remove();
  document.body.dataset.formTest = "passed";
  const panel = document.querySelector("#segretario-mmg-host")?.shadowRoot;
  if (!scriptErrors.length && panel?.getElementById("extensionUpdateStatus").textContent.includes("Sei aggiornato")
      && window.SegretarioMMG?.getExamConcept("TSH") === "TSH") {
    window.SegretarioMMG.show();
    const transcribe = panel.getElementById("modeTranscribe");
    transcribe.click();
    if(transcriptionPorts.length!==1 || !transcribe.disabled ||
       JSON.stringify(transcriptionPorts[0].sent)!=='[{"type":"bind"}]') return;
    document.querySelector(".info-paziente-title").textContent = "Cartella sintetica nuova";
    await new Promise(resolve => setTimeout(resolve, 0));
    if(!transcriptionPorts[0].closed || transcribe.disabled) return;
    document.body.dataset.transcriptionTest = "passed";
    document.querySelector(".info-paziente-title").textContent = "Cartella sintetica A";
    panel.getElementById("modePrescriptionList").click();
    const field = panel.getElementById("input");
    const result = panel.getElementById("results");
    field.value = "Analita sintetico";
    field.dispatchEvent(new Event("input", {bubbles:true}));
    document.querySelector(".info-paziente-title").textContent = "Cartella sintetica B";
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!field.value && panel.getElementById("compile").disabled &&
        result?.textContent.includes("Cartella cambiata") && !scriptErrors.length) {
      const el = id => panel.getElementById(id);
      document.body.insertAdjacentHTML("beforeend", `<table>
        <thead><tr><th>Farmaco / presidio sanitario</th><th>Data presc.</th><th>Posologia</th><th>Qtà</th></tr></thead>
        <tbody><tr class="prescrizione-continuativa"><td>ALFA</td><td></td><td>test</td><td>2</td></tr>
        <tr><td>BETA</td><td></td><td></td><td></td></tr></tbody></table>`);
      document.querySelector(".info-paziente-title").textContent =
        "Dott.ssa Alfa Beta – DE ESEMPIO ADA (F) – età 45 (11/12/80) – DSMDAA80T51Z000X";
      el("modeClinical").click();
      el("sheetOpen").click();
      const body = el("sheetRows");
      if (!el("medicineSheet").open || body.rows.length !== 2 || el("sheetHead").textContent !== "Farmacoh 6h 8h 12h 16h 19h 22Note") return;
      if (el("sheetPatient").textContent !== "Paziente: ADA DE ESEMPIO") return;
      const fields = body.rows[0].querySelectorAll("input,textarea");
      if (fields.length !== 7 || Array.from(fields).some(field => field.value)) return;
      fields[0].value = "1/2";
      fields[5].value = "1/3";
      fields[6].value = "Nota sintetica";
      body.rows[1].querySelector("button").click();
      body.rows[0].querySelector("button").click();
      if (!el("sheetA4").disabled || !el("sheetA5").disabled || !el("sheetRotated").disabled) return;
      el("sheetUndo").click();
      const downloads = [];
      const render = SegretarioMedicineSheet.create;
      const printed = [];
      const draw = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
        printed.push(text);
        return draw.call(this, text, ...args);
      };
      SegretarioMedicineSheet.create = (rows, format, patientName) => {
        if (JSON.stringify(rows) !== JSON.stringify([["ALFA","1/2","","","","","1/3","Nota sintetica"]])) throw Error("Unexpected data");
        return render(rows, format, patientName);
      };
      HTMLAnchorElement.prototype.click = function() { downloads.push(this.download); };
      el("sheetA4").click();
      el("sheetA5").click();
      el("sheetRotated").click();
      const date = new Date().toLocaleDateString("it-IT", {day:"2-digit", month:"2-digit", year:"numeric"});
      for (const text of ["Paziente: ADA DE ESEMPIO", "Data di stampa: " + date])
        if (printed.filter(value => value === text).length !== 3) return;
      if (/DSMDAA|Alfa Beta|11.12.80/.test(printed.join())) return;
      if (downloads.join() !== "prospetto-farmaci-A4.pdf,prospetto-farmaci-A5.pdf,prospetto-farmaci-A4-A5-verticale.pdf") return;
      const many = Array.from({length:36}, (_,i) =>
        ["SINTETICO " + i, "1/2", "", "", "", "", "1/3", i % 3 ? "" : "Riga uno" + String.fromCharCode(10) + "Riga due"]);
      // Inspect the ASCII PDF commands synchronously, without racing the headless virtual clock.
      const OriginalBlob = window.Blob;
      let pdf;
      window.Blob = class extends OriginalBlob {
        constructor(parts, options) {
          super(parts, options);
          pdf = parts.filter(part => typeof part === "string").join("");
        }
      };
      for (const [format, pageHeight, expected] of [
        ["A4", 297, [210,0,0,148,0,149]],
        ["A5", 148, [210,0,0,148,0,0]],
        ["A4-A5-verticale", 297, [0,-210,148,0,31,297]]
      ]) {
        printed.length = 0;
        const {blob,smallText} = render(many, format, "ADA DE ESEMPIO");
        if (blob.type !== "application/pdf" || !blob.size) return;
        const mm = n => Math.round(Number(n) * 25.4 / 72 * 100) / 100;
        const box = pdf.split("/MediaBox [")[1].split("]")[0].split(" ").map(mm);
        const matrix = pdf.split(" cm /Sheet Do Q")[0].split("stream" + String.fromCharCode(10) + "q ").at(-1).split(" ").map(mm);
        if (box.join() !== [0,0,210,pageHeight].join() || matrix.join() !== expected.join()) return;
        if (!smallText || !pdf.includes("/Count 1 /Kids [3 0 R]") || pdf.split("/Type /Page ").length !== 2) return;
        if (printed.filter(t => t === "Farmaco").length !== 1 || printed.filter(t => t === "1/3").length !== 36 ||
            printed.filter(t => t === "Riga due").length !== 12 || !many.every(r => printed.includes(r[0]))) return;
      }
      window.Blob = OriginalBlob;
      document.querySelector(".info-paziente-title").textContent = "Cartella sintetica C";
      await new Promise(resolve => setTimeout(resolve, 0));
      if (body.rows.length || el("medicineSheet").open || el("sheetPatient").textContent) return;
      el("clinicalRefresh").click();
      el("sheetOpen").click();
      if (el("sheetPatient").textContent.startsWith("Nominativo non verificato") && !scriptErrors.length)
        document.title = "MMG_BOOT_OK";
    }
  }
}, 50);
</script>
"""
chrome = os.environ.get("MMG_TEST_CHROME") or next(
    candidate for key in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
    if os.environ.get(key)
    if (candidate := Path(os.environ[key]) / "Google/Chrome/Application/chrome.exe").is_file()
) if os.name == "nt" else os.environ.get("MMG_TEST_CHROME") or shutil.which("chromium")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
    fixture = Path(folder) / "fixture.html"
    fixture.write_text(page, encoding="utf-8")
    extra = ["--no-sandbox"] if os.environ.get("MMG_CHROME_NO_SANDBOX") == "1" else []
    result = subprocess.run(
        [str(chrome), *extra, "--headless=new", "--disable-gpu", "--disable-background-networking",
         "--no-first-run", f"--user-data-dir={folder}/profile", "--virtual-time-budget=3000",
         "--dump-dom", fixture.as_uri()],
        check=True, capture_output=True, timeout=60,
    )
    if b'data-form-test="passed"' not in result.stdout:
        raise SystemExit("Synthetic Vaadin form recognition failed.")
    if b'data-transcription-test="passed"' not in result.stdout:
        raise SystemExit("Synthetic transcription chart binding failed.")
    if b"<title>MMG_BOOT_OK</title>" not in result.stdout:
        raise SystemExit("Synthetic page failed to initialize the extension scripts.")
print("Chrome initialized the extension and stopped a pending pasted list when the synthetic patient changed.")
