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
chrome.runtime = {
  id: "synthetic", getManifest: () => ({version: "0.0.1"}), getURL: path => path,
  onMessage: {addListener() {}},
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
  const panel = document.querySelector("#segretario-mmg-host")?.shadowRoot;
  if (!scriptErrors.length && panel?.getElementById("extensionUpdateStatus").textContent.includes("Sei aggiornato")
      && window.SegretarioMMG?.getExamConcept("TSH") === "TSH") {
    panel.getElementById("modePrescriptionList").click();
    const field = panel.getElementById("input");
    const result = panel.getElementById("results");
    field.value = "Analita sintetico";
    field.dispatchEvent(new Event("input", {bubbles:true}));
    document.querySelector(".info-paziente-title").textContent = "Cartella sintetica B";
    await new Promise(resolve => setTimeout(resolve, 0));
    if (!field.value && panel.getElementById("compile").disabled &&
        result?.textContent.includes("Cartella cambiata") && !scriptErrors.length) {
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
    if b"<title>MMG_BOOT_OK</title>" not in result.stdout:
        raise SystemExit("Synthetic page failed to initialize the extension scripts.")
print("Chrome initialized the extension and stopped a pending pasted list when the synthetic patient changed.")
