"""Synthetic package tests, no executable launched, no microphone or registry."""
import importlib.util
import json
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("builder", ROOT / "tools/build_transcription_host.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)
with tempfile.TemporaryDirectory() as temp:
    temp = Path(temp)
    host = temp / "host"
    host.mkdir()
    (host / "segretario-transcribe-host.exe").write_bytes(b"synthetic executable")
    (host / "_internal").mkdir()
    (host / "_internal" / "test.dll").write_bytes(b"synthetic dependency")
    target = temp / "module.zip"
    builder.package(ROOT, host, target, "0.16.119")
    with zipfile.ZipFile(target) as z:
        names = set(z.namelist())
        assert names == {"host/segretario-transcribe-host.exe", "host/_internal/test.dll",
                         "transcription-inventory.json", "model_manifest.json",
                         "Install-Transcription.ps1", "Remove-Transcription.ps1",
                         "Transcription.Helpers.ps1", "LEGGIMI-TRASCRIZIONE.md"}
        assert json.loads(z.read("transcription-inventory.json"))["version"] == "0.16.119"
        assert not any(n.endswith(".gguf") for n in names)
    (host / "patient.wav").write_bytes(b"synthetic")
    try:
        builder.package(ROOT, host, target, "0.16.119")
        raise AssertionError("Unexpected audio allowed")
    except ValueError:
        pass
updater = (ROOT / "installer/runtime/Update.ps1").read_text(encoding="utf-8-sig")
assert "Install-Transcription" not in updater and "host.exe" not in updater
setup = (ROOT / "installer/Setup.ps1").read_text(encoding="utf-8-sig")
assert "$transcription.Checked=$false" in setup
assert "if($transcription.Checked)" in setup
for path in ("tools/scan_update_candidate.ps1", ".github/workflows/release.yml"):
    assert 'SegretarioMMG-Trascrizione-$version.zip' in (ROOT / path).read_text(encoding="utf-8-sig")
assert "targetScans.Count -ne 6" in (ROOT / ".github/workflows/release.yml").read_text()
print("Optional packaging, isolation and release gate checks passed")
