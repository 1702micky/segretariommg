"""Load every declared content script in Chrome on a synthetic, offline page."""
import html
import json
import os
import shutil
import subprocess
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
setTimeout(() => {
  const panel = document.querySelector("#segretario-mmg-host")?.shadowRoot;
  if (!scriptErrors.length && panel?.getElementById("extensionUpdateStatus").textContent.includes("Sei aggiornato")
      && window.SegretarioMMG?.getExamConcept("TSH") === "TSH"
      && window.SegretarioMMG.version === chrome.runtime.getManifest().version) {
    document.title = "MMG_BOOT_OK";
  }
}, 50);
</script>
"""
windows_chrome = next(
    (candidate for key in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
     if os.environ.get(key)
     if (candidate := Path(os.environ[key]) / "Google/Chrome/Application/chrome.exe").is_file()),
    None,
)
chrome = (os.environ.get("MMG_TEST_CHROME") or windows_chrome
          or shutil.which("google-chrome") or shutil.which("chromium"))
if not chrome:
    raise SystemExit("Install Chrome/Chromium or set MMG_TEST_CHROME for the offline startup test.")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
    fixture = Path(folder) / "fixture.html"
    fixture.write_text(page, encoding="utf-8")
    result = subprocess.run(
        [str(chrome), "--headless=new", "--disable-gpu", "--disable-background-networking",
         "--no-first-run", f"--user-data-dir={folder}/profile", "--virtual-time-budget=3000",
         "--dump-dom", fixture.as_uri()],
        check=True, capture_output=True, timeout=60,
    )
    if b"<title>MMG_BOOT_OK</title>" not in result.stdout:
        raise SystemExit("Synthetic page failed to initialize the extension scripts.")
print("Chrome initialized all manifest scripts, the update panel and the laboratory resolver.")
