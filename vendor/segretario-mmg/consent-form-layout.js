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

  // PDF.js can return several labels and blanks as one text item. Only split
  // when a unique glyph run reproduces its measured width, including kerning.
  function inlineFields(items, list, OPS, diagnostics) {
    if (!items.some(item=>/[a-z].*_{4}/i.test(item.text))) return items;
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
      if (text.includes("____")) runs.push({text,offsets});
    }
    let split=0, skipped=0;
    const result=items.flatMap(item=>{
      const {text,rect,h,scale}=item;
      if (!/[a-z].*_{4}/i.test(text)) return [item];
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
    const result={flat:[], native:new Map(), warnings:[], diagnostics};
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
    let paths=[];
    try {
      if (typeof page.getOperatorList==="function") {
        const list=await page.getOperatorList();
        paths=graphics(list,OPS);
        text=inlineFields(text,list,OPS,diagnostics);
      }
    } catch { diagnostics.push("Errore lettura grafica"); result.warnings.push("Linee e caselle grafiche non leggibili."); }
    const markers=text.filter(item => /^[_•.…\u00b7 ]{4,}$/.test(item.text));
    const printable=text.filter(item => !markers.includes(item));
    const labels=printable.map(item => ({...item,...classifyLabel(item.text), source:item})).filter(item => item.key);
    const markings=annotations.filter(a => a.rect?.length===4 &&
      a.rect.every(Number.isFinite) && a.rect[2]>a.rect[0] && a.rect[3]>a.rect[1]);
    const native=markings.filter(a=>a.subtype==="Widget");
    const regions=markers.map(item=>item.rect).concat(paths)
      .filter(rect=>!markings.some(a=>overlap(a.rect,rect)) && !printable.some(item=>overlap(item.rect,rect)));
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
