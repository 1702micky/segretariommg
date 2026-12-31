"""Nonclinical synthetic dialogue fixtures only. No mic/network."""
import json,io,wave,math
from pathlib import Path
import numpy as np
from scipy.signal import resample_poly
from piper import PiperVoice
from piper.config import SynthesisConfig
RATE=16000
# Speakers A/B/C are arbitrary generated voices, never clinical roles.
CASES=[
 {"id":"01_date_clean","condition":"clean, normal speed, final correction", "turns":[("A","Da quando è iniziato?",1.0),("B","Ho iniziato martedì.",1.0),("A","Martedì?",1.0),("B","No, giovedì, non martedì.",1.0)], "critical":["prima data martedì","correzione giovedì","negazione martedì"]},
 {"id":"02_negazioni_noise","condition":"background noise 15 dB SNR, normal", "snr":15,"turns":[("B","Non ho febbre né dispnea.",1.0),("A","Ha allergie?",1.0),("B","Nessuna allergia nota.",1.0)], "critical":["negazione febbre","negazione dispnea","nessuna allergia nota"]},
 {"id":"03_dosi_fast","condition":"accelerated speech, final correction", "turns":[("A","Che farmaco prende?",0.86),("B","Prendo apixaban cinque milligrammi due volte al giorno.",0.80),("A","Cinque?",0.83),("B","No, due virgola cinque.",0.80)], "critical":["apixaban","dose iniziale cinque milligrammi","frequenza due volte al giorno","dose corretta due virgola cinque"]},
 {"id":"04_lateral_overlap","condition":"overlap 280 ms and quick turn-taking", "gaps":[-0.28,0.12,0.9], "turns":[("A","Dove sente dolore?",1.0),("B","Dolore a destra, scusi a sinistra.",1.0),("A","A sinistra?",0.86),("B","Sì, a sinistra, non a destra.",1.0)], "critical":["dolore a destra prima","correzione a sinistra","negazione destra alla fine"]},
 {"id":"05_decimali","condition":"clean, measured speaking", "turns":[("B","Il valore è uno virgola due, non due virgola uno.",1.10),("A","Quale data?",1.12),("B","Il dodici dicembre.",1.10)], "critical":["valore uno virgola due","negazione due virgola uno","dodici dicembre"]},
 {"id":"06_dato_assente","condition":"clean, third artificial voice and uneven pauses", "gaps":[1.25,0.8,0.95], "turns":[("B","Non ricordo la data.",1.1),("C","Non abbiamo il dato.",1.05),("A","Conosce il peso?",1.0),("B","No, non lo so.",1.0)], "critical":["data non ricordata","dato non disponibile","peso ignoto"]},
 {"id":"07_frequenza_noise","condition":"noise 10 dB SNR, rushed, close pauses", "snr":10,"gaps":[0.18,0.18], "turns":[("B","Assumo metformina cinquecento milligrammi la mattina.",0.84),("A","Tutti i giorni?",0.86),("B","Non tutti i giorni. Tre volte a settimana.",0.85)], "critical":["metformina","cinquecento milligrammi","la mattina","negazione tutti i giorni","tre volte a settimana"]},
 {"id":"08_stop_no","condition":"short isolated No then abrupt stop, relatively quiet", "gaps":[0.9,1.0,1.0], "turns":[("A","Ha avuto tosse?",1.0),("B","Non ho avuto tosse.",1.0),("A","Febbre?",1.0),("B","No.",0.74)], "critical":["negazione tosse","no febbre"],"quiet_last":0.28}
]
CASES=[dict(c,id=c['id']+'_voice_medium') for c in CASES if c['id'] in ('02_negazioni_noise','03_dosi_fast','07_frequenza_noise')]
voices={k:PiperVoice.load(Path('voices')/f) for k,f in {'A':'it_IT-paola-medium.onnx','B':'it_IT-serena-medium.onnx','C':'it_IT-riccardo-x_low.onnx'}.items()}
outdir=Path('fixtures_alt');outdir.mkdir(exist_ok=True)
rng=np.random.default_rng(20261231)
def synth(speaker,text,speed):
 with io.BytesIO() as buf:
  with wave.open(buf,'wb') as w: voices[speaker].synthesize_wav(text,w,SynthesisConfig(length_scale=speed))
  buf.seek(0)
  with wave.open(buf,'rb') as w:
   assert w.getnchannels()==1 and w.getsampwidth()==2
   sr=w.getframerate()
   x=np.frombuffer(w.readframes(w.getnframes()),dtype='<i2').astype(np.float32)/32768
 if sr!=RATE:
  g=math.gcd(sr,RATE);x=resample_poly(x,RATE//g,sr//g).astype(np.float32)
 # Trim synthesized lead/tail silence at conservative threshold; do not
 # truncate a phoneme. Preserve 30 ms before/after active regions.
 nz=np.flatnonzero(np.abs(x)>0.008)
 if len(nz): x=x[max(0,nz[0]-480):min(len(x),nz[-1]+481)]
 amp=np.max(np.abs(x)) or 1
 return x*(.55/amp)
paired=[]
for case in CASES:
 # Initial one second for VAD calibration; no real patient audio.
 start=1.2*RATE;positions=[];clips=[]
 for i,(speaker,text,speed) in enumerate(case['turns']):
  clip=synth(speaker,text,speed)
  if i==len(case['turns'])-1 and 'quiet_last' in case: clip*=case['quiet_last']
  a=int(start);b=a+len(clip)
  positions.append(dict(speaker=speaker,text=text,start=a,end=b))
  clips.append((a,b,clip))
  if i<len(case['turns'])-1:
   gap=case.get('gaps',[0.98]*(len(case['turns'])-1))[i]
   start=b+gap*RATE
 # Last frame padded later by pipeline only, no deliberate final pause.
 end=max(b for a,b,x in clips)
 audio=np.zeros(end,dtype=np.float32)
 for a,b,x in clips:audio[a:b]+=x
 if 'snr' in case:
  clean_id=case['id']+'_clean_control'
  clean_pcm=(np.clip(audio,-.98,.98)*32767).astype('<i2')
  with wave.open(str(outdir/(clean_id+'.wav')),'wb') as w:
   w.setnchannels(1);w.setsampwidth(2);w.setframerate(RATE);w.writeframes(clean_pcm.tobytes())
  paired.append(dict(case,id=clean_id,condition='paired clean control, identical TTS',positions=positions,audio_seconds=round(len(clean_pcm)/RATE,3)))
  rms=np.sqrt(np.mean(audio**2))
  noise=rng.normal(0,rms/10**(case['snr']/20),len(audio)).astype(np.float32)
  # Quiet calibration already includes noise, simulating a noisy room.
  audio+=noise
 audio=np.clip(audio,-.98,.98)
 # Softly clip all cases to int16 PCM.
 pcm=(audio*32767).astype('<i2')
 with wave.open(str(outdir/(case['id']+'.wav')),'wb') as w:
  w.setnchannels(1);w.setsampwidth(2);w.setframerate(RATE);w.writeframes(pcm.tobytes())
 case['positions']=positions;case['audio_seconds']=round(len(pcm)/RATE,3)
 print(case['id'],case['audio_seconds'],flush=True)
(outdir/'manifest.json').write_text(json.dumps(CASES+paired,ensure_ascii=False,indent=2),encoding='utf-8')
