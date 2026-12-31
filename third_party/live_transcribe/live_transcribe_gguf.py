# /// script
# requires-python = ">=3.11,<3.14"  # PyAudio has no Windows wheels for 3.14 yet
# dependencies = ["huggingface-hub", "numpy", "pyaudio>=0.2.14", "transcribe-cpp>=0.6,<0.7"]
# ///
"""Live microphone transcription with a quantized GGUF build of Cohere Transcribe 2 Nano.

    uv run live_transcribe_gguf.py [--language it] [--device intel] [--diarize]

Works like live_transcribe.py, which must be in the same folder, but runs the
model with transcribe.cpp instead of PyTorch, on the CPU or a GPU. With --diarize,
each finished phrase is labelled with who said it, for up to 8 speakers.
"""

import os
import sys

import numpy as np

from diarization import Diarizer, label_words
from live_transcribe import MAX_THREADS, RATE, make_parser, run

REPO = "handy-computer/cohere-transcribe-2.0-nano-gguf"
QUANTS = ["Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0"]
DEFAULT_QUANT = "Q4_K_M"  # fastest in benchmark.py


def find_device(name: str):
    """Return the CPU, or the first GPU with `name` in its description."""
    import transcribe_cpp

    devices = transcribe_cpp.backends()
    if name.lower() == "cpu":
        return next(d for d in devices if d.device_type == "cpu")
    gpus = [d for d in devices if d.device_type in ("gpu", "igpu")]
    for gpu in gpus:
        if name.lower() in gpu.description.lower():
            return gpu
    found = ", ".join(gpu.description for gpu in gpus) or "none"
    sys.exit(f"No GPU matches '{name}'. GPUs found: {found}.")


class GgufTranscriber:
    def __init__(
        self,
        language: str | None,
        quant: str = DEFAULT_QUANT,
        threads: int = MAX_THREADS,
        diarize: bool = False,
        device: str = "cpu",
    ):
        import transcribe_cpp
        from huggingface_hub import hf_hub_download

        transcribe_cpp.set_log_callback(None)
        self.language = language
        selected = find_device(device)
        path = hf_hub_download(REPO, f"cohere-transcribe-2.0-nano-{quant}.gguf")
        self.model = transcribe_cpp.Model(path, device=selected)
        self.session = self.model.session(n_threads=min(threads, os.cpu_count() or 1))
        self.diarizer = Diarizer(selected, threads) if diarize else None
        if selected.device_type != "cpu":
            self._warm_up(selected.description)

    def _warm_up(self, gpu: str) -> None:
        """Make the driver compile its GPU programs now, not on the first phrase."""
        print(f"Preparing {gpu}, slow the first time...", file=sys.stderr)
        noise = np.random.default_rng(0).normal(0, 0.01, 2 * RATE).astype(np.float32)
        for timestamps in ("none", "word") if self.diarizer else ("none",):
            self.session.run(noise, language=self.language, timestamps=timestamps)
        if self.diarizer:
            self.diarizer.session.run(noise)

    def transcribe(self, chunks: list[np.ndarray]) -> str:
        audio = np.concatenate(chunks).astype(np.float32) / 32768
        result = self.session.run(audio, language=self.language, timestamps="none")
        return result.text.strip()

    def transcribe_final(self, chunks: list[np.ndarray]) -> str:
        if self.diarizer is None:
            return self.transcribe(chunks)
        audio = np.concatenate(chunks).astype(np.float32) / 32768
        result = self.session.run(audio, language=self.language, timestamps="word")
        text = result.text.strip()
        return label_words(text, result.words, self.diarizer.diarize(audio)) if text else ""


if __name__ == "__main__":
    parser = make_parser()
    parser.add_argument(
        "--quant",
        choices=QUANTS,
        default=DEFAULT_QUANT,
        help="quantization level (default: %(default)s)",
    )
    parser.add_argument(
        "--device",
        default="cpu",
        help="cpu, or part of a GPU's name such as intel or nvidia (default: %(default)s)",
    )
    parser.add_argument(
        "--diarize",
        action="store_true",
        help="label who is speaking (downloads another 109 MB on first use)",
    )
    args = parser.parse_args()
    run(
        lambda: GgufTranscriber(
            args.language, args.quant, diarize=args.diarize, device=args.device
        )
    )
