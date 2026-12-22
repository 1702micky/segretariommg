"use strict";

((root) => {
  const maxDays = 120;
  const dayMs = 86400000;
  function localDay(now = new Date()) {
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }
  function parseDay(raw) {
    const s = String(raw ?? "").trim();
    const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s);
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (!dmy && !ymd) return null;
    const [y, m, d] = dmy ? [dmy[3], dmy[2], dmy[1]] : ymd.slice(1);
    const iso = y + "-" + m + "-" + d;
    const date = new Date(iso + "T00:00:00Z");
    return Number.isFinite(+date) && date.toISOString().slice(0, 10) === iso ?
      { day:+date, label:d + "/" + m + "/" + y } : null;
  }
  // Compare only the name components. This does not validate or generate a fiscal code.
  function namePart(text, given) {
    const letters = text.toUpperCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/['’ -]/g,"");
    if (!/^[A-Z]+$/.test(letters)) return "";
    const consonants = letters.replace(/[AEIOU]/g,"");
    if (given && consonants.length >= 4) return consonants[0] + consonants.slice(2,4);
    return (consonants + letters.replace(/[^AEIOU]/g,"") + "XX").slice(0,3);
  }

  function patientHeading(raw, now = new Date()) {
    const title = String(raw ?? "").replace(/\s+/g," ").trim();
    // Read only the patient segment. Do not tokenize the doctor's name.
    const match = /(?:^| [-–—] )([\p{L}][\p{L}’' -]{1,149})\s*\(([MF])\)\s*[-–—]\s*et[aà]\s*:?\s*(\d{1,3})\s*\((\d{2})\/(\d{2})\/(\d{2}|\d{4})\)\s*[-–—]\s*([A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z])$/iu.exec(title);
    if (!match) return {state:"unrecognized"};
    const [,segment,sex,age,day,month,year,code] = match;
    const taxId = code.toUpperCase();
    const parts = segment.trim().split(/ [-–—] /).at(-1).split(" ");
    const splits = [];
    for (let i=1;i<parts.length;i++) {
      const surname=parts.slice(0,i).join(" "), name=parts.slice(i).join(" ");
      if (namePart(surname,false)===taxId.slice(0,3) && namePart(name,true)===taxId.slice(3,6)) {
        splits.push({surname,name});
      }
    }
    const digits = s=>s.replace(/[LMNPQRSTUV]/g,c=>String("LMNPQRSTUV".indexOf(c)));
    if (digits(taxId.slice(6,8))!==year.slice(-2) || "ABCDEHLMPRST".indexOf(taxId[8])+1!==Number(month) ||
        Number(digits(taxId.slice(9,11)))!==Number(day)+(sex.toUpperCase()==="F" ? 40 : 0)) {
      return {state:"inconsistent"};
    }
    if (splits.length!==1) return {state:splits.length ? "ambiguous" : "inconsistent"};
    const years = [now.getFullYear()-Number(age), now.getFullYear()-Number(age)-1];
    const fullYear = years.find(y=>String(y).endsWith(year));
    const birth = Number(age)<=125 && fullYear && parseDay(day+"/"+month+"/"+fullYear);
    const values = {...splits[0],taxId};
    if (birth && birth.day<=localDay(now)) values.birth=birth.label;
    return {state:"matched",values};
  }

  function daysLimit(n) {
    return Number.isInteger(n) && n >= 0 ? Math.min(n, maxDays) : maxDays;
  }
  function readNumber(raw, separateUnit, kind) {
    const m = /^(\d+(?:[,.]\d+)?)\s*(.*?)$/.exec(String(raw ?? "").trim());
    if (!m || !(Number(m[1].replace(",", ".")) > 0) || !Number.isFinite(Number(m[1].replace(",", ".")))) return null;
    const unit = text => {
      const normalized = String(text ?? "").trim().replace(/\s/g, "").toLowerCase();
      if (kind === "weight") return normalized === "kg" ? "kg" : "";
      if (kind === "vfg") {
        if (normalized==="ml/min") return "mL/min";
        return /^ml\/min\/1[.,]73m(?:2|²|\^2)$/.test(normalized) ? "mL/min/1,73m²" : "";
      }
      if (normalized === "mg/dl") return "mg/dL";
      return /^(?:[µμu]mol\/l)$/.test(normalized) ? "µmol/L" : "";
    };
    const inline = unit(m[2]), separate = unit(separateUnit);
    if ((m[2] && !inline) || (separateUnit && !separate) || (!inline && !separate) ||
        (inline && separate && inline !== separate)) return null;
    return { value:m[1], unit:inline || separate };
  }
  function observation(candidates, kind, requestedDays, now = new Date()) {
    const limit = daysLimit(requestedDays);
    const today = localDay(now);
    if (!candidates?.length) return { reason:"Nessun dato con fonte strutturata" };
    const parsed = candidates.map(row => ({...row, date:parseDay(row.measuredOn)}));
    if (parsed.some(row => !row.date || row.date.day > today)) return { reason:"Data mancante, non valida o futura" };
    const newest = Math.max(...parsed.map(row=>row.date.day));
    if ((today - newest) / dayMs > limit) return { reason:"Il dato supera il limite di " + limit + " giorni" };
    const recent = parsed.filter(row=>row.date.day === newest).map(row => ({
      ...row, result: readNumber(row.raw, row.unit, kind)
    }));
    if (recent.some(row=>!row.result || row.estimated || !row.source)) return { reason:"Dato recente stimato, senza fonte o senza unità certa" };
    const first = recent[0];
    if (recent.some(row=>row.result.unit!==first.result.unit ||
        Number(row.result.value.replace(",","."))!==Number(first.result.value.replace(",",".")))) return { reason:"Misure discordanti nella stessa data" };
    return {...first.result, date:first.date.label, source:first.source};
  }
  function confirmedMarks(answers) {
    return answers.filter(({tentative, confirmed}) => (confirmed === "yes" || confirmed === "no") && tentative.value === confirmed)
      .map(({question, confirmed}) => question[confirmed]).filter(Boolean);
  }
  const api = Object.freeze({ maxDays, parseDay, patientHeading, daysLimit, readNumber, observation, confirmedMarks });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SegretarioConsentData = api;
})(globalThis);
