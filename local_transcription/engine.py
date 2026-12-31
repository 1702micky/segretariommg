"""Local adaptation of Alberto Cenzato's v0.1.0 speech/diarization approach.

No network access, no implicit download, no clinical logging. Model paths are
supplied only by host after the fixed manifest and hashes have been checked.
"""
from collections import defaultdict
import os
import numpy as np
from local_transcription.labeling import separate_words

RATE = 16000
SAMPLE_LENGTH = 4 * RATE
GAP = np.zeros(int(0.3 * RATE), dtype=np.float32)
MAX_SPEAKERS = 8


def choose_device(backends, mode):
    if mode == "cpu":
        matches = [d for d in backends if d.device_type == "cpu"]
    elif mode == "intel":
        matches = [d for d in backends if d.device_type in ("gpu", "igpu") and "intel" in d.description.lower()]
    else:
        raise ValueError("unsupported_device")
    if not matches:
        raise ValueError("device_unavailable")
    return matches[0]


class LocalDiarizer:
    def __init__(self, session):
        self.session = session
        self.voices = {}

    def turns(self, phrase):
        parts, spans, offset = [], {}, 0
        for speaker, voice in self.voices.items():
            spans[speaker] = (offset, offset + len(voice))
            parts += [voice, GAP]
            offset += len(voice) + len(GAP)
        augmented = np.concatenate([*parts, phrase])
        try:
            segments = [(s.t0_ms * 16, s.t1_ms * 16, s.speaker_id) for s in self.session.run(augmented)]
        finally:
            augmented.fill(0)
        overlaps = defaultdict(int)
        for start, end, label in segments:
            for speaker, (first, last) in spans.items():
                overlaps[label, speaker] += max(0, min(end, last) - max(start, first))
        speakers = {}
        for (label, speaker), overlap in sorted(overlaps.items(), key=lambda item: -item[1]):
            if overlap and label not in speakers and speaker not in speakers.values():
                speakers[label] = speaker
        turns = sorted((max(start - offset, 0), min(end - offset, len(phrase)), label)
                       for start, end, label in segments if end > offset and start < offset + len(phrase))
        for label in dict.fromkeys(label for _, _, label in turns):
            alone = np.zeros(len(phrase), bool)
            for start, end, other in turns:
                if other == label:
                    alone[start:end] = True
            for start, end, other in turns:
                if other != label:
                    alone[start:end] = False
            speech = phrase[alone]
            try:
                if label not in speakers:
                    if len(speech) < RATE or len(self.voices) >= MAX_SPEAKERS:
                        continue
                    speakers[label] = len(self.voices) + 1
                speaker = speakers[label]
                known = self.voices.get(speaker)
                if known is None or len(known) < SAMPLE_LENGTH:
                    new = np.concatenate([known if known is not None else speech[:0], speech])[:SAMPLE_LENGTH].copy()
                    if known is not None:
                        known.fill(0)
                    self.voices[speaker] = new
            finally:
                speech.fill(0)
                alone.fill(False)
        return [(start / 16, end / 16, speakers.get(label)) for start, end, label in turns if end > start]

    def clear(self):
        for voice in self.voices.values():
            voice.fill(0)
        self.voices.clear()




class LocalEngine:
    def __init__(self, models, mode, diarize=True):
        import transcribe_cpp
        transcribe_cpp.set_log_callback(None)
        device = choose_device(transcribe_cpp.backends(), mode)
        threads = min(6, os.cpu_count() or 1)
        self.model = transcribe_cpp.Model(str(models['asr']), device=device)
        self.session = self.model.session(n_threads=threads)
        self.diar_model = transcribe_cpp.Model(str(models['diarization']), device=device) if diarize else None
        self.diarizer = LocalDiarizer(self.diar_model.diarize_session(n_threads=threads)) if self.diar_model else None
        # Driver compilation and model startup occurs before any microphone opens.
        if device.device_type != 'cpu':
            noise = np.random.default_rng(0).normal(0, 0.01, 2 * RATE).astype(np.float32)
            try:
                self.session.run(noise, language='it', timestamps='word' if diarize else 'none')
                if self.diarizer:
                    self.diarizer.session.run(noise)
            finally:
                noise.fill(0)

    def transcribe(self, frames):
        audio = np.frombuffer(b''.join(frames), dtype='<i2').astype(np.float32) / 32768
        try:
            result = self.session.run(audio, language='it', timestamps='word' if self.diarizer else 'none')
            text = result.text.strip()
            if not self.diarizer:
                return [(None,text)] if text else []
            return separate_words(text, result.words, self.diarizer.turns(audio)) if text else []
        finally:
            audio.fill(0)

    def clear(self):
        if self.diarizer:
            self.diarizer.clear()
        self.diarizer = self.diar_model = self.session = self.model = None
