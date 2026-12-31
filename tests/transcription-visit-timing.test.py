"""Synthetic timing and PCM test; no real speech, models, microphone, or network."""
from pathlib import Path
import sys,struct,threading,time,unittest,io
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from local_transcription.host import (
    Visit,PhraseBuffer,Host,CHUNK_SAMPLES,MAX_QUEUE,HEARTBEAT_SECONDS,
    STOP_GRACE_SECONDS,MAX_SECONDS
)
SID='00000000-0000-4000-8000-000000000001'
QUIET=b'\0\0'*CHUNK_SAMPLES
LOUD=struct.pack('<h',1000)*CHUNK_SAMPLES

class Cases(unittest.TestCase):
    def test_long_pause_two_phrases_no_duplicates(self):
        buffer=PhraseBuffer()
        frames=[QUIET]*10+[LOUD]*4+[QUIET]*250+[LOUD]*5+[QUIET]*8
        ready=[phrase for f in frames if (phrase:=buffer.push(f))]
        self.assertEqual(len(ready),2)
        self.assertEqual(len(buffer.finish()),0)
        self.assertEqual([sum(x==LOUD for x in phrase) for phrase in ready],[4,5])
        self.assertFalse(buffer.phrase)
        self.assertFalse(buffer.preroll)

    def test_stop_during_engine_loading_never_opens_microphone(self):
        messages=[]; loading=threading.Event(); release=threading.Event(); cleared=threading.Event()
        class Engine:
            def clear(self):cleared.set()
        def create(*_):
            loading.set();release.wait(2);return Engine()
        def no_microphone(*_):
            self.fail('microphone opened after stop')
        visit=Visit(SID,messages.append,device='cpu',diarize=False,models={},engine_factory=create,audio_factory=no_microphone)
        visit.thread.start();self.assertTrue(loading.wait(2))
        visit.stop();release.set();visit.thread.join(3)
        self.assertFalse(visit.thread.is_alive());self.assertTrue(cleared.is_set())
        self.assertEqual(messages[-1],{'type':'ended','session':SID,'complete':True})
        self.assertFalse(any(m['type']=='segment' for m in messages))

    def test_overrun_rejects_complete_result_and_drains(self):
        messages=[]; closed=threading.Event()
        class Engine:
            def transcribe(self,frames):
                self.fail('overflow audio should not be processed')
            def clear(self):pass
        class Mic:
            active=False
            def __init__(self,add):self.add=add
            def start_stream(self):
                self.active=True
                for _ in range(MAX_QUEUE+1):self.add(LOUD)
            def is_active(self):return self.active
            def stop_stream(self):self.active=False
            def close(self):self.active=False;closed.set()
        visit=Visit(SID,messages.append,device='cpu',diarize=False,models={},engine_factory=lambda *_:Engine(),audio_factory=Mic)
        visit.thread.start();visit.thread.join(3)
        self.assertFalse(visit.thread.is_alive());self.assertTrue(closed.is_set())
        self.assertEqual(messages[-2],{'type':'error','session':SID,'code':'audio_overrun'})
        self.assertEqual(messages[-1],{'type':'ended','session':SID,'complete':False})
        self.assertTrue(visit.audio.empty())
        self.assertFalse(any(m['type']=='segment' for m in messages))

    def test_watchdog_dead_heartbeat_cancels(self):
        def factory():
            class MockVisit:
                finished=threading.Event();stop_at=None
                last_heartbeat=0;start_at=0
                def stop(self,cancel=False):self.cancel=cancel
            return MockVisit()
        exits=[]
        host=Host(io.BytesIO(),io.BytesIO(),now=lambda:HEARTBEAT_SECONDS+1,exit_process=exits.append)
        host.session=factory()
        host.watchdog()
        self.assertEqual(exits,[1]);self.assertTrue(host.session.cancel)

    def test_watchdog_stop_grace_cancels(self):
        class MockVisit:
            finished=threading.Event();stop_at=10
            last_heartbeat=10+STOP_GRACE_SECONDS;start_at=0
            def stop(self,cancel=False):self.cancel=cancel
        exits=[]
        host=Host(io.BytesIO(),io.BytesIO(),now=lambda:11+STOP_GRACE_SECONDS,exit_process=exits.append)
        host.session=MockVisit()
        host.watchdog()
        self.assertEqual(exits,[1]);self.assertTrue(host.session.cancel)

if __name__=='__main__':unittest.main(verbosity=2)
