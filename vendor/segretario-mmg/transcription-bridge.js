/* Native Messaging service-worker bridge. No patient identity, URL or records
 * are passed to the host. A single, ephemeral chart binding authorizes a visit. */
(function(root) {
  'use strict';
  const HOST = 'it.segretariommg.transcribe';
  const BIND = 'segretario-transcribe-binding-v1';
  const UI = 'segretario-transcribe-ui-v1';
  const PAGE = 'vendor/segretario-mmg/transcription.html';
  const MAX_TEXT = 80000, MAX_SEGMENTS = 2500, STALE_MS = 12000;
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const ERRORS = new Set(['models_missing','models_manifest','models_integrity','device_unavailable','audio_overrun','microphone_stopped','transcript_limit','time_limit','local_engine_failed']);
  function exact(data, keys) { return data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === keys.length && keys.every(k=>Object.hasOwn(data,k)); }
  function chartSender(sender, runtimeId) {
    try { return sender?.id === runtimeId && Number.isInteger(sender.tab?.id) && sender.frameId === 0 && new URL(sender.url).origin === 'https://medici.eumedweb.com'; }
    catch { return false; }
  }
  function setup(chrome, deps={}) {
    const now = deps.now || Date.now, uuid = deps.uuid || (()=>crypto.randomUUID());
    const set = deps.setInterval || setInterval, clear = deps.clearInterval || clearInterval;
    let binding = null;
    const safePost = (port,data) => { try { port?.postMessage(data); return true; } catch { return false; } };
    const safeDisconnect = port => { try { port?.disconnect(); } catch {} };
    function valid(b) { return b && b === binding && now()-b.last >= 0 && now()-b.last <= STALE_MS; }
    function closeNative(b, cancel) {
      const port = b.native;
      b.native = null;
      if (port && cancel && b.session) safePost(port,{type:'cancel',session:b.session});
      safeDisconnect(port);
    }
    function release(b, reason='cartella_cambiata') {
      if (binding !== b) return;
      binding = null;
      clear(b.timer);
      closeNative(b,true);
      safePost(b.ui,{type:'invalidated',reason});
      safePost(b.chart,{type:'binding_closed',reason});
      safeDisconnect(b.ui);
      safeDisconnect(b.chart);
      b.ui = b.chart = null;
    }
    function tick(b) {
      if (!valid(b)) { release(b); return; }
      if (b.session && b.native && !safePost(b.native,{type:'heartbeat',session:b.session})) release(b,'host_interrotto');
    }
    function onNative(b, port, m) {
      if (!valid(b) || b.native !== port) { release(b); return; }
      if (exact(m,['type','protocol','status']) && m.type==='status' && m.protocol===1 && ['ready','models_missing'].includes(m.status) && !b.session) {
        b.ready = m.status === 'ready';
        safePost(b.ui,{type:'status',status:m.status}); return;
      }
      if (!b.session || m?.session!==b.session) { release(b,'protocollo_non_valido'); return; }
      if (exact(m,['type','session','state']) && m.type==='state' && ['loading','calibrating','recording','stopping'].includes(m.state)) {
        safePost(b.ui,{type:'state',state:m.state}); return;
      }
      if (exact(m,['type','session','seq','speaker','text']) && m.type==='segment' && Number.isSafeInteger(m.seq) && m.seq===b.seq+1 && m.seq<=MAX_SEGMENTS &&
          (m.speaker===null || (Number.isInteger(m.speaker)&&m.speaker>=1&&m.speaker<=8)) && typeof m.text==='string' && m.text.length<=8000 && b.chars+m.text.length<=MAX_TEXT) {
        b.seq=m.seq; b.chars+=m.text.length;
        if (!safePost(b.ui,{type:'segment',seq:m.seq,speaker:m.speaker,text:m.text})) release(b);
        return;
      }
      if (exact(m,['type','session','code']) && m.type==='error' && ERRORS.has(m.code)) {
        safePost(b.ui,{type:'error',code:m.code}); return;
      }
      if (exact(m,['type','session','complete']) && m.type==='ended' && typeof m.complete==='boolean') {
        b.ended=true;
        safePost(b.ui,{type:'ended',complete:m.complete});
        closeNative(b,false); return;
      }
      release(b,'protocollo_non_valido');
    }
    function connectHost(b) {
      if (!valid(b)) { release(b); return; }
      let native;
      try { native=chrome.runtime.connectNative(HOST); }
      catch { safePost(b.ui,{type:'status',status:'host_missing'}); return; }
      b.native=native;
      native.onMessage.addListener(m=>onNative(b,native,m));
      native.onDisconnect.addListener(()=>{
        // Read runtime.lastError to avoid Chrome logging native host internals.
        void chrome.runtime.lastError;
        if (b.native!==native) return;
        b.native=null;
        safePost(b.ui,b.session?{type:'error',code:'host_interrotto'}:{type:'status',status:'host_missing'});
        if (b.session) { b.ended=true; safePost(b.ui,{type:'ended',complete:false}); }
      });
      if (!safePost(native,{type:'hello',protocol:1})) release(b,'host_interrotto');
    }
    chrome.runtime.onConnect.addListener(port=>{
      if (port.name===BIND) {
        if (!chartSender(port.sender,chrome.runtime.id)) { safeDisconnect(port); return; }
        if (binding) { safePost(port,{type:'rejected',reason:'visita_attiva'}); safeDisconnect(port); return; }
        let b=null;
        port.onMessage.addListener(message=>{
          if (!b) {
            if (!exact(message,['type']) || message.type!=='bind' || binding) { safeDisconnect(port); return; }
            b={id:uuid(), chart:port, last:now(), ui:null, native:null, session:null, ready:false, ended:false, seq:0, chars:0};
            binding=b;
            b.timer=set(()=>tick(b),3000);
            safePost(port,{type:'bound'});
            // Extension-origin popup; the page/site cannot read its transcript DOM.
            Promise.resolve().then(()=>chrome.windows.create({url:chrome.runtime.getURL(PAGE)+'#'+b.id,type:'popup',width:740,height:800})).catch(()=>release(b,'finestra_non_disponibile'));
          } else if (valid(b) && exact(message,['type']) && message.type==='alive') b.last=now();
          else release(b);
        });
        port.onDisconnect.addListener(()=>{ if (b) release(b); });
      } else if (port.name===UI) {
        let sender;
        try { sender=new URL(port.sender?.url); } catch { safeDisconnect(port); return; }
        const allowed=chrome.runtime.getURL(PAGE);
        if (port.sender?.id!==chrome.runtime.id || sender.href.split('#')[0]!==allowed) { safeDisconnect(port); return; }
        const b=binding;
        if (!valid(b) || b.ui) { safeDisconnect(port); return; }
        let attached=false;
        port.onMessage.addListener(m=>{
          if (!attached) {
            if (!valid(b) || b.ui || !exact(m,['type','id']) || m.type!=='attach' || !UUID.test(m.id) || m.id!==b.id || (sender.hash && sender.hash.slice(1)!==m.id)) { safeDisconnect(port); return; }
            attached=true; b.ui=port;
            safePost(port,{type:'bound'}); connectHost(b);
            return;
          }
          if (!valid(b)) { release(b); return; }
          if (exact(m,['type','consent','device','diarize']) && m.type==='start' && m.consent===true && ['cpu','intel'].includes(m.device) && typeof m.diarize==='boolean' && b.ready && b.native && !b.session) {
            b.session=uuid();
            if (!safePost(b.native,{type:'start',session:b.session,device:m.device,diarize:m.diarize,consent:true})) release(b,'host_interrotto');
          } else if (exact(m,['type']) && m.type==='stop' && b.session && !b.ended && b.native) {
            if (!safePost(b.native,{type:'stop',session:b.session})) release(b,'host_interrotto');
          } else if (exact(m,['type']) && m.type==='cancel') release(b,'annullata');
          else release(b,'protocollo_non_valido');
        });
        port.onDisconnect.addListener(()=>{if(attached)release(b,'finestra_chiusa');});
      }
    });
    if (chrome.tabs?.onRemoved) chrome.tabs.onRemoved.addListener(id=>{ const b=binding; if (b?.chart.sender?.tab?.id===id) release(b); });
    return { active:()=>!!binding };
  }
  const api={ setup, chartSender, HOST, BIND, UI, PAGE };
  if (typeof module!=='undefined' && module.exports) module.exports=api;
  else root.SegretarioTranscriptionBridge=api;
})(globalThis);
