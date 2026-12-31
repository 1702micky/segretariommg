# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = [
#     "huggingface-hub",
#     "numpy",
#     "pyaudio>=0.2.14",
#     "transcribe-cpp>=0.6,<0.7",
#     "transformers[torch,audio]>=5.27.0",
# ]
# ///
"""Compare the CPU speed of live_transcribe.py and live_transcribe_gguf.py.

    uv run benchmark.py [--threads 6] [--rounds 3] [--repeats 5]

Times the transcribe() call the live scripts make, on clips as long as the
phrases they send. Each engine runs in its own process, and the engines take
turns over several rounds so that a warming CPU affects them all alike.
"""

import argparse
import multiprocessing
import statistics
import time
import wave

import numpy as np
from huggingface_hub import hf_hub_download

from live_transcribe import MAX_THREADS, MODEL, RATE, Transcriber
from live_transcribe_gguf import QUANTS, REPO, GgufTranscriber

CLIPS = {"it": "it_it-1842__row_000443.wav", "en": "en_us-1852__row_000300.wav"}
SECONDS = [2, 5, 10, 15]
PYTORCH = "PyTorch BF16"


def load_clip(name: str) -> np.ndarray:
    with wave.open(hf_hub_download(MODEL, f"tests/audio/{name}")) as wav:
        return np.frombuffer(wav.readframes(wav.getnframes()), np.int16)


def measure(engine: str, threads: int, repeats: int) -> tuple[float, dict[int, list[float]]]:
    """Return the load time and the transcription times for each clip length."""
    start = time.perf_counter()
    if engine == PYTORCH:
        transcriber = Transcriber(None, threads)
    else:
        transcriber = GgufTranscriber(None, engine.removeprefix("GGUF "), threads)
    load_time = time.perf_counter() - start

    clips = {language: load_clip(name) for language, name in CLIPS.items()}
    transcriber.transcribe([clips["en"][: 5 * RATE]])  # warm-up

    times: dict[int, list[float]] = {seconds: [] for seconds in SECONDS}
    for _ in range(repeats):
        for seconds in SECONDS:
            for language, clip in clips.items():
                transcriber.language = language
                start = time.perf_counter()
                transcriber.transcribe([clip[: seconds * RATE]])
                times[seconds].append(time.perf_counter() - start)
    return load_time, times


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark PyTorch against GGUF on the CPU")
    parser.add_argument("--threads", type=int, default=MAX_THREADS)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--repeats", type=int, default=5)
    args = parser.parse_args()

    engines = [PYTORCH] + [f"GGUF {quant}" for quant in QUANTS]
    # Keep downloads out of the load times.
    hf_hub_download(MODEL, "model.safetensors")
    for quant in QUANTS:
        hf_hub_download(REPO, f"cohere-transcribe-2.0-nano-{quant}.gguf")

    loads: dict[str, list[float]] = {engine: [] for engine in engines}
    times: dict[str, dict[int, list[float]]] = {
        engine: {seconds: [] for seconds in SECONDS} for engine in engines
    }
    spawn = multiprocessing.get_context("spawn")
    for number in range(args.rounds):
        for engine in engines if number % 2 == 0 else reversed(engines):
            print(f"Round {number + 1}/{args.rounds}: {engine}", flush=True)
            with spawn.Pool(1) as pool:
                load_time, results = pool.apply(measure, (engine, args.threads, args.repeats))
            loads[engine].append(load_time)
            for seconds, values in results.items():
                times[engine][seconds] += values

    medians = {
        engine: {seconds: statistics.median(times[engine][seconds]) for seconds in SECONDS}
        for engine in engines
    }
    totals = {engine: sum(medians[engine].values()) for engine in engines}

    print(f"\nMedian seconds to transcribe a clip, {args.threads} threads\n")
    header = "".join(f"{f'{seconds} s':>9}" for seconds in SECONDS)
    print(f"{'Engine':<14}{header}{'x realtime':>12}{'speed-up':>10}{'load':>9}")
    for engine in engines:
        cells = "".join(f"{medians[engine][seconds]:>8.2f}s" for seconds in SECONDS)
        realtime = sum(SECONDS) / totals[engine]
        speedup = totals[PYTORCH] / totals[engine]
        load = statistics.median(loads[engine])
        print(f"{engine:<14}{cells}{realtime:>11.1f}x{speedup:>9.2f}x{load:>8.1f}s")


if __name__ == "__main__":
    main()
