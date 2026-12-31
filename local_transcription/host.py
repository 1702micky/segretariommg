"""Chrome Native Messaging host: one bounded, explicitly started visit.

This process deliberately does not implement any network/download operation.
The browser owns the patient binding; only an opaque random session reaches
this helper. No transcript/PCM is kept on disk or printed to diagnostic logs.
"""
from collections import deque
import hashlib
import json
import os
from pathlib import Path
import queue
import re
import struct
import sys
import threading
import time

ORIGIN = 'chrome-extension://nmhikenlhbfgbohbfbjamjmhcfmeclfa/'
PROTOCOL = 1
MAX_FRAME = 65536
RATE = 16000
CHUNK_SAMPLES = 1600
CHUNK_BYTES = CHUNK_SAMPLES * 2
MAX_QUEUE = 150
MAX_PHRASE = 150
MAX_SECONDS = 30 * 60
MAX_CHARS = 80000
MAX_SEGMENTS = 2500
HEARTBEAT_SECONDS = 15
STOP_GRACE_SECONDS = 30


class ProtocolError(ValueError):
    pass


def read_exact(stream, length):
    parts = bytearray()
    while len(parts) < length:
        piece = stream.read(length - len(parts))
        if not piece:
            if not parts:
                return None
            raise ProtocolError('partial_frame')
        parts.extend(piece)
    return bytes(parts)


def read_frame(stream):
    raw = read_exact(stream, 4)
    if raw is None:
        return None
    length = struct.unpack('<I', raw)[0]  # Windows x64 little-endian
    if not 0 < length <= MAX_FRAME:
        raise ProtocolError('invalid_size')
    payload = read_exact(stream, length)
    if payload is None:
        raise ProtocolError('partial_frame')
    try:
        obj = json.loads(payload.decode('utf-8'), parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (UnicodeError, ValueError):
        raise ProtocolError('invalid_json') from None
    if not isinstance(obj, dict):
        raise ProtocolError('invalid_object')
    return obj


def write_frame(stream, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode('utf-8')
    if not 0 < len(raw) <= MAX_FRAME:
        raise ProtocolError('invalid_output_size')
    stream.write(struct.pack('<I', len(raw)) + raw)
    stream.flush()


def session_id(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', value))


def command(message):
    kind = message.get('type')
    if kind == 'hello' and set(message) == {'type', 'protocol'} and type(message['protocol']) is int and message['protocol'] == PROTOCOL:
        return kind
    if kind == 'start' and set(message) == {'type','session','device','diarize','consent'} and session_id(message['session']) and message['device'] in ('cpu','intel') and type(message['diarize']) is bool and message['consent'] is True:
        return kind
    if kind in ('heartbeat','stop','cancel') and set(message) == {'type','session'} and session_id(message['session']):
        return kind
    raise ProtocolError('invalid_command')


def model_dir():
    appdata = os.environ.get('LOCALAPPDATA')
    if not appdata or not Path(appdata).is_absolute():
        raise ValueError('models_missing')
    return Path(appdata) / 'SegretarioMMG' / 'models'


def model_paths(root, *, hashes=False, diarize=True, manifest=None, cancelled=lambda:False):
    if manifest is None:
        manifest = json.loads(Path(__file__).with_name('model_manifest.json').read_text(encoding='utf-8'))
    if manifest.get('schema') != 1:
        raise ValueError('models_manifest')
    root = Path(root).resolve()
    files = {}
    for item in manifest['files']:
        role, name = item['role'], item['filename']
        if role not in ('asr','diarization') or role in files or not re.fullmatch(r'[A-Za-z0-9_.-]+\.gguf',name):
            raise ValueError('models_manifest')
        if role == 'diarization' and not diarize:
            continue
        path = root / name
        if path.is_symlink() or path.resolve().parent != root or not path.is_file() or path.stat().st_size != item['size']:
            raise ValueError('models_missing')
        if hashes:
            sha = hashlib.sha256()
            with path.open('rb') as f:
                while chunk := f.read(1024 * 1024):
                    if cancelled():
                        raise ValueError('cancelled')
                    sha.update(chunk)
            if sha.hexdigest() != item['sha256']:
                raise ValueError('models_integrity')
        files[role] = path
    if set(files) != ({'asr','diarization'} if diarize else {'asr'}):
        raise ValueError('models_manifest')
    return files


def rms(frame):
    samples = struct.unpack('<' + 'h' * CHUNK_SAMPLES, frame)
    return (sum(x*x for x in samples) / CHUNK_SAMPLES) ** .5


class PhraseBuffer:
    """Simple pause segmentation adapted from upstream; all buffers bounded."""
    def __init__(self):
        self.calibration = []
        self.threshold = None
        self.preroll = deque(maxlen=5)
        self.phrase = []
        self.silent = self.loud = 0

    def push(self, frame):
        if len(frame) != CHUNK_BYTES:
            raise ValueError('audio_frame')
        level = rms(frame)
        if self.threshold is None:
            self.calibration.append(level)
            if len(self.calibration) >= 10:
                self.threshold = max(sorted(self.calibration)[2] * 3, 50)
                self.calibration.clear()
            return []
        loud = level > self.threshold
        if not self.phrase:
            self.preroll.append(frame)
            if loud:
                self.phrase = list(self.preroll)
                self.preroll.clear()
                self.loud, self.silent = 1, 0
            return []
        self.phrase.append(frame)
        self.loud += int(loud)
        self.silent = 0 if loud else self.silent + 1
        if self.silent >= 8:
            result = self.phrase if self.loud >= 2 else []
            self.phrase = []
            return result
        if len(self.phrase) >= MAX_PHRASE:
            cut = min(range(len(self.phrase)-30, len(self.phrase)), key=lambda i:rms(self.phrase[i]))
            result, self.phrase = self.phrase[:cut], self.phrase[cut:]
            self.loud = sum(rms(x) > self.threshold for x in self.phrase)
            return result
        return []

    def finish(self):
        """Flush a phrase on explicit stop, even without the usual final pause."""
        result = self.phrase if self.loud >= 2 else []
        self.clear()
        return result

    def clear(self):
        self.calibration.clear()
        self.preroll.clear()
        self.phrase = []
        self.loud = self.silent = 0


class Visit:
    def __init__(self, sid, send, *, device, diarize, models=None, engine_factory=None, audio_factory=None):
        self.sid = sid
        self.send = send
        self.device = device
        self.diarize = diarize
        self.models = models
        self.engine_factory = engine_factory
        self.audio_factory = audio_factory
        self.stop_event = threading.Event()
        self.cancelled = threading.Event()
        self.finished = threading.Event()
        self.overflow = threading.Event()
        self.time_limit = threading.Event()
        self.audio = queue.Queue(maxsize=MAX_QUEUE)
        self.start_at = self.last_heartbeat = time.monotonic()
        self.stop_at = None
        self.total_chars = self.seq = 0
        self.thread = threading.Thread(target=self.run, name='local-transcription', daemon=True)

    def emit(self, kind, **fields):
        if not self.cancelled.is_set():
            self.send({'type':kind, 'session':self.sid, **fields})

    def heartbeat(self):
        self.last_heartbeat = time.monotonic()

    def stop(self, cancel=False):
        if cancel:
            self.cancelled.set()
        if self.stop_at is None:
            self.stop_at = time.monotonic()
        self.stop_event.set()

    def clear_queue(self):
        while True:
            try: self.audio.get_nowait()
            except queue.Empty: break

    def add_audio(self, data):
        if self.stop_event.is_set():
            return False
        if not isinstance(data, bytes) or len(data) != CHUNK_BYTES:
            self.overflow.set(); self.stop(); return False
        try:
            self.audio.put_nowait(data)
            return True
        except queue.Full:
            self.overflow.set(); self.stop(); return False

    def process(self, frames, engine):
        if not frames or self.cancelled.is_set() or self.overflow.is_set():
            return
        try:
            turns = engine.transcribe(frames)
        finally:
            frames.clear()
        for speaker, text in turns:
            if self.cancelled.is_set():
                return
            if not isinstance(text,str) or not text.strip():
                continue
            speaker = speaker if type(speaker) is int and 1 <= speaker <= 8 else None
            for pos in range(0,len(text),4000):
                part = text[pos:pos+4000]
                if self.total_chars + len(part) > MAX_CHARS or self.seq >= MAX_SEGMENTS:
                    raise ValueError('transcript_limit')
                self.total_chars += len(part); self.seq += 1
                self.emit('segment', seq=self.seq, speaker=speaker, text=part)

    def run(self):
        engine = pa = stream = None
        phrases = PhraseBuffer()
        ok = False
        error = None
        try:
            self.emit('state', state='loading')
            models = self.models if self.models is not None else model_paths(model_dir(), hashes=True, diarize=self.diarize, cancelled=self.stop_event.is_set)
            if self.stop_event.is_set():
                ok = True; return
            if self.engine_factory is None:
                from local_transcription.engine import LocalEngine
                factory = LocalEngine
            else:
                factory = self.engine_factory
            engine = factory(models, self.device, self.diarize)
            if self.stop_event.is_set():
                ok = True; return
            if self.audio_factory is None:
                import pyaudio
                pa = pyaudio.PyAudio()
                def callback(data, _frames, _timing, status):
                    if status:
                        self.overflow.set(); self.stop()
                        return None,pyaudio.paComplete
                    return None,pyaudio.paContinue if self.add_audio(data) else pyaudio.paComplete
                stream = pa.open(format=pyaudio.paInt16, channels=1, rate=RATE, input=True,
                                 frames_per_buffer=CHUNK_SAMPLES, stream_callback=callback, start=False)
            else:
                stream = self.audio_factory(self.add_audio)
            if self.stop_event.is_set():
                ok = True; return
            stream.start_stream()
            self.emit('state', state='calibrating')
            while not self.stop_event.is_set():
                if not stream.is_active():
                    raise ValueError('microphone_stopped')
                try: frame = self.audio.get(timeout=.2)
                except queue.Empty: continue
                calibrating=phrases.threshold is None
                self.process(phrases.push(frame), engine)
                if calibrating and phrases.threshold is not None:
                    self.emit('state',state='recording')
            # Close mic before flushing any already captured audio.
            if stream.is_active(): stream.stop_stream()
            stream.close(); stream = None
            if self.overflow.is_set():
                raise ValueError('audio_overrun')
            if not self.cancelled.is_set():
                self.emit('state', state='stopping')
                while not self.cancelled.is_set():
                    try: frame = self.audio.get_nowait()
                    except queue.Empty: break
                    self.process(phrases.push(frame), engine)
                self.process(phrases.finish(), engine)
            if self.time_limit.is_set():
                raise ValueError('time_limit')
            ok = True
        except Exception as exc:
            known = {'models_missing','models_manifest','models_integrity','device_unavailable','audio_overrun','microphone_stopped','transcript_limit','time_limit','cancelled'}
            error = str(exc) if isinstance(exc, ValueError) and str(exc) in known else 'local_engine_failed'
        finally:
            self.stop_event.set()
            try:
                if stream is not None: stream.close()
            except Exception: pass
            try:
                if pa is not None: pa.terminate()
            except Exception: pass
            try:
                if engine is not None: engine.clear()
            except Exception: pass
            phrases.clear(); self.clear_queue()
            try:
                if not ok and error != 'cancelled': self.emit('error', code=error or 'local_engine_failed')
                self.emit('ended', complete=ok and not self.overflow.is_set())
            except (OSError,ProtocolError): pass
            self.finished.set()


class Host:
    def __init__(self, source, sink, *, visit_factory=Visit, now=time.monotonic, exit_process=os._exit):
        self.source, self.sink = source, sink
        self.visit_factory, self.now, self.exit_process = visit_factory, now, exit_process
        self.lock = threading.Lock()
        self.session = None
        self.hello = False
        self.done = threading.Event()

    def send(self, data):
        with self.lock: write_frame(self.sink,data)

    def watchdog(self):
        while not self.done.wait(.25):
            visit = self.session
            if visit is None or visit.finished.is_set(): continue
            t = self.now()
            if t - visit.last_heartbeat > HEARTBEAT_SECONDS:
                visit.stop(cancel=True)
                self.exit_process(1)
                return
            if t - visit.start_at > MAX_SECONDS and visit.stop_at is None:
                visit.time_limit.set()
                visit.stop()
            if visit.stop_at is not None and t - visit.stop_at > STOP_GRACE_SECONDS:
                visit.stop(cancel=True)
                self.exit_process(1)
                return

    def run(self):
        threading.Thread(target=self.watchdog,daemon=True,name='transcription-watchdog').start()
        try:
            while (message := read_frame(self.source)) is not None:
                kind = command(message)
                if kind == 'hello':
                    if self.hello: raise ProtocolError('duplicate_hello')
                    self.hello = True
                    try:
                        model_paths(model_dir(), hashes=False)
                        status = 'ready'
                    except Exception: status = 'models_missing'
                    self.send({'type':'status','protocol':PROTOCOL,'status':status})
                elif not self.hello:
                    raise ProtocolError('hello_required')
                elif kind == 'start':
                    # Intentionally one visit/process, including after stop.
                    if self.session is not None: raise ProtocolError('one_visit_only')
                    self.session = self.visit_factory(message['session'],self.send,device=message['device'],diarize=message['diarize'])
                    self.session.thread.start()
                elif self.session is None or self.session.sid != message['session']:
                    raise ProtocolError('wrong_session')
                elif kind == 'heartbeat': self.session.heartbeat()
                else: self.session.stop(cancel=kind == 'cancel')
        except (OSError,ProtocolError):
            pass
        finally:
            self.done.set()
            if self.session is not None:
                self.session.stop(cancel=True)
                self.session.thread.join(timeout=1)
                if self.session.thread.is_alive():
                    self.exit_process(1)  # This helper only, never Chrome or other processes.


def self_test():
    """Frozen Windows build check; no audio device or model is opened."""
    try:
        import transcribe_cpp
        import pyaudio
        from local_transcription.engine import choose_device
        choose_device(transcribe_cpp.backends(), 'cpu')
        assert callable(pyaudio.PyAudio)
        manifest = json.loads(Path(__file__).with_name('model_manifest.json').read_text(encoding='utf-8'))
        assert {f['role'] for f in manifest['files']} == {'asr','diarization'}
        return 0
    except Exception:
        return 3


def main():
    if os.name == 'nt' and sys.argv[1:] == ['--self-test']:
        return self_test()
    if len(sys.argv) < 2 or sys.argv[1] != ORIGIN or os.name != 'nt':
        return 2
    import msvcrt
    msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
    msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    # Native libraries may print to fd 1/2. Keep the protocol on its own dup;
    # discard diagnostic streams to avoid audio/transcript in terminal logs.
    fd = os.dup(sys.stdout.fileno())
    msvcrt.setmode(fd, os.O_BINARY)
    with open(os.devnull,'wb') as null:
        os.dup2(null.fileno(),1); os.dup2(null.fileno(),2)
    with os.fdopen(fd,'wb',buffering=0) as sink:
        Host(sys.stdin.buffer,sink).run()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
