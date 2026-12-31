const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setup,BIND,UI,PAGE,HOST}=require('../vendor/segretario-mmg/transcription-bridge.js');
const {buildPayload}=require('../vendor/segretario-mmg/transcription-ui.js');
const ID='nmhikenlhbfgbohbfbjamjmhcfmeclfa', base='chrome-extension://'+ID+'/';
const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn)},emit(x){for(const f of this.listeners)f(x)}});
const port=(name,sender)=>({name,sender,onMessage:event(),onDisconnect:event(),sent:[],closed:false,postMessage(m){if(this.closed)throw Error();this.sent.push(m)},disconnect(){if(!this.closed){this.closed=true;this.onDisconnect.emit()}}});
function fixture(){
 let time=100,n=0,tick,opened;
 const native=port(HOST),onConnect=event();
 const chrome={runtime:{id:ID,getURL:p=>base+p,onConnect,connectNative(name){assert.equal(name,HOST);return native}},windows:{create({url}){opened=url}},tabs:{onRemoved:event()}};
 const api=setup(chrome,{now:()=>time,uuid:()=>('00000000-0000-4000-8000-'+String(++n).padStart(12,'0')),setInterval:f=>(tick=f,1),clearInterval(){}});
 const chart=port(BIND,{id:ID,tab:{id:1},frameId:0,url:'https://medici.eumedweb.com/patient'});
 function open(p){onConnect.emit(p);p.onMessage.emit({type:'bind'})}
 async function start(){
  open(chart);await Promise.resolve();
  const ui=port(UI,{id:ID,url:opened.split('#')[0]});onConnect.emit(ui);ui.onMessage.emit({type:'attach',id:opened.split('#')[1]});
  native.onMessage.emit({type:'status',protocol:1,status:'ready'});
  return ui;
 }
 return {native,chart,api,start,open,onConnect,advance(ms){time+=ms;tick()}};
}
test('rejects foreign and non-top chart',()=>{
 const f=fixture();
 for(const url of ['https://evil.example/','https://medici.eumedweb.com.evil.example/']){
  const p=port(BIND,{id:ID,tab:{id:1},frameId:0,url});f.open(p);assert.ok(p.closed);
 }
 assert.equal(f.api.active(),false);
});
test('explicit consent and no patient data in native frames',async()=>{
 const f=fixture(),ui=await f.start();
 assert.deepEqual(f.native.sent,[{type:'hello',protocol:1}]);
 ui.onMessage.emit({type:'start',consent:true,device:'cpu',diarize:false});
 const command=f.native.sent.at(-1),sid=command.session;
 assert.equal(command.type,'start');assert.equal(Object.keys(command).sort().join(','),'consent,device,diarize,session,type');
 f.native.onMessage.emit({type:'segment',session:sid,seq:1,speaker:null,text:'prova sintetica'});
 assert.equal(ui.sent.at(-1).text,'prova sintetica');
 ui.onMessage.emit({type:'stop'});assert.equal(f.native.sent.at(-1).type,'stop');
 f.native.onMessage.emit({type:'ended',session:sid,complete:true});assert.equal(ui.sent.at(-1).complete,true);
 f.chart.disconnect();assert.ok(ui.closed);assert.equal(f.api.active(),false);
});
test('no consent; stale binding; mixed sessions fail closed',async()=>{
 let f=fixture(),ui=await f.start();ui.onMessage.emit({type:'start',consent:false,device:'cpu',diarize:false});
 assert.ok(f.native.closed);assert.equal(f.native.sent.some(m=>m.type==='start'),false);
 f=fixture();ui=await f.start();ui.onMessage.emit({type:'start',consent:true,device:'cpu',diarize:false});f.advance(13000);
 assert.equal(f.native.sent.at(-1).type,'cancel');assert.ok(ui.closed);
 f=fixture();ui=await f.start();ui.onMessage.emit({type:'start',consent:true,device:'cpu',diarize:false});
 f.native.onMessage.emit({type:'segment',session:'foreign',seq:1,speaker:null,text:'x'});assert.ok(ui.closed);
});
test('draft payload contains only reviewed text and explicit roles',()=>{
 const rows=[{id:'S1',seq:1,speaker:2,original:'originale',text:'testo sintetico'}];
 const {payload:p}=buildPayload(rows,{'1':'unknown','2':'medico','9':'paziente'},'test');
 assert.deepEqual(JSON.parse(p.messages[1].content).segmenti_rivisti,[{id:'S1',voce:2,ruolo:'medico',testo:'testo sintetico',sezioni_consentite:['anamnesi','contesto','da_verificare']}]);
 assert.throws(()=>buildPayload(rows,{},'test:cloud'));
 assert.throws(()=>buildPayload([{...rows[0],text:'x'.repeat(24001)}],{},'test'));
});
test('popup enforces reviewed transcript and reviewed draft, wipes on chart exit',()=>{
 const {attach}=require('../vendor/segretario-mmg/transcription-ui.js');
 class Element {
   constructor(tag=''){this.tag=tag;this.value='';this.checked=false;this.disabled=false;this.dataset={};this.children=[];this.handlers={};this.textContent='';}
   append(...cs){for(const child of cs){this.children.push(child);if(this.tag==='select'&&!this.value&&child.value)this.value=child.value;}}
   replaceChildren(){this.children=[];this.value='';}
   addEventListener(name,fn){this.handlers[name]=fn;}
   fire(name){return this.handlers[name]?.();}
   querySelectorAll(tag){return this.children.flatMap(n=>[...(n.tag===tag?[n]:[]),...n.querySelectorAll(tag)]);}
 }
 const elements={};const document={getElementById(id){return elements[id]??=new Element(id==='model'?'select':id)},createElement(tag){return new Element(tag)}};
 document.getElementById('device').value='cpu';
 document.getElementById('diarize').checked=true;
 const ui=port(UI),summary=port('segretario-mmg-ollama');
 const request='00000000-0000-4000-8000-000000000080';
 let clipboard='';
 const chrome={runtime:{connect({name}){return name===UI?ui:summary},sendMessage(_m,callback){callback({models:[{name:'local-test'}]})}},storage:{local:{get:async()=>({})}}};
 const window={location:{hash:'#'+request},navigator:{clipboard:{writeText:async t=>{clipboard=t}}},addEventListener(){},close(){}};
 attach(document,chrome,window);
 const el=id=>elements[id];
 assert.deepEqual(ui.sent[0],{type:'attach',id:request});
 ui.onMessage.emit({type:'bound'});ui.onMessage.emit({type:'status',status:'ready'});
 assert.equal(el('start').disabled,true);
 el('consent').checked=true;el('consent').fire('change');
 assert.equal(el('start').disabled,false);el('start').fire('click');
 assert.deepEqual(ui.sent.at(-1),{type:'start',consent:true,diarize:true,device:'cpu'});
 ui.onMessage.emit({type:'segment',seq:1,speaker:2,text:'prima frase'});
 assert.equal(el('generate').disabled,true);
 ui.onMessage.emit({type:'ended',complete:true});
 assert.equal(el('generate').disabled,true);el('review').checked=true;el('review').fire('change');
 assert.equal(el('generate').disabled,false);el('generate').fire('click');
 const id=summary.sent.at(-1).requestId;summary.onMessage.emit({type:'OLLAMA_RESULT',requestId:id,content:JSON.stringify({items:[{id:'S1',sezione:'da_verificare'}]})});
 assert.match(el('draft').value,/prima frase/);
 assert.equal(el('copy').disabled,true);el('draftReview').checked=true;el('draftReview').fire('change');
 assert.equal(el('copy').disabled,false);
 // Revoking transcript review must revoke a previously verified draft.
 el('review').checked=false;el('review').fire('change');
 assert.equal(el('copy').disabled,true);assert.equal(el('draft').value,'');
 el('review').checked=true;el('review').fire('change');el('chronological').fire('click');
 el('draftReview').checked=true;el('draftReview').fire('change');assert.equal(el('copy').disabled,false);
 ui.onMessage.emit({type:'error',code:'host_interrotto'});
 assert.equal(el('review').checked,false);assert.equal(el('draft').value,'');assert.equal(el('copy').disabled,true);
 // Chart changes while popup remains open: wipe without persisting or copying.
 ui.onMessage.emit({type:'segment',seq:2,speaker:2,text:'segmento tardivo'});assert.equal(el('transcript').value,'');assert.equal(el('draft').value,'');assert.equal(el('reviewRows').children.length,0);assert.equal(el('draftBaseline').value,'');assert.equal(el('copy').disabled,true);assert.equal(clipboard,'');
});
