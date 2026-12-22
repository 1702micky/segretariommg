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
  const api = Object.freeze({ maxDays, parseDay, daysLimit, readNumber, observation, confirmedMarks });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SegretarioConsentData = api;
})(globalThis);
