"""Uniform normalized WER incl. joined units; raw Whisper summary accepted separately."""
import json,re,unicodedata
from pathlib import Path
MAP={0:'zero',1:'uno',2:'due',3:'tre',4:'quattro',5:'cinque',6:'sei',7:'sette',8:'otto',9:'nove',10:'dieci',11:'undici',12:'dodici',20:'venti',21:'ventuno',50:'cinquanta',100:'cento',500:'cinquecento',1000:'mille'}
def norm(s):
 s=''.join(c for c in unicodedata.normalize('NFKD',s.lower()) if not unicodedata.combining(c))
 s=re.sub(r'(?<=\d)(?=(?:mg|ml|mcg|g)\b)',' ',s)
 s=re.sub(r'(?<!\w)(\d+)[,.](\d+)(?!\w)',lambda m:MAP.get(int(m[1]),m[1])+' virgola '+MAP.get(int(m[2]),m[2]),s)
 s=re.sub(r'\b\d+\b',lambda m:MAP.get(int(m[0]),m[0]),s)
 s=re.sub(r'\bmg\b','milligrammi',s)
 return re.sub(r'[^a-z0-9]+',' ',s).split()
def edit(a,b):
 p=list(range(len(b)+1))
 for i,x in enumerate(a,1):
  c=[i]
  for j,y in enumerate(b,1):c.append(min(c[-1]+1,p[j]+1,p[j-1]+(x!=y)))
  p=c
 return p[-1]
records=[]
for filename in ('benchmark-results.json','benchmark-alt-results.json','benchmark-whisper-results.json'):
 if not Path(filename).exists():continue
 for x in json.loads(Path(filename).read_text()):
  count=len(norm(x['reference']));err=edit(norm(x['reference']),norm(x['transcript']))
  records.append(dict(quant=x['quant'],case=x['case'],ref_words=count,word_errors=err,wer=round(err/max(1,count),4)))
print(json.dumps(records,ensure_ascii=False,indent=2))
