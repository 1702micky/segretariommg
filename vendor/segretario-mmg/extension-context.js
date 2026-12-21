  "use strict";

  // ============================================================
  // SEGRETARIO MMG
  // La versione distribuita è indicata nel manifest.
  //
  // - Estrazione con Qwen 3.5 4B locale
  // - Comunicazione diretta Ollama via service worker Chrome
  // - Streaming + keep_alive + referti a blocchi
  // - Structured JSON
  // - Resolver semantico esami
  // - Conversione deterministica unità
  // - Valore + Min + Max + Data referto
  // - Referti lunghi: Emocromo / Urine / Protidogramma / Tipizzazione
  // - Catalogo laboratorio CVP locale per sinonimi e classificazione
  // - PDF/JPEG/PNG locali; PaddleOCR locale per OCR dei file scannerizzati
  // - Verifica numerica/data dopo ogni scrittura Vaadin
  // - Salvataggio finale SEMPRE manuale
  // ============================================================

  const {
    normalizeExamName,
    detectSpecimen,
    specimenCompatible,
    stripSpecimenPrefix,
    getExamConcept,
    normalizeUnit,
    unitCompatibleWithConcept,
    significantTokens,
    catalogScore
  } = SegretarioLab;

  // Esami più prescritti nello studio: usati come candidati forti
  // nel fallback Qwen. La lista viene comunque intersecata con la Grid
  // realmente visibile, quindi non crea esami che non siano prescritti.
  const FREQUENT_EXAM_HINT_RULES = [
    { key: "ALT", all: ["ALANINA", "AMINOTRANSFERASI"] },
    { key: "PSA_REFLEX", all: ["ANTIGENE", "PROSTATICO", "PSA", "REFLEX"] },
    { key: "AST", all: ["ASPARTATO", "AMINOTRANSFERASI"] },
    { key: "BILIRUBINA_REFLEX", all: ["BILIRUBINA", "REFLEX"] },
    { key: "CALCIO", all: ["CALCIO", "TOTALE", "S"] },
    { key: "CLORO", all: ["CLORURO", "CLORO", "S"] },
    { key: "B12", all: ["COBALAMINA", "VIT", "B12"] },
    { key: "HDL", all: ["COLESTEROLO", "HDL"] },
    { key: "LDL_DIRETTO", all: ["COLESTEROLO", "LDL", "DIRETTA"] },
    { key: "LDL_INDIRETTO", all: ["COLESTEROLO", "LDL", "INDIRETTA"] },
    { key: "COLESTEROLO_TOTALE", all: ["COLESTEROLO", "TOTALE"] },
    { key: "CK", all: ["CREATINCHINASI"] },
    { key: "CREATININA_S", all: ["CREATININA", "S"], any: ["EGFR", "EVENTUALE"] },
    { key: "CREATININA_U_ACR", all: ["CREATININA", "U", "ACR"] },
    { key: "PROTIDOGRAMMA", all: ["ELETTROFORESI", "PROTEINE", "SIERICHE"] },
    { key: "EMOCROMO", all: ["EMOCROMO", "COMPLETO", "FORMULA"] },
    { key: "URINOCOLTURA", all: ["ESAME", "COLTURALE", "URINA"], any: ["URINOCOLTURA", "MITTO"] },
    { key: "FERRITINA", all: ["FERRITINA"] },
    { key: "FERRO", all: ["FERRO", "S"] },
    { key: "FOLATO", all: ["FOLATO"] },
    { key: "ALP", all: ["FOSFATASI", "ALCALINA"] },
    { key: "FOSFATO", all: ["FOSFATO", "INORGANICO", "S"] },
    { key: "GGT", all: ["GAMMA", "GLUTAMIL"], any: ["GGT", "TRANSPEPTIDASI"] },
    { key: "GLUCOSIO", all: ["GLUCOSIO", "S"] },
    { key: "HBA1C", all: ["EMOGLOBINA", "GLICATA"] },
    { key: "IGA", all: ["IMMUNOGLOBULINE", "IGA", "S"] },
    { key: "INSULINA", all: ["INSULINA", "S"] },
    { key: "IGE_SPECIFICHE", all: ["IGE", "SPECIFICHE", "ALLERGOLOGICHE"] },
    { key: "LDH", all: ["LATTATO", "DEIDROGENASI", "LDH", "S"] },
    { key: "MAGNESIO", all: ["MAGNESIO", "TOTALE", "S"] },
    { key: "MICROALBUMINURIA_ACR", all: ["MICROALBUMINURIA", "ACR"] },
    { key: "PTH", all: ["PARATORMONE", "PTH"], any: ["MOLECOLA", "INTATTA"] },
    { key: "BNP", all: ["PEPTIDE", "NATRIURETICO"], any: ["BNP", "NTPROBNP"] },
    { key: "POTASSIO", all: ["POTASSIO", "S"] },
    { key: "PCR", all: ["PROTEINA", "C", "REATTIVA", "PCR"] },
    { key: "SODIO", all: ["SODIO", "S"] },
    { key: "PT", all: ["TEMPO", "PROTROMBINA", "PT"] },
    { key: "APTT", all: ["TEMPO", "TROMBOPLASTINA", "APTT"] },
    { key: "TSH_STANDARD", all: ["TIREOTROPINA", "TSH"], none: ["REFLEX"] },
    { key: "TSH_REFLEX", all: ["TIREOTROPINA", "TSH", "REFLEX"] },
    { key: "FT4", all: ["TIROXINA", "LIBERA", "FT4"] },
    { key: "TOXO", all: ["TOXOPLASMA", "ANTICORPI", "IGG", "IGM"] },
    { key: "TRIGLICERIDI", all: ["TRIGLICERIDI"] },
    { key: "FT3", all: ["TRIODOTIRONINA", "LIBERA", "FT3"] },
    { key: "URATO", all: ["URATO", "ACIDO", "URICO", "S"] },
    { key: "UREA", all: ["UREA", "S"], any: ["AZOTEMIA", "UREA"] },
    { key: "URINE_COMPLETO", all: ["URINE", "ESAME", "COMPLETO"] },
    { key: "VES", all: ["VELOCITA", "SEDIMENTAZIONE", "EMAZIE", "VES"] },
    { key: "CMV", all: ["CITOMEGALOVIRUS", "ANTICORPI", "IGG", "IGM"] },
    { key: "VITAMINA_D", all: ["VITAMINA", "D", "25", "OH"] },

    // Aggiunti perché emersi nei test reali più recenti.
    { key: "FSH", all: ["FOLLITROPINA", "FSH"] },
    { key: "ESTRADIOLO", all: ["ESTRADIOLO", "E2"] },
    { key: "TESTOSTERONE_LIBERO", all: ["TESTOSTERONE", "LIBERO"] }
  ];

  function frequentRuleMatchesExam(rule, exam) {
    const n = normalizeExamName(exam);

    const hasAll = (rule.all || []).every(token =>
      n.includes(normalizeExamName(token))
    );

    if (!hasAll) return false;

    if (
      (rule.none || []).some(token =>
        n.includes(normalizeExamName(token))
      )
    ) {
      return false;
    }

    if (rule.any?.length) {
      return rule.any.some(token =>
        n.includes(normalizeExamName(token))
      );
    }

    return true;
  }

  function getFrequentExamPriorityHints(availableExams) {
    const result = [];
    const seen = new Set();

    for (const rule of FREQUENT_EXAM_HINT_RULES) {
      const matches = availableExams.filter(exam =>
        frequentRuleMatchesExam(rule, exam)
      );

      for (const exam of matches) {
        const key = normalizeExamName(exam);
        if (seen.has(key)) continue;
        seen.add(key);

        const catalogMatch = matchCatalog(exam);
        const code = catalogMatch?.entry?.code || "";

        result.push({
          exam,
          code,
          key: rule.key
        });
      }
    }

    return result;
  }

  const CONFIG = {
    aiModel: "qwen3.5:4b",

    examNameColumn: 2,
    prescriptionDateColumn: 1,
    resultDateColumn: 3,
    valueColumn: 4,
    resultColumn: 5,
    minColumn: 6,
    maxColumn: 7,
    longReportButtonColumn: 11,

    editorWaitMs: 3000,
    commitWaitMs: 550,

    reportChunkChars: 4800,

    // Con Min/Max + unità + metadati il JSON può essere abbastanza lungo.
    // Streaming evita il vecchio problema di timeout; quindi diamo più
    // spazio all'output per non troncare array JSON a metà.
    aiMaxTokens: 2800,
    aiRetryMaxTokens: 4200,

    // Lettura rapida integrato nell'estensione: PaddleOCR.js + ONNX Runtime Web.
    paddleModulePath: "vendor/paddleocr/paddleocr.bundle.js",
    paddleSandboxPath: "paddle_sandbox.html",
    paddleDetModelPath: "vendor/paddleocr/models/PP-OCRv6_tiny_det_onnx_infer.tar",
    paddleRecModelPath: "vendor/paddleocr/models/PP-OCRv6_tiny_rec_onnx_infer.tar",
    paddleWasmPath: "vendor/paddleocr/wasm/",
    paddleOcrMinScore: 0.20,
    imageMaxDimension: 2400,
    pdfTextPageMinChars: 80,
    pdfVisionMaxPages: 20,

    debug: false
  };

  const PREFERRED_UNITS = {
    CREATININE: "mg/dL",
    FT3: "pmol/L",
    FT4: "pmol/L",
    HBA1C: "mmol/mol",
    CALCIUM_TOTAL: "mg/dL",
    CHOLESTEROL_TOTAL: "mg/dL",
    HDL: "mg/dL",
    LDL: "mg/dL",
    TRIGLYCERIDES: "mg/dL",
    GLUCOSE: "mg/dL",
    VITAMIN_D: "nmol/L",
    IRON: "ug/dL",
    URIC_ACID: "mg/dL",
    UREA: "mg/dL",
    PHOSPHATE: "mg/dL",
    BILIRUBIN_TOTAL: "mg/dL",
    BILIRUBIN_DIRECT: "mg/dL",
    BILIRUBIN_INDIRECT: "mg/dL",
    PCR: "mg/dL"
  };

  const log = (...args) => {
    if (CONFIG.debug) console.log("[Segretario MMG]", ...args);
  };

  function extensionContextIsValid() {
    try {
      if (
        typeof chrome === "undefined" ||
        !chrome.runtime ||
        !chrome.runtime.id
      ) {
        return false;
      }

      const testUrl =
        chrome.runtime.getURL("manifest.json");

      return !!testUrl;
    } catch {
      return false;
    }
  }

  function makeExtensionContextError(stage = "") {
    const suffix = stage ? ` (${stage})` : "";
    const error = new Error(
      "Il contesto dell'estensione Chrome è stato invalidato" +
      suffix +
      ". Ricarica la pagina Eumed (Ctrl+Shift+R) e riseleziona il file. " +
      "Non è necessario riavviare Ollama."
    );
    error.code = "EXTENSION_CONTEXT_INVALIDATED";
    return error;
  }

  function isExtensionContextInvalidatedError(error) {
    const message =
      String(error?.message || error || "");

    return (
      error?.code === "EXTENSION_CONTEXT_INVALIDATED" ||
      /extension context invalidated/i.test(message) ||
      /context.*invalid/i.test(message)
    );
  }

  function assertExtensionContext(stage = "") {
    if (!extensionContextIsValid()) {
      throw makeExtensionContextError(stage);
    }
  }

  function extensionUrl(path, stage = "") {
    assertExtensionContext(stage);

    try {
      return chrome.runtime.getURL(path);
    } catch (error) {
      if (isExtensionContextInvalidatedError(error)) {
        throw makeExtensionContextError(stage);
      }
      throw error;
    }
  }

  // Evita doppie istanze dopo reload manuale dell'estensione.
  try {
    document.getElementById("segretario-mmg-host")?.remove();
  } catch {}

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  // v0.14.3: attese adattive. Invece di pagare sempre una pausa fissa
  // prima di controllare il DOM Vaadin, verifica subito e poi riprova a
  // intervalli brevi fino allo stesso timeout massimo usato in precedenza.
  // Sui PC/pagine veloci si prosegue quasi subito; sulle pagine lente la
  // tolleranza resta invariata.
  async function pollUntil(check, timeoutMs, intervalMs = 30) {
    const startedAt = Date.now();

    while (true) {
      try {
        const value = check();
        if (value) return value;
      } catch {}

      if (Date.now() - startedAt >= timeoutMs) {
        return null;
      }

      await sleep(intervalMs);
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }


  function normalizeValueString(value) {
    return String(value ?? "")
      .trim()
      .replace(".", ",");
  }

  function parseItalianNumber(value) {
    const text = String(value ?? "")
      .trim()
      .replace(/\s/g, "")
      .replace(",", ".");

    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }

  function sameNumericValue(a, b) {
    const x = parseItalianNumber(a);
    const y = parseItalianNumber(b);

    if (x === null || y === null) return false;

    const tolerance = Math.max(
      1e-12,
      Math.abs(x) * 1e-12,
      Math.abs(y) * 1e-12
    );

    return Math.abs(x - y) <= tolerance;
  }

  function isValidCalendarDateParts(y, mo, d) {
    if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(d)) return false;
    if (y < 1900 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
    const probe = new Date(Date.UTC(y, mo - 1, d));
    return (
      probe.getUTCFullYear() === y &&
      probe.getUTCMonth() === mo - 1 &&
      probe.getUTCDate() === d
    );
  }

  function normalizeDateValue(value) {
    const s = String(value ?? "").trim();
    if (!s) return "";

    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (isValidCalendarDateParts(y, mo, d)) {
        return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
    }

    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) {
      const d = Number(m[1]);
      const mo = Number(m[2]);
      const y = Number(m[3]);
      if (isValidCalendarDateParts(y, mo, d)) {
        return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
    }

    return "";
  }

  function formatDateForGrid(value) {
    const iso = normalizeDateValue(value);
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  }

  function sameDateValue(a, b) {
    const x = normalizeDateValue(a);
    const y = normalizeDateValue(b);
    return Boolean(x && y && x === y);
  }

  function formatNumber(number, decimals, trimZeros = false) {
    let result = Number(number)
      .toFixed(decimals)
      .replace(".", ",");

    if (trimZeros) {
      result = result.replace(/,?0+$/, "");
    }

    return result;
  }



  function getLongReportKind(text) {
    const n = normalizeExamName(text);

    if (/TOXOPLASMA/.test(n) && /ANTICORPI/.test(n) && /\bIGG\b/.test(n) && /\bIGM\b/.test(n)) return "TOXO_PAIR";
    if (/CITOMEGALOVIRUS|\bCMV\b/.test(n) && /ANTICORPI/.test(n) && /\bIGG\b/.test(n) && /\bIGM\b/.test(n)) return "CMV_PAIR";
    if (/ANTICORPI ANTI ERITROCITI|TEST DI COOMBS INDIRETTO/.test(n)) return "COOMBS_INDIRECT";
    if (/URINOCOLTURA|ESAME COLTURALE DELL? URINA/.test(n)) return "URINE_CULTURE";

    if (n.includes("IGE SPECIFICHE") && n.includes("ALLERGOLOGICHE")) return "IGE_SPECIFICHE";

    if (
      (
        /\bPSA\b/.test(n) ||
        n.includes("ANTIGENE PROSTATICO SPECIFICO")
      ) &&
      (
        n.includes("REFLEX") ||
        n.includes("RIFLESS")
      )
    ) {
      return "PSA_REFLEX";
    }

    if (
      n.includes("EMOCROMO") ||
      n.includes("EMOCROMOCITOMETRICO")
    ) {
      return "EMOCROMO";
    }

    if (
      (n.includes("URINE") && n.includes("ESAME")) ||
      n.includes("ESAME URINE COMPLETO")
    ) {
      return "URINE";
    }

    // Queste due prestazioni contengono spesso nella descrizione Eumed anche
    // la parola "elettroforesi". Devono essere classificate PRIMA del
    // protidogramma, altrimenti creano un falso secondo candidato.
    if (
      n.includes("TIPIZZAZIONE") &&
      n.includes("COMPONENT") &&
      n.includes("MONOCLONAL")
    ) {
      return "TIPIZZAZIONE_MONOCLONALE";
    }

    if (n.includes("BENCE") && n.includes("JONES")) {
      return "BENCE_JONES";
    }

    if (
      n.includes("PROTIDOGRAM") ||
      (
        n.includes("ELETTROFORESI") &&
        n.includes("PROTEIN") &&
        n.includes("SIERIC")
      )
    ) {
      return "PROTIDOGRAMMA";
    }

    if (
      n.includes("IMMUNOFENOTIPIZZAZIONE LEUCO") ||
      n.includes("IMMUNOFENOTIPIZZAZIONE LINFO") ||
      n.includes("TBNK") ||
      n.includes("TIPIZZAZIONE LINFOCIT")
    ) {
      return "TIPIZZAZIONE_LINFOCITARIA";
    }

    if (
      (
        n.includes("ANTICORPI ANTI ANTIGENI INTRACELLULARI") ||
        n.includes("ANTICORPI ANTI NUCLEO") ||
        /\bANA\b/.test(n)
      ) &&
      !n.includes("SPECIFICI") &&
      !/\bENA\b/.test(n)
    ) {
      return "ANA";
    }

    if (
      n.includes("ANTICORPI ANTI ANTIGENI INTRACELLULARI SPECIFICI") ||
      n.includes("ANTICORPI ANTI ENA") ||
      /\bENA\b/.test(n) ||
      n.includes("CTD SCREENING")
    ) {
      return "ENA";
    }

    return "";
  }

  function longReportKindLabel(kind) {
    return {
      TOXO_PAIR: "Anticorpi Toxoplasma IgG e IgM",
      CMV_PAIR: "Anticorpi Citomegalovirus IgG e IgM",
      COOMBS_INDIRECT: "Test di Coombs indiretto",
      URINE_CULTURE: "Urinocoltura",
      EMOCROMO: "Emocromo",
      URINE: "Esame urine",
      PROTIDOGRAMMA: "Protidogramma",
      IGE_SPECIFICHE: "IgE specifiche allergologiche",
      TIPIZZAZIONE_LINFOCITARIA: "Tipizzazione linfocitaria",
      TIPIZZAZIONE_MONOCLONALE: "Tipizzazione componenti monoclonali",
      BENCE_JONES: "Proteinuria di Bence-Jones",
      ANA: "ANA",
      ENA: "ENA",
      PSA_REFLEX: "PSA Reflex"
    }[kind] || kind;
  }
