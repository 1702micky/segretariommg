"""Pure word-to-speaker alignment; no audio, models, or role inference."""

def separate_words(text, words, turns):
    """Use explicit word timestamps. No overlap means unknown, not guessed role."""
    if not text.strip():
        return []
    if not words or not turns:
        return [(None, text.strip())]
    marks, cursor = [], 0
    for word in words:
        token = word.text.strip()
        found = text.find(token, cursor) if token else -1
        if found < 0:
            return [(None, text.strip())]  # preserve text if alignment fails
        overlap = [(min(end, word.t1_ms) - max(start, word.t0_ms), speaker) for start, end, speaker in turns]
        positive = [(n, speaker) for n, speaker in overlap if n > 0]
        best = max((n for n, _ in positive), default=0)
        choices = {speaker for n, speaker in positive if n == best}
        # Ties or overlapping different speakers are ambiguous.
        speaker = next(iter(choices)) if len(choices) == 1 and len({s for _,s in positive}) == 1 else None
        if not marks:
            marks.append((speaker, 0))
        elif marks[-1][0] != speaker:
            marks.append((speaker, found))
        cursor = found + len(token)
    ends = [i for _, i in marks[1:]] + [len(text)]
    return [(speaker, text[start:end].strip()) for (speaker,start),end in zip(marks,ends) if text[start:end].strip()]

