"use strict";

  function detectKnownLabLayout(reportText) {
    const n = normalizeExamName(reportText);
    const datedLines = String(reportText || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
    if (datedLines.length >= 3 && datedLines.filter(line => /^\d{1,2}\/\d{1,2}\/\d{4}\s+/.test(line)).length >= datedLines.length * 0.7) return "DATED_RESULT_LIST";
    if (n.includes("CERBA HEALTHCARE") && n.includes("CHIMICA CLINICA") &&
        n.includes("VALORI DI RIFERIMENTO")) return "CERBA_HEALTHCARE";
    if (n.includes("SYNLAB DATA MEDICA") || (n.includes("WWW SYNLAB IT") && n.includes("DATA REFERTO"))) return "SYNLAB_DATA_MEDICA";
    if (n.includes("AREA SERVIZI") && n.includes("ESAME RISULTATO UNITA DI MISURA INTERVALLI DI RIFERIMENTO") &&
        n.includes("SG ESAME EMOCROMOCITOMETRICO") && n.includes("LEGENDA S SIERO U URINE")) return "EEC_LAB";
    if (n.includes("BUTTERFLY LAB") && n.includes("VALORI DI RIFERIMENTO") && n.includes("RISULTATI")) return "BUTTERFLY_LAB";
    if (n.includes("MEDICINA DI LABORATORIO") && n.includes("PADOVA") &&
        n.includes("COSTITUENTE") && n.includes("PROFILO EMATOLOGICO") &&
        datedLines.some(line=>/^P-(AST|ALT|FT4|TSH)\b/i.test(line))) return "AOU_PADOVA";
    if ((n.includes("AZIENDA OSPEDALE UNIVERSITA DI PADOVA") || n.includes("U O C MEDICINA DI LABORATORIO")) && n.includes("COSTITUENTE") && n.includes("INT DI RIFERIMENTO")) return "AOU_PADOVA";
    if (/AZIENDA OSPEDALE UNIVERSITA (?:DI )?PADOVA/.test(n) &&
        n.includes("MICROBIOLOGIA E VIROLOGIA") &&
        n.includes("INDAGINE SIEROIMMUNOLOGICA") &&
        n.includes("ESAME RISULTATO")) return "AOU_PADOVA_SEROLOGY";
    // Schiavonia può comparire come Azienda ULSS 6 Euganea oppure con il nome
    // esplicito del presidio. Manteniamo un unico parser/layout per entrambi.
    if (
      (n.includes("AZIENDA ULSS N 6 EUGANEA") ||
       n.includes("OSPEDALE DI SCHIAVONIA") ||
       n.includes("PRESIDIO OSPEDALIERO DI SCHIAVONIA")) &&
      n.includes("MEDICINA DI LABORATORIO")
    ) return "ULSS6_SCHIAVONIA";
    if (n.includes("EMOCROMOCITOMETRICO") && n.includes("CHIMICA CLINICA") &&
        reportContainsLongReportCluster(reportText, "EMOCROMO") && /(?:^|\n)\s*[PS]\s*-\s*\S+/i.test(reportText)) return "INLINE_CBC_CHEMISTRY";
    return "";
  }

  function extractExplicitCbcSection(reportText) {
    const lines = String(reportText ?? "").split(/\r?\n/).map(line => line.trim());
    const start = lines.findIndex(line =>
      /^(?:ES\.?\s*|ESAME\s+)?EMOCROMOCITOMETRICO\s*$/i.test(line) ||
      (/^EMOCROMO(?: COMPLETO(?: CON FORMULA)?)?\s*:?$/i.test(line) &&
       lines.some(row => /^(?:LEUCOCITI|WBC)\t/i.test(row))));
    if (start < 0 || !reportContainsLongReportCluster(reportText, "EMOCROMO")) return "";
    let end = start + 1;
    while (end < lines.length && !/^(?:CHIMICA CLINICA|BIOCHIMICA|IMMUNOLOGIA|ENDOCRINOLOGIA|(?:SI|P|S|U|B)\s*-|FIRMATO|IL RESPONSABILE|VALIDAZIONE)/i.test(lines[end])) end++;
    return lines.slice(start, end).filter(Boolean).join("\n");
  }

  function cleanReportLines(reportText) {
    return String(reportText ?? "").replace(/\r/g, "").replace(/\u00a0/g, " ").split("\n").map(line => line.replace(/[ \t]+/g, " ").trim());
  }

  function normalizeAouNumericToken(value) {
    const s = String(value ?? "").trim().replace(/^\*+\s*/, "").replace(/\s+/g, "");
    if (!s) return "";
    // Non inferire mai una virgola da un intero a quattro cifre: valori reali
    // come B12 1134, ferritina 1200 o NT-proBNP 1500 verrebbero corrotti.
    return s;
  }

  function isNumericOrComparatorToken(value) {
    return /^[<>≤≥]?[+-]?\d+(?:[.,]\d+)?$/.test(normalizeAouNumericToken(value));
  }

  function isAouUnitToken(value) {
    const s = normalizeUnit(value);
    if (!s) return false;
    return s === "%" || /^(?:m?g|u?g|ng|pg|mmol|umol|nmol|pmol|iu|ui|miu|mui|u)\/(?:dl|ml|l|g|mol)$/.test(s) || /^(?:10\^\d+\/l|x10e\d+\/l|fl|pg|g\/l|l\/l|mm\/h|ml\/m['’]?\/1\.73mq|mg\/g)$/.test(s);
  }

  function isAouMajorLabel(line) {
    const s = String(line ?? "").trim();
    return /^[BPSU]-\S+/i.test(s) || /^CALPROTECTINA\s+FECALE\b/i.test(s) || /^PROFILO\s+/i.test(s) || /^Rapp\.\s*ALBUMINA-CREATININA/i.test(s) || /^eGFR\b/i.test(s);
  }

  function parseAouBilateralRange(lines, start, end) {
    for (let i=start; i<Math.min(end,start+8); i++) {
      const s=String(lines[i]||"").trim();
      let m=s.match(/^([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*([+-]?\d+(?:[.,]\d+)?)$/);
      if (m) return {min:m[1],max:m[2]};
      if (/^[+-]?\d+(?:[.,]\d+)?$/.test(s) && String(lines[i+1]||"").trim()==="-" && /^[+-]?\d+(?:[.,]\d+)?$/.test(String(lines[i+2]||"").trim())) return {min:s,max:String(lines[i+2]).trim()};
      m=s.match(/^([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*$/);
      if (m && /^[+-]?\d+(?:[.,]\d+)?$/.test(String(lines[i+1]||"").trim())) return {min:m[1],max:String(lines[i+1]).trim()};
      if (/^(?:desiderabile|borderline|elevato|alterata|gravidanza|soglia|tossicita|uomini|donne)/i.test(s)) break;
    }
    return {min:"",max:""};
  }

  function parseInlineKnownMeasurement(line) {
    const s=String(line||"").replace(/\s+/g," ").trim();
    const m=s.match(/^(.+?)\s+(?:\*\s*)?([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*(?:\*\s*)?([A-Za-zµμ%][A-Za-z0-9µμ%/^.'_-]*)(?:\s+(.*))?$/);
    if(!m) return null;
    return {label:m[1].trim(),value:m[2].replace(/\s+/g,""),unit:m[3].trim(),tail:String(m[4]||"").trim()};
  }

  function parseAouContinuationMeasurement(line) {
    const s = String(line || "")
      .replace(/\s+/g, " ")
      .trim();

    const m = s.match(
      /^([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*(?:\*\s*)?([A-Za-zµμ%][A-Za-z0-9µμ%/^.'_-]*)(?:\s+(.*))?$/
    );

    if (!m) return null;

    return {
      value: m[1].replace(/\s+/g, ""),
      unit: m[2].trim(),
      tail: String(m[3] || "").trim()
    };
  }

  function extractAouPadovaResults(reportText) {
    const lines = cleanReportLines(reportText);
    const out = [];
    const hasProteinProfile =
      normalizeExamName(reportText).includes("PROFILO PROTEICO");

    for (let i = 0; i < lines.length; i++) {
      const inline = lines[i].match(/^([BPSU])-(.+)$/i);
      const fecal = /^CALPROTECTINA\s+FECALE\s+/i.test(lines[i]);
      if (!inline && !fecal) continue;

      const specimen = inline ? inline[1].toUpperCase() : "";
      let label = inline ? inline[2].trim() : lines[i];

      // I componenti U-* appartengono al referto lungo urine.
      // L'ACR viene estratto separatamente da extractAcrResult().
      if (specimen === "U") continue;

      // Emocromo B-* viene gestito come referto lungo.
      if (specimen === "B" && !/^VES\b/i.test(label) && !/EMOGLOBINA GLICATA|HBA1C/i.test(label)) {
        continue;
      }

      const inlineMeasurement =
        parseInlineKnownMeasurement(label);
      if (fecal && !inlineMeasurement) continue;

      const measurements = [];

      if (inlineMeasurement) {
        label = inlineMeasurement.label;
        if (/^TSH$/i.test(label) && inlineMeasurement.unit==="mlU/L") inlineMeasurement.unit="mIU/L";
        // Il valore precedente e la sua data non sono limiti di riferimento.
        inlineMeasurement.tail=inlineMeasurement.tail.replace(/(?:^|\s)[<>]?\d+(?:[.,]\d+)?\s+\d{2}\/\d{2}\/\d{2}(?:\d{2})?$/, "").trim();

        const sameRange =
          parseBilateralRangeFromTail(inlineMeasurement.tail);

        measurements.push({
          value: inlineMeasurement.value,
          unit: inlineMeasurement.unit,
          ref_min: sameRange?.min || "",
          ref_max: sameRange?.max || "",
          tail: inlineMeasurement.tail
        });
      }

      if (
        hasProteinProfile &&
        normalizeExamName(label).includes("PROTEINE TOTALI")
      ) {
        continue;
      }

      let end = fecal ? i + 1 : Math.min(lines.length, i + 26);

      for (let j = i + 1; j < end; j++) {
        if (isAouMajorLabel(lines[j])) {
          end = j;
          break;
        }
      }

      // Rappresentazioni secondarie: es. 79 mg/dL dopo 4,4 mmol/L.
      for (let j = i + 1; j < end; j++) {
        const continuation =
          parseAouContinuationMeasurement(lines[j]);

        if (continuation && isAouUnitToken(continuation.unit)) {
          const range =
            parseBilateralRangeFromTail(continuation.tail) ||
            parseAouBilateralRange(lines, j + 1, end);

          measurements.push({
            value: continuation.value,
            unit: continuation.unit,
            ref_min: range?.min || "",
            ref_max: range?.max || "",
            tail: continuation.tail
          });

          continue;
        }

        // Mantiene compatibilità con PDF.js che separa valore e unità.
        if (j < end - 1) {
          const value = normalizeAouNumericToken(lines[j]);
          const unit = String(lines[j + 1] || "").trim();

          if (
            isNumericOrComparatorToken(value) &&
            isAouUnitToken(unit)
          ) {
            const previous =
              normalizeExamName(lines[j - 1] || "");

            if (
              previous.includes("SOGLIA TERAPEUTICA") ||
              previous.includes("TOSSICITA") ||
              previous.includes("VALORE OTTIMALE") ||
              previous.includes("RIFERIMENTO TERAPEUTICO")
            ) {
              continue;
            }

            const range =
              parseAouBilateralRange(lines, j + 2, end);

            measurements.push({
              value,
              unit,
              ref_min: range.min,
              ref_max: range.max,
              tail: ""
            });
          }
        }
      }

      // Deduplica rappresentazioni identiche estratte due volte.
      const seen = new Set();

      for (const x of measurements) {
        const key =
          `${normalizeValueString(x.value)}|${normalizeUnit(x.unit)}`;

        if (seen.has(key)) continue;
        seen.add(key);

        out.push({
          exam: label,
          value: x.value,
          unit: x.unit,
          ref_min: x.ref_min,
          ref_max: x.ref_max,
          ref_unit:
            x.ref_min && x.ref_max ? x.unit : "",
          reference_text:
            x.ref_min && x.ref_max
              ? `${x.ref_min} - ${x.ref_max}`
              : x.tail || "",
          raw_label: specimen ? `${specimen}-${label}` : label,
          evidence: `${label} ${x.value} ${x.unit}`,
          _deterministic: true,
          _layout: "AOU_PADOVA"
        });
      }
    }

    return out;
  }

  function extractAcrResult(reportText, layout) {
    const lines=cleanReportLines(reportText);
    for(let i=0;i<lines.length;i++){
      if(!/(Rapp(?:orto)?\.?\s+(?:U[- ]?)?ALBUMINA\s*[-/]\s*(?:U[- ]?)?CREATININA|Rapporto\s+Alb\/Cre|Rapporto\s+Albumina.Cre|\bRAC\b|\bACR\b)/i.test(lines[i])) continue;
      const joined=[lines[i],lines[i+1]||"",lines[i+2]||""].join(" ").replace(/\s+/g," ");
      let m=joined.match(/([<≤>]?[ ]*\d+(?:[.,]\d+)?)\s*(mg\s*\/\s*g(?:\s*Creat\.)?)/i);
      if(!m) continue;
      return {exam:"RAPPORTO ALBUMINA-CREATININA (ACR) URINE",value:m[1].replace(/\s+/g,""),unit:"mg/g",ref_min:"",ref_max:"",ref_unit:"",reference_text:"",raw_label:lines[i],evidence:joined,_deterministic:true,_layout:layout};
    }
    return null;
  }

  function extractUlss6DirectResults(reportText) {
    const lines=cleanReportLines(reportText), out=[];
    const patterns=[
      /^(VES)\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*(?:\*\s*)?(mm\/h)(?:\s+(.*))?$/i,
      /^(NT[- ]?proBNP)\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*(?:\*\s*)?(ng\/L)(?:\s+(.*))?$/i,
      /^(P-?PROTEINA C REATTIVA(?: ultra-sensibile)?)\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*(?:\*\s*)?(mg\/L|mg\/dL)(?:\s+(.*))?$/i,
      /^(CALPROTECTINA FECALE)\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*(ug\/g)(?:\s+feci)?(?:\s+(.*))?$/i
    ];
    for(const line of lines){
      for(const re of patterns){const m=line.match(re);if(!m)continue;const range=parseBilateralRangeFromTail(m[4]||"");out.push({exam:m[1],value:m[2].replace(/\s+/g,""),unit:m[3],ref_min:range?.min||"",ref_max:range?.max||"",ref_unit:range?m[3]:"",reference_text:m[4]||"",raw_label:m[1],evidence:line,_deterministic:true,_layout:"ULSS6_SCHIAVONIA"});break;}
    }
    return out;
  }

  function extractUlss6SplitColumnResults(reportText) {
    const lines = cleanReportLines(reportText);
    const out = [];
    const analyte = /^\.?\s*([SP])\s*-\s*(GLUCOSIO|UREA|ACIDO URICO|CA\s*19\s*[-.]\s*9|CA\s*125)\b(.*)$/i;
    const unit = '(mmol\\s*\\/\\s*l|mg\\s*\\/\\s*d?l|kU\\s*\\/\\s*l|umol\\s*\\/\\s*l|µmol\\s*\\/\\s*l)';
    const number = '([<>≤≥]?\\s*[+-]?\\d+(?:[.,]\\d+)?)';
    const valueUnit = new RegExp(`^${number}\\s*\\*?\\s*${unit}(?:\\s+(.*))?$`, 'i');
    const unitFirst = new RegExp(`^[.*\\s]*${unit}(?:\\s+(.*))?$`, 'i');
    const valueOnly = new RegExp(`^${number}(?:\\s+(.*))?$`, 'i');

    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(analyte);
      if (!match) continue;
      const label = match[2].replace(/\s+/g, ' ').trim();
      const rawLabel = `${match[1].toUpperCase()}-${label}`;
      const concept = getExamConcept(rawLabel);
      if (!concept) continue;

      let end = Math.min(lines.length, i + 7);
      for (let j = i + 1; j < end; j++) {
        if (/^\.?\s*[SPUB]\s*-\s*\S|^=== PAGINA|^VALIDAZIONE\b/i.test(lines[j])) {
          end = j;
          break;
        }
      }

      const candidates = [{ text: String(match[3] || '').trim(), index: i }];
      for (let j = i + 1; j < end; j++) candidates.push({ text: lines[j], index: j });
      let selected = null;

      for (let j = 0; j < candidates.length; j++) {
        const row = candidates[j];
        const direct = row.text.match(valueUnit);
        if (direct && unitCompatibleWithConcept(concept, direct[2], rawLabel)) {
          selected = { value: direct[1], unit: direct[2], range: direct[3] || '', index: row.index };
          break;
        }

        const before = row.text.match(unitFirst);
        const next = candidates[j + 1]?.text.match(valueOnly);
        if (!before || !next || !unitCompatibleWithConcept(concept, before[1], rawLabel)) continue;
        const remainder = String(next[2] || '').replace(/[•·]/g, '-').trim();
        if (remainder && !parseBilateralRangeFromTail(remainder)) continue;
        selected = { value: next[1], unit: before[1], range: before[2] || remainder, index: candidates[j + 1].index };
        break;
      }

      if (!selected) continue;
      if (concept==="GLUCOSE" && /^\d+(?:[.,]\d+)?\s+mg\/dl\b/i.test(lines[selected.index+1] || "")) {
        const printed=printedLabMeasurement(rawLabel,lines[selected.index],lines[selected.index+1]);
        if (printed) selected={value:printed.value,unit:printed.unit,range:printed.tail,index:selected.index+1};
      }
      const range = parseBilateralRangeFromTail(String(selected.range).replace(/[•·]/g, '-'));
      out.push({
        exam: rawLabel,
        raw_label: rawLabel,
        value: selected.value.replace(/\s+/g, ''),
        unit: selected.unit.replace(/\s+/g, ''),
        ref_min: range?.min || '',
        ref_max: range?.max || '',
        ref_unit: range ? selected.unit.replace(/\s+/g, '') : '',
        evidence: lines.slice(i, selected.index + 1).join('\n'),
        _deterministic: true,
        _layout: 'ULSS6_SCHIAVONIA'
      });
    }
    return out;
  }

  function knownLongReportKinds(layout, reportText) {
    const n=normalizeExamName(reportText), kinds=[];
    if (layout === "INLINE_CBC_CHEMISTRY" && reportContainsLongReportCluster(reportText, "EMOCROMO")) kinds.push("EMOCROMO");
    if(layout==="SYNLAB_DATA_MEDICA"){
      if(n.includes("EMOCROMOCITOMETRICO")||n.includes("EMOCROMO")) kinds.push("EMOCROMO");
      if(n.includes("ESAME URINE COMPLETO")) kinds.push("URINE");
      if(n.includes("PROTIDOGRAMMA")||(n.includes("ELETTROFORESI")&&n.includes("PROTEIN"))) kinds.push("PROTIDOGRAMMA");
      if(reportReallyContainsLongReportKind(reportText,"IGE_SPECIFICHE")) kinds.push("IGE_SPECIFICHE");
    }
    if(layout==="AOU_PADOVA"){
      if(n.includes("PROFILO EMATOLOGICO")) kinds.push("EMOCROMO");
      if(n.includes("PROFILO PROTEICO")) kinds.push("PROTIDOGRAMMA");
      if(n.includes("PROFILO URINARIO")) kinds.push("URINE");
      if(n.includes("ANTICORPI ANTI ENA") || n.includes("CTD SCREENING")) kinds.push("ENA");
      if(n.includes("ANTICORPI ANTI NUCLEO") || n.includes("IFI SU CELL HEP2")) kinds.push("ANA");
    }
    if(layout==="ULSS6_SCHIAVONIA"){
      if (n.includes("CITOFLUORIMETRIA") && laboratoryPanelRows(reportText,"TIPIZZAZIONE_LINFOCITARIA").length)
        kinds.push("TIPIZZAZIONE_LINFOCITARIA");
      if(/\bEMOCROMO\b/.test(n)) kinds.push("EMOCROMO");
      if(n.includes("ELETTROFORESI PROTEICA")) kinds.push("PROTIDOGRAMMA");
      if(n.includes("ESAME CHIMICO FISICO URINE")||n.includes("ESAME CITOFLUORIMETRICO E MICROSCOPICO URINE")) kinds.push("URINE");
      if(reportReallyContainsLongReportKind(reportText,"IGE_SPECIFICHE")) kinds.push("IGE_SPECIFICHE");
    }

    if (reportReallyContainsLongReportKind(reportText, "TIPIZZAZIONE_MONOCLONALE")) {
      kinds.push("TIPIZZAZIONE_MONOCLONALE");
    }
    if (reportReallyContainsLongReportKind(reportText, "BENCE_JONES")) {
      kinds.push("BENCE_JONES");
    }
    if (reportReallyContainsLongReportKind(reportText, "PSA_REFLEX")) {
      kinds.push("PSA_REFLEX");
    }

    return [...new Set(kinds)];
  }

  function sliceKnownSection(lines,startTest,endTest){const start=lines.findIndex(startTest);if(start<0)return[];let end=lines.length;for(let i=start+1;i<lines.length;i++){if(endTest(lines[i],i)){end=i;break;}}return lines.slice(start,end);}
  function cleanupKnownLongReportLines(lines){const out=[];for(const raw of lines){const line=String(raw||"").trim();if(!line)continue;if(/^Pag(?:ina)?\.?\s*\d+/i.test(line)||/^Costituente$/i.test(line)||/^Risultato$/i.test(line)||/^Unita'?$/i.test(line)||/^Int\.\s*di Riferimento/i.test(line)||/^Ris\.\s*Prec/i.test(line)||/^Metodo\s*:/i.test(line))continue;if(/^(?:Provenienza|Codice Fiscale|Prelievo del|Ricevuto il|Data di Nascita|Riferimento|ASSIPCA|Referto del|Data Referto|Data Check-in|Prenotazione CUP)\b/i.test(line)||/^Richiesta\s*:/i.test(line))continue;out.push(line);}return out;}

  function buildAouCbcLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const section = sliceKnownSection(
      lines,
      line => /^PROFILO EMATOLOGICO$/i.test(line),
      line =>
        /^B-VES\b/i.test(line) ||
        /^[PSU]-/i.test(line)
    );

    // Al cambio di pagina riprendi solo da una voce ematologica riconoscibile.
    let header=false;
    const body=section.filter(line=>{
      if (/^(?:=== PAGINA|Pag(?:ina)?\.?\s*\d+)|Codice\s*Fiscale|ASSIPCA|[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/i.test(line)) {
        header=true;
        return false;
      }
      if (/^(?:[B8][- ]?(?:LEUCOCITI|ERITROCITI|EMOGLOBINA|EMATOCRITO|MCV|MCHC?|RDW|PIASTRINE|NEUTROFILI|LINFOCITI|MONOCITI|EOSINOFILI|BASOFILI)|Conteggio Differenziale)\b/i.test(line)) header=false;
      return !header && !/^Costituente\b/i.test(line);
    });
    return cleanupKnownLongReportLines(body)
      .join("\n")
      .trim();
  }

  function buildAouProteinLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const start =
      lines.findIndex(line => /^PROFILO PROTEICO$/i.test(line));

    if (start < 0) return "";

    const out = [];

    for (let i = start; i < lines.length; i++) {
      const line = lines[i];

      if (
        i > start &&
        /^P-/i.test(line)
      ) {
        break;
      }

      if (
        i > start &&
        /^S-/i.test(line) &&
        !/S-PROTEINE TOTALI/i.test(line)
      ) {
        break;
      }

      out.push(line);
    }

    return cleanupKnownLongReportLines(out)
      .filter(line => line !== '"')
      .join("\n")
      .trim();
  }

  function buildAouUrineLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const start =
      lines.findIndex(line => /^PROFILO URINARIO$/i.test(line));

    if (start < 0) return "";

    const out = [];
    let skipAcr = false;

    for (let i = start; i < lines.length; i++) {
      const line = lines[i];

      // Il primo esame ematico/sierico dopo il profilo urine chiude la sezione.
      if (
        i > start &&
        /^[BPS]-/i.test(line)
      ) {
        break;
      }

      if (/^Rapp\.\s*ALBUMINA-CREATININA/i.test(line)) {
        skipAcr = true;
        continue;
      }

      if (
        skipAcr &&
        /^Esame Citofluorimetrico/i.test(line)
      ) {
        skipAcr = false;
      }

      if (skipAcr) continue;
      out.push(line);
    }

    return cleanupKnownLongReportLines(out)
      .join("\n")
      .trim();
  }
  function buildUlss6SpecificIgeReport(reportText) {
    const lines = cleanReportLines(reportText);
    const start = lines.findIndex(line => /DIAG\.\s*ALLERGOLOGICA\s*\(\s*IgE\s+specifiche\s*\)/i.test(line));
    if (start < 0) return "";
    const rows = [], missing = [];
    const coded = /^([a-z]\d{1,3})\s+(.+)$/i;
    const measured = /^(.+?)\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s+(kUa\s*\/\s*L)\b/i;
    for (const line of lines.slice(start + 1)) {
      const m = line.match(coded);
      if (!m) continue;
      const result = m[2].match(measured);
      if (result) rows.push(`${m[1]} ${result[1].trim()}: ${result[2].replace(/\s+/g, "")} ${result[3].replace(/\s+/g, "")}`);
      else if (!/\b(?:Pagina|Referto|Data|Richiesta)\b/i.test(line)) missing.push(`${m[1]} ${m[2].trim()}: risultato non indicato nel testo`);
    }
    if (rows.length < 2) return "";
    if (missing.length) rows.push("Risultati non indicati nel testo estratto:", ...missing);
    return rows.join("\n");
  }

  function buildSynlabSpecificIgeReport(reportText) {
    const lines = String(reportText || "").replace(/\r/g, "").split("\n");
    const start = lines.findIndex(line => /DOSAGGIO\s+IgE\s+SPECIFICHE\s+ALLERGOLOGICHE/i.test(line));
    if (start < 0) return "";

    const rows = [];
    const missing = [];
    const heading = /^\s*s\s*-\s*([A-Z]\d+)\s*-\s*(.+?)\s*$/i;
    const concentration = /([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*kU\s*\/\s*L\b/i;
    const comparator = /[<>≤≥]\s*\d+(?:[.,]\d+)?/;
    for (let i = start + 1; i < lines.length; i++) {
      const match = lines[i].match(heading);
      if (!match) continue;
      const block = [];
      for (const line of lines.slice(i, i + 12)) {
        if (block.length && heading.test(line)) break;
        block.push(line);
      }
      const name = match[2].replace(/\s+/g, " ").trim();
      let value = name.match(concentration)?.[1]?.replace(/\s+/g, "") || "";
      const label = name.replace(concentration, "").replace(/\s+kU\s*\/\s*L\b/i, "")
        .replace(/\s+0\s*$/, "").trim();
      if (!value) {
        for (const line of block.slice(1)) {
          if (!/^\s*Concentrazione\b/i.test(line)) continue;
          value = line.match(concentration)?.[1]?.replace(/\s+/g, "") || "";
          if (value) break;
        }
      }
      if (!value) value = block.join("\n").match(comparator)?.[0]?.replace(/\s+/g, "") || "";
      if (value) rows.push(`${match[1].toUpperCase()} - ${label}: ${value} kU/L`);
      else missing.push(`${match[1].toUpperCase()} - ${label}: risultato non indicato nel testo`);
    }

    if (rows.length < 2) return "";
    if (missing.length) rows.push("Risultati non indicati nel testo estratto:", ...missing);
    return rows.join("\n");
  }

  function buildSynlabLongReport(reportText,kind){const lines=cleanReportLines(reportText);if(kind==="EMOCROMO"){const section=sliceKnownSection(lines,line=>/ESAME EMOCROMOCITOMETRICO|EMOCROMO COMPLETO/i.test(line),line=>/^(?:SI|P|S|U|B)\s*-\s*/i.test(line)&&!/EMOCROM/i.test(line));return cleanupKnownLongReportLines(section).join("\n").trim();}if(kind==="URINE"){
      const sections = SegretarioLab.urinalysisSections(lines);
      return sections.map(({start, end}) =>
        cleanupKnownLongReportLines(lines.slice(start, end + 1)).join("\n")
      ).join("\n").trim();
    }if(kind==="PROTIDOGRAMMA"){const section=sliceKnownSection(lines,line=>/PROTIDOGRAMMA/i.test(line)||(/ELETTROFORESI/i.test(line)&&/PROTEIN(?:E|A)?\b|PROTEIC[AO]\b/i.test(line)),line=>/^(?:P|S|U)\s*-\s*/i.test(line));return cleanupKnownLongReportLines(section).join("\n").trim();}return "";}

  // Un pannello può continuare dopo il piè di pagina e la successiva
  // intestazione nominativa. Mantieni gli indici delle sole righe cliniche.
  function laboratoryPanelRows(reportText, kind) {
    const lines = String(reportText).split(/\r?\n/);
    const rules = {
      EMOCROMO: [/^EMOCROMO$/i, /^(?:CITOFLUORIMETRIA|MARCATORI CARDIACI|INDICI DI FLOGOSI|BIOCHIMICA CLINICA|[PS]-)/i],
      TIPIZZAZIONE_LINFOCITARIA: [/^CITOFLUORIMETRIA\b/i, /^(?:INDICI DI FLOGOSI|BIOCHIMICA CLINICA|[PS]-|VES\b)/i],
      PROTIDOGRAMMA: [/^S-(?:PROTEINE TOTALI|ELETTROFORESI PROTEICA)\b/i, /^(?:MICROSCOPIA CLINICA|[PS]-(?!ELETTROFORESI PROTEICA)|ORMONI\b)/i]
    };
    const [start,stop] = rules[kind];
    const indexes = [];
    let header = false;
    for (let i=0;i<lines.length;i++) {
      const line=lines[i].trim();
      if (!indexes.length) {
        if (start.test(line)) indexes.push(i);
        continue;
      }
      if (/^(?:Pagina\s+\d+\s+di\s+\d+|Azienda ULSS\b)/i.test(line)) header=true;
      if (/^Esame\s+Esito\s+U\.M\./i.test(line)) {header=false;continue;}
      if (header || !line || /^=== PAGINA|^\[SIGNIT_/i.test(line)) continue;
      if (stop.test(line) || /^(?:Validazione clinica|Firmato|Referto firmato|Data referto|Fine referto)\b/i.test(line)) break;
      indexes.push(i);
    }
    const text=indexes.map(i=>lines[i]).join("\n");
    if (kind==="TIPIZZAZIONE_LINFOCITARIA" &&
        !(/\bCD3\b/i.test(text) && /\bCD(?:4|8)\b/i.test(text) && /linfociti/i.test(text))) return [];
    return indexes;
  }


  function ulss6ReferenceNotes(reportText) {
    const lines=cleanReportLines(reportText);
    const notes=[];
    for (let i=0;i<lines.length;i++) {
      const line=lines[i];
      if (/^(?:CALCIO|FOSFORO) URINARIO$/i.test(line) &&
          /Campione non (?:mmol\/L )?eseguito\b/i.test(lines.slice(i+1,i+3).join(" "))) {
        notes.push(line+" — campione non eseguito");
      }
      if (/^eGFR\b.*\d.*ml\/min/i.test(line) || /^S-VITAMINA D\b.*(?:nmol\/L|ng\/mL).*:/i.test(line)) {
        const part=[line];
        for (const next of lines.slice(i+1,i+9)) {
          if (!/^(?:(?:fino a\s+|[<>≤≥]\s*)?\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?\s*:|osteoporosi\b|di ipovitaminosi\b)/i.test(next)) break;
          part.push(next);
        }
        notes.push(part.join("\n"));
      }
      if (/^Livello decisionale\b/i.test(line) && /^diabete:\s*[<>]=?\s*\d+/i.test(lines[i+1] || "") && /HbA1C/i.test(lines[i-1] || "")) {
        notes.push("HbA1c — "+line+" "+lines[i+1]);
      }
    }
    return notes;
  }


  function buildUlss6LongReport(reportText,kind){
    const lines=cleanReportLines(reportText);
    if (["EMOCROMO","TIPIZZAZIONE_LINFOCITARIA","PROTIDOGRAMMA"].includes(kind)) {
      const section=laboratoryPanelRows(reportText,kind).map(i=>lines[i]);
      return cleanupKnownLongReportLines(section).join("\n").trim();
    }
    if(kind==="URINE"){
      const section = SegretarioLab.urinalysisSections(lines).flatMap(({start, end}) => lines.slice(start, end + 1));
      const hasRatioTarget=getAvailableExams().some(exam=>{
        const n=normalizeExamName(exam);
        return /RAPPORTO.*(?:ALBUMINA|ALB).*CREAT|\bRAC\b/.test(n) ||
          (/\bACR\b/.test(n) && !/PER CALCOLO|MICROALBUMINURIA/.test(n));
      });
      const filtered=section.filter(line=>
        (!/Rapporto Alb\/Cre/i.test(line) || !hasRatioTarget) &&
        !/^(?:Fisiologico:|Moderatamente aumentato:|Severamente aumentato:)/i.test(line)
      );
      return cleanupKnownLongReportLines(filtered).join("\n").trim();
    }
    return "";
  }

  function buildAouMonoclonalTypingLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const section = sliceKnownSection(
      lines,
      line => /^(?:TIPIZZAZIONE (?:DELLE )?COMPONENTI MONOCLONALI|TEST DI IMMUNOSOTTRAZIONE)\b/i.test(line),
      line => /^P-/i.test(line) || /^PROFILO URINARIO$/i.test(line) || /^RICERCA DELLA PROTEINURIA DI BENCE JONES$/i.test(line)
    );
    return cleanupKnownLongReportLines(section).join("\n").trim();
  }

  function buildAouBenceJonesLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const section = sliceKnownSection(
      lines,
      line => /^(?:RICERCA DELLA PROTEINURIA DI )?BENCE[ -]?JONES\b/i.test(line) || /^RICERCA DELLA PROTEINURIA DI BENCE JONES$/i.test(line),
      line => /^P-/i.test(line) || /^PROFILO URINARIO$/i.test(line)
    );
    return cleanupKnownLongReportLines(section).join("\n").trim();
  }

  function buildAouEnaLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const section = sliceKnownSection(
      lines,
      line => /^ANTICORPI ANTI ENA\b/i.test(line),
      line => /^ANTICORPI ANTI NUCLEO\b/i.test(line)
    );
    return cleanupKnownLongReportLines(section).join("\n").trim();
  }

  function buildAouAnaLongReport(reportText) {
    const lines = cleanReportLines(reportText);
    const start = lines.findIndex(line => /^ANTICORPI ANTI NUCLEO\b/i.test(line));
    if (start < 0) return "";
    const out = [];
    for (let i = start; i < lines.length; i++) {
      const line = lines[i];
      if (i > start && (/^\*{3}\s*Referto Finale/i.test(line) || /^Validato da:/i.test(line) || /^INFORMAZIONE AI SENSI/i.test(line) || /^Copia di referto/i.test(line))) break;
      out.push(line);
    }
    return cleanupKnownLongReportLines(out).join("\n").trim();
  }

  function aouToxoPair(text) {
    const lines=cleanReportLines(text);
    const rows=lines.flatMap((line,i)=>/Toxoplasma.*\b[Il]g[MG]\b/i.test(line)?[i]:[]);
    if (rows.length!==2 || rows[1]-rows[0]>5 ||
        lines.slice(rows[0],rows[1]).some(line=>/^=== PAGINA/.test(line))) return "";
    const pair=rows.map(i=>lines[i]);
    const m=pair.find(line=>/^Ac\.?\s*anti[- ]*Toxoplasma gondii? IgM (?:Negativo|Positivo|Dubbio|Non reattivo|Reattivo)$/i.test(line));
    const g=pair.find(line=>/^Ac\.?\s*anti[- ]*Toxoplasma gondii? IgG [<>≤≥]?\s*\d+(?:[.,]\d+)? (?:UI|IU|U)\/mL(?:$| (?:Negativo|Dubbio|Positivo):)/i.test(line));
    return m && g ? m+"\n"+g.replace(/\s+(?:Negativo|Dubbio|Positivo):.*$/i,"") : "";
  }

  function extractKnownLongReportText(layout,kind,reportText){
    if (/^AOU_PADOVA/.test(layout) && kind==="URINE_CULTURE") {
      const lines=cleanReportLines(reportText);
      const starts=lines.flatMap((line,i)=>/^Esame microbiologico delle urine\s+(?:Positivo|Negativo)$/i.test(line)?[i]:[]);
      if (starts.length!==1 || lines.filter(line=>/^Esame colturale\b/i.test(line)).length!==1) return "";
      const start=starts[0];
      const block=[lines[start]];
      for (const line of lines.slice(start+1,start+6)) {
        if (/^Esame colturale\s+(?:Negativ[oa]|Nessuno sviluppo)$/i.test(line)) return [...block,line].join("\n");
        if (!line) continue;
        if (!/^(?:Il risultato preliminare (?:positivo|negativo) va completato con esame colturale per escludere o(?: confermare un.eventuale infezione\.?)?|confermare un.eventuale infezione\.?)$/i.test(line)) break;
        block.push(line);
      }
      return "";
    }
    if (layout === "INLINE_CBC_CHEMISTRY" && kind === "EMOCROMO") return extractExplicitCbcSection(reportText);
    if(kind==="PSA_REFLEX")return buildPsaReflexLongReport(reportText);
    if(kind==="IGE_SPECIFICHE" && layout==="SYNLAB_DATA_MEDICA")return buildSynlabSpecificIgeReport(reportText);
    if(kind==="IGE_SPECIFICHE" && layout==="ULSS6_SCHIAVONIA")return buildUlss6SpecificIgeReport(reportText);
    if(layout==="SYNLAB_DATA_MEDICA")return buildSynlabLongReport(reportText,kind);
    if(layout==="AOU_PADOVA"){
      if(kind==="EMOCROMO")return buildAouCbcLongReport(reportText);
      if(kind==="PROTIDOGRAMMA")return buildAouProteinLongReport(reportText);
      if(kind==="URINE")return buildAouUrineLongReport(reportText);
      if(kind==="TIPIZZAZIONE_MONOCLONALE")return buildAouMonoclonalTypingLongReport(reportText);
      if(kind==="BENCE_JONES")return buildAouBenceJonesLongReport(reportText);
      if(kind==="ENA")return buildAouEnaLongReport(reportText);
      if(kind==="ANA")return buildAouAnaLongReport(reportText);
    }
    if(layout==="ULSS6_SCHIAVONIA")return buildUlss6LongReport(reportText,kind);
    return "";
  }
  function getKnownLayoutDisplayName(layout){if(layout==="DATED_RESULT_LIST")return "Elenco risultati con date";if(layout==="EEC_LAB")return "Tabella EEC";if(layout==="INLINE_CBC_CHEMISTRY")return "Tabella emocromo / chimica clinica";if(layout==="CERBA_HEALTHCARE")return "Cerba HealthCare";if(layout==="BUTTERFLY_LAB")return "Butterfly Lab";if(layout==="AOU_PADOVA")return "AOU Padova";if(layout==="AOU_PADOVA_SEROLOGY")return "AOU Padova / microbiologia";if(layout==="ULSS6_SCHIAVONIA")return "ULSS 6 / Schiavonia";return "";}

  function sourceSupportScoreForResult(item, reportText) {
    const report = normalizeExamName(reportText);
    if (!report) return 0;

    const rawLabel =
      normalizeExamName(cleanModelLabLabel(item?.raw_label || ""));
    const aiExam =
      normalizeExamName(cleanModelLabLabel(item?.exam || ""));
    const value =
      normalizeExamName(String(item?.value || "").trim());

    let score = 0;

    if (rawLabel && rawLabel.length >= 4 && report.includes(rawLabel)) {
      score += 8;
    }

    if (aiExam && aiExam.length >= 4 && report.includes(aiExam)) {
      score += 4;
    }

    const concept =
      getExamConcept(rawLabel) ||
      getExamConcept(aiExam);

    const conceptTerms = {
      PHOSPHATE: ["FOSFATO", "FOSFATI", "FOSFORO"],
      BILIRUBIN_TOTAL: ["BILIRUBINA"],
      BILIRUBIN_DIRECT: ["BILIRUBINA DIRETTA"],
      BILIRUBIN_INDIRECT: ["BILIRUBINA INDIRETTA"],
      PTH: ["PTH", "PARATORMONE"],
      TSH: ["TSH", "TIREOTROPINA"],
      VITAMIN_D: ["VITAMINA D", "25 OH", "25OH"],
      ALP: ["ALP", "FOSFATASI ALCALINA"],
      PSA_TOTAL: ["PSA", "PSA TOTALE", "ANTIGENE PROSTATICO SPECIFICO"],
      PSA_FREE: ["PSA LIBERO", "FREE PSA", "FPSA"]
    }[concept] || [];

    if (conceptTerms.some(term => report.includes(normalizeExamName(term)))) {
      score += 3;
    }

    if (value && report.includes(value)) {
      score += 1;
    }

    return score;
  }

  function removeUnsupportedDuplicateAssignments(items, reportText) {
    const groups = new Map();

    for (const item of items || []) {
      const value = normalizeValueString(item?.value || "");
      const unit = normalizeUnit(item?.unit || "");

      if (!value || !unit) continue;

      const key = `${value}|${unit}`;

      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }

    const remove = new Set();

    for (const group of groups.values()) {
      if (group.length < 2) continue;

      const concepts = new Set(
        group
          .map(item =>
            getExamConcept(
              `${item?.raw_label || ""} ${item?.exam || ""}`
            )
          )
          .filter(Boolean)
      );

      if (concepts.size < 2) continue;

      const scored = group.map(item => ({
        item,
        score: sourceSupportScoreForResult(item, reportText)
      }));

      const bestScore = Math.max(...scored.map(x => x.score));

      // Interviene solo quando c'è una differenza chiara di supporto
      // testuale; valori uguali realmente presenti per due esami restano.
      for (const entry of scored) {
        if (
          bestScore >= 6 &&
          entry.score <= bestScore - 5
        ) {
          remove.add(entry.item);

          console.warn(
            "Segretario MMG: risultato OCR scartato per scarso supporto nel testo:",
            entry.item
          );
        }
      }
    }

    return (items || []).filter(item => !remove.has(item));
  }

  function aiLineHasMeasurement(line) {
    const s = String(line || "");
    return (
      /\d/.test(s) &&
      /(?:mg|mmol|mol|ng|pg|ug|µg|μg|u\/l|ui\/l|mm\/h|%|ml|min|10\^|x10)/i.test(s)
    );
  }

  function aiLineIsClinicalContext(line) {
    const n = normalizeExamName(line);

    if (!n) return false;
    if (aiLineHasMeasurement(line)) return true;

    return (
      /\b(?:SIERO|PLASMA|SANGUE|URINE|EMATOLOGIA|BIOCHIMICA|IMMUNOLOGIA|ENDOCRINOLOGIA|PROFILO|EMOCROMO|URINARIO|PROTEICO)\b/.test(n) ||
      /(?:CREATIN|GLUC|SODIO|POTASS|CALCIO|CLOR|COLESTER|TRIGLIC|ALT|AST|GGT|ALP|FOSFAT|PSA|TSH|FT3|FT4|VITAMINA|PCR|VES|FERRO|FERRIT|BILIR|UREA|URATO|PTH|BNP|HBA1C)/.test(n)
    );
  }

  function isKnownAiChromeLine(line, layout) {
    const s = String(line || "").trim();
    const n = normalizeExamName(s);

    if (!s) return true;
    if (/^(?:AZIENDA\s+ULSS|REGIONE\s+(?:DEL\s+)?VENETO|IMPORTANTE:.*(?:INTERPRETAZIONE|MEDICO))/i.test(s)) return true;

    if (/^===\s*PAGINA\b/i.test(s)) return true;
    if (/^PAG(?:INA)?\.?\s*\d+(?:\s+DI\s+\d+)?$/i.test(s)) return true;

    if (
      /(?:FIRMATO DIGITALMENTE|FIRMA DIGITALE|ELECTRONIC SIGNATURE|QUALIFIED ELECTRONIC SIGNATURE|REFERT[OA]\s+FIRMAT[OA]|EMESSO DA|VALIDATO DA|VALIDAZIONE CLINICA|COPIA DI REFERTO|INFORMAZIONE AI SENSI|DOCUMENTO INFORMATICO)/i.test(s)
    ) return true;

    if (
      /(?:WWW\.|HTTPS?:\/\/|@[\w.-]+|TEL\.?|TELEFONO|FAX|P\.?\s*IVA|CODICE FISCALE|C\.F\.|REA\b|CAP\.?\s*SOCIALE)/i.test(s)
    ) return true;

    if (
      /^(?:INDIRIZZO|VIA|VIALE|PIAZZA|CORSO)\b/i.test(s) &&
      !aiLineHasMeasurement(s)
    ) return true;

    if (
      /(?:CODICE A BARRE|BARCODE|ACCETTAZIONE|NUMERO ACCETTAZIONE|N\.?\s*ACCETTAZIONE|PRENOTAZIONE CUP)/i.test(s)
    ) return true;

    if (layout === "AOU_PADOVA") {
      if (
        /(?:AZIENDA OSPEDALE UNIVERSITA DI PADOVA|AZIENDA OSPEDALIERA DI PADOVA|U\.?\s*O\.?\s*C\.?\s+MEDICINA DI LABORATORIO|DIPARTIMENTO DI MEDICINA DI LABORATORIO|DIRETTORE)/i.test(s)
      ) return true;
    }

    if (layout === "SYNLAB_DATA_MEDICA") {
      if (
        /(?:SYNLAB|DATA MEDICA|LABORATORIO ANALISI DATA MEDICA)/i.test(s) &&
        !aiLineIsClinicalContext(s)
      ) return true;
    }

    if (layout === "ULSS6_SCHIAVONIA") {
      if (/^(?:Data Check-in|Livello d.urgenza|Data referto|Esame\s+Esito\s+U\.M\.|U\.O\.C\.\s+Medicina di Laboratorio)/i.test(s)) return true;
      if (
        /(?:AZIENDA ULSS\s*N?\.?\s*6\s*EUGANEA|OSPEDALE DI SCHIAVONIA|MEDICINA DI LABORATORIO|DIRETTORE|RESPONSABILE)/i.test(s) &&
        !aiLineIsClinicalContext(s)
      ) return true;
    }

    return false;
  }

  function stripKnownPageChrome(reportText, layout = "") {
    const lines = String(reportText || "")
      .replace(/\r/g, "")
      .split("\n");

    // Individua le pagine usando i marker prodotti da PDF.js/Paddle/Qwen.
    let pageIndex = 0;
    const pageLines = [[]];

    for (const line of lines) {
      if (/^===\s*PAGINA\b/i.test(String(line || "").trim())) {
        pageIndex += 1;
        if (!pageLines[pageIndex]) pageLines[pageIndex] = [];
        continue;
      }
      pageLines[pageIndex].push(line);
    }

    // Righe ripetute su almeno due pagine e non cliniche sono quasi sempre
    // intestazioni/piè pagina. Le rimuoviamo solo dal testo destinato a Qwen.
    const repeatedCount = new Map();

    for (const page of pageLines) {
      const seen = new Set();

      for (const raw of page) {
        const line = String(raw || "").trim();
        const key = normalizeExamName(line);

        if (
          !key ||
          key.length < 5 ||
          aiLineIsClinicalContext(line) ||
          aiLineHasMeasurement(line)
        ) {
          continue;
        }

        seen.add(key);
      }

      for (const key of seen) {
        repeatedCount.set(
          key,
          (repeatedCount.get(key) || 0) + 1
        );
      }
    }

    const repeatedNoise = new Set(
      [...repeatedCount.entries()]
        .filter(([, count]) => count >= 2)
        .map(([key]) => key)
    );

    const kept = [];

    for (const raw of lines) {
      const line = String(raw || "").trim();
      if (!line) continue;

      const key = normalizeExamName(line);

      if (isKnownAiChromeLine(line, layout)) continue;

      if (
        repeatedNoise.has(key) &&
        !aiLineIsClinicalContext(line) &&
        !aiLineHasMeasurement(line)
      ) {
        continue;
      }

      kept.push(line);
    }

    return kept.join("\n").trim();
  }

  function collectConsumedAiLineKeys(parserExtraction) {
    const keys = new Set();

    for (const item of parserExtraction?.results || []) {
      for (const value of [
        item?.evidence,
        item?.raw_label
      ]) {
        const key = normalizeExamName(String(value || ""));
        if (key.length >= 5) keys.add(key);
      }
    }

    // Anche un esame riconosciuto deterministicamente ma non presente nella
    // Grid è già "spiegato" dal parser. Non deve far scattare il recupero
    // semantico di Qwen per target Eumed del tutto assenti.
    for (const item of parserExtraction?.recognizedNotInGrid || []) {
      for (const value of [
        item?.evidence,
        item?.raw_label
      ]) {
        const key = normalizeExamName(String(value || ""));
        if (key.length >= 5) keys.add(key);
      }
    }

    for (const item of parserExtraction?.longReports || []) {
      for (const line of String(item?.text || "").split(/\r?\n/)) {
        const key = normalizeExamName(line);
        if (key.length >= 5) keys.add(key);
      }
    }

    return keys;
  }

  function removeConsumedAiLines(reportText, parserExtraction) {
    const consumed = collectConsumedAiLineKeys(parserExtraction);

    if (!consumed.size) return String(reportText || "").trim();

    const out = [];

    for (const raw of String(reportText || "").split(/\r?\n/)) {
      const line = String(raw || "").trim();
      if (!line) continue;

      const key = normalizeExamName(line);

      let remove = false;

      if (consumed.has(key)) {
        remove = true;
      } else if (aiLineHasMeasurement(line)) {
        // Evidence dei parser tabellari può essere "nome | valore | unità"
        // mentre nel testo originale ci sono TAB/spazi. Per le sole righe
        // con misura accettiamo anche containment forte.
        for (const consumedKey of consumed) {
          if (
            consumedKey.length >= 10 &&
            (
              key.includes(consumedKey) ||
              consumedKey.includes(key)
            )
          ) {
            remove = true;
            break;
          }
        }
      }

      if (!remove) out.push(line);
    }

    return out.join("\n").trim();
  }

  function collectStrongResolvedTargets(parserExtraction, targetExams) {
    const targets = new Set(targetExams || []);
    const resolved = new Set();

    for (const item of parserExtraction?.results || []) {
      if (!targets.has(item?.exam)) continue;

      // Una prestazione gestita come referto lungo (es. PSA Reflex,
      // emocromo, urine) NON può essere considerata risolta da un singolo
      // valore numerico. Deve esistere il relativo longReport.
      if (getLongReportKind(item.exam)) continue;

      resolved.add(item.exam);
    }

    for (const item of parserExtraction?.longReports || []) {
      if (targets.has(item?.exam) && String(item?.text || "").trim()) {
        resolved.add(item.exam);
      }
    }

    return resolved;
  }

  function buildResidualAiText(
    reportText,
    parserExtraction,
    residualTargets
  ) {
    const layout =
      parserExtraction?.labLayout ||
      detectKnownLabLayout(reportText);

    const withoutChrome =
      stripKnownPageChrome(reportText, layout);

    const withoutConsumed =
      removeConsumedAiLines(
        withoutChrome,
        parserExtraction
      );

    // Ultimo filtro: conserva soltanto le zone pertinenti ai target
    // realmente irrisolti. Se un target non ha keyword forti,
    // buildTargetedReportContext mantiene un fallback clinico/numerico.
    const targeted =
      buildTargetedReportContext(
        withoutConsumed,
        residualTargets
      );

    return (
      targeted ||
      withoutConsumed
    ).trim();
  }

  function targetConceptTerms(exam) {
    const concept = getExamConcept(exam);
    const kind = getLongReportKind(exam);

    const map = {
      TSH:["TSH","TIREOTROPINA"],
      TTG_IGA:["TRANSGLUTAMINASI IGA","ANTI TRANSGLUTAMINASI IGA","TTG IGA"],
      TTG_IGG:["TRANSGLUTAMINASI IGG","ANTI TRANSGLUTAMINASI IGG","TTG IGG"],
      LH:["LH","LUTEOTROPINA","ORMONE LUTEINIZZANTE"],
      ACTH:["ACTH","CORTICOTROPINA","ADRENOCORTICOTROPO"],
      CORTISOL:["CORTISOLO"],
      AMYLASE:["AMILASI","AMILASEMIA"],
      INTERLEUKIN_1B:["INTERLEUCHINA 1B","IL1B","IL-1B"],
      INTERLEUKIN_6:["INTERLEUCHINA 6","IL6","IL-6"],
      FT4:["FT4","TIROXINA"],
      FT3:["FT3","TRIIODOTIRONINA"],
      CREATININE:["CREATININA"],
      HBA1C:["HBA1C","GLICATA"],
      CA_19_9:["CA 19-9","CA 19.9","CA 19 9"],
      CA_125:["CA 125"],
      CALCIUM_TOTAL:["CALCIO"],
      CALCIUM_URINE:["CALCIO URINARIO","CALCIURIA","CALCIO"],
      CHOLESTEROL_TOTAL:["COLESTEROLO TOTALE","COLESTEROLO"],
      HDL:["HDL"],
      LDL:["LDL"],
      TRIGLYCERIDES:["TRIGLICERIDI"],
      GLUCOSE:["GLUCOSIO","GLICEMIA"],
      IRON:["FERRO","SIDEREMIA"],
      PARVOVIRUS_B19_IGG:["PARVOVIRUS B19 IGG"],
      PARVOVIRUS_B19_IGM:["PARVOVIRUS B19 IGM"],
      FECAL_CALPROTECTIN:["CALPROTECTINA"],
      GASTRIC_PARIETAL_ANTIBODIES:["PARETE GASTRICA","CELLULE PARIETALI GASTRICHE"],
      H_PYLORI_ANTIBODIES:["H PYLORI","HELICOBACTER PYLORI"],
      FERRITIN:["FERRITINA"],
      VITAMIN_D:["VITAMINA D","25 OH","25OH"],
      PHOSPHATE:["FOSFATO","FOSFATI","FOSFORO"],
      PHOSPHATE_URINE:["FOSFATO INORGANICO URINARIO","FOSFATURIA","FOSFATO"],
      PTH:["PTH","PARATORMONE"],
      BILIRUBIN_TOTAL:["BILIRUBINA TOTALE","BILIRUBINA"],
      PCR:["PCR","PROTEINA C REATTIVA"],
      ALT:["ALT","GPT","ALANINA AMINOTRANSFERASI"],
      AST:["AST","GOT","ASPARTATO AMINOTRANSFERASI"],
      GGT:["GGT","GAMMA GLUTAMIL"],
      CK:["CK","CPK","CREATINCHINASI","CREATINA CHINASI"],
      ALP:["ALP","FOSFATASI ALCALINA"],
      PSA_TOTAL:["PSA TOTALE","PSA","ANTIGENE PROSTATICO SPECIFICO"],
      PSA_FREE:["PSA LIBERO","FREE PSA","FPSA"],
      ACR:["RAC","ACR","ALB CRE","ALBUMINA CREATININA"],
      BNP:["BNP","NT PROBNP"],
      UREA:["UREA","AZOTEMIA"],
      URIC_ACID:["ACIDO URICO","URATO"],
      URIC_ACID_URINE:["ACIDO URICO URINARIO","URICOSURIA","URATO"],
      CITRATE_URINE:["ACIDO CITRICO URINARIO","CITRATO"],
      OXALATE_URINE:["ACIDO OSSALICO URINARIO","OSSALATI"],
      SODIUM:["SODIO"],
      POTASSIUM:["POTASSIO"],
      CHLORIDE:["CLORO","CLORURO"],
      B12:["B12","COBALAMINA"],
      FOLATE:["FOLATO","ACIDO FOLICO"],
      VES:["VES","SEDIMENTAZIONE"],
      LDH:["LDH","LAD","LATTATO DEIDROGENASI"],
      FLC_KAPPA:["FLC KAPPA","CATENE LEGGERE LIBERE KAPPA","KAPPA"],
      FLC_LAMBDA:["FLC LAMBDA","CATENE LEGGERE LIBERE LAMBDA","CATENE LEGGERE LIBERE LAMBA","LAMBDA","LAMBA"],
      FLC_RATIO:["FLC KAPPA LAMBDA","FLC KAPPA/LAMBDA","KAPPA LAMBDA"]
    };

    const terms = new Set(
      (map[concept] || []).map(normalizeExamName).filter(Boolean)
    );

    if (kind === "EMOCROMO") {
      ["EMOCROMO","EMOCITOMETRICO","PROFILO EMATOLOGICO","WBC","RBC","HGB","HCT","PLT"]
        .forEach(x => terms.add(normalizeExamName(x)));
    } else if (kind === "URINE") {
      ["ESAME URINE","URINE","PESO SPECIFICO","NITRITI","UROBILINOGENO","SEDIMENTO"]
        .forEach(x => terms.add(normalizeExamName(x)));
    } else if (kind === "PROTIDOGRAMMA") {
      ["PROTIDOGRAMMA","ELETTROFORESI","PROFILO PROTEICO"]
        .forEach(x => terms.add(normalizeExamName(x)));
    } else if (kind === "TIPIZZAZIONE_MONOCLONALE") {
      ["TIPIZZAZIONE COMPONENTI MONOCLONALI","IMMUNOSOTTRAZIONE","IMMUNOFISSAZIONE"]
        .forEach(x => terms.add(normalizeExamName(x)));
    } else if (kind === "BENCE_JONES") {
      ["BENCE JONES","PROTEINURIA BENCE JONES","CATENE LEGGERE LIBERE MONOCLONALI"]
        .forEach(x => terms.add(normalizeExamName(x)));
    } else if (kind === "PSA_REFLEX") {
      [
        "PSA TOTALE",
        "PSA LIBERO",
        "FREE PSA",
        "FPSA",
        "ANTIGENE PROSTATICO SPECIFICO"
      ].forEach(x => terms.add(normalizeExamName(x)));
    }

    const examName = normalizeExamName(exam);

    if (
      examName.includes("ANTI ANTIGENI INTRACELLULARI") ||
      /\bANA\b/.test(examName) ||
      /\bENA\b/.test(examName)
    ) {
      if (examName.includes("SPECIFICI") || /\bENA\b/.test(examName)) {
        ["ENA","CTD SCREENING","ANTI ENA"].forEach(t => terms.add(normalizeExamName(t)));
      } else {
        ["ANA","ANTI NUCLEO","HEP2","TITOLO","ASPETTO"].forEach(t => terms.add(normalizeExamName(t)));
      }
    }

    // Solo se non abbiamo già un concetto/cluster forte usiamo i token
    // amministrativi del nome Eumed. Evita termini troppo generici come
    // TOTALE, INCLUSO, TEST, ecc. che allargavano il contesto di Qwen.
    if (!terms.size) {
      for (const token of significantTokens(exam)) {
        if (
          token.length >= 4 &&
          !["TOTALE","INCLUSO","EVENTUALE","ESECUZIONE","AUTOMATICA","RISULTATO","REFLEX"].includes(token)
        ) {
          terms.add(token);
        }
      }

      const cat = matchCatalog(exam)?.entry;
      if (cat) {
        for (const alias of [cat.name, ...(cat.aliases || [])].filter(Boolean)) {
          for (const token of significantTokens(alias)) {
            if (token.length >= 5) terms.add(token);
          }
        }
      }
    }

    return [...terms].filter(x => x.length >= 3);
  }

  function buildTargetedReportContext(reportText, targetExams) {
    const lines =
      String(reportText || "")
        .replace(/\r/g, "")
        .split("\n");

    const selected = new Set();
    // Keep explicit report/signature date evidence for the AI fallback.
    lines.forEach((line,i) => {
      if (/data\s+(?:del\s+)?referto|referto\s+(?:del|firmato)|data\s+(?:firma|validazione)|firmato\s+(?:da|il|digitalmente)/i.test(line)) {
        selected.add(i);
      }
    });

    const lineHasMeasurement = line =>
      /\d/.test(String(line || "")) &&
      /(?:mg|mmol|mol|ng|pg|ug|µg|u\/l|ui\/l|%|ml|min)/i.test(String(line || ""));

    for (const exam of targetExams) {
      const terms = targetConceptTerms(exam);
      const longKind = getLongReportKind(exam);

      for (let i = 0; i < lines.length; i++) {
        const n = normalizeExamName(lines[i]);
        if (!n) continue;

        const hits = terms.filter(term => n.includes(term));
        if (!hits.length) continue;

        const tabular = String(lines[i]).includes("\t");

        let before = 1;
        let after = 2;

        if (longKind) {
          before = 3;
          after = 12;
        } else if (tabular && lineHasMeasurement(lines[i])) {
          // Output Paddle layout-aware: nome, valore, unità e range sono
          // già sulla stessa riga. Non includere risultati delle righe vicine.
          before = 0;
          after = 0;
          for (let j=i+1; j<Math.min(lines.length,i+4); j++) {
            if (/^\s*(?:Metodo|Materiale)\s*:/i.test(lines[j])) selected.add(j);
            else break;
          }
        }

        for (
          let j = Math.max(0, i - before);
          j <= Math.min(lines.length - 1, i + after);
          j++
        ) {
          selected.add(j);
        }
      }
    }

    let ordered = [...selected].sort((a, b) => a - b);

    if (!ordered.length) {
      const targetConcepts = new Set((targetExams || []).map(getExamConcept).filter(Boolean));
      ordered = lines
        .map((line, index) => ({ line, index }))
        .filter(({ line }) => {
          const s = String(line || "").trim();
          if (!s) return false;
          const lineConcept = getExamConcept(s.split("\t")[0]);
          if (lineConcept && targetConcepts.size && !targetConcepts.has(lineConcept)) return false;

          return (
            /\d/.test(s) ||
            /EMOCROM|URIN|PROTE|TSH|FT[34]|VITAM|BILIR|CREAT|GLUC|COLESTER|TRIGLIC|FERRO|FERRIT|PCR|VES|BNP|PTH|PSA|CPK|CK|SODIO|POTASSIO|CALCIO|ALT|AST/i.test(s)
          );
        })
        .map(x => x.index);
    }

    let out = "";
    const maxChars = Math.min(
      7200,
      Math.max(
        2600,
        (targetExams?.length || 1) * 1350
      )
    );

    for (const i of ordered) {
      const piece = String(lines[i] || "").trim();
      if (!piece) continue;

      if (out.length + piece.length + 1 > maxChars) break;
      out += piece + "\n";
    }

    return out.trim();
  }


  function chooseBoundQwenTargetResolution(item) {
    const targetExam = cleanModelLabLabel(item?.exam || "");
    const rawLabel = cleanModelLabLabel(item?.raw_label || "");
    const unit = String(item?.unit || "").trim();

    const exactAvailable = getAvailableExams().find(
      exam => normalizeExamName(exam) === normalizeExamName(targetExam)
    );

    if (!exactAvailable) {
      return {
        resolution: {
          success: false,
          reason: "bound_target_missing",
          candidates: []
        },
        preferredQuery: targetExam,
        concept: getExamConcept(targetExam),
        mismatch: true
      };
    }

    const targetConcept = getExamConcept(exactAvailable);
    const rawConcept = getExamConcept(rawLabel);
    const targetSpecimen = detectSpecimen(exactAvailable);
    const rawSpecimen = detectSpecimen(rawLabel);

    // Un resolver semantico non può scavalcare una matrice esplicita.
    if (rawSpecimen) {
      if (targetSpecimen && rawSpecimen !== targetSpecimen) {
        return {
          resolution: {
            success: false,
            reason: "specimen_mismatch",
            candidates: []
          },
          preferredQuery: rawLabel || targetExam,
          concept: rawConcept || targetConcept,
          mismatch: true
        };
      }

      // Per una riga urinaria, se il target non dichiara alcuna matrice,
      // richiediamo almeno che il nome Eumed sia esplicitamente urinario.
      if (
        rawSpecimen === "URINE" &&
        !targetSpecimen &&
        !/URIN|URINA|URINAR|MICROALBUMIN|ALBUMINUR/i.test(exactAvailable)
      ) {
        return {
          resolution: {
            success: false,
            reason: "specimen_mismatch",
            candidates: []
          },
          preferredQuery: rawLabel || targetExam,
          concept: rawConcept || targetConcept,
          mismatch: true
        };
      }
    }

    if (
      (rawConcept && targetConcept && rawConcept !== targetConcept) ||
      (rawConcept === "EGFR" && targetConcept !== "EGFR") ||
      (SegretarioLab.isTshReflexLabel(rawLabel) && !SegretarioLab.isTshReflexLabel(exactAvailable))
    ) {
      return {
        resolution: {
          success: false,
          reason: "concept_mismatch",
          candidates: []
        },
        preferredQuery: rawLabel || targetExam,
        concept: rawConcept,
        mismatch: true
      };
    }

    const concept = rawConcept || targetConcept;

    if (
      concept &&
      unit &&
      !unitCompatibleWithConcept(concept, unit, rawLabel, exactAvailable)
    ) {
      return {
        resolution: {
          success: false,
          reason: "unit_mismatch",
          candidates: []
        },
        preferredQuery: rawLabel || targetExam,
        concept,
        mismatch: true
      };
    }

    return {
      resolution: {
        success: true,
        exam: exactAvailable,
        reason: "qwen_bound_target",
        candidates: [exactAvailable]
      },
      preferredQuery: rawLabel || targetExam,
      concept,
      mismatch: false
    };
  }

  function estimateResolvedGridTargets(rawResults) {
    const groups = new Map();

    for (const item of rawResults || []) {
      const rawValue = String(item?.value || "").trim();

      if (
        !/^[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?$/.test(rawValue)
      ) {
        continue;
      }

      const model = item?._qwenBoundTarget
        ? chooseBoundQwenTargetResolution(item)
        : chooseResolutionForModelResult(
            cleanModelLabLabel(item?.exam || ""),
            cleanModelLabLabel(item?.raw_label || ""),
            String(item?.unit || "")
          );

      if (!model?.resolution?.success) continue;

      const exam = model.resolution.exam;

      // Non usare un valore numerico per dichiarare risolta una prestazione
      // complessa: il relativo long report verrà costruito separatamente.
      if (getLongReportKind(exam)) continue;

      const concept =
        model.concept ||
        getExamConcept(exam);

      const numericValue =
        rawValue.replace(/^[<>≤≥]\s*/, "");

      const converted = convertMeasurement(
        concept,
        numericValue,
        String(item?.unit || "")
      );

      if (!converted.ok) continue;

      if (!groups.has(exam)) groups.set(exam, []);

      groups.get(exam).push({
        value: converted.value,
        unit: converted.unit,
        concept,
        rawLabel: item?.raw_label || ""
      });
    }

    const resolved = new Set();

    for (const [exam, items] of groups.entries()) {
      if (!items.length) continue;

      const first = items[0];

      const agree = items.every(item =>
        valuesClinicallyEquivalent(
          item.value,
          first.value,
          first.concept
        )
      );

      if (agree) {
        resolved.add(exam);
      }
    }

    return resolved;
  }
