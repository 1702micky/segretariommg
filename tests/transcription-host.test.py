"""Synthetic protocol/audio regression: no microphone, model or clinical data."""
import hashlib
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
import threading
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from local_transcription.host import *

SID='00000000-0000-4000-8000-000000000001'
QUIET=struct.pack('<'+'h'*CHUNK_SAMPLES,*([0]*CHUNK_SAMPLES))
LOUD=struct.pack('<'+'h'*CHUNK_SAMPLES,*([1000]*CHUNK_SAMPLES))

class HostTests(unittest.TestCase):
    def test_frames(self):
        sink=io.BytesIO()
        data={'type':'hello','protocol':1}
        write_frame(sink,data)
        sink.seek(0)
        self.assertEqual(read_frame(sink),data)
        self.assertIsNone(read_frame(sink))
        for raw in (b'\x01',struct.pack('<I',0),struct.pack('<I',MAX_FRAME+1),struct.pack('<I',3)+b'{}',struct.pack('<I',2)+b'[]'):
            with self.assertRaises(ProtocolError): read_frame(io.BytesIO(raw))

    def test_commands(self):
        good={'type':'start','session':SID,'device':'cpu','diarize':False,'consent':True}
        self.assertEqual(command(good),'start')
        for change in ({'consent':False},{'consent':1},{'device':'remote'},{'session':'x'},{'path':'x'},{'diarize':1}):
            with self.assertRaises(ProtocolError): command(good|change)

    def test_models(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); data=b'synthetic'
            ((root/'test.gguf').resolve()).write_bytes(data)
            manifest={'schema':1,'files':[{'role':'asr','filename':'test.gguf','size':len(data),'sha256':hashlib.sha256(data).hexdigest()}]}
            self.assertTrue(model_paths(root,hashes=True,diarize=False,manifest=manifest)['asr'].samefile(root/'test.gguf'))
            (root/'test.gguf').write_bytes(b'x'*len(data))
            with self.assertRaisesRegex(ValueError,'models_integrity'): model_paths(root,hashes=True,diarize=False,manifest=manifest)
            manifest['files'][0]['filename']='../test.gguf'
            with self.assertRaisesRegex(ValueError,'models_manifest'): model_paths(root,manifest=manifest,diarize=False)

    def test_final_phrase(self):
        b=PhraseBuffer()
        for f in [QUIET]*10+[LOUD]*4: self.assertEqual(b.push(f),[])
        self.assertEqual(len(b.finish()),4)
        self.assertFalse(b.phrase)

    def test_minimum_loud_duration_at_stop(self):
        for count,expected in [(1,0),(2,2)]:
            b=PhraseBuffer()
            for f in [QUIET]*10+[LOUD]*count: b.push(f)
            self.assertEqual(len(b.finish()),expected)

    def test_mock_visit_stop_and_cancel(self):
        for cancel in (False,True):
            messages=[]; closed=threading.Event(); cleaned=threading.Event(); live=threading.Event()
            class Engine:
                def transcribe(self,frames):
                    assert closed.is_set(), 'flush before closing mic'
                    return [(None,'frase di prova')]
                def clear(self): cleaned.set()
            class Mic:
                def __init__(self,add): self.add=add;self.active=False
                def start_stream(self):
                    self.active=True
                    for frame in [QUIET]*10+[LOUD]*4: self.add(frame)
                    live.set()
                def is_active(self): return self.active
                def stop_stream(self): self.active=False
                def close(self): self.active=False;closed.set()
            visit=Visit(SID,messages.append,device='cpu',diarize=False,models={},engine_factory=lambda *_:Engine(),audio_factory=Mic)
            visit.thread.start()
            self.assertTrue(live.wait(2))
            visit.stop(cancel=cancel)
            visit.thread.join(3)
            self.assertFalse(visit.thread.is_alive())
            self.assertTrue(closed.is_set() and cleaned.is_set())
            self.assertTrue(visit.audio.empty())
            kinds=[x['type'] for x in messages]
            if cancel:
                self.assertNotIn('segment',kinds)
            else:
                self.assertIn('segment',kinds)
                self.assertEqual(messages[-1],{'type':'ended','session':SID,'complete':True})
    def test_explicit_stop_flushes_last_correction_exactly_once(self):
        messages=[]; closed=threading.Event(); live=threading.Event(); calls=[]
        class Engine:
            def transcribe(self,frames):
                calls.append(len(frames))
                if len(calls)==1: return [(2,'Ho iniziato martedì')]
                assert closed.is_set()
                return [(1,'No: giovedì, non martedì')]
            def clear(self): pass
        class Mic:
            active=False
            def __init__(self,add): self.add=add
            def start_stream(self):
                self.active=True
                for frame in [QUIET]*10+[LOUD]*4+[QUIET]*8+[LOUD]*4: self.add(frame)
                live.set()
            def is_active(self): return self.active
            def stop_stream(self): self.active=False
            def close(self): self.active=False;closed.set()
        visit=Visit(SID,messages.append,device='cpu',diarize=True,models={},engine_factory=lambda *_:Engine(),audio_factory=Mic)
        visit.thread.start();self.assertTrue(live.wait(2));visit.stop();visit.thread.join(3)
        self.assertFalse(visit.thread.is_alive())
        self.assertEqual([(m['speaker'],m['text']) for m in messages if m['type']=='segment'],[(2,'Ho iniziato martedì'),(1,'No: giovedì, non martedì')])
        self.assertTrue(messages[-1]['complete'])
        self.assertTrue(closed.is_set())

    def test_cancel_discards_inflight_engine_output(self):
        messages=[]; entered=threading.Event(); resume=threading.Event(); cleaned=threading.Event()
        class Engine:
            def transcribe(self,frames):
                entered.set();resume.wait(2);return [(1,'non deve apparire')]
            def clear(self): cleaned.set()
        class Mic:
            active=False
            def __init__(self,add): self.add=add
            def start_stream(self):
                self.active=True
                for frame in [QUIET]*10+[LOUD]*4+[QUIET]*8: self.add(frame)
            def is_active(self): return self.active
            def stop_stream(self): self.active=False
            def close(self): self.active=False
        visit=Visit(SID,messages.append,device='cpu',diarize=True,models={},engine_factory=lambda *_:Engine(),audio_factory=Mic)
        visit.thread.start();self.assertTrue(entered.wait(2));visit.stop(cancel=True);resume.set();visit.thread.join(3)
        self.assertTrue(cleaned.is_set())
        self.assertFalse(visit.thread.is_alive())
        self.assertFalse(any(m['type']=='segment' for m in messages))

    def test_overlap_short_no_stays_neutral(self):
        from types import SimpleNamespace
        from local_transcription.labeling import separate_words
        word=lambda text,a,b: SimpleNamespace(text=text,t0_ms=a,t1_ms=b)
        words=[word('No',0,200),word('giovedì',200,600)]
        self.assertEqual(separate_words('No, giovedì',words,[(0,200,2),(0,600,1)]),[(None,'No,'),(1,'giovedì')])
        self.assertEqual(separate_words('No, giovedì',words,[]),[(None,'No, giovedì')])
if __name__=='__main__': unittest.main()
