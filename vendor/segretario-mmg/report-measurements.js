"use strict";

  function mergeLongReportTexts(items) {
    const seen = new Set();
    const lines = [];

    for (const item of items) {
      const text = normalizeLongReportText(item?.text || "");

      for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;

        const key = normalizeExamName(line);

        // Lo split dei referti ha 2 righe di sovrapposizione:
        // elimina quindi le righe duplicate senza alterarne il contenuto.
        if (key && seen.has(key)) continue;

        if (key) seen.add(key);
        lines.push(line);
      }
    }

    return lines.join("\n").trim();
  }

  function parseAnchoredMeasurementLine(line) {
    const s = String(line ?? "")
      .trim()
      .replace(/^\*+\s*/, "");

    const m = s.match(
      /^([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*(?:\*\s*)?([%A-Za-zµμ][A-Za-z0-9µμ%/^._-]*)(?:\s+(.*))?$/
    );

    if (!m) return null;

    return {
      value: m[1].replace(/\s+/g, " ").trim(),
      unit: m[2].trim(),
      tail: String(m[3] || "").trim()
    };
  }

  function parsePureBilateralRangeLine(line) {
    const s = String(line ?? "")
      .trim()
      .replace(/^\*+\s*/, "");

    const m = s.match(
      /^([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*([+-]?\d+(?:[.,]\d+)?)$/
    );

    if (!m) return null;

    return {
      min: m[1],
      max: m[2]
    };
  }

  function parseBilateralRangeFromTail(text) {
    const s = String(text ?? "").trim().replace(/^\[|\]$/g, "")
      .replace(/^Raccomandato\s*:\s*/i, "")
      .replace(/^Valore auspicabile\s*:?\s*(?=[<>≤≥])/i, "")
      .replace(/^Fino a\s+/i, "<= ");
    if (/rischio|diminuzione|normale|gravid|\beta\b/i.test(s)) return null;
    const m = s.match(
      /(?:^|\s)([+-]?\d+(?:[.,]\d+)?)\s*[-–]\s*([+-]?\d+(?:[.,]\d+)?)(?:\s|$)/
    );

    if (!m) {
      const one=s.match(/^(<=|>=|[<>\u2264\u2265])\s*([+-]?\d+(?:[.,]\d+)?)(?:\s+desiderabile)?$/i);
      if (!one) return null;
      return {min:/[>\u2265]/.test(one[1])?one[2]:'',max:/[<\u2264]/.test(one[1])?one[2]:''};
    }

    return {
      min: m[1],
      max: m[2]
    };
  }

  function parseInlineSpecimenMeasurement(line) {
    const s = String(line ?? "")
      .trim()
      .replace(/\s+/g, " ");

    const m = s.match(
      /^(S|SI|P|PL|U|B)\s*-\s*(.+?)\s+([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*(?:\*\s*)?([%A-Za-zµμ][A-Za-z0-9µμ%/^._'-]*)(?:\s+(.*))?$/i
    );

    if (!m) return null;

    return {
      specimen: m[1].toUpperCase(),
      label: String(m[2] || "").trim(),
      value: m[3].replace(/\s+/g, " ").trim(),
      unit: String(m[4] || "").trim(),
      tail: String(m[5] || "").trim()
    };
  }

  function parseNearbyBilateralRange(lines, startIndex, maxLines = 5) {
    const usable = [];

    for (
      let j = startIndex;
      j < Math.min(lines.length, startIndex + maxLines);
      j++
    ) {
      const line = String(lines[j] || "").trim();
      if (!line) continue;

      if (/^(S|SI|P|PL|U|B)\s*-\s*/i.test(line)) break;
      if (/^ANALISI\s+RISULTATI/i.test(line)) break;

      // Queste righe possono stare tra risultato e range ma non sono range.
      if (/^METODO\s*:/i.test(line)) continue;
      if (/^VALORI? DI RIFERIMENTO MODIFICATI/i.test(line)) continue;

      usable.push(line);

      // Prima prova sulla singola riga.
      const direct =
        parsePureBilateralRangeLine(line) ||
        parseBilateralRangeFromTail(line);

      if (direct) {
        return {
          min: direct.min,
          max: direct.max,
          text: line
        };
      }

      // Poi prova sul testo ricomposto: gestisce PDF che estraggono
      // "70", "-", "100" su tre righe diverse.
      const joined = usable.join(" ");
      const recomposed = parseBilateralRangeFromTail(joined);

      if (recomposed) {
        return {
          min: recomposed.min,
          max: recomposed.max,
          text: joined
        };
      }

      // Se iniziano descrizioni/categorie, non cerchiamo oltre.
      if (
        /(?:FASE|POSTMENOPAUSA|GRAVIDANZA|CARENZA|INSUFFICIENZA|ADEGUATEZZA|BASSA|BORDERLINE|NORMALE|RISCHIO|DESIDERABILE|UOMINI|DONNE)\b/i.test(line)
      ) {
        break;
      }
    }

    return null;
  }

  function printedLabMeasurement(label, first, second) {
    const row = line => {
      const match = String(line || "").trim().match(/^([<>≤≥]?\s*\d+(?:[.,]\d+)?)\s*\*?\s+([a-zµμ]+\/[a-z]+)(?:\s+(.*))?$/i);
      return match && {value:match[1].replace(/\s/g,""),unit:match[2],tail:match[3] || ""};
    };
    const primary=row(first), alternative=row(second);
    if (!primary || !alternative || !parseBilateralRangeFromTail(alternative.tail) || normalizeUnit(alternative.unit)!=="mg/dl" ||
        !/^(?:mmol|umol)\/l$/.test(normalizeUnit(primary.unit))) return null;
    const concept=getExamConcept(label);
    if (!["GLUCOSE","CREATININE","CALCIUM_TOTAL","CHOLESTEROL_TOTAL","TRIGLYCERIDES","CHOLESTEROL_HDL","CHOLESTEROL_LDL"].includes(concept)) return null;
    const converted=convertMeasurement(concept,primary.value,primary.unit);
    if (!converted.ok || normalizeUnit(converted.unit)!=="mg/dl") return null;
    const decimals=alternative.value.split(/[.,]/)[1]?.length || 0;
    const difference=Math.abs(parseItalianNumber(converted.value)-parseItalianNumber(alternative.value));
    if (!(difference<=0.51*Math.pow(10,-decimals))) return null;
    return alternative;
  }


  function extractSpecimenAnchoredResults(reportText) {
    const lines = String(reportText ?? "")
      .replace(/\r/g, "")
      .split("\n")
      .map(line => line.replace(/\s+/g, " ").trim());

    const urineSections = SegretarioLab.urinalysisSections(lines);
    const out = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      const inline = parseInlineSpecimenMeasurement(line);

      let specimen = "";
      let label = "";
      let measurement = null;
      let measurementIndex = -1;

      if (inline) {
        specimen = inline.specimen;
        label = inline.label;
        measurement = {
          value: inline.value,
          unit: inline.unit,
          tail: inline.tail
        };
        measurementIndex = i;
      } else {
        const header = line.match(
          /^(S|SI|P|PL|U|B)\s*-\s*(.+?)\s*$/i
        );

        if (!header) continue;

        specimen = header[1].toUpperCase();
        label = String(header[2] || "").trim();

        // Nei PDF testuali SYNLAB il risultato è solitamente entro poche
        // righe dall'intestazione, dopo l'eventuale riga "Metodo:".
        for (
          let j = i + 1;
          j < Math.min(lines.length, i + 9);
          j++
        ) {
          const candidate = lines[j];
          if (!candidate) continue;

          if (/^(S|SI|P|PL|U|B)\s*-\s*/i.test(candidate)) break;
          if (/^METODO\s*:/i.test(candidate)) continue;
          if (/^VALORI? DI RIFERIMENTO MODIFICATI/i.test(candidate)) continue;
          if (/^ANALISI\s+RISULTATI/i.test(candidate)) break;

          const parsed = parseAnchoredMeasurementLine(candidate);
          if (parsed) {
            measurement = parsed;
            measurementIndex = j;
            break;
          }
        }
      }

      if (!inline && measurement && /^\d+(?:[.,]\d+)?\s+mg\/dl\b/i.test(lines[measurementIndex+1] || "")) {
        const printed=printedLabMeasurement(label,lines[measurementIndex],lines[measurementIndex+1]);
        if (printed) { measurement=printed; measurementIndex++; }
      }
      if (!label || !measurement) continue;
      if (specimen === "U" && urineSections.some(section => i >= section.start && i <= section.end) &&
          SegretarioLab.isUrineComponentLabel(label)) continue;

      // Emocromo e urine complete vengono gestiti come referti lunghi.
      if (getLongReportKind(label)) continue;

      let refMin = "";
      let refMax = "";
      let referenceText = String(measurement.tail || "").trim();

      const concept = getExamConcept(label);

      // Per esami con intervalli multipli/contestuali non compiliamo
      // Min/Max anche se nel testo compare un primo range numerico.
      const allowSimpleRange =
        !shouldSuppressAutomaticRange(concept);

      if (allowSimpleRange) {
        const sameLineRange =
          parseBilateralRangeFromTail(measurement.tail);

        if (sameLineRange) {
          refMin = sameLineRange.min;
          refMax = sameLineRange.max;
        } else {
          const nearby = parseNearbyBilateralRange(
            lines,
            measurementIndex + 1,
            5
          );

          if (nearby) {
            refMin = nearby.min;
            refMax = nearby.max;

            if (!referenceText) {
              referenceText = nearby.text;
            }
          }
        }
      }

      out.push({
        exam: specimen === "U" ? `u - ${label}` : label,
        value: measurement.value,
        unit: measurement.unit,
        ref_min: refMin,
        ref_max: refMax,
        ref_unit: refMin && refMax ? measurement.unit : "",
        reference_text:
          refMin && refMax
            ? `${refMin} - ${refMax}`
            : referenceText,
        raw_label: `${specimen.toLowerCase()} - ${label}`,
        evidence:
          `${label} ${measurement.value} ${measurement.unit}` +
          (refMin && refMax ? ` ${refMin} - ${refMax}` : ""),
        _deterministic: true,
        _synlabStructured: true
      });
    }

    return out;
  }

  function extractPtInrResult(reportText) {
    const lines = String(reportText || "").replace(/\r/g, "").split("\n")
      .map(line => line.replace(/\s+/g, " ").trim());
    for (let i = 0; i < lines.length; i++) {
      if (!/^(?:P|PL)\s*-\s*P\.?\s*T\.?\s*\(TEMPO DI PROTROMBINA\)/i.test(lines[i])) continue;
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
        if (/^(?:S|SI|P|PL|U|B)\s*-\s*/i.test(lines[j])) break;
        const row = lines[j].match(/^INR(?:\s*\([^)]*\))?\s+([+-]?\d+(?:[.,]\d+)?)\s+INR(?:\s|$)/i);
        if (!row) continue;
        return {exam:"INR",raw_label:"INR",value:row[1],unit:"INR",
          ref_min:"",ref_max:"",ref_unit:"",evidence:lines[j],_deterministic:true};
      }
    }
    return null;
  }

  function normalizeOcrDisplayUnit(unit) {
    const u = normalizeUnit(unit);
    const display = {
      "mg/dl": "mg/dL",
      "mg/l": "mg/L",
      "mmol/l": "mmol/L",
      "umol/l": "µmol/L",
      "ng/ml": "ng/mL",
      "ng/l": "ng/L",
      "pg/ml": "pg/mL",
      "nmol/l": "nmol/L",
      "u/l": "U/L",
      "ui/l": "UI/L",
      "meq/l": "mEq/L",
      "ug/l": "µg/L",
      "ug/dl": "µg/dL",
      "%": "%"
    };
    return display[u] || String(unit || "").trim();
  }

  function isLikelyLabUnitToken(text) {
    const u = normalizeUnit(text).replace(/\s*crea(?:tinina)?$/i, "");
    return /^(?:mg\/g|mg\/dl|mg\/l|mmol\/l|umol\/l|nmol\/l|ng\/ml|ng\/l|pg\/ml|ug\/l|ug\/dl|u\/l|ui\/l|ui\/ml|u\/ml|ku\/l|kua\/l|mu\/l|miu\/l|mui\/l|mcru\/ml|meq\/l|ml\/min\/1\.73m2|mg\/24h|g\/24h|mmol\/24h|%|g\/dl|g\/l|10\^?[369]\/l|x10\^?[369]\/l|fl|pg)$/.test(u);
  }


  function detectUrineClusterRange(lines) {
    const strong = [
      /PESO SPECIFICO/i, /DENSIT/i, /NITRIT/i, /UROBILINOG/i,
      /CHETON/i, /CELLULE EPITEL/i, /BATTER/i, /CILINDR/i,
      /CRISTALL/i, /SEDIMENTO/i
    ];

    const hitIndexes = [];

    for (let i = 0; i < lines.length; i++) {
      if (strong.some(re => re.test(lines[i]))) hitIndexes.push(i);
    }

    if (hitIndexes.length < 3) return null;

    return {
      start: Math.max(0, hitIndexes[0] - 4),
      end: Math.min(lines.length - 1, hitIndexes[hitIndexes.length - 1] + 4)
    };
  }

  function extractPaddleTabularResults(reportText) {
    const lines = String(reportText || "")
      .replace(/\r/g, "")
      .split("\n");

    // Sia Paddle sia PDF.js ricostruiscono colonne tramite TAB.
    if (!lines.some(line => line.includes("\t"))) return [];

    const urineSections = SegretarioLab.urinalysisSections(lines);
    const hasExplicitUrinePanel = urineSections.length > 0;
    let inChemistry = false;
    if (!hasExplicitUrinePanel) {
      const inferred = detectUrineClusterRange(lines);
      if (inferred) urineSections.push(inferred);
    }
    const out = [];
    const numberCell = /^[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?$/;
    const proteinPanelRows = new Set(/^S-ELETTROFORESI PROTEICA\b/im.test(reportText)
      ? laboratoryPanelRows(reportText,"PROTIDOGRAMMA") : []);
    let columns = null;

    for (let i = 0; i < lines.length; i++) {
      if (proteinPanelRows.has(i)) continue;
      const rawLine = String(lines[i] || "").trim();
      if (/^(?:CHIMICA CLINICA|BIOCHIMICA(?: CLINICA)?)\s*[:.]?$/i.test(rawLine)) inChemistry = true;
      const inUrine = urineSections.some(section => i >= section.start && i <= section.end);
      if (inUrine || /^(?:EMATOLOGIA|EMOCROMO|IMMUNOLOGIA)\b/i.test(rawLine)) inChemistry = false;
      if (rawLine.startsWith("=== PAGINA ") || /^(?:CHIMICA CLINICA|EMATOLOGIA|IMMUNOLOGIA)\s*[:.]?$/i.test(rawLine)) columns = null;
      if (!rawLine.includes("\t")) continue;

      const cells = rawLine.split(/\t+/).map(cell => cell.trim())
        .filter(cell => cell && !/^(?:[*+!↑↓]+|[HL])$/i.test(cell));
      if (cells.length < 3) continue;

      const headings = cells.map(normalizeExamName);
      const unitColumn = headings.findIndex(h => /^(?:UNITA(?: DI MISURA)?|U M|UM|U D M)$/.test(h));
      if (unitColumn >= 0 && headings.some(h => /RISULTAT|ESITO|VALORE|PRECEDENT|RIFERIMENTO|INTERVALLO/.test(h))) {
        const values = headings.map((h, j) => /^(?:RISULTAT[OI]|ESITO|VALORE)(?: ATTUALE)?$/.test(h) ? j : -1).filter(j => j >= 0);
        columns = {
          count: cells.length, unit: unitColumn, value: values.length === 1 ? values[0] : -1,
          label: headings.findIndex(h => /^(?:ESAM[EI]|ANALITA|ANALISI|COSTITUENTE|PARAMETRO|DESCRIZIONE)$/.test(h)),
          range: headings.findIndex(h => /INTERVALLO|RIFERIMENTO/.test(h))
        };
        continue;
      }

      let unitIndex, valueIndex, label, tail;
      if (columns) {
        // Una cella mancante può spostare il precedente o il limite nella colonna del risultato.
        if (cells.length !== columns.count || columns.value < 1 ||
            !isLikelyLabUnitToken(cells[columns.unit]) || !numberCell.test(cells[columns.value])) continue;
        unitIndex = columns.unit;
        valueIndex = columns.value;
        label = cells[columns.label >= 0 ? columns.label : 0];
        tail = cells[columns.range] || "";
      } else {
        unitIndex = cells.findIndex((cell, j) => j > 0 && isLikelyLabUnitToken(cell));
        if (unitIndex < 2) continue;
        valueIndex = cells.slice(0, unitIndex).findLastIndex(cell => numberCell.test(cell));
        if (valueIndex < 1) continue;
        label = cells.slice(0, valueIndex).join(" ");
        tail = cells.slice(unitIndex + 1).join(" ");
      }
      label = label.replace(/^[*+!↑↓]+\s*|^[HL]\s+/i, "").trim();

      if (!label || getLongReportKind(label)) continue;

      // Dentro il cluster urine non trasformare componenti (es. Glucosio
      // urinario) nella corrispondente prestazione sierica.
      if (
        inUrine && SegretarioLab.detectSpecimen(label) !== "SERUM" &&
        SegretarioLab.isUrineComponentLabel(label)
      ) {
        continue;
      }

      const concept = getExamConcept(label);
      const catalog = matchCatalogForCreation(label);

      if (!concept && !(catalog?.entry && catalog.score >= 900)) continue;

      const value = cells[valueIndex];
      const unit = normalizeOcrDisplayUnit(cells[unitIndex].replace(/\s+crea(?:t(?:inina)?)?\.?$/i, ""));
      const range = !shouldSuppressAutomaticRange(concept)
        ? parseBilateralRangeFromTail(tail) : null;

      if (
        concept &&
        unit &&
        !unitCompatibleWithConcept(concept, unit, label)
      ) {
        continue;
      }

      out.push({
        exam: label,
        value,
        unit,
        ref_min: range?.min || "",
        ref_max: range?.max || "",
        ref_unit: range ? unit : "",
        reference_text: tail || "",
        raw_label: label,
        evidence: rawLine.replace(/\t+/g, " | "),
        _deterministic: true,
        _outsideUrinePanel: hasExplicitUrinePanel && !inUrine && inChemistry && SegretarioLab.detectSpecimen(label) !== "URINE",
        _paddleTabular: true
      });
    }

    return out;
  }

  function extractAouSerologyManualResults(reportText, availableExams) {
    const lines = String(reportText || "").split(/\r?\n/)
      .map(line => line.replace(/\t+/g, " ").replace(/\s+/g, " ").trim());
    const status = "(Negativo|Positivo|Dubbio|Non reattivo|Reattivo)";
    const uniqueValue = expression => {
      const matches = lines.map(line => line.match(expression)).filter(Boolean);
      return matches.length === 1 ? matches[0][1] : "";
    };
    const uniqueTarget = predicate => {
      const matches = (availableExams || []).filter(exam => predicate(normalizeExamName(exam)));
      return matches.length === 1 ? matches[0] : "";
    };
    const manual = [];
    const add = (target, outcome) => {
      if (target && outcome) manual.push({
        text: target,
        reason: `Nel referto: ${outcome}. Esito da riportare manualmente.`,
        _manualQualitativeTarget: target
      });
    };

    const hbs = uniqueValue(new RegExp(`^HBs\\s*Ag\\s+${status}$`, "i"));
    add(uniqueTarget(n => /^VIRUS EPATITE B HBV ANTIGENE HBSAG\b/.test(n)),
      hbs && `HBs Ag ${hbs}`);
    const hcv = uniqueValue(new RegExp(`^Ac\\.?\\s*anti[- ]*HCV\\s*\\(epatite C\\)\\s+${status}$`, "i"));
    add(uniqueTarget(n => /\bHCV\b/.test(n) && /ANTICORPI/.test(n) && !/ANTIGENE/.test(n)),
      hcv && `anti-HCV ${hcv}`);
    const hiv = uniqueValue(new RegExp(`^Ac\\s*anti\\s*-?\\s*HIV\\s*1[- ]2\\s+${status}$`, "i"));
    if (/negativo\s+per\s+Agp24\s+HIV1/i.test(reportText)) {
      add(uniqueTarget(n => /\bHIV\b/.test(n) && /TEST COMBINATO/.test(n) && /P24/.test(n)),
        hiv && `anti-HIV 1-2 ${hiv}; commento Agp24 presente`);
    }
    const treponema = uniqueValue(new RegExp(`^Ac\\s*anti[- ]*Treponema pallidum\\s*\\(IgM\\+IgG\\)\\s+${status}$`, "i"));
    add(uniqueTarget(n => /TREPONEMA PALLIDUM/.test(n) && /ANTICORPI/.test(n)),
      treponema && `anti-Treponema IgM+IgG ${treponema}`);
    const parvoIgm = uniqueValue(new RegExp(`^Ac\\.?\\s*anti[- ]*Parvovirus B19 IgM\\s+${status}$`, "i"));
    add(uniqueTarget(n => /PARVOVIRUS B19/.test(n) && /\bIGM\b/.test(n) && !/\bIGG\b/.test(n)),
      parvoIgm && `Parvovirus B19 IgM ${parvoIgm}`);
    const toxoIgm = uniqueValue(new RegExp(`^Ac\\s*anti[- ]*Toxoplasma gondii IgM\\s+${status}$`, "i"));
    const toxoIgg = uniqueValue(/^Ac\s*anti[- ]*Toxoplasma gondii IgG\s+([<>≤≥]?\s*\d+(?:[.,]\d+)?\s+UI\/mL)\b/i);
    add(uniqueTarget(n => /TOXOPLASMA/.test(n) && /\bIGG\b/.test(n) && /\bIGM\b/.test(n)),
      toxoIgm && toxoIgg && `Toxoplasma IgM ${toxoIgm}; IgG ${toxoIgg}`);
    return manual;
  }

  function resultIdentityForOverride(item) {
    const label = cleanModelLabLabel(
      `${item?.raw_label || ""} ${item?.exam || ""}`
    );

    const concept = getExamConcept(label);
    if (concept) return `CONCEPT:${concept}`;

    const catalog = matchCatalog(label);
    if (catalog?.entry?.code) {
      return `CATALOG:${catalog.entry.code}`;
    }

    return "";
  }

  function applyDeterministicResultOverrides(rawResults, deterministicResults) {
    if (!deterministicResults?.length) return rawResults;

    const identities = new Set(
      deterministicResults
        .map(resultIdentityForOverride)
        .filter(Boolean)
    );

    const kept = rawResults.filter(item => {
      const identity = resultIdentityForOverride(item);
      return !identity || !identities.has(identity);
    });

    return [...kept, ...deterministicResults];
  }

  function countReportTerms(reportText, terms) {
    const n = normalizeExamName(reportText);
    return terms.reduce(
      (count, term) =>
        count + (n.includes(normalizeExamName(term)) ? 1 : 0),
      0
    );
  }

  function reportContainsLongReportCluster(reportText, kind) {
    if (kind === "EMOCROMO") {
      const n = normalizeExamName(reportText);
      if ((n.includes("EMOCROMOCITOMETRICO") || /^\s*EMOCROMO(?: COMPLETO(?: CON FORMULA)?)?\s*:?\s*$/im.test(reportText)) &&
          countReportTerms(reportText,
            ["LEUCOCITI", "ERITROCITI", "EMOGLOBINA", "EMATOCRITO", "PIASTRINE", "VOLUME CELLULARE MEDIO", "VOLUME MEDIO GLOBULARE"]) >= 5) return true;
      const strong = [
        "WBC", "RBC", "HGB", "HCT", "MCV", "MCH",
        "MCHC", "PLT", "RDW", "NEUTROFILI", "LINFOCITI"
      ];
      return countReportTerms(reportText, strong) >= 5;
    }

    if (kind === "URINE") {
      const lines = String(reportText || "").split(/\r?\n/);
      if (SegretarioLab.urinalysisSections(lines).some(({start, end}) =>
        lines.slice(start + 1, end + 1).some(line =>
          SegretarioLab.isUrineComponentLabel(line.split("\t")[0]) && /\t\s*[<>≤≥]?\s*\d/.test(line)))) return true;
      const strong = [
        "PESO SPECIFICO", "DENSITA", "NITRITI",
        "UROBILINOGENO", "CORPI CHETONICI",
        "CELLULE EPITELIALI", "BATTERI", "CILINDRI",
        "CRISTALLI", "SEDIMENTO URINARIO"
      ];
      const generic = [
        "PH", "LEUCOCITI", "ERITROCITI",
        "PROTEINE", "ALBUMINA", "GLUCOSIO", "EMOGLOBINA"
      ];
      return (
        countReportTerms(reportText, strong) >= 3 ||
        (
          countReportTerms(reportText, strong) >= 2 &&
          countReportTerms(reportText, generic) >= 3
        )
      );
    }

    return false;
  }

  function genericLongReportSlice(reportText, kind) {
    if (kind === "EMOCROMO") {
      const explicit = extractExplicitCbcSection(reportText);
      if (explicit) return explicit;
    }
    const lines = String(reportText || "")
      .replace(/\r/g, "")
      .split("\n")
      .map(line => line.trim());

    if (!lines.length) return "";

    if (kind === "URINE") {
      const sections = SegretarioLab.urinalysisSections(lines);
      if (sections.length) return sections.map(({start, end}) => {
        const panel = lines.slice(start, end + 1);
        let last = panel.findLastIndex(line => SegretarioLab.isUrineComponentLabel(line));
        if (last < 1) return "";
        while (last + 1 < panel.length && /^(?:[<>≤≥+\d]|negativ|assent|normal)/i.test(panel[last + 1])) last++;
        return panel.slice(0, last + 1).filter(Boolean).join("\n");
      }).filter(Boolean).join("\n");
    }

    const patterns =
      kind === "EMOCROMO"
        ? [
            /\bWBC\b/i, /\bRBC\b/i, /\bHGB\b/i, /\bHCT\b/i,
            /\bMCV\b/i, /\bMCH\b/i, /\bMCHC\b/i, /\bPLT\b/i,
            /NEUTROFIL/i, /LINFOCIT/i, /MONOCIT/i, /EOSINOFIL/i, /BASOFIL/i
          ]
        : kind === "URINE"
          ? [
              /PESO SPECIFICO/i, /\bDENSIT/i, /\bPH\b/i, /NITRIT/i,
              /UROBILINOG/i, /CHETON/i, /CELLULE EPITEL/i, /BATTER/i,
              /CILINDR/i, /CRISTALL/i, /SEDIMENTO/i,
              /LEUCOCIT/i, /ERITROCIT/i, /PROTEIN/i, /ALBUMIN/i,
              /GLUCOS/i, /EMOGLOBIN/i, /BILIRUBIN/i
            ]
          : [];

    const hits = [];
    for (let i = 0; i < lines.length; i++) {
      if (patterns.some(re => re.test(lines[i]))) hits.push(i);
    }

    if (hits.length < (kind === "EMOCROMO" ? 5 : 4)) return "";

    const start = Math.max(0, hits[0] - 2);
    const end = Math.min(lines.length - 1, hits[hits.length - 1] + 2);

    // Evita di copiare mezzo documento se i match sono troppo dispersi.
    if (end - start > 45) {
      return hits
        .map(i => lines[i])
        .filter(Boolean)
        .join("\n")
        .trim();
    }

    return lines
      .slice(start, end + 1)
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  function psaMeasurementNear(lines, index) {
    const unitRe =
      /(µg\/L|μg\/L|ug\/L|ng\/mL|ng\/ml|ng\/L|µg\/mL|ug\/mL)/i;

    for (
      let i = index;
      i <= Math.min(lines.length - 1, index + 6);
      i++
    ) {
      const line = String(lines[i] || "").trim();

      const sameLine = line.match(
        /([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*(µg\/L|μg\/L|ug\/L|ng\/mL|ng\/ml|ng\/L|µg\/mL|ug\/mL)/i
      );

      if (sameLine) {
        return {
          value: sameLine[1].replace(/\s+/g, ""),
          unit: sameLine[2]
        };
      }

      if (
        /^[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?$/.test(line)
      ) {
        const next = String(lines[i + 1] || "").trim();
        if (unitRe.test(next)) {
          return {
            value: line.replace(/\s+/g, ""),
            unit: next.match(unitRe)[1]
          };
        }
      }
    }

    return null;
  }

  function extractPsaReflexData(reportText) {
    const lines = cleanReportLines(reportText);

    let total = null;
    let free = null;
    let ratio = null;

    for (let i = 0; i < lines.length; i++) {
      const line = String(lines[i] || "").trim();
      const n = normalizeExamName(line);

      const mentionsPsa =
        /\\bPSA\\b/.test(n) ||
        n.includes("ANTIGENE PROSTATICO SPECIFICO");

      if (!mentionsPsa) continue;

      const isFree =
        n.includes("LIBERO") ||
        n.includes("FREE") ||
        /\\bFPSA\\b/.test(n) ||
        /\\bF PSA\\b/.test(n);

      const isRatio =
        n.includes("RAPPORTO") ||
        n.includes("RATIO") ||
        n.includes("FPSA PSA") ||
        n.includes("FREE PSA TOTAL PSA");

      if (isRatio) {
        const ratioInline =
          line.match(/([+-]?\d+(?:[.,]\d+)?)\s*%/);

        if (ratioInline) {
          ratio = {
            value: ratioInline[1],
            unit: "%"
          };
        } else {
          for (
            let j = i;
            j <= Math.min(lines.length - 1, i + 4);
            j++
          ) {
            const m = String(lines[j] || "")
              .match(/([+-]?\d+(?:[.,]\d+)?)\s*%/);

            if (m) {
              ratio = {
                value: m[1],
                unit: "%"
              };
              break;
            }
          }
        }
        continue;
      }

      const measurement = psaMeasurementNear(lines, i);
      if (!measurement) continue;

      if (isFree) {
        if (!free) free = measurement;
      } else {
        // "PSA totale", "PSA", "Antigene prostatico specifico":
        // se non è esplicitamente libero viene considerato PSA totale.
        if (!total) total = measurement;
      }
    }

    return { total, free, ratio };
  }

  function normalizePsaDisplayUnit(unit) {
    const u = normalizeUnit(unit);

    if (u === "ug/l") return "µg/L";
    if (u === "ug/ml") return "µg/mL";
    if (u === "ng/ml") return "ng/mL";
    if (u === "ng/l") return "ng/L";

    return String(unit || "").trim();
  }

  function buildPsaReflexLongReportFromRawResults(
    rawResults,
    reportText = ""
  ) {
    let total = null;
    let free = null;

    const normalizedCandidates = [];

    for (const item of rawResults || []) {
      const rawValue = String(item?.value || "").trim();

      if (
        !/^[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?$/.test(rawValue)
      ) {
        continue;
      }

      const label =
        `${item?.raw_label || ""} ${item?.exam || ""}`;

      const concept = getExamConcept(label);

      if (
        concept !== "PSA_TOTAL" &&
        concept !== "PSA_FREE"
      ) {
        continue;
      }

      const unit = String(item?.unit || "").trim();

      if (
        unit &&
        !unitCompatibleWithConcept(concept, unit, label)
      ) {
        continue;
      }

      const candidate = {
        value: rawValue.replace(/^[<>≤≥]\s*/, ""),
        unit: normalizePsaDisplayUnit(unit),
        concept,
        evidence:
          String(item?.evidence || label).trim()
      };

      normalizedCandidates.push(candidate);

      if (concept === "PSA_FREE" && !free) {
        free = candidate;
      }

      if (concept === "PSA_TOTAL" && !total) {
        total = candidate;
      }
    }

    // Se il parser strutturato ha trovato entrambi, questa è la fonte
    // preferita: evita di rileggere il testo e scambiare PSA totale/libero.
    if (total && free) {
      const lines = [
        `PSA totale: ${total.value}${total.unit ? " " + total.unit : ""}`,
        `PSA libero: ${free.value}${free.unit ? " " + free.unit : ""}`
      ];

      // Il rapporto resta riportato solo se è esplicitamente presente
      // nel referto originale; non viene calcolato.
      const fromText = extractPsaReflexData(reportText);

      if (fromText?.ratio) {
        lines.push(
          `Rapporto fPSA/PSA: ${fromText.ratio.value} ${fromText.ratio.unit}`
        );
      }

      return {
        text: lines.join("\\n"),
        total,
        free,
        candidates: normalizedCandidates
      };
    }

    // Fallback al parser testuale già esistente.
    const fallbackText =
      buildPsaReflexLongReport(reportText);

    return {
      text: fallbackText || "",
      total,
      free,
      candidates: normalizedCandidates
    };
  }

  function buildPsaReflexLongReport(reportText) {
    const data = extractPsaReflexData(reportText);

    if (!data.total || !data.free) return "";

    const lines = [
      `PSA totale: ${data.total.value} ${normalizePsaDisplayUnit(data.total.unit)}`,
      `PSA libero: ${data.free.value} ${normalizePsaDisplayUnit(data.free.unit)}`
    ];

    // Il rapporto viene riportato solo se esiste già nel referto:
    // non viene calcolato/inventato dall'estensione.
    if (data.ratio) {
      lines.push(
        `Rapporto fPSA/PSA: ${data.ratio.value} ${data.ratio.unit}`
      );
    }

    return lines.join("\\n");
  }

  function reportReallyContainsLongReportKind(reportText, kind) {
    const n = normalizeExamName(reportText);

    if (kind === "TOXO_PAIR" || kind === "CMV_PAIR") {
      const marker = kind === "TOXO_PAIR" ? /TOXOPLASMA/i : /CITOMEGALOVIRUS|\bCMV\b/i;
      const rows = String(reportText || "").split(/\r?\n/).filter(line => marker.test(line));
      return rows.some(line => /\bIgG\b/i.test(line) && /\d[.,]?\d*/.test(line)) &&
        rows.some(line => /\bIgM\b/i.test(line) && /\d[.,]?\d*/.test(line));
    }

    if (kind === "COOMBS_INDIRECT") {
      return /(?:TEST DI COOMBS INDIRETTO|COOMBS INDIRETTO)[^\n]*\b(?:NEGATIV[OA]|POSITIV[OA])\b/i.test(reportText);
    }

    if (kind === "URINE_CULTURE") {
      return /(?:ESAME COLTURALE|COLTURA URINE)[^\n]*\b(?:NESSUNO SVILUPPO|NEGATIV[OA]|POSITIV[OA]|SVILUPPO|CRESCITA)\b/i.test(reportText);
    }

    if (kind === "IGE_SPECIFICHE") {
      return (
        (n.includes("DOSAGGIO IGE SPECIFICHE ALLERGOLOGICHE") &&
          /\bS\s*-\s*[A-Z]\d+\s*-/i.test(reportText)) ||
        (n.includes("DIAG ALLERGOLOGICA IGE SPECIFICHE") &&
          /^\s*[a-z]\d{1,3}\s+[^\n]*?kUa\s*\/\s*L\b/im.test(reportText))
      );
    }

    if (kind === "EMOCROMO") {
      return (
        n.includes("EMOCROM") ||
        n.includes("EMOCITOMETRICO") ||
        n.includes("PROFILO EMATOLOGICO") ||
        reportContainsLongReportCluster(reportText, "EMOCROMO")
      );
    }

    if (kind === "URINE") {
      return (
        n.includes("ESAME URINE") ||
        n.includes("PROFILO URINARIO") ||
        n.includes("ESAME CHIMICO FISICO URINE") ||
        n.includes("ESAME CITOFLUORIMETRICO E MICROSCOPICO URINE") ||
        reportContainsLongReportCluster(reportText, "URINE")
      );
    }

    if (kind === "PROTIDOGRAMMA") {
      return n.includes("PROTIDOGRAM") || n.includes("PROFILO PROTEICO") || (n.includes("ELETTROFORESI") && n.includes("PROTEIN"));
    }

    if (kind === "TIPIZZAZIONE_LINFOCITARIA") {
      return (
        (/\bCITOFLUORIMETRIA\b/.test(n) && /\bCD3\b/.test(n) && /\bCD(?:4|8)\b/.test(n) && n.includes("LINFOCITI")) ||
        n.includes("IMMUNOFENOTIP") ||
        n.includes("TBNK") ||
        n.includes("TIPIZZAZIONE LINFOCIT")
      );
    }

    if (kind === "TIPIZZAZIONE_MONOCLONALE") {
      return (
        n.includes("TIPIZZAZIONE COMPONENTI MONOCLONALI") ||
        n.includes("TIPIZZAZIONE DELLE COMPONENTI MONOCLONALI") ||
        n.includes("TEST DI IMMUNOSOTTRAZIONE")
      );
    }

    if (kind === "BENCE_JONES") {
      return (
        n.includes("BENCE JONES") ||
        n.includes("PROTEINURIA DI BENCE JONES") ||
        n.includes("CATENE LEGGERE LIBERE MONOCLONALI")
      );
    }

    if (kind === "ANA") {
      return (
        n.includes("ANTICORPI ANTI NUCLEO") ||
        n.includes("IFI SU CELL HEP2") ||
        n.includes("DEBOLE POSITIVO")
      );
    }

    if (kind === "ENA") {
      return (
        n.includes("ANTICORPI ANTI ENA") ||
        n.includes("CTD SCREENING")
      );
    }

    if (kind === "PSA_REFLEX") {
      const psa = extractPsaReflexData(reportText);

      if (psa.total && psa.free) return true;

      const n = normalizeExamName(reportText);
      const hasTotal =
        n.includes("PSA TOTALE") ||
        n.includes("PSA TOTAL") ||
        n.includes("ANTIGENE PROSTATICO SPECIFICO TOTALE");

      const hasFree =
        n.includes("PSA LIBERO") ||
        n.includes("FREE PSA") ||
        n.includes("FPSA");

      return hasTotal && hasFree;
    }

    return false;
  }

  function cleanRejectedItems(items, reportText, extraction) {
    const nReport = normalizeExamName(reportText);
    const longKinds = new Set(
      (extraction.longReports || []).map(x => x.kind)
    );
    const acrInUrineReport = (extraction.longReports || []).some(x =>
      x.kind === "URINE" && /Rapporto\s+Alb\s*\/\s*Cre|\bRAC\b/i.test(x.text || "")
    );

    const acceptedConcepts = new Set();

    for (const item of extraction.results || []) {
      const c = getExamConcept(
        `${item?.exam || ""} ${item?.raw_label || ""}`
      );
      if (c) acceptedConcepts.add(c);
    }

    for (const item of extraction.uncertain || []) {
      const c = getExamConcept(item?.text || "");
      if (c) acceptedConcepts.add(c);
    }

    const out = [];
    const seen = new Set();

    for (const item of items || []) {
      const label = cleanModelLabLabel(
        `${item?.raw_label || ""} ${item?.exam || ""}`
      );
      const value = String(item?.value || "").trim();
      const n = normalizeExamName(label);

      if (!n) continue;

      // Marcatori Lxx esistono solo nel prompt numerato per Qwen, non nel referto.
      if (/\bL\d+\b/i.test(`${item?.raw_label || ""} ${item?.exam || ""} ${value}`)) {
        continue;
      }

      // Righe di range/categorie, non esami.
      if (
        /\b(FASE FOLLICOLARE|FASE LUTEINICA|POSTMENOPAUSA|PICCO META CICLO|UOMINI|DONNE|ANNI)\b/.test(n)
      ) {
        continue;
      }

      const longKind = getLongReportKind(label);
      if (longKind && longKinds.has(longKind)) continue;

      if (isLongReportComponent(label, longKinds)) continue;

      const concept = getExamConcept(label);
      if (concept === "ACR" && acrInUrineReport) continue;
      if (concept && acceptedConcepts.has(concept)) continue;

      // Se Qwen ha inventato una voce partendo dalla lista Grid e il nome non
      // compare realmente nel referto, non mostrarla come errore rosso.
      const tokens = significantTokens(label);
      if (tokens.length) {
        const present = tokens.filter(t => nReport.includes(t)).length;
        const coverage = present / tokens.length;
        if (coverage < 0.5) continue;
      }

      const key = normalizeExamName(
        `${item?.exam || ""} ${item?.raw_label || ""} ${value}`
      );
      if (seen.has(key)) continue;
      seen.add(key);

      out.push(item);
    }

    return out;
  }

  function isLongReportComponent(text, detectedKinds) {
    const n = normalizeExamName(text);
    const specimen = detectSpecimen(text);

    if (detectedKinds.has("IGE_SPECIFICHE") &&
        /(?:^|\s)(?:S\s+)?[A-Z]\d+\s+[A-Z]/.test(n)) return true;

    // HbA1c contiene la parola "EMOGLOBINA", ma NON è una componente
    // dell'emocromo. Senza questa esclusione veniva assorbita nel
    // referto lungo e non raggiungeva mai il resolver/catalogo.
    if (
      getExamConcept(n) === "HBA1C" ||
      n.includes("EMOGLOBINA GLICATA") ||
      n.includes("EMOGLOBINA GLICOSILATA")
    ) {
      return false;
    }

    if (detectedKinds.has("EMOCROMO")) {
      if (looksLikeSerologyText(text)) return false;
      const cbcPatterns = [
        "GLOBULI BIANCHI", "WBC", "LEUCOCITI",
        "GLOBULI ROSSI", "RBC", "ERITROCITI",
        "EMOGLOBINA", "HGB", "HB ",
        "EMATOCRITO", "HCT", "PIASTRINE", "PLT",
        "MCV", "MCH", "MCHC", "RDW", "MPV",
        "VOLUME GLOBULARE MEDIO", "VOLUME MEDIO GLOBULARE", "CONTENUTO MEDIO EMOGLOBINA",
        "CONCENTRAZIONE MEDIA EMOGLOBINA",
        "NEUTROFILI", "LINFOCITI", "MONOCITI",
        "EOSINOFILI", "BASOFILI", "GRANULOCITI IMMATURI", "ERITROBLASTI"
      ];

      if (cbcPatterns.some(x => n.includes(x))) return true;
    }

    if (detectedKinds.has("PSA_REFLEX")) {
      if (
        /\bPSA\b/.test(n) ||
        n.includes("ANTIGENE PROSTATICO SPECIFICO")
      ) {
        return true;
      }
    }

    if (detectedKinds.has("URINE")) {
      // Non assorbire esami urinari autonomi (es. microalbuminuria/ACR
      // o creatinina urinaria) dentro l'esame urine completo.
      const autonomousUrine =
        n.includes("MICROALBUMINURIA") ||
        n.includes("ALBUMINURIA") ||
        n.includes("ACR") ||
        n.includes("CREATININA");

      const urinePatterns = [
        "DENSITA", "PESO SPECIFICO", "CORPI CHETONICI",
        "UROBILINOGENO", "NITRITI", "ESTERASI LEUCOCITARIA",
        "SEDIMENTO URINARIO", "ANALISI DEL SEDIMENTO",
        "CELLULE EPITELIALI", "CILINDRI", "CRISTALLI",
        "BATTERI", "PH", "GLUCOSIO", "ALBUMINA",
        "PROTEINE", "EMOGLOBINA"
      ];

      if (
        !autonomousUrine &&
        specimen !== "SERUM" &&
        urinePatterns.some(x => n.includes(x))
      ) {
        return true;
      }
    }

    if (detectedKinds.has("PROTIDOGRAMMA")) {
      const protoPatterns = [
        "PROTEINE TOTALI",
        "ALFA 1", "ALFA1", "ALFA 2", "ALFA2",
        "BETA 1", "BETA1", "BETA 2", "BETA2",
        "GAMMA GLOBUL", "RAPPORTO A G", "RAPPORTO AG",
        "ALBUMINA GLOBULINE"
      ];

      if (protoPatterns.some(x => n.includes(x)) && !n.includes("MICROGLOBULINA")) return true;
    }

    if (detectedKinds.has("TIPIZZAZIONE_LINFOCITARIA")) {
      const lymphPatterns = [
        "CD3", "CD4", "CD8", "CD19", "CD20",
        "CD16", "CD56", "T LINFOC", "B LINFOC",
        "CELLULE NK", "NATURAL KILLER", "CD4 CD8"
      ];

      if (lymphPatterns.some(x => n.includes(x))) return true;
    }

    if (detectedKinds.has("TIPIZZAZIONE_MONOCLONALE")) {
      if (
        n.includes("IMMUNOSOTTRAZIONE") ||
        n.includes("IMMUNOFISSAZIONE") ||
        (n.includes("TIPIZZAZIONE") && n.includes("MONOCLONAL"))
      ) return true;
    }

    if (detectedKinds.has("BENCE_JONES")) {
      if (
        n.includes("BENCE JONES") ||
        n.includes("ANTI CATENA LEGG LIBERA") ||
        n.includes("CATENE LEGGERE LIBERE MONOCLONALI")
      ) return true;
    }

    return false;
  }

  function valuesClinicallyEquivalent(a, b, concept) {
    if (sameNumericValue(a, b)) return true;

    const x = parseItalianNumber(a);
    const y = parseItalianNumber(b);

    if (x === null || y === null) return false;

    if (concept === "HBA1C") {
      return Math.abs(x - y) <= 1.1;
    }

    if (concept === "CREATININE") {
      return Math.abs(x - y) <= 0.03;
    }

    if (concept === "VITAMIN_D") {
      return Math.abs(x - y) <= 1.0;
    }

    if (concept === "BILIRUBIN_TOTAL") {
      return Math.abs(x - y) <= 0.03;
    }

    if (concept === "GLUCOSE") {
      return Math.abs(x - y) <= 1.0;
    }

    if (
      ["CHOLESTEROL_TOTAL", "HDL", "LDL", "TRIGLYCERIDES"].includes(concept)
    ) {
      return Math.abs(x - y) <= 1.1;
    }

    if (concept === "IRON") {
      return Math.abs(x - y) <= 1.0;
    }

    return false;
  }

  function chooseBestEquivalentItem(items) {
    // Preferisce la rappresentazione già nell'unità desiderata,
    // evitando conversioni quando il laboratorio riporta entrambe.
    return (
      items.find(item => !item.converted && PREFERRED_UNITS[item.concept]) ||
      items.find(item => item.rangeAvailable) ||
      items[0]
    );
  }

  function dedupeRecognizedNotInGrid(items) {
    const groups = new Map();

    for (const item of items || []) {
      const concept = getExamConcept(
        `${item.catalogName || ""} ${item.raw_label || ""} ${item.exam || ""}`
      );

      const key =
        item.catalogCode ||
        normalizeExamName(
          item.catalogName ||
          item.raw_label ||
          item.exam ||
          Math.random()
        );

      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...item, _concept: concept });
    }

    const output = [];

    for (const group of groups.values()) {
      let chosen = group[0];

      // Quando il laboratorio riporta HbA1c sia in % sia in mmol/mol,
      // mostra una sola voce gialla e preferisci IFCC mmol/mol.
      if (group.some(x => x._concept === "HBA1C")) {
        chosen =
          group.find(x =>
            normalizeUnit(x.unit).includes("mmol/mol")
          ) ||
          group.find(x =>
            normalizeExamName(x.raw_label || "").includes("IFCC")
          ) ||
          group[0];
      }

      delete chosen._concept;
      output.push(chosen);
    }

    return output;
  }

  function resolveLongReportEntry(kind, examHint, availableExams) {
    if (examHint) {
      const direct = resolveExamName(examHint);

      if (
        direct.success &&
        getLongReportKind(direct.exam) === kind
      ) {
        return {
          success: true,
          exam: direct.exam,
          method: direct.method
        };
      }
    }

    const candidates = availableExams.filter(
      exam => getLongReportKind(exam) === kind
    );

    if (candidates.length === 1) {
      return {
        success: true,
        exam: candidates[0],
        method: "long_report_kind"
      };
    }

    return {
      success: false,
      reason: candidates.length > 1 ? "ambiguous" : "not_found",
      candidates
    };
  }

  function cleanModelLabLabel(text) {
    let s = String(text ?? "").trim();
    s = s.replace(/^\[?L\d+\]?\s*/i, "");

    // Alcuni PDF tabellari fanno finire il valore davanti all'etichetta.
    // Esempio: "46 EMOGLOBINA GLICATA (HbA1c - IFCC)".
    s = s.replace(
      /^[+-]?\d+(?:[.,]\d+)?\s*(?:%|mmol\s*\/\s*mol|mg\s*\/\s*dL|mg\s*\/\s*L|g\s*\/\s*L|U\s*\/\s*L|ng\s*\/\s*mL|pg\s*\/\s*mL)?\s+(?=[A-Za-zÀ-ÿ])/i,
      ""
    );

    return s.trim();
  }

  function isHbA1cLabel(text) {
    const n = normalizeExamName(text);
    return (
      n.includes("HBA1C") ||
      (n.includes("HBALC") && n.includes("IFCC")) ||
      n.includes("EMOGLOBINA GLICATA") ||
      n.includes("EMOGLOBINA GLICOSILATA")
    );
  }

  function isHbA1cAuxiliaryLine(text) {
    if (isHbA1cLabel(text)) return false;
    const n = normalizeExamName(text);
    return n.includes("HB TOTALE") || n.includes("HBTOTALE");
  }

  function parseExplicitReportDateText(reportText) {
    const text = String(reportText ?? "");
    const labels = [
      "DATA\\s+(?:DEL\\s+)?REFERTO",
      "REFERTO\\s+DEL",
      "DATA\\s+(?:DI\\s+)?REFERTAZIONE",
      "REFERTATO(?:\\s+IL)?",
      "DATA\\s+(?:DI\\s+)?VALIDAZIONE",
      "VALIDATO(?:\\s+IL)?",
      "DATA\\s+(?:DI\\s+)?FIRMA",
      "FIRMATO(?:\\s+IL)?",
      "DATA\\s+(?:DI\\s+)?EMISSIONE",
      "EMESSO(?:\\s+IL)?",
      "DATA\\s+(?:DI\\s+)?RILASCIO"
    ].join("|");

    const re = new RegExp(
      `(?:${labels})\\s*[:\\-]?\\s*(\\d{1,2}[\\/.\\-]\\d{1,2}[\\/.\\-](?:\\d{4}|\\d{2}))`,
      "gi"
    );

    const matches = [];
    let m;

    while ((m = re.exec(text)) !== null) {
      const raw = m[1];
      const p = raw.split(/[\/.\-]/).map(Number);
      if (p.length !== 3) continue;
      let [d, mo, y] = p;
      if (y < 100) y += 2000;
      const iso = `${String(y).padStart(4,"0")}-${String(mo).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
      if (!normalizeDateValue(iso)) continue;
      matches.push({ date: iso, evidence: m[0].replace(/\s+/g," ").trim() });
    }

    // A signature timestamp can precede the label in geometrically reconstructed PDFs.
    for (const line of text.split(/\r?\n/)) {
      const release = line.match(/^\s*Rilasciato\s*:\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})[ \t]+\d{1,2}[:.]\d{2}\s*$/i);
      if (release) {
        const date = normalizeDateValue(release[1]);
        if (date) matches.push({date, evidence:line.trim()});
      }
      if (!/Referto\s+firmato|Firmato\s+(?:digitalmente|da)|Data\s+firma/i.test(line)) continue;
      const stamp=line.match(/^\s*(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})\s+\d{1,2}[:.]\d{2}\b/);
      if (!stamp) continue;
      const [d,mo,y]=stamp[1].split(/[/.\-]/).map(Number);
      const iso=String(y)+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0');
      if (normalizeDateValue(iso)) matches.push({date:iso,evidence:line.trim()});
    }
    const unique = [...new Set(matches.map(x => x.date))];
    if (unique.length === 1) {
      return matches.find(x => x.date === unique[0]);
    }
    return { date: "", evidence: "", ambiguous: unique };
  }

  function reportDateEvidenceIsExplicit(evidence) {
    const n = normalizeExamName(evidence);
    return (
      n.includes("DATA REFERTO") ||
      n.includes("REFERTAZ") ||
      n.includes("VALIDAZ") ||
      n.includes("DATA FIRMA") ||
      n.includes("FIRMATO") ||
      n.includes("EMISSION") ||
      n.includes("EMESSO") ||
      /^(?:DATA (?:DI )?RILASCIO|RILASCIATO \d{1,2})\b/.test(n)
    );
  }

  function extractHbA1cFallback(reportText) {
    const lines = String(reportText ?? "").replace(/\r/g, "").split("\n");
    const candidates = [];

    for (let i = 0; i < lines.length; i++) {
      if (!isHbA1cLabel(lines[i])) continue;

      const measured = lines[i].match(/^([^\t]+)\t(\d+(?:[.,]\d+)?)\s*\*?\s+(mmol\/mol)\s+(\d+(?:[.,]\d+)?)\s*[-–]\s*(\d+(?:[.,]\d+)?)\s*$/i);
      if (measured) candidates.push({exam:"EMOGLOBINA GLICATA (HbA1c)",raw_label:measured[1],
        value:normalizeValueString(measured[2]),unit:measured[3],ref_min:measured[4],ref_max:measured[5],
        ref_unit:measured[3],evidence:lines[i]});

      // Caso frequente di PDF tabellare: valore prima dell'etichetta IFCC.
      const leading = lines[i].match(/^\s*(\d{1,3}(?:[.,]\d+)?)\s+.*(?:HBA1C|EMOGLOBINA\s+GLICATA).*IFCC/i);
      if (leading) {
        candidates.push({
          exam: "EMOGLOBINA GLICATA (HbA1c)",
          value: normalizeValueString(leading[1]),
          unit: "mmol/mol",
          ref_min: "",
          ref_max: "",
          ref_unit: "",
          raw_label: lines[i].split("\t")[0].trim()
        });
      }

      const from = Math.max(0, i - 3);
      const to = Math.min(lines.length - 1, i + 3);

      for (let j = from; j <= to; j++) {
        const line = lines[j];
        const re = /(\d{1,3}(?:[.,]\d+)?)\s*(?:\*\s*)?(mmol\s*\/\s*mol|%)/gi;
        let m;
        while ((m = re.exec(line)) !== null) {
          candidates.push({
            exam: "EMOGLOBINA GLICATA (HbA1c)",
            value: normalizeValueString(m[1]),
            unit: m[2].replace(/\s+/g, ""),
            ref_min: "",
            ref_max: "",
            ref_unit: "",
            raw_label: lines[i].split("\t")[0].trim()
          });
        }
      }
    }

    return (
      candidates.find(x => x.evidence && x.ref_min && x.ref_max) ||
      candidates.find(x => normalizeUnit(x.unit).includes("mmol/mol")) ||
      candidates.find(x => normalizeUnit(x.unit) === "%") ||
      null
    );
  }

  function normalizeLongReportSourceChunks(chunks) {
    const seen = new Set();
    const lines = [];

    for (const chunk of chunks || []) {
      for (const rawLine of String(chunk ?? "").replace(/\r/g, "").split("\n")) {
        const line = rawLine.trimEnd();
        const key = normalizeExamName(line);
        if (!key) {
          if (lines.length && lines[lines.length - 1] !== "") lines.push("");
          continue;
        }
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(line);
      }
    }

    return lines.join("\n").trim();
  }

  function parseLongReportPlainResponse(content) {
    const clean = String(content ?? "")
      .replace(/```(?:text)?/gi, "")
      .replace(/```/g, "")
      .trim();

    const start = clean.indexOf("BEGIN_LONG_REPORT");
    const end = clean.lastIndexOf("END_LONG_REPORT");

    if (start >= 0 && end > start) {
      return normalizeLongReportText(
        clean.slice(start + "BEGIN_LONG_REPORT".length, end)
      );
    }

    return "";
  }

  async function extractLongReportPlainText(kind, sourceText, progressCallback = null) {
    const label = longReportKindLabel(kind);
    const specific = {
      EMOCROMO:
        "Includi SOLO emocromo e formula: WBC/leucociti, RBC/eritrociti, Hb/Hgb, Hct, MCV, MCH, MCHC, RDW, PLT/piastrine, MPV, neutrofili, linfociti, monociti, eosinofili, basofili e valori assoluti. ESCLUDI tassativamente HbA1c/emoglobina glicata, glucosio e altri esami biochimici.",
      URINE:
        "Includi SOLO esame urine completo e sedimento. ESCLUDI microalbuminuria/ACR e creatinina urinaria autonome.",
      PROTIDOGRAMMA:
        "Includi SOLO protidogramma/elettroforesi proteica e relative frazioni.",
      TIPIZZAZIONE_LINFOCITARIA:
        "Includi SOLO tipizzazione/immunofenotipizzazione T/B/NK e relativi CD/rapporti.",
      PSA_REFLEX:
        "Includi SOLO PSA totale e PSA libero/fPSA. Includi il rapporto fPSA/PSA soltanto se è esplicitamente presente nel referto. Non calcolarlo."
    }[kind] || "";

    const prompt = `
Estrai dal testo seguente esclusivamente il referto lungo di tipo: ${label}.
${specific}

REGOLE:
- non fare diagnosi e non interpretare;
- non inventare valori;
- mantieni nomi, valori, unità e range presenti nel testo;
- una riga per parametro quando possibile;
- non includere date storiche o altri esami;
- nessun markdown e nessun commento.

Rispondi ESATTAMENTE così:
BEGIN_LONG_REPORT
<solo il referto richiesto>
END_LONG_REPORT

TESTO:
${sourceText}
`;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const content = await ollamaChat(
        [{ role: "user", content: prompt }],
        progressCallback,
        attempt === 1 ? 2200 : 3200,
        null
      );

      const parsed = parseLongReportPlainResponse(content);
      if (parsed && parsed.split("\n").filter(Boolean).length >= 3) {
        return parsed;
      }
    }

    return "";
  }

  function resolveReportDateCandidates(candidates, uncertain) {
    const normalized = [];

    for (const item of candidates) {
      const iso = normalizeDateValue(item?.date);
      if (!iso) continue;
      normalized.push({
        date: iso,
        evidence: String(item?.evidence ?? "").trim()
      });
    }

    const uniqueDates = [...new Set(normalized.map(x => x.date))];

    if (uniqueDates.length === 1) {
      const chosen = normalized.find(x => x.date === uniqueDates[0]);
      return {
        date: uniqueDates[0],
        evidence: chosen?.evidence || ""
      };
    }

    if (uniqueDates.length > 1) {
      uncertain.push({
        text: "Data del referto",
        reason:
          "Sono state rilevate più possibili date di refertazione: " +
          uniqueDates.map(formatDateForGrid).join(", ") +
          ". La colonna Data esito non verrà modificata."
      });
    }

    return { date: "", evidence: "" };
  }




  function chooseResolutionForModelResult(aiExam, rawLabel, unit) {
    const rawConcept = getExamConcept(rawLabel);
    if (rawConcept === "EGFR" || SegretarioLab.isTshReflexLabel(rawLabel)) aiExam = rawLabel;
    const aiConcept = getExamConcept(aiExam);

    // v0.9.2: se l'etichetta originale contiene una matrice esplicita
    // (U-/P-/S-/B-), questa ha priorità sul nome normalizzato.
    // Evita, ad esempio, che U-GLUCOSIO venga associato a GLUCOSIO [S].
    const rawSpecimen = detectSpecimen(rawLabel);
    const aiSpecimen = detectSpecimen(aiExam);

    if (rawSpecimen) {
      const rawResolution = resolveExamName(rawLabel);

      if (
        rawResolution.success ||
        rawResolution.reason === "known_not_in_grid"
      ) {
        const resolvedExamConcept =
          rawResolution.success
            ? getExamConcept(rawResolution.exam)
            : null;

        // Non permettere che una frazione bilirubinica (diretta/indiretta)
        // venga risolta sulla prestazione BILIRUBINA REFLEX/TOTALE.
        // Più in generale, se il concetto dell'etichetta originale è noto,
        // deve essere coerente con quello della prestazione Eumed scelta.
        if (
          rawResolution.success &&
          rawConcept &&
          resolvedExamConcept &&
          rawConcept !== resolvedExamConcept
        ) {
          return {
            resolution: {
              success: false,
              reason: "concept_mismatch",
              candidates: []
            },
            preferredQuery: rawLabel,
            concept: rawConcept,
            mismatch: true
          };
        }

        const rawResolvedConcept =
          rawConcept || resolvedExamConcept;

        if (
          rawResolvedConcept &&
          unit &&
          !unitCompatibleWithConcept(rawResolvedConcept, unit, rawLabel, rawResolution.exam)
        ) {
          return {
            resolution: {
              success: false,
              reason: "unit_mismatch",
              candidates: []
            },
            preferredQuery: rawLabel,
            concept: rawResolvedConcept,
            mismatch: true
          };
        }

        return {
          resolution: rawResolution,
          preferredQuery: rawLabel,
          concept: rawResolvedConcept,
          mismatch: !!aiSpecimen && rawSpecimen !== aiSpecimen
        };
      }

      // Una voce urinaria che non ha una prestazione urinaria autonoma
      // non deve mai ricadere su una prestazione sierica omonima.
      if (rawSpecimen === "URINE") {
        return {
          resolution: {
            success: false,
            reason: "specimen_mismatch",
            candidates: []
          },
          preferredQuery: rawLabel,
          concept: rawConcept || aiConcept,
          mismatch: true
        };
      }
    }

    // L'etichetta originale del laboratorio ha priorità se identifica
    // chiaramente un concetto diverso da quello "normalizzato" da Qwen.
    if (rawConcept && aiConcept && rawConcept !== aiConcept) {
      const rawResolution = resolveExamName(rawLabel);

      if (
        rawResolution.success ||
        rawResolution.reason === "known_not_in_grid"
      ) {
        return {
          resolution: rawResolution,
          preferredQuery: rawLabel,
          concept: rawConcept,
          mismatch: true
        };
      }

      return {
        resolution: {
          success: false,
          reason: "concept_mismatch",
          candidates: []
        },
        preferredQuery: rawLabel,
        concept: rawConcept,
        mismatch: true
      };
    }

    let resolution = resolveExamName(aiExam);

    if (!resolution.success && rawLabel) {
      const byRaw = resolveExamName(rawLabel);

      if (
        byRaw.success ||
        byRaw.reason === "known_not_in_grid"
      ) {
        resolution = byRaw;
      }
    }

    const concept =
      rawConcept ||
      aiConcept ||
      (resolution.success ? getExamConcept(resolution.exam) : null);

    // Se l'unità è manifestamente incompatibile con il concetto,
    // non permettere il mapping (es. TSH con ng/L da testosterone).
    if (
      concept &&
      unit &&
      !unitCompatibleWithConcept(concept, unit, rawLabel, resolution.exam)
    ) {
      return {
        resolution: {
          success: false,
          reason: "unit_mismatch",
          candidates: []
        },
        preferredQuery: rawLabel || aiExam,
        concept,
        mismatch: true
      };
    }

    return {
      resolution,
      preferredQuery: rawLabel || aiExam,
      concept,
      mismatch: false
    };
  }

  function uncertaintyMatchesKnownItem(item, extraction) {
    const text = String(item?.text || "").trim();
    const reason = String(item?.reason || "").trim();
    const joined = normalizeExamName(`${text} ${reason}`);

    const validNames = [
      ...(extraction.results || []).map(x => x.exam),
      ...(extraction.longReports || []).map(x => x.exam),
      ...(extraction.recognizedNotInGrid || []).flatMap(x => [
        x.catalogName,
        x.raw_label,
        x.exam
      ])
    ].filter(Boolean);

    const itemConcept = getExamConcept(text);

    return validNames.some(name => {
      const n = normalizeExamName(name);

      if (n && joined.includes(n)) return true;

      const concept = getExamConcept(name);
      return itemConcept && concept && itemConcept === concept;
    });
  }

  function resolveComparatorResultForPreview(aiExam, rawLabel, rawValue, unit) {
    const query =
      cleanModelLabLabel(rawLabel) ||
      cleanModelLabLabel(aiExam);

    let resolution = resolveExamName(query);

    if (!resolution.success && aiExam && normalizeExamName(aiExam) !== normalizeExamName(query)) {
      const byAi = resolveExamName(aiExam);
      if (byAi.success || byAi.reason === "known_not_in_grid") {
        resolution = byAi;
      }
    }

    const valueText = `${rawValue}${unit ? " " + unit : ""}`.trim();

    if (resolution?.success) {
      return {
        text: resolution.exam,
        reason:
          `Valore riconosciuto: ${valueText}. ` +
          "Esame riconosciuto in Eumed, ma non compilato automaticamente " +
          "perché l'operatore < / > non è rappresentabile nella cella numerica.",
        matchedExam: resolution.exam,
        matchedInGrid: true
      };
    }

    if (resolution?.reason === "known_not_in_grid" && resolution.catalogEntry) {
      return {
        text: resolution.catalogEntry.name || query || aiExam,
        reason:
          `Valore riconosciuto: ${valueText}. ` +
          "Esame riconosciuto nel catalogo ma non presente in Eumed; " +
          "l'operatore < / > non è rappresentabile nella cella numerica.",
        catalogEntry: resolution.catalogEntry,
        matchedInGrid: false
      };
    }

    const catalogMatch = matchCatalog(query || aiExam);

    if (catalogMatch?.entry) {
      const catalogName = catalogMatch.entry.name || query || aiExam;
      const gridResolution = resolveExamName(catalogName);

      if (gridResolution?.success) {
        return {
          text: gridResolution.exam,
          reason:
            `Valore riconosciuto: ${valueText}. ` +
            "Esame riconosciuto in Eumed, ma non compilato automaticamente " +
            "perché l'operatore < / > non è rappresentabile nella cella numerica.",
          matchedExam: gridResolution.exam,
          matchedInGrid: true
        };
      }

      return {
        text: catalogName,
        reason:
          `Valore riconosciuto: ${valueText}. ` +
          "Esame riconosciuto nel catalogo, ma non compilato automaticamente " +
          "perché l'operatore < / > non è rappresentabile nella cella numerica.",
        catalogEntry: catalogMatch.entry,
        matchedInGrid: false
      };
    }

    return {
      text: query || aiExam || "Risultato di laboratorio",
      reason:
        `Valore riconosciuto: ${valueText}. ` +
        "Non compilato automaticamente perché l'operatore < / > " +
        "non è rappresentabile nella cella numerica.",
      matchedInGrid: false
    };
  }

  function cleanUncertainItems(items, extraction) {
    const longKinds = new Set(
      (extraction.longReports || []).map(x => x.kind)
    );
    const acrInUrineReport = (extraction.longReports || []).some(x =>
      x.kind === "URINE" && /Rapporto\s+Alb\s*\/\s*Cre|\bRAC\b/i.test(x.text || "")
    );
    const cbcKind = new Set(["EMOCROMO"]);

    const out = [];
    const seen = new Set();

    for (const item of items || []) {
      const text = String(item?.text || "").trim();
      const reason = String(item?.reason || "").trim();

      if (!text && !reason) continue;

      const nText = normalizeExamName(text);
      if (acrInUrineReport && getExamConcept(text) === "ACR") continue;
      const nReason = normalizeExamName(reason);
      const all = `${nText} ${nReason}`;

      // Rumore del modello: non è un'incertezza.
      if (
        nReason.includes("NON PRESENTE NEL TESTO") ||
        nReason.includes("NON PRESENTE NEL BLOCCO") ||
        nReason.includes("NON TROVATO NEL TESTO") ||
        nReason.includes("VALORI DI RIFERIMENTO MODIFICATI")
      ) {
        continue;
      }

      if (
        nText === "REASON" ||
        nText === "MOTIVO"
      ) {
        continue;
      }

      // Se esiste già un risultato valido/corrispondenza gialla/referto lungo,
      // non mostrare una seconda incertezza sullo stesso esame.
      if (uncertaintyMatchesKnownItem(item, extraction)) {
        continue;
      }

      if (
        longKinds.has("URINE") &&
        (
          nText.includes("URINE") ||
          nText.includes("SEDIMENTO") ||
          nReason.includes("QUALITATIV") ||
          nReason.includes("CONTAMINAZ")
        )
      ) {
        continue;
      }

      if (
        longKinds.has("PSA_REFLEX") &&
        (
          /\bPSA\b/.test(nText) ||
          /\bPSA\b/.test(nReason) ||
          nText.includes("ANTIGENE PROSTATICO SPECIFICO") ||
          nReason.includes("ANTIGENE PROSTATICO SPECIFICO")
        )
      ) {
        continue;
      }

      if (
        longKinds.has("EMOCROMO") &&
        (
          nText.includes("EMOCROMO") ||
          isLongReportComponent(text, cbcKind)
        )
      ) {
        continue;
      }

      const key = normalizeExamName(`${text} ${reason}`);
      if (seen.has(key)) continue;
      seen.add(key);

      out.push(item._manualQualitativeTarget
        ? {text,reason,_manualQualitativeTarget:item._manualQualitativeTarget}
        : {text,reason});
    }

    return out;
  }


  // v0.9.0 - parser deterministici per i tre laboratori principali.
