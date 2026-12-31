/* Keeps the recording tied to the exact visible patient chart. It carries
 * no patient content, just presence/heartbeat on an internal extension port. */
(function(root) {
  'use strict';
  function attach({button,status,currentChart,sameChart,canOpen,chrome,window,document}) {
    let active=null;
    const setStatus=text=>{status.textContent=text;};
    function cancel(reason='Trascrizione chiusa.') {
      const session=active;
      active=null;
      if(session) {
        window.clearInterval(session.timer);
        session.observer?.disconnect();
        try { session.port.disconnect(); } catch {}
      }
      button.disabled=false;
      setStatus(reason);
    }
    function verify(session) {
      if(active!==session) return;
      if(!sameChart(session.chart) || !canOpen()) {cancel('Cartella o attività variata: trascrizione interrotta.');return;}
      try {session.port.postMessage({type:'alive'});} catch {cancel('Collegamento locale interrotto.');}
    }
    button.addEventListener('click',()=>{
      if(active || !canOpen()) return;
      const chart=currentChart();
      if(!chart){setStatus('Apri una sola cartella paziente in Eumed.');return;}
      let port;
      try{port=chrome.runtime.connect({name:'segretario-transcribe-binding-v1'});}catch{setStatus('Modulo locale non disponibile. Ricarica l’estensione.');return;}
      const session={chart,port,timer:null,observer:null};
      active=session;button.disabled=true;
      setStatus('Apertura finestra di trascrizione locale…');
      port.onMessage.addListener(m=>{
        if(active!==session) return;
        if(m?.type==='bound') setStatus('Finestra di trascrizione collegata a questa cartella.');
        else if(m?.type==='binding_closed'||m?.type==='rejected') cancel(m.reason==='visita_attiva'?'Chiudi prima l’altra visita.':'Collegamento di trascrizione concluso.');
      });
      port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;if(active===session)cancel('Collegamento di trascrizione concluso.');});
      session.timer=window.setInterval(()=>verify(session),2000);
      // Immediate detection of a changed/removed patient header, without
      // observing audio or any page content beyond the existing chart guard.
      if(window.MutationObserver){
        session.observer=new window.MutationObserver(()=>{if(active===session&&!sameChart(session.chart))cancel('Cartella variata: trascrizione interrotta.');});
        session.observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden']});
      }
      try{port.postMessage({type:'bind'});}catch{cancel('Modulo locale non disponibile.');}
    });
    window.addEventListener('pagehide',()=>cancel());
    return {cancel,active:()=>!!active};
  }
  const api={attach};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.SegretarioTranscriptionBinding=api;
})(globalThis);
