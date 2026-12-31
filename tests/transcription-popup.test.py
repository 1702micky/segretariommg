"""Load the actual extension popup in Chrome with synthetic native/Ollama ports.
No mic, real Eumed, real Ollama, network or patient data.
"""
import html
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "vendor/segretario-mmg"
page = (ASSETS / "transcription.html").read_text(encoding="utf-8")
for name in ("transcription-review.js", "transcription-ui.js", "transcription.css"):
    page = page.replace(f'"{name}"', f'"{html.escape((ASSETS / name).as_uri())}"')
mock = r"""
<script>
const errors=[];
const realSet=setTimeout,realClear=clearTimeout;let fakeNow=100,fakeId=1000000;const scheduled=new Map();Date.now=()=>fakeNow;
window.setTimeout=(fn,ms,...a)=>{if(ms>=25000){scheduled.set(++fakeId,{fn,at:fakeNow+ms});return fakeId;}return realSet(fn,ms,...a)};
window.clearTimeout=id=>{if(!scheduled.delete(id))realClear(id)};
function advance(ms){fakeNow+=ms;for(const [id,t] of [...scheduled])if(t.at<=fakeNow){scheduled.delete(id);t.fn()}}
window.addEventListener('error', e=>errors.push(e.message||'error'),true);
const writes=[],copied=[],requestBodies=[],ports=[];
function event(){return {listeners:[],addListener(fn){this.listeners.push(fn)},emit(m){this.listeners.forEach(fn=>fn(m))}}}
const native={onMessage:event(),onDisconnect:event(),sent:[],closed:false,
 postMessage(m){this.sent.push(m);if(m.type==='attach')queueMicrotask(()=>{this.onMessage.emit({type:'bound'});this.onMessage.emit({type:'status',status:'ready'});})},
 disconnect(){if(!this.closed){this.closed=true;this.onDisconnect.emit()}}};
let invalidModel=true;
chrome.runtime={
 connect({name}){
  if(name==='segretario-transcribe-ui-v1')return native;
  if(name!=='segretario-mmg-ollama')throw Error('port');
  const p={onMessage:event(),onDisconnect:event(),closed:false,
   postMessage(m){
    requestBodies.push(m.payload);
    const input=JSON.parse(m.payload.messages[1].content).segmenti_rivisti;
    const items=input.slice().reverse().map(x=>({id:x.id,sezione:'da_verificare'}));
    if(invalidModel)items[0].testo='dose inventata';
    queueMicrotask(()=>{if(!p.closed)p.onMessage.emit({type:'OLLAMA_RESULT',requestId:m.requestId,content:JSON.stringify({items})});});
   },
   disconnect(){if(!this.closed){this.closed=true;this.onDisconnect.emit()}}};
  ports.push(p);return p;
 },
 sendMessage(m,cb){cb({models:[{name:'locale-test',size:2000000000}]})}
};
chrome.storage={local:{get:async()=>({}),set:async(...a)=>writes.push(a)}};
Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async t=>copied.push(t)}});
window.fetch=()=>{throw Error('network prohibited')};
</script>
"""
# Mock before the actual popup scripts.
page = page.replace("<main>", mock + "<main>", 1)
test_js = r"""
<script>
const el=id=>document.getElementById(id);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const change=(e)=>e.dispatchEvent(new Event('change'));
const input=(e)=>e.dispatchEvent(new Event('input'));
async function run(){
 await tick();
 if(errors.length||!el('start').disabled)return;
 el('consent').checked=true;change(el('consent'));el('start').click();
 if(native.sent.at(-1)?.type!=='start')return;
 el('incremental').checked=true;change(el('incremental'));native.onMessage.emit({type:'state',state:'recording'});
 native.onMessage.emit({type:'segment',seq:1,speaker:2,text:'Prendo Pichavan 2500 mg, non 500.'});
 native.onMessage.emit({type:'segment',seq:2,speaker:null,text:'No, non martedì.'});
 native.onMessage.emit({type:'segment',seq:3,speaker:null,text:'<img src=x onerror=window.syntheticInjected=true>'});
 invalidModel=false;advance(120000);await tick();
 if(!requestBodies.at(-1)?.transcriptionPreview||!el('incrementalStatus').textContent.includes('3 segmenti')||el('draft').value||!el('copy').disabled)return;
 invalidModel=true;el('stop').click();native.onMessage.emit({type:'ended',complete:true});
 if(el('reviewRows').children.length!==3||!el('generate').disabled||el('reviewRows').querySelector('img')||window.syntheticInjected)return;
 const row=el('reviewRows').children[0],source=row.querySelector('.original-source'),edited=row.querySelector('textarea');
 if(source.textContent!=='Prendo Pichavan 2500 mg, non 500.'||edited.readOnly||!row.querySelector('.risk-badge'))return;
 edited.value='Prendo apixaban 500 mg, non 2500.';input(edited);
 if(source.textContent!=='Prendo Pichavan 2500 mg, non 500.'||el('review').checked)return;
 el('review').checked=true;change(el('review'));el('generate').click();await tick();
 if(el('draft').value||el('copy').disabled===false||el('chronological').disabled)return;
 el('chronological').click();
 if(!el('draft').value.includes('non classificato')||!el('draft').value.includes(edited.value)||!el('copy').disabled)return;
 invalidModel=false;el('generate').click();await tick();
 const sent=JSON.parse(requestBodies.at(-1).messages[1].content).segmenti_rivisti;
 if(sent[0].testo!==edited.value||sent.some(x=>x.testo.includes('Pichavan')))return;
 if(el('draft').value.indexOf(edited.value)>=el('draft').value.indexOf('No, non martedì.')||!el('draftEvidence').textContent.includes('S1')||!el('copy').disabled)return;
 el('draftReview').checked=true;change(el('draftReview'));
 if(el('copy').disabled||copied.length||writes.length)return;
 el('draft').value+='\nTesto manuale';input(el('draft'));
 if(!el('copy').disabled||el('draftBaseline').value.includes('Testo manuale'))return;
 el('draftReview').checked=true;change(el('draftReview'));
 if(el('copy').disabled)return;
 el('review').checked=false;change(el('review'));
 if(!el('copy').disabled||el('draft').value||el('draftBaseline').value||el('draftEvidence').textContent)return;
 el('review').checked=true;change(el('review'));el('chronological').click();
 el('draftReview').checked=true;change(el('draftReview'));
 if(el('copy').disabled)return;
 native.onMessage.emit({type:'error',code:'host_interrotto'});
 if(!el('copy').disabled||el('draft').value||el('review').checked||el('review').disabled===false)return;
 native.onMessage.emit({type:'invalidated'});
 if(el('reviewRows').children.length||el('transcript').value||source.textContent||edited.value||el('draft').value||el('draftBaseline').value||el('draftEvidence').textContent||copied.length||writes.length||errors.length)return;
 document.title='MMG_TRANSCRIPTION_POPUP_OK';
}
run().catch(e=>{document.body.dataset.testError=e.message});
</script>
"""
page = page.replace("</body>", test_js + "</body>")
chrome = os.environ.get("MMG_TEST_CHROME")
if not chrome:
    if os.name == "nt":
        chrome = next((str(Path(os.environ[k]) / "Google/Chrome/Application/chrome.exe")
                       for k in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
                       if os.environ.get(k) and (Path(os.environ[k]) / "Google/Chrome/Application/chrome.exe").is_file()), None)
    else:
        chrome = shutil.which("chromium") or shutil.which("google-chrome")
if not chrome:
    raise SystemExit("Chrome unavailable for synthetic popup test.")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
    fixture = Path(folder) / "popup.html"
    fixture.write_text(page, encoding="utf-8")
    extra = ["--no-sandbox"] if os.environ.get("MMG_CHROME_NO_SANDBOX") == "1" else []
    output = subprocess.run(
        [chrome,*extra,"--headless=new","--disable-gpu","--disable-background-networking","--no-first-run",
         f"--user-data-dir={folder}/profile","--virtual-time-budget=3000","--dump-dom",
         fixture.as_uri()+"#00000000-0000-4000-8000-000000000001"],
        check=True,capture_output=True,timeout=60)
    if b"<title>MMG_TRANSCRIPTION_POPUP_OK</title>" not in output.stdout:
        raise SystemExit("Synthetic popup failed to verify comparison, classification/fallback, review and wipe.")
print("Actual popup initialized in Chrome with synthetic ports; source, review, classification and chart wipe verified.")
