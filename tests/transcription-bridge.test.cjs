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
 const p=buildPayload('testo sintetico',{'1':'unknown','2':'medico','9':'paziente'},'test');
 assert.deepEqual(JSON.parse(p.messages[1].content),{trascrizione_rivista:'testo sintetico',ruoli_assegnati_dal_medico:{'Voce 2':'medico'}});
 assert.throws(()=>buildPayload('x',{},'test:cloud'));
 assert.throws(()=>buildPayload('x'.repeat(24001),{},'test'));
});
