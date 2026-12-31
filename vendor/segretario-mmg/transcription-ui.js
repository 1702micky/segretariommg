/* Extension-origin popup: all clinical text remains in volatile DOM/memory.
 * No audio capture from the browser, no page writes or automatic save. */
(function(root){
  'use strict';
  const reviewApi=typeof module!=='undefined'&&module.exports?require('./transcription-review.js'):root.SegretarioTranscriptionReview;
  const {MAX_MODEL_ROWS,MAX_DRAFT_INPUT,MAX_TRANSCRIPT,labels,flagsFor,formatOnly,snapshot,buildPayload,parseClassification,renderDraft}=reviewApi;
  const errors={models_missing:'File modello mancanti. Installa il modulo ufficiale.',models_integrity:'Verifica modello fallita. Usa il ripristino ufficiale, senza registrare.',models_manifest:'Manifest modello non valido.',device_unavailable:'GPU Intel Vulkan non disponibile: chiudi questa finestra e riprova con CPU.',audio_overrun:'Il computer non ha smaltito l’audio o il microfono ha perso campioni. Trascrizione incompleta.',microphone_stopped:'Il microfono si è interrotto.',transcript_limit:'Limite della trascrizione raggiunto.',time_limit:'Tempo massimo raggiunto.',local_engine_failed:'Avvio o elaborazione locale non riusciti. Verifica microfono e modulo; riprova su CPU.',host_interrotto:'Collegamento con il modulo interrotto.'};
  function attach(document,chrome,window){
    const el=id=>document.getElementById(id);
    const s=el('status'),setup=el('setup'),consent=el('consent'),device=el('device'),diarize=el('diarize'),start=el('start'),stop=el('stop'),cancel=el('cancel'),transcript=el('transcript'),review=el('review'),roles=el('roles'),model=el('model'),generate=el('generate'),chronological=el('chronological'),draft=el('draft'),draftReview=el('draftReview'),copy=el('copy'),rowsPanel=el('reviewRows'),reviewControls=el('reviewControls'),formatAll=el('formatAll'),filter=el('filterFlags'),counts=el('reviewCounts'),evidence=el('draftEvidence'),baseline=el('draftBaseline'),draftChange=el('draftChange');
    let bound=false,ready=false,attempted=false,running=false,ended=false,complete=false,failed=false,invalid=false,summaryPort=null,summaryId=null,lastSeq=0,total=0;
    const mapping={},seen=new Set(),rows=[],rowViews=[];
    const status=(text,recording=false)=>{s.textContent=text;s.dataset.recording=String(recording);};
    function lengths(){return rows.reduce((acc,r)=>acc+r.text.length,0);}
    const hasReviewedRows=()=>rows.length>0&&rows.every(r=>r.text.trim())&&lengths()<=MAX_TRANSCRIPT;
    function sync(){
      const canReview=!invalid&&bound&&ended&&complete&&hasReviewedRows();
      const canModel=canReview&&review.checked&&!!model.value&&!summaryPort&&rows.length<=MAX_MODEL_ROWS&&lengths()<=MAX_DRAFT_INPUT;
      start.disabled=invalid||!bound||!ready||attempted||!consent.checked;
      stop.disabled=invalid||!running;
      consent.disabled=device.disabled=diarize.disabled=invalid||attempted;
      transcript.readOnly=true;
      review.disabled=!canReview;
      model.disabled=invalid||!model.value||!!summaryPort;
      generate.disabled=!canModel;
      chronological.disabled=!canReview||!review.checked||!!summaryPort;
      formatAll.disabled=invalid||!ended||!rows.length;
      filter.disabled=invalid||!ended||!rows.length;
      draft.readOnly=invalid||!draft.value||!!summaryPort;
      draftReview.disabled=!canReview||!review.checked||!draft.value||!!summaryPort;
      copy.disabled=draftReview.disabled||!draftReview.checked;
      for(const select of roles.querySelectorAll('select'))select.disabled=invalid||!ended;
      for(const view of rowViews){view.input.readOnly=invalid||!ended;view.restore.disabled=invalid||!ended||view.row.text===view.row.original;}
      el('reviewMessage').textContent=ended&&complete&&rows.some(r=>!r.text.trim())?'Mantieni tutti i segmenti: una frase rivista è vuota.':ended&&complete&&lengths()>MAX_TRANSCRIPT?'Testo rivisto oltre il limite.':'';
      el('modelLimit').textContent=canReview&&(rows.length>MAX_MODEL_ROWS||lengths()>MAX_DRAFT_INPUT)?'Testo troppo lungo per la classificazione IA: usa la bozza cronologica.':'';
    }
    function clearSummary(){
      const p=summaryPort;summaryPort=null;summaryId=null;
      try{p?.disconnect();}catch{}
      draft.value='';baseline.value='';evidence.textContent='';draftChange.textContent='';draftReview.checked=false;el('copyStatus').textContent='';
    }
    function refreshRow(view){
      const keys=flagsFor(view.row,mapping);view.flags=keys;
      view.original.textContent=view.row.original;
      view.badges.replaceChildren();
      for(const key of keys){
        const badge=document.createElement('span');badge.className='risk-badge';badge.textContent=labels[key];view.badges.append(badge);
      }
      view.root.hidden=filter.checked&&!keys.length;
      view.restore.disabled=invalid||!ended||view.row.text===view.row.original;
    }
    function refreshCounts(){
      let flagged=0,edited=0;
      for(const view of rowViews){if(view.flags?.length)flagged++;if(view.row.text!==view.row.original)edited++;}
      counts.textContent=rows.length+' segmenti · '+flagged+' da verificare o modificati · '+edited+' modificati. Anche senza indicatori, il testo può contenere errori.';
    }
    function refreshRows(){for(const view of rowViews)refreshRow(view);refreshCounts();}
    function reviewedTextChanged(view){
      review.checked=false;clearSummary();
      if(view){refreshRow(view);refreshCounts();}else refreshRows();
      sync();
    }
    function wipe(message){
      if(invalid)return;invalid=true;bound=ready=running=complete=false;
      transcript.value='';review.checked=false;consent.checked=false;roles.replaceChildren();seen.clear();for(const key of Object.keys(mapping))delete mapping[key];
      for(const row of rows){row.original='';row.text='';}for(const view of rowViews){view.input.value='';view.original.textContent='';view.badges.replaceChildren();}
      rowViews.length=0;rows.length=0;rowsPanel.replaceChildren();reviewControls.hidden=true;counts.textContent='';
      clearSummary();status(message);sync();
    }
    function addSpeaker(number){
      if(!Number.isInteger(number)||seen.has(number))return;
      seen.add(number);mapping[number]='unknown';
      const label=document.createElement('label');label.textContent='Voce '+number+': ';
      const select=document.createElement('select');
      for(const [value,title] of [['unknown','Non attribuita'],['medico','Medico'],['paziente','Paziente'],['altro','Altro']]){
        const opt=document.createElement('option');opt.value=value;opt.textContent=title;select.append(opt);
      }
      select.disabled=!ended;select.addEventListener('change',()=>{mapping[number]=select.value;reviewedTextChanged();});
      label.append(select);roles.append(label);
    }
    function renderReview(){
      rowsPanel.replaceChildren();rowViews.length=0;
      if(!rows.length)return;
      transcript.hidden=true;reviewControls.hidden=false;filter.checked=false;
      for(const row of rows){
        const card=document.createElement('article');card.className='review-row';
        const header=document.createElement('h3');header.textContent=row.id+' · Voce '+(row.speaker??'?');card.append(header);
        const badges=document.createElement('div');badges.className='risk-badges';card.append(badges);
        const grid=document.createElement('div');grid.className='review-grid';
        const left=document.createElement('div'),right=document.createElement('div');
        const originalLabel=document.createElement('strong');originalLabel.textContent='Originale ASR';
        const original=document.createElement('p');original.className='original-source';left.append(originalLabel,original);
        const label=document.createElement('label');label.textContent='Testo rivisto dal medico';
        const input=document.createElement('textarea');input.rows=2;input.value=row.text;input.maxLength=8000;label.append(input);right.append(label);
        const restore=document.createElement('button');restore.type='button';restore.textContent='Ripristina originale';right.append(restore);
        grid.append(left,right);card.append(grid);rowsPanel.append(card);
        const view={root:card,row,input,original,badges,restore,flags:[]};rowViews.push(view);
        input.addEventListener('input',()=>{row.text=input.value;reviewedTextChanged(view);});
        restore.addEventListener('click',()=>{if(invalid||!ended||restore.disabled)return;row.text=row.original;input.value=row.text;reviewedTextChanged(view);});
        refreshRow(view);
      }
      refreshCounts();
    }
    let binding;
    try{binding=chrome.runtime.connect({name:'segretario-transcribe-ui-v1'});}catch{wipe('Collegamento alla cartella non disponibile.');return;}
    binding.onMessage.addListener(m=>{
      if(invalid)return;
      if(m?.type==='bound'){bound=true;status('Cartella collegata. Verifica i modelli locali…');}
      else if(m?.type==='status'){ready=m.status==='ready';setup.hidden=ready;status(ready?'Modulo rilevato. Puoi avviare dopo aver informato il paziente.':'Modulo o modelli non disponibili. Nessun audio registrato.');}
      else if(m?.type==='state'){
        if(m.state==='calibrating')status('MICROFONO ATTIVO · attendi un secondo in silenzio per calibrare.',true);
        else if(m.state==='recording')status('MICROFONO ATTIVO · Registrazione in corso',true);
        else if(m.state==='loading')status('Caricamento e verifica modelli, microfono non ancora attivo.');
        else if(m.state==='stopping')status('Microfono fermo. Completamento dell’ultima frase…');
      }else if(m?.type==='segment'&&bound&&!ended&&attempted&&m.seq===lastSeq+1&&typeof m.text==='string'&&total+m.text.length<=MAX_TRANSCRIPT&&(m.speaker===null||(Number.isInteger(m.speaker)&&m.speaker>=1&&m.speaker<=8))){
        total+=m.text.length;lastSeq=m.seq;addSpeaker(m.speaker);
        rows.push({id:'S'+m.seq,seq:m.seq,speaker:m.speaker,original:m.text,text:m.text});
        transcript.value+=(transcript.value?'\n':'')+'[S'+m.seq+' · Voce '+(m.speaker??'?')+'] '+m.text;
        transcript.scrollTop=transcript.scrollHeight;
      }else if(m?.type==='segment'){
        // A late, malformed or out-of-order segment must not leave a draft
        // verified against an incomplete or changed transcript.
        try{binding.postMessage({type:'cancel'});}catch{}
        wipe('Flusso di trascrizione non valido. Testo cancellato.');
        try{binding.disconnect();}catch{}
      }else if(m?.type==='error'){running=false;failed=true;complete=false;review.checked=false;clearSummary();status(errors[m.code]||'Errore del modulo locale.');}
      else if(m?.type==='ended'&&bound&&attempted&&!ended){
        running=false;ended=true;complete=m.complete===true&&!failed;renderReview();
        if(complete)status(rows.length?'Registrazione conclusa. Confronta ogni segmento con l’originale, verifica informazioni critiche e voci.':'Registrazione conclusa senza testo utilizzabile.');
        else status('Registrazione incompleta. Nessuna bozza automatica: confronta il testo parziale manualmente.');
      }else if(m?.type==='ended'){wipe('Fine sessione non valida. Testo cancellato.');try{binding.disconnect();}catch{}}
      else if(m?.type==='invalidated'){wipe('Cartella cambiata o collegamento chiuso. Testo cancellato.');}
      sync();
    });
    binding.onDisconnect.addListener(()=>{void chrome.runtime.lastError;wipe('Collegamento alla cartella concluso. Testo cancellato.');});
    try{binding.postMessage({type:'attach',id:window.location.hash.slice(1)});}catch{wipe('Collegamento alla cartella non disponibile.');}
    consent.addEventListener('change',sync);review.addEventListener('change',()=>{if(!review.checked)clearSummary();sync();});draftReview.addEventListener('change',sync);
    filter.addEventListener('change',refreshRows);
    formatAll.addEventListener('click',()=>{if(formatAll.disabled)return;let changed=false;for(const view of rowViews){const next=formatOnly(view.row.text);if(next!==view.row.text){view.row.text=next;view.input.value=next;changed=true;}}if(changed)reviewedTextChanged();});
    model.addEventListener('change',()=>{clearSummary();sync();});
    draft.addEventListener('input',()=>{draftReview.checked=false;el('copyStatus').textContent='';draftChange.textContent=draft.value===baseline.value?'':'Bozza modificata manualmente: confronta con la proposta originale.';sync();});
    start.addEventListener('click',()=>{if(start.disabled)return;attempted=true;running=true;status('Caricamento modelli, microfono non ancora attivo.');sync();try{binding.postMessage({type:'start',consent:true,device:device.value,diarize:diarize.checked});}catch{wipe('Collegamento interrotto.');}});
    stop.addEventListener('click',()=>{if(stop.disabled)return;running=false;status('Arresto e completamento…');sync();try{binding.postMessage({type:'stop'});}catch{wipe('Collegamento interrotto.');}});
    cancel.addEventListener('click',()=>{try{binding.postMessage({type:'cancel'});}catch{}wipe('Visita annullata.');try{binding.disconnect();}catch{}window.close();});
    window.addEventListener('pagehide',()=>{wipe('Visita chiusa.');try{binding.disconnect();}catch{}});
    // Existing local model discovery. No consultation text is sent by discovery.
    chrome.runtime.sendMessage({type:'OLLAMA_LIST_MODELS'},r=>{
      void chrome.runtime.lastError;if(invalid)return;model.replaceChildren();
      const list=Array.isArray(r?.models)?r.models.filter(x=>typeof x.name==='string'&&!/(?::cloud$|-cloud(?::|$))/i.test(x.name)):[];
      if(!list.length){const opt=document.createElement('option');opt.value='';opt.textContent='Ollama locale non disponibile';model.append(opt);}
      for(const x of list){const opt=document.createElement('option');opt.value=x.name;opt.textContent=x.name;model.append(opt);}
      chrome.storage.local.get('segretarioMmgAiModel').then(saved=>{if(!invalid&&list.some(x=>x.name===saved.segretarioMmgAiModel))model.value=saved.segretarioMmgAiModel;sync();}).catch(sync);
      sync();
    });
    function setDraft(result,classified){
      draft.value=result.text;baseline.value=result.text;evidence.textContent=result.evidence.join('\n');draftReview.checked=false;
      status(classified?'Bozza organizzata dal testo rivisto. Verifica sezioni, citazioni e dati clinici prima di copiarla.':'Bozza cronologica non classificata. Verificala prima di copiarla.');sync();
    }
    chronological.addEventListener('click',()=>{
      if(chronological.disabled)return;clearSummary();
      try{setDraft(renderDraft(snapshot(rows,mapping)),false);}catch(e){status(e.message);sync();}
    });
    generate.addEventListener('click',()=>{
      if(generate.disabled)return;
      let prepared;
      try{prepared=buildPayload(rows,mapping,model.value);}catch(e){status(e.message);return;}
      clearSummary();
      const requestId=crypto.randomUUID();let p;
      try{p=chrome.runtime.connect({name:'segretario-mmg-ollama'});}catch{status('Ollama locale non disponibile. Usa la bozza cronologica.');return;}
      summaryPort=p;summaryId=requestId;sync();status('Ollama locale: classificazione dei segmenti rivisti…');
      p.onMessage.addListener(m=>{
        if(invalid||summaryPort!==p||summaryId!==requestId||m.requestId!==requestId)return;
        if(m.type==='OLLAMA_RESULT'){
          summaryPort=null;summaryId=null;try{p.disconnect();}catch{}
          try{const classes=parseClassification(m.content,prepared.units);setDraft(renderDraft(prepared.units,classes),true);}
          catch{clearSummary();status('Classificazione non verificabile: nessuna bozza generata. Usa la bozza cronologica non classificata.');sync();}
        }else if(m.type==='OLLAMA_ERROR'){clearSummary();status('Ollama non ha completato la classificazione. Usa la bozza cronologica non classificata.');sync();}
      });
      p.onDisconnect.addListener(()=>{void chrome.runtime.lastError;if(summaryPort===p){clearSummary();status('Generazione interrotta. Usa la bozza cronologica non classificata.');sync();}});
      try{p.postMessage({type:'OLLAMA_CHAT',requestId,payload:prepared.payload});}catch{clearSummary();status('Generazione interrotta.');sync();}
    });
    copy.addEventListener('click',async()=>{
      if(copy.disabled||invalid||!bound||!complete||!review.checked||!draftReview.checked)return;
      try{await window.navigator.clipboard.writeText(draft.value);if(!invalid)el('copyStatus').textContent='Copiata: incolla e salva tu nella cartella corretta.';}
      catch{if(!invalid){el('copyStatus').textContent='Copia manualmente il testo selezionandolo.';draft.focus();draft.select();}}
    });
    sync();
  }
  const api={buildPayload,attach,MAX_DRAFT_INPUT};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else{root.SegretarioTranscriptionUI=api;attach(document,chrome,window);}
})(globalThis);
