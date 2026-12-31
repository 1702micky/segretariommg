# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#     "huggingface-hub",
#     "numpy",
#     "pyaudio>=0.2.14",
#     "pyinstaller>=6.16",
#     "transcribe-cpp>=0.6,<0.7",
# ]
# ///
"""Build dist/live-transcribe.exe from live_transcribe_gguf.py.

    uv run build_exe.py

The model is not included: the program downloads it the first time it runs.
"""

from pathlib import Path

import PyInstaller.__main__
import transcribe_cpp_native

ROOT = Path(__file__).resolve().parent
NATIVE = Path(transcribe_cpp_native.__file__).parent / "_native"
NATIVE_TARGET = "transcribe_cpp_native/_native"

options = [
    str(ROOT / "live_transcribe_gguf.py"),
    "--name=live-transcribe",
    "--onefile",
    "--console",
    "--noconfirm",
    "--clean",
    f"--distpath={ROOT / 'dist'}",
    f"--workpath={ROOT / 'build'}",
    f"--specpath={ROOT / 'build'}",
    # transcribe_cpp finds its native package through entry point metadata.
    "--copy-metadata=transcribe-cpp",
    "--copy-metadata=transcribe-cpp-native",
    "--hidden-import=transcribe_cpp_native",
    "--hidden-import=transcribe_cpp_native._contract",
    # huggingface_hub looks for this metadata before using its fast downloader.
    "--copy-metadata=hf-xet",
    "--hidden-import=hf_xet",
    # Only live_transcribe.py's own PyTorch version needs these.
    "--exclude-module=torch",
    "--exclude-module=transformers",
]
for file in NATIVE.iterdir():
    if file.suffix == ".json":
        options.append(f"--add-data={file}:{NATIVE_TARGET}")
    else:
        options.append(f"--add-binary={file}:{NATIVE_TARGET}")

PyInstaller.__main__.run(options)
