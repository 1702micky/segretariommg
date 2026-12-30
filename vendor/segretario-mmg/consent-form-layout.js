"use strict";

((root) => {
  const keys = new Map([
    ["nome", "name"], ["cognome", "surname"], ["nome e cognome", "fullNameNameFirst"],
    ["cognome e nome", "fullNameSurnameFirst"], ["nominativo", "fullName"],
    ["data di nascita", "birth"], ["data nascita", "birth"], ["nato il", "birth"], ["nata il", "birth"],
    ["nato a il", "birth"], ["luogo di nascita", "birthPlace"], ["comune di nascita", "birthPlace"],
    ["codice fiscale", "taxId"], ["cf", "taxId"], ["c f", "taxId"], ["indirizzo", "address"],
    ["peso", "weight"], ["peso corporeo", "weight"], ["data del peso", "weightDate"],
    ["data misurazione peso", "weightDate"], ["creatinina sierica", "creatinine"], ["creatininemia", "creatinine"],
    ["vfg", "vfg"], ["egfr", "vfg"], ["gfr", "vfg"],
    ["creatinina", "creatinine"], ["data creatinina", "creatinineDate"],
    ["data prelievo creatinina", "creatinineDate"], ["data creatininemia", "creatinineDate"]
  ]);
  function classifyLabel(label) {
    let normalized = String(label).normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "")
      .replace(/[^a-z0-9μ]+/g, " ").trim();
    const unitMatch = / (kg|mg d ?l|[μu]mol l)$/.exec(normalized);
    const unit = unitMatch ? (/^mg/.test(unitMatch[1]) ? "mg/dL" : /mol/.test(unitMatch[1]) ? "µmol/L" : "kg") : "";
    if (unitMatch) normalized = normalized.slice(0, unitMatch.index);
    const key = keys.get(normalized);
    if (!key || (unit && (unit === "kg" ? key !== "weight" : key !== "creatinine"))) return null;
    return {key, unit};
  }

  function textBox(item) {
    const t = item?.transform;
    if (!t || !Array.from(t).every(Number.isFinite) || Math.abs(t[1]) > 0.1 ||
        Math.abs(t[2]) > 0.1 || t[0] <= 0 || t[3] <= 0 || !(item.width > 0)) return null;
    const h = Math.min(24, Math.max(4, item.height || t[3]));
    return {scale:t[0], text: item.str.trim(), rect:[t[4], t[5] - h * 0.18, t[4] + item.width, t[5] + h * 0.8], h};
  }
  function overlap(a,b) {
    return Math.min(a[2],b[2]) - Math.max(a[0],b[0]) > 1 &&
      Math.min(a[3],b[3]) - Math.max(a[1],b[1]) > 1;
  }
  function precedes(label, rect, text) {
    const l=label.rect, h=label.h;
    const gap = rect[0]-l[2];
    const right = gap >= -1 && gap <= 30 && l[1] < rect[3] + 2 && l[3] > rect[1] - 2;
    const above = l[1]-rect[3] >= -2 && l[1]-rect[3] <= 10 && Math.abs(rect[0] - l[0]) <= 4;
    if (!right && !above) return false;
    const corridor = right ? [l[2]+1, l[1],rect[0]-1,l[3]] : [rect[0],rect[3]+1,l[2],l[1]-1];
    return !text.some(item => item !== label && overlap(corridor,item.rect));
  }

  // Read only direct, untransformed paths; complex/filled shapes aren't evidence
  // of a blank answer area. Handle the packed format used by PDF.js 6.5.
  function graphics(list, OPS) {
    const result=[];
    if (!OPS || !list) return result;
    let clean=true, pending=null;
    const stack=[];
    function candidate(commands, points) {
      if (!clean || !commands || !points || !Array.from(points).every(Number.isFinite)) return null;
      if (commands.length===1 && commands[0]===OPS.rectangle && points.length===4) {
        const [x,y,w,h]=points;
        return w>=32 && h>=10 && h<=27 ? [x,y,x+w,y+h] : null;
      }
      if (commands.length===2 && commands[0]===OPS.moveTo && commands[1]===OPS.lineTo && points.length===4) {
        const [x,y,x2,y2]=points;
        return Math.abs(y-y2)<0.6 && Math.abs(x2-x)>=32 ?
          [Math.min(x,x2),y,Math.max(x,x2),y+11] : null;
      }
      return null;
    }
    function packed(args) {
      if (!clean || (args[0]!==OPS.stroke && args[0]!==OPS.closeStroke)) return null;
      const buffer=args[1]?.[0];
      if (!buffer || !Array.from(buffer).every(Number.isFinite) || buffer[0]!==0) return null;
      if (buffer.length===6 && buffer[3]===1) {
        return candidate([OPS.moveTo,OPS.lineTo],[buffer[1],buffer[2],buffer[4],buffer[5]]);
      }
      // A rectangle must have all four edges, or close explicitly after the third.
      if (buffer.length!==13 && buffer.length!==15 && buffer.length!==16) return null;
      if ([3,6,9].some(i=>buffer[i]!==1)) return null;
      const [x,y,a,b,c,d,e,f]=[1,2,4,5,7,8,10,11].map(i=>buffer[i]);
      const closed = buffer.length===13 ? buffer[12]===4 :
        buffer[12]===1 && buffer[13]===x && buffer[14]===y &&
          (buffer.length===15 || buffer[15]===4);
      if (!closed || !((y===b && a===c && d===f && e===x) ||
          (x===a && b===d && c===e && f===y))) return null;
      return candidate([OPS.rectangle],[Math.min(x,c),Math.min(y,d),Math.abs(c-x),Math.abs(d-y)]);
    }
    for (let i=0;i<list.fnArray.length;i++) {
      const op=list.fnArray[i], args=list.argsArray[i] || [];
      if (op===OPS.save) stack.push(clean);
      else if (op===OPS.restore) {clean=stack.pop() ?? false; pending=null;}
      else if (op===OPS.paintFormXObjectBegin) {stack.push(clean); clean=false; pending=null;}
      else if (op===OPS.paintFormXObjectEnd) {clean=stack.pop() ?? false; pending=null;}
      else if (op===OPS.transform) {
        if (Array.from(args).join(",")!=="1,0,0,1,0,0") clean=false;
        pending=null;
      } else if (op===OPS.constructPath) {
        if (typeof args[0]==="number") {
          const rect=packed(args);
          if (rect) result.push(rect);
          pending=null;
        } else pending=candidate(args[0],args[1]);
      } else if (op===OPS.stroke) {
        if (pending) result.push(pending);
        pending=null;
      } else pending=null;
    }
    return result;
  }

  // Small form XObjects can contain marks or text already printed over the template.
  function overlayRects(list, OPS) {
    const rects=[];
    for (let i=0;i<list.fnArray.length;i++) {
      if (list.fnArray[i]!==OPS.paintFormXObjectBegin) continue;
      const [m,b]=list.argsArray[i] || [];
      if (!m || !b || m[1] || m[2] || m[0]<=0 || m[3]<=0) continue;
      const r=[m[0]*b[0]+m[4],m[3]*b[1]+m[5],m[0]*b[2]+m[4],m[3]*b[3]+m[5]];
      if (r.every(Number.isFinite) && r[2]-r[0]<160 && r[3]-r[1]<40) rects.push(r);
    }
    return rects;
  }


  // CI-DXI-01_03 uses Calibri dots split across several PDF text runs.
  // Distances in points are relative to the printed labels on this edition.
  function contrastQuestionnaire(text, printed, occupied, warnings) {
    if (!text.some(t=>/^CI-DXI-01_03\b/i.test(t.text)) ||
        !text.some(t=>t.text==="QUESTIONARIO MDC")) return false;
    const near=(a,dx,re,width)=>text.filter(t=>Math.abs(t.rect[1]-a.rect[1])<1 &&
      Math.abs(t.rect[0]-a.rect[0]-dx)<2 && re.test(t.text) &&
      (width==null || Math.abs(t.rect[2]-t.rect[0]-width)<2));
    for (const a of text) {
      const [x,y,,top]=a.rect;
      const box=(l,r)=>[x+l,y,x+r,top];
      const has=(...args)=>near(a,...args).length===1;
      const add=(key,label,rect,parts,skip,compact=false)=>{
        printed.push({item:a,key,label,rect,parts,skip,compact});
      };
      if (/^Data di nascita:$/i.test(a.text) && has(61,/^…$/,6) &&
          has(67,/^[.]+\s*\/$/,15) && has(82,/^[.…]+\s*\/[.…]+$/,56)) {
        const skip=text.filter(t=>Math.abs(t.rect[1]-y)<1 && t.rect[0]>x+59 &&
          t.rect[2]<x+140 && /^[.…/ ]+$/.test(t.text));
        if (skip.length===3) add("birth",a.text,box(61,138),
          [box(61,76),box(83,97),box(104,138)],skip);
      }
      if (/^Io sottoscritto$/i.test(a.text) && has(347,/^nato il$/i)) {
        const line=near(a,62,/^[.…]+$/,281);
        if (line.length===1) add("fullNameSurnameFirst","Cognome e nome",line[0].rect,null,line);
      }
      if (/^Data:\s*[.…]+\/[.…]+\/[.…]+$/i.test(a.text) &&
          has(112,/^firma del Medico Curante \/ Richiedente$/i) && Math.abs(a.rect[2]-x-101)<2) {
        add("doctorDate","Data medico",box(20,101),[box(20,40),box(44,64),box(68,101)]);
      }
      if (a.text==="Creatininemia" && has(55,/^eseguita in data$/i,58) &&
          has(255,/^Filtrato Glomerulare \(eGFR\)$/i,105)) {
        for (const [key,label,start,end,re,width] of [
          ["creatinine","Creatininemia",115,249,/^[.…]+, valore: [.…]+$/,92],
          ["vfg","VFG",363,560,/^eseguito in data [.…]+, valore: [.…]+$/,165]
        ]) {
          const line=near(a,start,re,width);
          if (line.length!==1) continue;
          const tail=text.filter(t=>Math.abs(t.rect[1]-y)<1 && t.rect[0]>=line[0].rect[2]-1 &&
            t.rect[2]<=x+end+1 && /^[.…]+$/.test(t.text)).sort((u,v)=>u.rect[0]-v.rect[0]);
          if (!tail.length || Math.abs(tail.at(-1).rect[2]-x-end)>1 ||
              tail.some((t,i)=>Math.abs(t.rect[0]-(tail[i-1]||line[0]).rect[2])>1)) continue;
          const date=key==="vfg" ? 423 : 115;
          const row=box(date,end);
          const skip=[...line,...tail];
          if (occupied.some(r=>overlap(row,r)) || text.some(t=>!skip.includes(t)&&overlap(row,t.rect))) {
            warnings.push(label+" già compilata o ambigua. Controlla il modulo originale.");
            continue;
          }
          add(key+"Date","Data "+label,box(date,date+54),null,skip,true);
          add(key,label,box(date+86,end),null,skip,true);
        }
      }
    }
    return true;
  }


  // MOD.RAD.40.26.00 rev. 00. All offsets are relative to measured text,
  // independent of the number of appointment sheets preceding the form.
  function ctForm(text,occupied,result,printed) {
    const {boxes}=result;
    const free=(rect,item)=>!occupied.some(r=>overlap(rect,r)) &&
      !text.some(t=>t!==item && overlap(rect,t.rect));
    const find=(pattern,width)=> {
      const hits=text.filter(t=>pattern.test(t.text) && Math.abs(t.rect[2]-t.rect[0]-width)<2);
      return hits.length===1 ? hits[0] : null;
    };
    const field=(item,key,label,start,end,dy=0)=>({
      key,label,inline:true,rect:[item.rect[0]+start,item.rect[1]+dy,item.rect[0]+end,item.rect[3]+dy]
    });
    function group(members) {
      const id=boxes.indexOf(members[0]), locked=members.some(b=>b.locked);
      for (const b of members) { b.group=id; b.locked=locked; }
    }
    const binary=boxes.filter(b=>b.answer==="yes" || b.answer==="no");
    if (binary.length===2 && Math.abs(binary[0].rect[1]-binary[1].rect[1])<2) group(binary);
    const signer=find(/^Il\/la sottoscritto\/a_{20,}$/i,386);
    if (signer && text.some(t=>/^in qualità di assistito$/i.test(t.text))) {
      const birth=find(/^nato\/a il _{10,} a _{20,}$/i,370);
      const cf=find(/^CF_{20,} residente a _{15,}$/i,468);
      const proxy=find(/^_{30,}, nato\/a il$/i,329);
      const proxyDate=find(/^_{20,}$/,142);
      const proxyCF=find(/^_{20,} CF_{20,}$/,467);
      const at=(item,dx,dy)=>item && Math.abs(item.rect[0]-signer.rect[0]-dx)<2 &&
        Math.abs(item.rect[1]-signer.rect[1]-dy)<2;
      const choices=boxes.filter(b=>Math.abs(b.rect[0]-signer.rect[0])<2 &&
        b.rect[1]<signer.rect[1]-65 && b.rect[1]>signer.rect[1]-94).sort((a,b)=>b.rect[1]-a.rect[1]);
      if (choices.length===2 && text.some(t=>/in qualità di esercente .*tutore/i.test(t.text))) {
        group(choices);
        const attach=(box,role,rows)=>{
          box.role=role;
          box.answer=role==="self" ? "Assistito" : "Rappresentante";
          const fields=rows.map(args=>field(...args));
          if (fields.every((f,i)=>free(f.rect,rows[i][0]))) box.identity=fields;
          else result.warnings.push("Anagrafica già occupata. Controlla chi firma il consenso.");
        };
        if (at(birth,0,-18) && at(cf,0,-36)) attach(choices[0],"self",[
          [signer,"fullNameSurnameFirst","Cognome e nome",89,385],
          [birth,"birth","Data di nascita",45,148],[cf,"taxId","CF",13,242]]);
        if (at(proxy,0,-107) && at(proxyDate,332,-107) && at(proxyCF,7,-125)) attach(choices[1],"proxy",[
          [proxy,"fullNameSurnameFirst","Cognome e nome",1,284],
          [proxyDate,"birth","Data di nascita",0,141],[proxyCF,"taxId","CF",220,466]]);
        result.warnings.push("Seleziona la casella del firmatario per inserire i dati dell’assistito. I dati del rappresentante restano manuali.");
      }
      for (const pattern of [/^□Tc (?:con|senza) mezzo/i,/^□\s*(?:accetta|rifiuta) la procedura/i]) {
        const pair=boxes.filter(b=>text.some(t=>pattern.test(t.text) &&
          Math.abs(t.rect[0]-b.rect[0])<1 && Math.abs(t.rect[1]-b.rect[1])<2));
        if (pair.length===2) group(pair);
      }
      return;
    }
    if (!text.some(t=>t.text==="A CURA DEL CURANTE")) return;
    const size=find(/^Peso_{20,} Altezza_{20,}$/i,517);
    if (size) {
      printed.push({item:size,...field(size,"weight","Peso",19,236)});
      printed.push({item:size,...field(size,"height","Altezza",268,516)});
    }
    const renal=find(/^\(entro 3 mesi .*ricoverati\)_{10,}$/i,407);
    if (renal && text.some(t=>t.text==="eGFR/CREATININEMIA" &&
        Math.abs(t.rect[1]-renal.rect[1])<2 && Math.abs(t.rect[2]-renal.rect[0])<4)) {
      // The form provides a single short line. Use two labelled rows,
      // retaining the original units and keeping the explanatory text clear.
      const fields=[field(renal,"vfg","eGFR",313,407,10),field(renal,"creatinine","Creatininemia",313,407)];
      if (fields.every(f=>free(f.rect,renal))) {
        for (const f of fields) printed.push({item:renal,...f,compact:true,renalLabel:true});
      } else result.warnings.push("Spazio renale già occupato. Verifica i valori a mano.");
    }
    const date=find(/^Data$/,18), line=find(/^_{12,}$/,81);
    if (date && line && Math.abs(line.rect[0]-date.rect[2])<4 && Math.abs(line.rect[1]-date.rect[1])<1 &&
        text.some(t=>/^Firma del Medico curante \(con timbro\)$/i.test(t.text) && Math.abs(t.rect[1]-date.rect[1])<1))
      printed.push({item:line,key:"doctorDate",rect:line.rect});
    for (const t of text) {
      if (!/^NO\s*\/\/\s*(?:SI\b|$)/i.test(t.text)) continue;
      const [x,y]=t.rect;
      const split=text.find(u=>u.text==="SI" && Math.abs(u.rect[1]-y)<1 && Math.abs(u.rect[0]-x-28)<2);
      if (!split && !/\/\/\s*SI\b/i.test(t.text)) continue;
      const make=(offset,answer,item=t)=>{
        const rect=[x+offset-4,y+1,x+offset+4,y+9];
        const box={rect,answer,overText:true,locked:!free(rect,item)};
        boxes.push(box);
        return box;
      };
      const unknown=/NON NOTA/.test(t.text);
      const pair=[make(6,"no"),make(split ? 32 : unknown ? 30 : 28,"yes",split||t)];
      if (unknown) pair.push(make(69,"Non nota"));
      group(pair);
    }
    const origins=boxes.filter(b=>!b.answer && text.some(t=>/^Provenienza$/i.test(t.text) &&
      b.rect[1]<t.rect[1]+3 && b.rect[1]>t.rect[1]-24 && Math.abs(b.rect[0]-t.rect[2])<8));
    if (origins.length===3) group(origins);
  }

  function printedBoxes(text, occupied, contrast) {
    const boxes=[];
    for (const item of text) {
      if (contrast) {
        const token=/^\[(Sì|No|M|F)\](?:\s|$)/i.exec(item.text);
        const empty=item.text==="[" && text.some(t=>t.text==="]" &&
          Math.abs(t.rect[1]-item.rect[1])<1 && Math.abs(t.rect[0]-item.rect[0]-10)<2);
        if (token || empty) {
          const [x,y]=item.rect, w=item.h*0.85;
          const answer=empty ? "" : /^s/i.test(token[1]) ? "yes" : /^no/i.test(token[1]) ? "no" : token[1].toUpperCase();
          const center=x+(empty ? 6 : answer==="no" ? 8 : 6);
          const rect=[center-w/2,y+1,center+w/2,y+1+w];
          const locked=occupied.some(r=>overlap(rect,r)) || text.some(t=>t!==item && overlap(rect,t.rect));
          boxes.push({rect,answer,locked,bracket:true});
          continue;
        }
      }
      // Some symbol fonts map a hollow square to NUL. Require the known
      // 778-unit glyph width on this page as well as a leading symbol.
      const bracket=/^\[\s+\]/.exec(item.text);
      if (!bracket && !/^[□☐]/.test(item.text) && !(item.text.startsWith("\0") && item.nullBox)) continue;
      const [x,y]=item.rect, h=item.h;
      const span=item.bracketWidth;
      if (bracket && !(span>=h*0.65 && span<=h*2.5)) continue;
      const w=bracket ? Math.min(h*0.72,span*0.67) : h*(item.nullBox ? 0.778 : 0.604);
      const left=bracket ? x+span/2-w*0.36 : x;
      const rect=[left,y+h*0.13,left+w,y+h*0.13+w];
      const end=bracket ? x+span : rect[2];
      const next=text.filter(t=>t!==item && Math.abs(t.rect[1]-y)<1 &&
        t.rect[0]>=end-1 && t.rect[0]<=end+8);
      const label=item.text.slice(bracket ? bracket[0].length : 1).trim() || (next.length===1 ? next[0].text.trim() : "");
      const answer=/^s[iì]$/i.test(label) ? "yes" : /^no$/i.test(label) ? "no" :
        /^negativa$/i.test(label) ? "negativa" : /^positiva$/i.test(label) ? "positiva" :
        /^[mf]$/i.test(label) ? label.toUpperCase() : "";
      const locked=occupied.some(r=>overlap(rect,r)) || text.some(t=>t!==item && overlap(rect,t.rect));
      boxes.push({rect,answer,locked,bracket:!!bracket});
    }
    for (const box of boxes) {
      if (!box.answer) continue;
      const row=boxes.filter(b=>b.answer && Math.abs(b.rect[1]-box.rect[1])<2 &&
        Math.abs(b.rect[0]-box.rect[0])<(/^(positiva|negativa)$/.test(box.answer) ? 300 : 65));
      if (row.length!==2 || !["noyes","yesno","MF","FM","negativapositiva","positivanegativa"].includes(row.map(b=>b.answer).join(""))) continue;
      box.group=Math.min(...row.map(b=>boxes.indexOf(b)));
      if (row.some(b=>b.locked)) box.locked=true;
    }
    return boxes;
  }

  // PDF.js can return several labels and blanks as one text item. Only split
  // when a unique glyph run reproduces its measured width, including kerning.
  function inlineFields(items, list, OPS, diagnostics, renal, printed) {
    if (!items.some(item=>/^\[\s+\]|[a-z].*_{3}/i.test(item.text) || item.text.startsWith("\0"))) return items;
    const runs=[];
    for (let i=0;i<list.fnArray.length;i++) {
      if (list.fnArray[i]!==OPS.showText) continue;
      const glyphs=list.argsArray[i]?.[0];
      if (!Array.isArray(glyphs)) continue;
      let text="", advance=0;
      const offsets=[];
      for (const g of glyphs) {
        if (typeof g==="number") { advance-=g; continue; }
        if (g?.unicode?.length!==1 || !Number.isFinite(g.width)) break;
        offsets.push(advance);
        text+=g.unicode;
        advance+=g.width;
      }
      offsets.push(advance);
      if (text.includes("\0")) {
        const segments=text.split("\0").slice(1);
        const symbols=glyphs.filter(g=>g?.unicode==="\0");
        for (const item of items) {
          if (!item.text.startsWith("\0")) continue;
          const tail=item.text.slice(1).trim().replace(/\s+/g," ");
          if (segments.some((part,i)=>symbols[i]?.width===778 && (tail ?
              part.trim().replace(/\s+/g," ").startsWith(tail) :
              Math.abs(item.rect[2]-item.rect[0]-0.778*item.scale)<0.2))) item.nullBox=true;
        }
      }
      if (text.includes("___") || /^\[\s+\]/.test(text)) runs.push({text,offsets});
    }
    let split=0, skipped=0;
    const result=items.flatMap(item=>{
      const {text,rect,h,scale}=item;
      const bracket=/^\[\s+\]/.exec(text);
      if (bracket || /sig\.\/ra|creatininemia|^Data __/i.test(text)) {
        const aligned=runs.filter(run=>(bracket ? run.text.trimEnd() : run.text)===text &&
          Math.abs(run.offsets[text.length]*scale/1000-(rect[2]-rect[0]))<0.5);
        const point=j=>rect[0]+aligned[0].offsets[j]*scale/1000;
        if (bracket) {
          const widths=new Set(aligned.map(run=>run.offsets[bracket[0].length]*scale/1000));
          if (widths.size===1) item.bracketWidth=[...widths][0];
          return [item];
        }
        if (aligned.length===1 && aligned[0].offsets.every((x,j,a)=>!j || x>a[j-1])) {
          const box=(i,j)=>[point(i),rect[1],point(j),rect[3]];
          if (/^(?:la )?valutazione clinico-anamnestica per il\/la sig\.\/ra\s+_{6,}$/i.test(text)) {
            printed.push({item,key:"fullNameSurnameFirst",label:"Cognome e nome",rect:box(text.indexOf("_"),text.length)});
            return [item];
          }
          const cr=/^la creatininemia è di\s+(_{3,})\s+mg\/(ml|dl)\b/i.exec(text);
          if (cr) {
            const start=text.indexOf("_");
            printed.push({item,key:"creatinine",label:"Creatininemia",unit:cr[2].toLowerCase()==="ml" ? "mg/mL" : "mg/dL",
              rect:box(start,start+cr[1].length)});
            return [item];
          }
          if (/^Data __\/__\/____$/i.test(text) && items.some(t=>/^timbro e firma del medico richiedente/i.test(t.text) &&
              Math.abs(t.rect[0]-rect[0])<3 && rect[1]>t.rect[1] && rect[1]-t.rect[1]<16)) {
            printed.push({item,key:"doctorDate",rect:box(5,15),parts:[box(5,7),box(8,10),box(11,15)]});
            return [item];
          }
        }
      }
      if (!/[a-z].*_{4}/i.test(text)) return [item];
      // A shared date links these two blanks. Never infer a value from a
      // threshold, a prefilled line or a different unit.
      const pair=/^[\0□☐]?\s*creatinin(?:a|emia)\s*:?\s*(_{3,})\s*\(?mg\/dl\)?\s+e\s+(?:e?gfr|vfg)\s*:?\s*(_{3,})\s*(?:eseguit[oa] il\s*[./…_ ]+)?$/i.exec(text);
      if (pair) {
        const aligned=runs.filter(run=>run.text.replace(/\s+/g," ").trim()===text.replace(/\s+/g," ").trim() &&
          Math.abs(run.offsets.at(-1)*scale/1000-(rect[2]-rect[0]))<0.5);
        if (aligned.length===1 && aligned[0].offsets.every((x,j,a)=>!j || x>a[j-1])) {
          const run=aligned[0];
          const blanks=[...run.text.matchAll(/_{3,}/g)];
          const x=j=>rect[0]+run.offsets[j]*scale/1000;
          const fields=["creatinine","vfg"].map((key,i)=>{
            const m=blanks[i];
            return {key, label:i ? "VFG" : "Creatininemia", unit:i ? "" : "mg/dL", inline:true, paired:true,
              rect:[x(m.index),rect[1],x(m.index+m[0].length),rect[3]]};
          });
          if (fields.every(f=>f.rect[2]>f.rect[0]) && fields[0].rect[2]<fields[1].rect[0]) renal.push({item,fields});
        }
        return [item];
      }
      const parts=[...text.matchAll(/_{4,}|[^_]+/g)];
      if (parts.map(m=>m[0]).join("")!==text || !parts.every((m,i)=>
          i%2 ? m[0].startsWith("_") : classifyLabel(m[0]) ||
          (i===parts.length-1 && /^sesso$/i.test(m[0].trim())))) return [item];
      const matches=[];
      for (const run of runs) {
        const start=run.text.indexOf(text);
        if (start<0 || start!==run.text.lastIndexOf(text)) continue;
        const offsets=run.offsets.slice(start,start+text.length+1).map(x=>(x-run.offsets[start])*scale/1000);
        if (Math.abs(offsets.at(-1)-(rect[2]-rect[0]))<0.5 &&
            offsets.every((x,j)=>!j || x>offsets[j-1])) matches.push(offsets);
      }
      if (matches.length!==1) { skipped++; return [item]; }
      split++;
      const x=j=>rect[0]+matches[0][j];
      return parts.map(m=>({text:m[0].trim(), h, inline:true,
        rect:[x(m.index),rect[1],x(m.index+m[0].length),rect[3]]}));
    });
    diagnostics.push("Righe con campi uniti separate=" + split + ", geometria incerta=" + skipped);
    return result;
  }

  async function readPage(page, OPS) {
    const diagnostics=[];
    const result={flat:[], boxes:[], native:new Map(), warnings:[], diagnostics};
    if ((page.rotate || 0) % 360 !== 0) {
      diagnostics.push("Pagina ruotata, analisi geometrica esclusa");
      result.warnings.push("Pagina ruotata: verificare i campi a mano.");
      return result;
    }
    const [tc, annotations]=await Promise.all([page.getTextContent(),page.getAnnotations()]);
    let text=tc.items.filter(item => typeof item.str==="string" && item.str.trim()).map(textBox);
    diagnostics.push("Frammenti digitali=" + text.length + ", annotazioni=" + annotations.length);
    if (text.some(item => !item)) {
      diagnostics.push("Pagina esclusa, coordinate non valide=" + text.filter(item=>!item).length);
      result.warnings.push("Testo con coordinate non riconosciute: verificare i campi a mano.");
      return result;
    }
    if (!text.length) {
      diagnostics.push("Nessun testo digitale, possibile scansione");
      result.warnings.push("Nessuna etichetta digitale: usare l’editor manuale.");
      return result;
    }
    if (text.length>1000) {
      diagnostics.push("Superato il limite di 1000 frammenti");
      result.warnings.push("Pagina troppo complessa per riconoscere campi con certezza.");
      return result;
    }
    const renal=[], printed=[];
    let paths=[], overlays=[];
    try {
      if (typeof page.getOperatorList==="function") {
        const list=await page.getOperatorList();
        paths=graphics(list,OPS);
        overlays=overlayRects(list,OPS);
        text=inlineFields(text,list,OPS,diagnostics,renal,printed);
      }
    } catch { diagnostics.push("Errore lettura grafica"); result.warnings.push("Linee e caselle grafiche non leggibili."); }
    const markers=text.filter(item => /^[_•.…\u00b7 ]{4,}$/.test(item.text));
    const printable=text.filter(item => !markers.includes(item));
    const ct=text.some(t=>t.text==="MOD.RAD.40.26.00");
    // Never let generic labels assign a patient's birth date to a proxy row.
    const rolePage=text.some(t=>/in qualità di esercente .*tutore/i.test(t.text)) || (ct && text.some(t=>/sottoscritto\/a/i.test(t.text)));
    const labels=rolePage ? [] : printable.map(item => ({...item,...classifyLabel(item.text), source:item})).filter(item => item.key);
    const markings=annotations.filter(a => a.rect?.length===4 &&
      a.rect.every(Number.isFinite) && a.rect[2]>a.rect[0] && a.rect[3]>a.rect[1]);
    const occupied=[...overlays,...markings.map(m=>m.rect)];
    const contrast=contrastQuestionnaire(text,printed,occupied,result.warnings);
    result.boxes=printedBoxes(text,occupied,contrast);
    if (ct) ctForm(text,occupied,result,printed);
    // CI-DXI: the modality boxes are vector squares, not text glyphs.
    // Require both printed anchors and the measured spacing of this edition.
    if (contrast) {
      const tc=text.filter(t=>/^TC con MDC organo-iodato$/i.test(t.text));
      const rm=text.filter(t=>/^RM con MDC paramagnetico$/i.test(t.text));
      if (tc.length===1 && rm.length===1 && Math.abs(tc[0].rect[1]-rm[0].rect[1])<1 &&
          Math.abs(rm[0].rect[0]-tc[0].rect[0]-142.5)<2 &&
          text.some(t=>/^TIPO DI ESAME RICHIESTO:/i.test(t.text) && Math.abs(t.rect[1]-tc[0].rect[1])<1)) {
        const pair=[tc[0],rm[0]].map(t=>{
          const [x,y]=t.rect;
          return {rect:[x-13.4,y,x-3.5,y+10], answer:t.text.slice(0,2),group:result.boxes.length};
        });
        const locked=pair.some(b=>occupied.some(r=>overlap(b.rect,r)) || text.some(t=>overlap(b.rect,t.rect)));
        for (const b of pair) result.boxes.push({...b,locked});
      }
    }
    if (contrast && result.boxes.length && result.boxes.filter(b=>!b.answer).length===2) {
      const pair=result.boxes.filter(b=>!b.answer);
      if (Math.abs(pair[0].rect[1]-pair[1].rect[1])<1) {
        for (const b of pair) { b.group=result.boxes.indexOf(pair[0]); b.locked=pair.some(t=>t.locked); }
      }
    }
    const dateLabels=text.filter(t=>/^Data$/i.test(t.text) && text.some(other=>
      /^medico curante \(timbro e firma\)$/i.test(other.text) && other.rect[0]>t.rect[2] &&
      Math.abs(other.rect[1]-t.rect[1])<2));
    for (const date of dateLabels) {
      const lines=markers.filter(t=>Math.abs(t.rect[0]-date.rect[0])<2 &&
        date.rect[1]-t.rect[1]>12 && date.rect[1]-t.rect[1]<26 && t.rect[2]-t.rect[0]>=70);
      if (lines.length===1) printed.push({item:lines[0],key:"doctorDate",rect:lines[0].rect});
    }
    for (const {item,skip,...field} of printed) {
      const busy=printed.filter(f=>f.key===field.key).length!==1 ||
        occupied.some(r=>overlap(field.rect,r)) || text.some(t=>t!==item && !skip?.includes(t) && overlap(field.rect,t.rect));
      diagnostics.push("Campo stampato " + field.key + (busy ? " occupato o ambiguo" : " riconosciuto"));
      if (busy) { result.warnings.push("Spazio già occupato o ambiguo, verifica il modulo originale."); continue; }
      if (field.key==="doctorDate") result.doctorDate=field;
      else if (field.unit==="mg/mL") {
        result.warnings.push("Creatininemia: il modulo indica mg/mL. Verifica l’unità con la struttura. Nessuna conversione o compilazione automatica.");
        diagnostics.push("Creatininemia non proposta: unità stampata mg/mL");
      } else result.flat.push({...field,inline:true,printed:true});
    }
    diagnostics.push("Caselle stampate=" + result.boxes.length + ", bloccate o in coppia già segnata=" +
      result.boxes.filter(b=>b.locked).length);
    for (const {item,fields} of renal) {
      const row=[fields[0].rect[0]-2,item.rect[1],item.rect[2],item.rect[3]+4];
      const busy=renal.length!==1 || occupied.some(r=>overlap(row,r)) ||
        text.some(t=>t!==item && overlap(row,t.rect));
      diagnostics.push("Riga creatininemia e VFG riconosciuta, occupata o ambigua=" + busy);
      if (busy) result.warnings.push("Creatininemia e VFG riconosciuti. Riga già compilata o ambigua, nessuna sovrascrittura.");
      else result.flat.push(...fields);
    }
    const native=markings.filter(a=>a.subtype==="Widget");
    const regions=markers.map(item=>item.rect).concat(paths)
      .filter(rect=>!occupied.some(r=>overlap(r,rect)) && !printable.some(item=>overlap(item.rect,rect)));
    const candidates=[...native.filter(a=>a.fieldType==="Tx" && a.id).map(a=>({id:a.id, rect:a.rect})),
      ...regions.map(rect=>({rect}))];
    const assignments=candidates.map(field=>({field,
      labels:labels.filter(label=>precedes(label,field.rect,printable))}));
    diagnostics.push("Etichette riconosciute=" + labels.length + ", segnaposto=" + markers.length +
      ", linee o riquadri=" + paths.length + ", spazi liberi=" + regions.length +
      ", campi testo PDF=" + candidates.filter(c=>c.id).length);
    // Only dictionary keys and counts are allowed here, never PDF text or widget IDs.
    for (const key of new Set(labels.map(label=>label.key))) {
      const group=labels.filter(label=>label.key===key);
      const counts=group.map(label=>assignments.filter(a=>a.labels.includes(label)).length);
      diagnostics.push(key + " etichette=" + group.length + ", senza posizione=" + counts.filter(n=>!n).length +
        ", più posizioni=" + counts.filter(n=>n>1).length);
    }
    diagnostics.push("Spazi con più etichette=" + assignments.filter(a=>a.labels.length>1).length);
    for (const {field,labels:matches} of assignments) {
      if (matches.length!==1) continue;
      const label=matches[0];
      if (assignments.filter(a=>a.labels.includes(label)).length!==1) continue;
      const match={key:label.key,unit:label.unit,label:label.text,rect:field.rect};
      if (label.inline) match.inline=true;
      if (field.id) result.native.set(field.id,match);
      else if (!page.view || (field.rect[0]>=page.view[0] && field.rect[1]>=page.view[1] &&
        field.rect[2]<=page.view[2] && field.rect[3]<=page.view[3])) result.flat.push(match);
    }
    diagnostics.push("Abbinamenti grafici=" + result.flat.length + ", abbinamenti AcroForm=" + result.native.size);
    if (labels.some(label=>!result.flat.some(f=>f.label===label.text) &&
        ![...result.native.values()].some(f=>f.label===label.text))) {
      result.warnings.push("Uno o più campi riconosciuti non hanno una posizione univoca: verificarli a mano.");
    }
    return result;
  }

  const api=Object.freeze({classifyLabel,readPage});
  if (typeof module!=="undefined" && module.exports) module.exports=api;
  else root.SegretarioConsentLayout=api;
})(globalThis);
