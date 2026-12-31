"""Check public download links and protect the contents of existing release tags."""
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Include both the payload and the sources used to build the downloadable assets.
RELEASE_INPUTS = [
    "manifest.json", "segretario.js", "background.js", "lab_catalog.json",
    "paddle_sandbox.html", "paddle_sandbox.js", "README.txt",
    "VERIFICA_PADDLEOCR_BROWSER.ps1", "PaddleOCR_Browser", "vendor", "installer",
    "INSTALLA_PADDLEOCR_BROWSER.ps1", "tools/build_installer.py",
    "local_transcription", "third_party", "tools/build_transcription_host.py", "tools/transcription-windows.lock",
    "docs/trascrizione-installazione.md", ".github/workflows/release.yml", "tools/check_release.py", "tools/scan_update_candidate.ps1",
]

def main():
    version = json.loads((ROOT / "manifest.json").read_text(encoding="utf-8"))["version"]
    tag = f"v{version}"
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    # Full installer distribution authorized starting with 0.16.88.
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version) or tuple(map(int, version.split("."))) < (0, 16, 88):
        raise SystemExit(f"Canale installer non approvato per {tag}.")
    base = f"https://github.com/1702micky/segretariommg/releases/download/{tag}/"
    expected = {base + "segretario-mmg-update.zip", base + f"SegretarioMMG-Setup-{version}.exe", base + f"SegretarioMMG-Trascrizione-{version}.zip"}
    links = set(re.findall(r'https://github\.com/1702micky/segretariommg/releases/download/[^\s")<>]+', readme))
    if (links != expected or f"**Versione pilota {version}.**" not in readme
            or "**Installer e aggiornamento**" not in readme):
        raise SystemExit(f"Allineare link installer e aggiornamento a {tag}.")
    tags = subprocess.check_output(["git", "tag", "--list", tag], cwd=ROOT, text=True)
    if tags.strip():
        changed = subprocess.check_output(
            ["git", "diff", "--name-only", tag, "HEAD", "--", *RELEASE_INPUTS],
            cwd=ROOT, text=True,
        )
        if changed:
            raise SystemExit(f"{tag} esiste già. Incrementare il manifest per distribuire:\n{changed}")
    print(f"Versione e link verificati per {tag}.")

if __name__ == "__main__":
    main()
