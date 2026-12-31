# /// script
# requires-python = ">=3.11,<3.14"  # PyAudio has no Windows wheels for 3.14 yet
# dependencies = ["pyaudio>=0.2.14", "transformers[torch,audio]>=5.27.0"]
# ///
"""Live microphone transcription with Cohere Transcribe 2 Nano, on the local CPU.

    uv run live_transcribe.py [--language it]

The first run downloads the model (about 0.9 GB) from Hugging Face. Audio never
leaves this machine.

The model transcribes whole clips rather than a stream, so the phrase being
spoken is transcribed again as it grows to refresh the live line, then once more
when the speaker pauses.
"""

import argparse
import os
import queue
import shutil
import sys
from collections import deque
from collections.abc import Callable

import numpy as np
import pyaudio

MODEL = "CohereLabs/cohere-transcribe-2.0-nano"
LANGUAGES = "ar de el en es fr it ja ko nl pl pt vi zh".split()
# Best on a 16-core laptop. PyTorch gains nothing from more, and transcribe.cpp
# becomes over 30 times slower when it uses every core.
MAX_THREADS = 6
RATE = 16_000
CHUNK_FRAMES = RATE // 10  # 0.1 s; the constants below count these chunks

MIN_THRESHOLD = 50  # speech level (RMS); raise it if noise triggers transcription
CALIBRATION_CHUNKS = 10
PREROLL_CHUNKS = 5  # audio kept from before speech is detected
END_SILENCE_CHUNKS = 8  # pause that ends a phrase
MIN_LOUD_CHUNKS = 2  # ignore clicks and bumps
REFRESH_CHUNKS = 10  # new audio needed before refreshing the live line
MAX_PHRASE_CHUNKS = 150  # longer phrases are split at a quiet point
SPLIT_SEARCH_CHUNKS = 30


class Transcriber:
    def __init__(self, language: str | None, threads: int = MAX_THREADS):
        # Imported here so that live_transcribe_gguf.py works without PyTorch.
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        torch.set_num_threads(min(threads, os.cpu_count() or 1))
        self.inference_mode = torch.inference_mode
        self.language = language
        self.processor = AutoProcessor.from_pretrained(MODEL)
        self.model = AutoModelForSpeechSeq2Seq.from_pretrained(
            MODEL, dtype=torch.bfloat16, device_map="cpu"
        )

    def transcribe(self, chunks: list[np.ndarray]) -> str:
        audio = np.concatenate(chunks).astype(np.float32) / 32768
        inputs = self.processor.apply_transcription_request(audio, language=self.language)
        with self.inference_mode():
            outputs = self.model.generate(**inputs.to(dtype=self.model.dtype))
        text = self.processor.decode(
            outputs, skip_special_tokens=True, audio_chunk_index=inputs["audio_chunk_index"]
        )
        return text[0].strip()

    transcribe_final = transcribe


def rms(chunk: np.ndarray) -> float:
    return float(np.sqrt(np.mean(chunk.astype(np.float32) ** 2)))


def show_live(text: str) -> None:
    # Keep to one row: "\r" cannot rewrite a line that has wrapped.
    width = shutil.get_terminal_size().columns - 1
    if len(text) > width:
        text = "…" + text[-(width - 1) :]
    print(f"\r\x1b[K\x1b[2m{text}\x1b[0m", end="", flush=True)


def show_final(text: str) -> None:
    clear = "\r\x1b[K" if sys.stdout.isatty() else ""
    print(clear + text, end="\n" if text else "", flush=True)


def next_chunk(audio: queue.Queue) -> np.ndarray:
    try:
        return np.frombuffer(audio.get(timeout=5), np.int16)
    except queue.Empty:
        sys.exit("\nThe microphone stopped sending audio.")


def listen(audio: queue.Queue, transcriber) -> None:
    print("Measuring background noise, stay quiet...", file=sys.stderr)
    levels = sorted(rms(next_chunk(audio)) for _ in range(CALIBRATION_CHUNKS))
    # A low percentile, so talking during calibration does little harm.
    threshold = max(levels[len(levels) // 4] * 3, MIN_THRESHOLD)
    print("Listening. Press Ctrl+C to stop.\n", file=sys.stderr)

    live = sys.stdout.isatty()
    preroll: deque[np.ndarray] = deque(maxlen=PREROLL_CHUNKS)
    phrase: list[np.ndarray] = []
    loud_count = silent_run = refreshed_at = 0

    while True:
        chunk = next_chunk(audio)
        loud = rms(chunk) > threshold

        if not phrase:
            preroll.append(chunk)
            if loud:
                phrase = list(preroll)
                preroll.clear()
                loud_count, silent_run, refreshed_at = 1, 0, 0
            continue

        phrase.append(chunk)
        loud_count += loud
        silent_run = 0 if loud else silent_run + 1

        if silent_run >= END_SILENCE_CHUNKS:
            if loud_count >= MIN_LOUD_CHUNKS:
                show_final(transcriber.transcribe_final(phrase))
            phrase = []
        elif len(phrase) >= MAX_PHRASE_CHUNKS:
            tail = range(len(phrase) - SPLIT_SEARCH_CHUNKS, len(phrase))
            cut = min(tail, key=lambda i: rms(phrase[i]))
            show_final(transcriber.transcribe_final(phrase[:cut]))
            phrase = phrase[cut:]
            loud_count = sum(rms(c) > threshold for c in phrase)
            refreshed_at = 0
        elif (
            live
            and loud
            and loud_count >= MIN_LOUD_CHUNKS
            and len(phrase) - refreshed_at >= REFRESH_CHUNKS
            and audio.empty()  # catch up on recorded audio first
        ):
            refreshed_at = len(phrase)
            show_live(transcriber.transcribe(phrase))


def make_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Live microphone transcription")
    parser.add_argument(
        "--language",
        choices=LANGUAGES,
        help="spoken language; more reliable than auto-detection for short phrases "
        "(default: detect automatically)",
    )
    return parser


def run(load_transcriber: Callable) -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    if os.name == "nt":
        os.system("")  # enables ANSI escape codes in older Windows consoles

    print("Loading the model...", file=sys.stderr)
    transcriber = load_transcriber()
    audio: queue.Queue[bytes] = queue.Queue()

    # Recording in a callback keeps capturing while the model is running.
    def on_audio(data, frame_count, time_info, status):
        audio.put(data)
        return None, pyaudio.paContinue

    pa = pyaudio.PyAudio()
    try:
        stream = pa.open(
            format=pyaudio.paInt16,
            channels=1,
            rate=RATE,
            input=True,
            frames_per_buffer=CHUNK_FRAMES,
            stream_callback=on_audio,
        )
        try:
            listen(audio, transcriber)
        finally:
            stream.close()
    except OSError as error:
        sys.exit(f"Could not open the microphone: {error}")
    except KeyboardInterrupt:
        print("\nStopped.", file=sys.stderr)
    finally:
        pa.terminate()


if __name__ == "__main__":
    args = make_parser().parse_args()
    run(lambda: Transcriber(args.language))
