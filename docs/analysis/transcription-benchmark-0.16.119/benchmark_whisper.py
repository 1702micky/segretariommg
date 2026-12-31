"""Actual 0.16.119 pipeline with synthetic PCM; no microphone, no network."""
import hashlib,json,math,os,re,sys,time,threading,unicodedata,wave,itertools
from collections import Counter
from pathlib import Path
from local_transcription.host import Visit,RATE,CHUNK_BYTES,CHUNK_SAMPLES,model_paths
from local_transcription.engine import LocalDiarizer, choose_device
from local_transcription.labeling import separate_words
from faster_whisper import WhisperModel
from types import SimpleNamespace
import transcribe_cpp,numpy as np,resource
class LocalEngine:
 def __init__(self,models,mode,diarize):
  assert mode=='cpu'
  threads=min(6,os.cpu_count() or 1)
  self.model=WhisperModel(str(Path('whisper-small').resolve()),device='cpu',compute_type='int8',cpu_threads=threads,num_workers=1,local_files_only=True)
  d=choose_device(transcribe_cpp.backends(),'cpu')
  self.diar_model=transcribe_cpp.Model(str(models['diarization']),device=d)
  self.diarizer=LocalDiarizer(self.diar_model.diarize_session(n_threads=threads))
 def transcribe(self,frames):
  audio=np.frombuffer(b''.join(frames),dtype='<i2').astype(np.float32)/32768
  try:
   segments,_=self.model.transcribe(audio,language='it',beam_size=5,temperature=0,condition_on_previous_text=False,word_timestamps=True,vad_filter=False)
   ss=list(segments)
   text=''.join(x.text for x in ss).strip()
   words=[SimpleNamespace(text=w.word,t0_ms=w.start*1000,t1_ms=w.end*1000) for seg in ss for w in (seg.words or [])]
   return separate_words(text,words,self.diarizer.turns(audio)) if text else []
  finally:audio.fill(0)
 def clear(self):
  self.diarizer.clear()
  self.diarizer=self.diar_model=self.model=None

SID='00000000-0000-4000-8000-000000000001'
MAP={0:'zero',1:'uno',2:'due',3:'tre',4:'quattro',5:'cinque',6:'sei',7:'sette',8:'otto',9:'nove',10:'dieci',11:'undici',12:'dodici',20:'venti',21:'ventuno',50:'cinquanta',100:'cento',500:'cinquecento',1000:'mille'}
def num(s):return MAP.get(int(s),s)
def norm(s):
 s=''.join(c for c in unicodedata.normalize('NFKD',s.lower()) if not unicodedata.combining(c))
 s=re.sub(r'(?<!\w)(\d+)[,.](\d+)(?!\w)',lambda m:num(m[1])+' virgola '+num(m[2]),s)
 s=re.sub(r'\b\d+\b',lambda m:num(m[0]),s)
 s=re.sub(r'\bmg\b','milligrammi',s)
 s=re.sub(r"[^a-z0-9]+"," ",s)
 return s.split()
def edit(ref,hyp):
 prev=list(range(len(hyp)+1))
 for i,r in enumerate(ref,1):
  cur=[i]
  for j,h in enumerate(hyp,1):
   cur.append(min(cur[-1]+1,prev[j]+1,prev[j-1]+(r!=h)))
  prev=cur
 return prev[-1]
def compare_speaker(calls):
 samples=[];multi=0;unknown=0;total=0
 for c in calls:
  refs=c['reference_speakers']
  for speaker,text in c['turns']:
   if not text.strip():continue
   total+=1
   unknown+=speaker is None
   if len(refs)==1:samples.append((refs[0],speaker))
   else:multi+=1
 active=[(a,b) for a,b in samples if b is not None]
 # Maximum one-to-one label mapping across a session, ignoring unlabeled
 # intervals in numerator but reporting coverage separately.
 labels=sorted({b for a,b in active});refs=sorted({a for a,b in active})
 if labels and refs:
  scores=0
  for perm in itertools.permutations(refs,min(len(labels),len(refs))):
   for subset in itertools.combinations(labels,len(perm)):
    match=dict(zip(subset,perm));scores=max(scores,sum(match.get(b)==a for a,b in active))
 else:scores=0
 return dict(single_speaker_segments=len(samples),labeled_single_speaker=len(active),correct_one_to_one=scores,unknown_segments=unknown,total_segments=total,ambiguous_multi_or_none=multi)
def run_case(case,models,quant):
 with wave.open(str(Path('fixtures')/(case['id']+'.wav')),'rb') as src:
  audio=src.readframes(src.getnframes())
  assert src.getnchannels()==1 and src.getframerate()==RATE and src.getsampwidth()==2
 frames=[audio[i:i+CHUNK_BYTES].ljust(CHUNK_BYTES,b'\0') for i in range(0,len(audio),CHUNK_BYTES)]
 index={id(f):i for i,f in enumerate(frames)}
 messages=[];calls=[];load=[];cleared=[]
 source_positions=case['positions']
 class EngineRecorder:
  def __init__(self,*args):
   t=time.monotonic();self.engine=LocalEngine(*args);load.append(time.monotonic()-t)
  def transcribe(self,fs):
   # Each 100ms frame is the same original bytes object in the Visit queue,
   # allowing reference alignment for this synthetic QA only.
   ii=[index[id(f)] for f in fs];start=min(ii)*CHUNK_SAMPLES;end=(max(ii)+1)*CHUNK_SAMPLES
   refs=sorted({x['speaker'] for x in source_positions if min(end,x['end'])-max(start,x['start'])>RATE*.08})
   t=time.monotonic();turns=self.engine.transcribe(fs);duration=time.monotonic()-t
   calls.append(dict(start=start,end=end,reference_speakers=refs,turns=turns,inference_seconds=duration,audio_seconds=len(fs)*CHUNK_SAMPLES/RATE))
   return turns
  def clear(self):self.engine.clear();cleared.append(True)
 class SyntheticMic:
  def __init__(self,add):self.add=add;self.active=False
  def start_stream(self):
   self.active=True
   def feed():
    for frame in frames:
     if not self.active or not self.add(frame):break
     # 4x playback speed for test throughput, bounded queue still enforced.
     time.sleep(.075)
    # No extra final silence: Stop must flush captured final phrase.
    visit.stop()
   self.producer=threading.Thread(target=feed,daemon=True);self.producer.start()
  def is_active(self):return self.active
  def stop_stream(self):self.active=False
  def close(self):self.active=False
 visit=Visit(SID,messages.append,device='cpu',diarize=True,models=models,engine_factory=EngineRecorder,audio_factory=SyntheticMic)
 t=time.monotonic();visit.thread.start();visit.thread.join(45)
 if visit.thread.is_alive():
  visit.stop(cancel=True);visit.thread.join(2)
  raise RuntimeError('synthetic visit timeout')
 elapsed=time.monotonic()-t
 transcript=' '.join(m['text'] for m in messages if m['type']=='segment')
 ref=' '.join(t['text'] for t in source_positions)
 words=norm(ref);hyp=norm(transcript)
 errors=edit(words,hyp)
 source_samples=sum(x['end']-x['start'] for x in source_positions)
 covered=0
 for x in source_positions:
  a,b=x['start'],x['end']
  intervals=sorted((max(a,c['start']),min(b,c['end'])) for c in calls if c['end']>a and c['start']<b)
  last=a
  for start,end in intervals:
   start=max(start,last)
   if end>start:covered+=end-start;last=end
 return dict(case=case['id'],condition=case['condition'],quant=quant,reference=ref,transcript=transcript,
             segments=[{k:m[k] for k in ('speaker','text','seq')} for m in messages if m['type']=='segment'],
             calls=calls,word_errors=errors,reference_words=len(words),wer=round(errors/max(1,len(words)),4),
             speaker=compare_speaker(calls),
             audio_seconds=case['audio_seconds'],load_seconds=round(sum(load),3),
             inference_seconds=round(sum(c['inference_seconds'] for c in calls),3),
             rtf=round(sum(c['inference_seconds'] for c in calls)/case['audio_seconds'],4),
             wall_seconds=round(elapsed,3),peak_rss_mib=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,1),source_audio_coverage=round(covered/max(1,source_samples),3),
             final_utterance_captured=any(c['end']>source_positions[-1]['start'] for c in calls),
             ended_complete=bool(messages and messages[-1].get('complete')),
             errors=[m.get('code') for m in messages if m['type']=='error'],engine_cleared=bool(cleared))
base=model_paths(Path('models'),hashes=True,diarize=True)
q8=Path('models/cohere-transcribe-2.0-nano-Q8_0.gguf').resolve()
assert q8.stat().st_size==527797280
with q8.open('rb') as f:assert hashlib.file_digest(f,'sha256').hexdigest()=='2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89'
cases=json.loads(Path('fixtures/manifest.json').read_text())
results=[]
for quant,path in [('faster-whisper-small-int8',base['asr'])]:
 for case in cases:
  r=run_case(case,dict(base,asr=path),quant)
  results.append(r)
  Path('benchmark-whisper-results.json').write_text(json.dumps(results,ensure_ascii=False,indent=2))
  print(quant,case['id'],'WER',r['wer'],'RTF',r['rtf'],'complete',r['ended_complete'],'coverage',r['source_audio_coverage'],'transcript',repr(r['transcript']),flush=True)
for quant in ('faster-whisper-small-int8',):
 items=[r for r in results if r['quant']==quant and 'clean_control' not in r['case']]
 print('AGG',quant,'WER',sum(r['word_errors'] for r in items)/sum(r['reference_words'] for r in items),
       'RTF',sum(r['inference_seconds'] for r in items)/sum(r['audio_seconds'] for r in items),
       'speaker',[sum(r['speaker'][k] for r in items) for k in ('labeled_single_speaker','correct_one_to_one','single_speaker_segments','unknown_segments','total_segments')],
       'completed',sum(r['ended_complete'] for r in items),flush=True)
