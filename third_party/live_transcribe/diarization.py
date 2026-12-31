"""Speaker labels for live transcription, with Nemotron 3 Diarization.

The model can follow a live stream, but on a laptop CPU that leaves too little
time for transcription. Instead it runs once per phrase, on a short sample of
each known voice followed by the phrase, so speakers keep their numbers.
"""

import os
from collections import defaultdict

import numpy as np

REPO = "handy-computer/Nemotron-3-Diarization-gguf"
FILE = "Nemotron-3-Diarization-Q8_0.gguf"
MAX_SPEAKERS = 8  # limit of the model
RATE = 16_000
SAMPLES_PER_MS = RATE // 1000
SAMPLE_LENGTH = 4 * RATE  # longer voice samples make every phrase slower
MIN_NEW_VOICE = RATE  # speech needed before a voice gets its own number
GAP = np.zeros(int(0.3 * RATE), np.float32)

Turn = tuple[int, int, int | None]  # start ms, end ms, speaker (None: unknown)


class Diarizer:
    def __init__(self, device, threads: int):
        import transcribe_cpp
        from huggingface_hub import hf_hub_download

        self.model = transcribe_cpp.Model(hf_hub_download(REPO, FILE), device=device)
        self.session = self.model.diarize_session(n_threads=min(threads, os.cpu_count() or 1))
        self.voices: dict[int, np.ndarray] = {}

    def diarize(self, phrase: np.ndarray) -> list[Turn]:
        """Return who speaks when in a phrase of 16 kHz mono float32 audio."""
        parts: list[np.ndarray] = []
        spans: dict[int, tuple[int, int]] = {}
        offset = 0
        for speaker, voice in self.voices.items():
            spans[speaker] = (offset, offset + len(voice))
            parts += [voice, GAP]
            offset += len(voice) + len(GAP)

        # The model numbers speakers afresh on each run; `label` is its number.
        segments = [
            (s.t0_ms * SAMPLES_PER_MS, s.t1_ms * SAMPLES_PER_MS, s.speaker_id)
            for s in self.session.run(np.concatenate([*parts, phrase]))
        ]
        speakers = self._match_voices(segments, spans)
        turns = sorted(
            (max(start - offset, 0), end - offset, label)
            for start, end, label in segments
            if end > offset
        )
        for label in dict.fromkeys(label for _, _, label in turns):
            self._learn_voice(label, phrase, turns, speakers)
        return [
            (start // SAMPLES_PER_MS, end // SAMPLES_PER_MS, speakers.get(label))
            for start, end, label in turns
        ]

    @staticmethod
    def _match_voices(segments, spans) -> dict[int, int]:
        """Map the model's labels to known speakers by overlap with their samples."""
        overlaps: dict[tuple[int, int], int] = defaultdict(int)
        for start, end, label in segments:
            for speaker, (first, last) in spans.items():
                overlaps[label, speaker] += max(0, min(end, last) - max(start, first))
        speakers: dict[int, int] = {}
        for (label, speaker), overlap in sorted(overlaps.items(), key=lambda item: -item[1]):
            if overlap and label not in speakers and speaker not in speakers.values():
                speakers[label] = speaker
        return speakers

    def _learn_voice(self, label, phrase, turns, speakers) -> None:
        """Number a new voice, or extend a short sample, using non-overlapped speech."""
        alone = np.zeros(len(phrase), bool)
        for start, end, other in turns:
            if other == label:
                alone[start:end] = True
        for start, end, other in turns:
            if other != label:
                alone[start:end] = False
        speech = phrase[alone]

        if label not in speakers:
            if len(speech) < MIN_NEW_VOICE or len(self.voices) >= MAX_SPEAKERS:
                return
            speakers[label] = len(self.voices) + 1
        speaker = speakers[label]
        known = self.voices.get(speaker, speech[:0])
        if len(known) < SAMPLE_LENGTH:
            self.voices[speaker] = np.concatenate([known, speech])[:SAMPLE_LENGTH]


def label_words(text: str, words, turns: list[Turn]) -> str:
    """Split a transcript into one line per speaker.

    `words` have `text`, `t0_ms` and `t1_ms`, in the order they appear in `text`.
    """
    if not words:
        return text

    lines: list[tuple[int | None, int]] = []  # speaker, where their text starts
    speaker = None
    position = 0
    for word in words:
        speaker = _speaker_of(word, turns, speaker)
        found = text.find(word.text.strip(), position)
        start = found if found >= 0 else position
        if not lines:
            lines.append((speaker, 0))
        elif speaker != lines[-1][0]:
            lines.append((speaker, start))
        position = start + (len(word.text.strip()) if found >= 0 else 0)

    ends = [start for _, start in lines[1:]] + [len(text)]
    return "\n".join(
        f"Speaker {speaker or '?'}: {text[start:end].strip()}"
        for (speaker, start), end in zip(lines, ends)
    )


def _speaker_of(word, turns: list[Turn], previous: int | None) -> int | None:
    """Pick the turn that overlaps a word most, or else the nearest one."""
    if not turns:
        return None

    def closeness(turn: Turn) -> tuple[int, bool]:
        start, end, speaker = turn
        # Negative when they don't overlap: minus the distance between them.
        return min(end, word.t1_ms) - max(start, word.t0_ms), speaker == previous

    return max(turns, key=closeness)[2]
