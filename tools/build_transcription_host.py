"""Build the optional native messaging host, never install or run it."""
import hashlib
import json
import platform
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
NAME = "segretario-transcribe-host"


def package(root, host, target, version):
    if not (host / (NAME + ".exe")).is_file():
        raise ValueError("Missing native host executable")
    files = sorted(p for p in host.rglob("*") if p.is_file())
    inventory = []
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for path in files:
            if path.is_symlink() or path.suffix.lower() in {".gguf", ".wav", ".log"}:
                raise ValueError(f"Unexpected host file: {path.name}")
            name = "host/" + path.relative_to(host).as_posix()
            inventory.append({"path": name, "size": path.stat().st_size,
                              "sha256": hashlib.sha256(path.read_bytes()).hexdigest()})
            z.write(path, name)
        z.writestr("transcription-inventory.json", json.dumps({"version": version, "files": inventory}))
        for name in ("Install-Transcription.ps1", "Remove-Transcription.ps1", "Transcription.Helpers.ps1"):
            z.write(root / "installer/runtime" / name, name)
        z.write(root / "local_transcription/model_manifest.json", "model_manifest.json")
        z.write(root / "docs/trascrizione-installazione.md", "LEGGIMI-TRASCRIZIONE.md")
    with zipfile.ZipFile(target) as z:
        assert all(hashlib.sha256(z.read(item["path"])).hexdigest() == item["sha256"]
                   for item in inventory)


def main():
    if sys.platform != "win32" or sys.version_info[:2] != (3, 12) or platform.machine().lower() not in ("amd64", "x86_64"):
        raise SystemExit("Build requires CPython 3.12 Windows x64")
    work = ROOT / "work" / "transcription-build"
    work.mkdir(parents=True, exist_ok=True)
    env = work / "venv"
    subprocess.run([sys.executable, "-m", "venv", "--clear", str(env)], check=True)
    python = env / "Scripts/python.exe"
    subprocess.run([str(python), "-m", "pip", "--isolated", "install", "--index-url", "https://pypi.org/simple",
                    "--no-cache-dir", "--require-hashes", "--only-binary=:all:", "-r",
                    str(ROOT / "tools/transcription-windows.lock")], check=True)
    # Native provider discovers DLLs via its entry point metadata.
    subprocess.run([str(python), "-c", "import transcribe_cpp; assert any(d.device_type == 'cpu' for d in transcribe_cpp.backends())"], check=True)
    native = env / "Lib/site-packages/transcribe_cpp_native/_native"
    native_options = []
    for path in sorted(native.iterdir()):
        native_options.extend(["--add-data" if path.suffix == ".json" else "--add-binary",
                               str(path) + ";transcribe_cpp_native/_native"])
    if not any(native.glob("transcribe.dll")):
        raise ValueError("Missing native library")
    dist = work / "dist"
    subprocess.run([str(python), "-m", "PyInstaller", "--noconfirm", "--clean", "--onedir",
                    "--name", NAME, "--paths", str(ROOT), "--distpath", str(dist),
                    "--workpath", str(work / "build"), "--specpath", str(work),
                    "--copy-metadata", "transcribe-cpp", "--copy-metadata", "transcribe-cpp-native",
                    "--hidden-import", "transcribe_cpp_native", "--hidden-import", "transcribe_cpp_native._contract",
                    *native_options,
                    "--collect-all", "pyaudio",
                    "--add-data", str(ROOT / "local_transcription/model_manifest.json") + ";.",
                    str(ROOT / "local_transcription/host.py")], check=True)
    host = dist / NAME
    # Frozen executable smoke test: native messaging hello only, with an empty
    # synthetic LOCALAPPDATA. No audio, no model loading and no registration.
    import os
    import struct
    test_state = work / "smoke-localappdata"
    test_state.mkdir(exist_ok=True)
    message = json.dumps({"type": "hello", "protocol": 1}).encode("utf-8")
    result = subprocess.run([str(host / (NAME + ".exe")),
                             "chrome-extension://nmhikenlhbfgbohbfbjamjmhcfmeclfa/"],
                            input=struct.pack("<I", len(message)) + message,
                            capture_output=True, timeout=30,
                            env={**os.environ, "LOCALAPPDATA": str(test_state)})
    if result.returncode or len(result.stdout) < 4:
        raise ValueError("Frozen host hello smoke test failed")
    length = struct.unpack("<I", result.stdout[:4])[0]
    status = json.loads(result.stdout[4:])
    if length != len(result.stdout)-4 or status.get("status") != "models_missing":
        raise ValueError("Frozen host handshake failed")
    # Verify the packaged dynamic CPU backend and PyAudio import without
    # opening a microphone, loading a model, or provisioning anything.
    subprocess.run([str(host / (NAME + ".exe")), "--self-test"], capture_output=True,
                   check=True, timeout=60, env={**os.environ, "LOCALAPPDATA": str(test_state)})
    # Preserve license/notice texts of all installed wheels, including native dependencies.
    for path in (env / "Lib/site-packages").glob("*.dist-info"):
        for license in path.rglob("*"):
            if license.is_file() and any(x in license.name.lower() for x in ("license", "notice", "copying")):
                dest = host / "licenses" / path.name / license.relative_to(path)
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(license, dest)
    version = json.loads((ROOT / "manifest.json").read_text())["version"]
    target = ROOT / "outputs" / f"SegretarioMMG-Trascrizione-{version}.zip"
    target.parent.mkdir(exist_ok=True)
    package(ROOT, host, target, version)
    print(target)


if __name__ == "__main__":
    main()
