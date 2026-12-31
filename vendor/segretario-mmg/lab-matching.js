const SegretarioLab = (() => {
  "use strict";

  function normalizeExamName(text) {
    return String(text ?? "")
      .toUpperCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[()[\].,:;\/\\_\-\[\]]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isUrineComponentLabel(text) {
    const n = normalizeExamName(text);
    return [
      "PESO SPECIFICO","DENSITA","PH","NITRITI","UROBILINOGENO",
      "CORPI CHETONICI","CELLULE EPITELIALI","BATTERI","CILINDRI",
      "CRISTALLI","SEDIMENTO","LEUCOCITI","ERITROCITI","PROTEINE",
      "ALBUMINA","GLUCOSIO","EMOGLOBINA","BILIRUBINA"
    ].some(term => n.includes(term));
  }

  // Indici nelle righe originali: ignorare una pagina o uno spazio cambia
  // l'allineamento tra l'analita e la sezione del PDF.
  function urinalysisSections(lines) {
    const sections = [];
    let section = null;
    const heading = /^(?:U\s*[-–_]\s*)?(?:ESAME (?:DELLE )?URINE(?: COMPLETO)?|ESAME COMPLETO (?:DELLE )?URINE|PROFILO URINARIO|ESAME (?:CHIMICO[ -]FISICO|CITOFLUORIMETRICO E MICROSCOPICO) (?:DELLE )?URINE)\s*[:.]?$/i;
    const boundary = /^(?:(?:SI|S|P|PL|B)\s*[-–]\s*\S|(?:CHIMICA CLINICA|BIOCHIMICA(?: CLINICA)?|EMATOLOGIA|IMMUNOCHIMICA|IMMUNOLOGIA|EMOCROMO(?: COMPLETO)?|PROFILO (?:EMATOLOGICO|PROTEICO))\s*[:.]?$|IMPORTANTE:|Firmato digitalmente\b|\[SIGNIT_|\(\*\)\s*=)/i;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (heading.test(line)) {
        section = {start: i, end: i};
        sections.push(section);
      } else if (boundary.test(line) || /\[(?:S|P|SG|U)\]|^U\s*[-–]\s*.*\b24\s*(?:H|ORE)\b/i.test(line.split("\t")[0])) {
        section = null;
      } else if (section) {
        section.end = i;
      }
    }
    return sections;
  }

  function detectSpecimen(text) {
    const n = normalizeExamName(text);
    if (/\[\s*U\s*\]/i.test(String(text))) return "URINE";
    if (/\[\s*(?:S|P)\s*\]/i.test(String(text))) return "SERUM";

    if (
      /^U\b/.test(n) ||
      /MICROALBUMIN|ALBUMINUR/.test(n) ||
      /\bURIN/.test(n) ||
      /\bU 24H\b/.test(n) ||
      /\bURINE\b/.test(n)
    ) {
      return "URINE";
    }

    if (
      /\[\s*(?:S|P)\s*\]/i.test(String(text)) ||
      /^S\b/.test(n) ||
      /^SI\b/.test(n) ||
      /^P\b/.test(n) ||
      /\bSIERO\b/.test(n) ||
      /\bPLASMA\b/.test(n) ||
      /\bSANGUE\b/.test(n) ||
      /\b(?:SODIEMIA|NATRIEMIA|NATREMIA|POTASSIEMIA|KALIEMIA)\b/.test(n) ||
      /\bS$/.test(n)
    ) {
      return "SERUM";
    }

    return "";
  }

  function specimenCompatible(query, candidate) {
    const q = detectSpecimen(query);
    const c = detectSpecimen(candidate);

    if (q === "URINE") {
      return c === "URINE";
    }

    if (c === "URINE" && q !== "URINE") {
      return false;
    }

    return true;
  }

  function stripSpecimenPrefix(text) {
    return normalizeExamName(text)
      .replace(/^(S|SI|P|U)\s+/, "")
      .trim();
  }

  function getExamConcept(text) {
    const n = normalizeExamName(text);

    if (/^(?:[SP] )?(?:EGFR(?: (?:VELOC(?:ITA)? (?:DI )?FILTR(?:AZIONE)? GLOMERULARE|CKD EPI|MDRD))?|(?:VELOC(?:ITA)? (?:DI )?)?FILTR(?:AZIONE)? GLOMERULARE(?: STIMATA)?)$/.test(n)) return "EGFR";

    if (/\bCA\s*19\s*9\b/.test(n) && !/\bCA 50\b|\bCA 72 4\b/.test(n)) return "CA_19_9";
    if (/\bCA\s*125\b/.test(n)) return "CA_125";

    if (/\bPARVOVIRUS\b/.test(n) && /\bB19\b/.test(n) &&
        !/RICERCA|ACIDI NUCLEICI|DNA|LIQUOR|AMNIOTICO/.test(n)) {
      if (/\bIGG\b/.test(n) && !/\bIGM\b/.test(n)) return "PARVOVIRUS_B19_IGG";
      if (/\bIGM\b/.test(n) && !/\bIGG\b/.test(n)) return "PARVOVIRUS_B19_IGM";
    }

    // Anti-transglutaminasi IgA e IgA totale sono prestazioni diverse.
    if (n.includes("TRANSGLUTAMIN")) {
      if (/\bIGA\b/.test(n) && !/\bIGG\b/.test(n)) return "TTG_IGA";
      if (/\bIGG\b/.test(n) && !/\bIGA\b/.test(n)) return "TTG_IGG";
      return null;
    }

    if (/\b(?:AMILASI|AMILASEMIA)\b/.test(n) && !/ISOENZIM|PANCREATIC|DRENAGGIO/.test(n)) {
      return detectSpecimen(text) === "URINE" ? "AMYLASE_URINE" : "AMYLASE";
    }

    if (/\bCORTISOLO\b/.test(n) &&
        !/\b(?:ACTH|DESAMETASONE|TEST|STIMOLO|STIMOLI|SERIATI|SALIVARE|SALIVA)\b/.test(n) &&
        detectSpecimen(text) !== "URINE") return "CORTISOL";

    if (/\b(?:INTERLEUCHINA\s*1\s*B|IL\s*1\s*B)\b/.test(n)) return "INTERLEUKIN_1B";
    if (/\b(?:INTERLEUCHINA\s*6|IL\s*6)\b/.test(n)) return "INTERLEUKIN_6";

    if (/FOSFATASI ALCALINA|\bALP\b/.test(n) && /OSSE|OSSO/.test(n)) return "ALP_BONE";
    if (detectSpecimen(text) === "URINE") {
      if (/CALCIO|CALCIUR/.test(n)) return "CALCIUM_URINE";
      if (/FOSFAT[OI]|FOSFORO|FOSFATUR/.test(n)) return "PHOSPHATE_URINE";
      if (/ACIDO URICO|URATO|URICOSUR/.test(n)) return "URIC_ACID_URINE";
      if (/ACIDO CITRICO|CITRAT/.test(n)) return "CITRATE_URINE";
      if (/ACIDO OSSALICO|OSSALAT/.test(n)) return "OXALATE_URINE";
    }

    // Creatinine used to calculate ACR is a separate concentration result.
    if (/\bCREATININA\b/.test(n) && !/ALBUMIN|RAPPORTO|CLEARANCE/.test(n) &&
        (/\[\s*U\s*\]/i.test(String(text)) || /^U\b|URIN|\bU 24H\b/.test(n))) return "CREATININE_URINE";

    // Rapporto albumina/creatinina deve essere riconosciuto prima della
    // creatinina urinaria generica.
    if (
      n.includes("MICROALBUMINURIA") ||
      n.includes("RAPPORTO ALB CRE") ||
      /^ALBUMINA[ /]+CREATININA$/.test(n) ||
      n.includes("RAPPORTO ALBUMINA CREATININA") ||
      n.includes("RAPP ALBUMINA CREATININA") ||
      /RAPP(?:ORTO)?\s+U\s+ALBUMINA\s+U\s+CREATININA/.test(n) ||
      /\bRAC\b/.test(n) ||
      /\bACR\b/.test(n)
    ) return "ACR";

    if (n.includes("PEPTIDE NATRIURETICO") || n.includes("NT PROBNP") || n.includes("NTPROBNP") || /\bBNP\b/.test(n)) return "BNP";
    if (/\bCUPREMIA\b|\bRAME\b/.test(n)) return "COPPER";
    if (/\bCALPROTECTINA\s+(?:FECALE|FECI)\b/.test(n)) return "FECAL_CALPROTECTIN";
    if (/\b(?:AB|ANTICORPI)\s+ANTI\s+(?:PARETE GASTRICA|CELLULE PARIETALI GASTRICHE)\b/.test(n)) return "GASTRIC_PARIETAL_ANTIBODIES";
    if (/\b(?:H|HELICOBACTER) PYLORI\b/.test(n) &&
        /\b(?:AB|ANTICORPI|IGG)\b/.test(n) &&
        !/\b(?:IGA|IGM|ANTIGEN\w*|FEC\w*|UREA|UREASI|BREATH|BIOPS\w*|COLTUR\w*)\b/.test(n)) return "H_PYLORI_ANTIBODIES";
    if (/\bZINCO\b/.test(n) && !/TRASPORTATORE|LIQUIDO SEMINALE/.test(n)) return "ZINC";
    if (/\bUREA\b/.test(n) || n.includes("AZOTEMIA")) return "UREA";
    if (n.includes("ACIDO URICO") || /\bURATO\b/.test(n)) return "URIC_ACID";
    if (/\b(?:SODIO|SODIEMIA|NATRIEMIA|NATREMIA)\b/.test(n)) return "SODIUM";
    if (/\b(?:POTASSIO|POTASSIEMIA|KALIEMIA)\b/.test(n)) return "POTASSIUM";
    if (/\bCLORO\b/.test(n) || n.includes("CLORURO")) return "CHLORIDE";
    if (/\bMAGNESIO\b/.test(n)) return "MAGNESIUM";
    if (n.includes("COBALAMINA") || /\bB12\b/.test(n)) return "B12";
    if (n.includes("ACIDO FOLICO") || /\bFOLATO\b/.test(n)) return "FOLATE";
    if (
      n.includes("FOSFATASI ALCALINA") ||
      /\bALP\b/.test(n)
    ) return "ALP";
    if (/\bLDH\b/.test(n) || /\bLAD\b/.test(n) || n.includes("LATTATO DEIDROGENASI")) return "LDH";

    // Catene leggere libere (FLC). Il catalogo CVP/Eumed contiene la grafia
    // storica "LAMBA" per LAMBDA: entrambe devono identificare lo stesso
    // concetto. Il rapporto kappa/lambda va riconosciuto PRIMA delle singole
    // catene, altrimenti verrebbe classificato come kappa.
    if (
      (n.includes("FLC") || n.includes("CATENE LEGGERE LIBERE")) &&
      (
        n.includes("KAPPA LAMBDA") ||
        n.includes("KAPPA LAMBA") ||
        /KAPPA\s*[/:-]\s*LAMB?DA/.test(n)
      )
    ) return "FLC_RATIO";

    if (
      (n.includes("FLC") || n.includes("CATENE LEGGERE LIBERE")) &&
      n.includes("KAPPA")
    ) return "FLC_KAPPA";

    if (
      (n.includes("FLC") || n.includes("CATENE LEGGERE LIBERE")) &&
      (n.includes("LAMBDA") || n.includes("LAMBA"))
    ) return "FLC_LAMBDA";

    if (/\bVES\b/.test(n) || /\bV E S\b/.test(n) || n.includes("VELOCITA DI SEDIMENTAZIONE")) return "VES";
    if (/\bAPTT\b/.test(n) || n.includes("TROMBOPLASTINA PARZIALE")) return "APTT";
    if (/\bPT\b/.test(n) || n === "INR" || n.includes("TEMPO DI PROTROMBINA")) return "PT";
    if (/\bINSULINA\b/.test(n)) return "INSULIN";
    if (/\bIGA\b/.test(n) || n.includes("IMMUNOGLOBULINE IGA")) return "IGA";

    if (/\bTSH\b/.test(n) || n.includes("TIREOTROPINA")) {
      return "TSH";
    }

    if (
      /\bFT4\b/.test(n) ||
      (n.includes("TIROXINA") && n.includes("LIBERA")) ||
      (/\bT4\b/.test(n) && n.includes("LIBER"))
    ) {
      return "FT4";
    }

    if (
      /\bFT3\b/.test(n) ||
      (n.includes("TRIIODOTIRONINA") && n.includes("LIBERA")) ||
      (/\bT3\b/.test(n) && n.includes("LIBER"))
    ) {
      return "FT3";
    }

    if (n.includes("CREATININA") && !n.includes("CLEARANCE")) {
      if (
        /\[\s*U\s*\]/i.test(String(text)) ||
      /^U\b/.test(n) ||
        n.includes("URIN") ||
        /\bU 24H\b/.test(n)
      ) {
        return "CREATININE_URINE";
      }

      return "CREATININE";
    }

    if (
      n.includes("HBA1C") ||
      (n.includes("HBALC") && n.includes("IFCC")) ||
      (n.includes("EMOGLOBINA") && n.includes("GLICATA")) ||
      (n.includes("EMOGLOBINA") && n.includes("GLICOSILATA"))
    ) {
      return "HBA1C";
    }

    if (/\bCALCIO\b/.test(n) && !n.includes("IONIZZ")) {
      return "CALCIUM_TOTAL";
    }

    if (/\bNON HDL\b/.test(n)) return "NON_HDL";

    if (/^(?:[SP] )?HDL$/.test(n) || (n.includes("COLESTEROLO") && n.includes("HDL"))) {
      return "HDL";
    }

    if (/^(?:[SP] )?LDL$/.test(n) || (n.includes("COLESTEROLO") && n.includes("LDL"))) {
      return "LDL";
    }

    if (
      n.includes("COLESTEROLO") &&
      (n.includes("TOTALE") || n === "COLESTEROLO")
    ) {
      return "CHOLESTEROL_TOTAL";
    }

    if (n.includes("TRIGLICERID")) {
      return "TRIGLYCERIDES";
    }

    if (
      n.includes("GLUCOSIO") ||
      n.includes("GLICEMIA")
    ) {
      return "GLUCOSE";
    }

    if (
      n.includes("TESTOSTERONE") &&
      n.includes("LIBER")
    ) {
      return "TESTOSTERONE_FREE";
    }

    if (n.includes("TESTOSTERONE")) {
      return "TESTOSTERONE_TOTAL";
    }

    if (
      /\bFSH\b/.test(n) ||
      n.includes("FOLLITROPINA")
    ) {
      return "FSH";
    }

    if (/\bLH\b/.test(n) || n.includes("LUTEOTROPINA") || n.includes("ORMONE LUTEINIZZANTE")) return "LH";
    if (/\bACTH\b/.test(n) || n.includes("ADRENOCORTICOTROPO") || n.includes("CORTICOTROPINA")) return "ACTH";

    if (n.includes("FERRITINA")) {
      return "FERRITIN";
    }

    if (
      /\bFERRO\b/.test(n) ||
      n.includes("SIDEREMIA")
    ) {
      return "IRON";
    }

    if (
      n.includes("VITAMINA D") ||
      n.includes("25 OH") ||
      n.includes("25OH")
    ) {
      return "VITAMIN_D";
    }

    if (
      /\bFOSFAT[OI]\b/.test(n) ||
      n.includes("FOSFORO") ||
      n.includes("PHOSPHATE")
    ) {
      return "PHOSPHATE";
    }

    if (
      /\bPTH\b/.test(n) ||
      n.includes("PARATORMONE")
    ) {
      return "PTH";
    }

    if (n.includes("BILIRUBINA")) {
      // Le prestazioni Eumed composte/REFLEX possono contenere nel NOME
      // anche le parole "Diretta ed Indiretta". In quel caso il concetto
      // principale resta la bilirubina TOTALE e va riconosciuto prima
      // delle singole frazioni.
      if (
        n.includes("TOTALE") ||
        n.includes("REFLEX") ||
        n === "BILIRUBINA"
      ) {
        return "BILIRUBIN_TOTAL";
      }

      // "Non coniugata" va controllata prima di "coniugata".
      if (
        n.includes("NON CONIUGATA") ||
        n.includes("INDIRETTA")
      ) {
        return "BILIRUBIN_INDIRECT";
      }

      if (
        n.includes("CONIUGATA") ||
        n.includes("DIRETTA")
      ) {
        return "BILIRUBIN_DIRECT";
      }
    }

    if (
      /\bE2\b/.test(n) ||
      n.includes("ESTRADIOLO") ||
      n.includes("17 BETA ESTRADIOLO")
    ) {
      return "ESTRADIOL";
    }

    if (/\bPCR\b/.test(n) || n.includes("PROTEINA C REATTIVA")) {
      return "PCR";
    }

    if (
      /\bALT\b/.test(n) ||
      /\bGPT\b/.test(n) ||
      n.includes("ALANINA AMINOTRANSFERASI")
    ) {
      return "ALT";
    }

    if (
      /\bAST\b/.test(n) ||
      /\bGOT\b/.test(n) ||
      n.includes("ASPARTATO AMINOTRANSFERASI")
    ) {
      return "AST";
    }

    if (/\bGGT\b/.test(n) || /GAMMA GLUTAM{1,2}IL/.test(n) ||
        /\bG GLUT(?:AM)?IL TRAN?SPEPTIDASI [YΓ]GT\b/.test(n)) {
      return "GGT";
    }

    if (
      /\bCK\b/.test(n) ||
      /\bCPK\b/.test(n) ||
      n.includes("CREATINCHINASI") ||
      n.includes("CREATINA CHINASI")
    ) {
      return "CK";
    }

    if (
      /\bPSA\b/.test(n) ||
      n.includes("ANTIGENE PROSTATICO SPECIFICO")
    ) {
      if (
        n.includes("LIBERO") ||
        n.includes("FREE") ||
        /\bFPSA\b/.test(n) ||
        /\bF PSA\b/.test(n)
      ) {
        return "PSA_FREE";
      }

      return "PSA_TOTAL";
    }

    return null;
  }

  function normalizeUnit(unit) {
    return String(unit ?? "")
      .toLowerCase()
      .replace(/µ/g, "u")
      .replace(/μ/g, "u")
      .replace(/\s+/g, "")
      // OCR frequente: la "l" finale viene letta come I, | o 1.
      .replace(/\/i$/i, "/l")
      .replace(/\/\|$/i, "/l")
      .replace(/\/1$/i, "/l")
      .replace(/^mmoul$/i, "mmol/l")
      .replace(/^mmol\/i$/i, "mmol/l")
      .replace(/^mmol\/\|$/i, "mmol/l")
      .replace(/^mmo1\/l$/i, "mmol/l")
      .replace(/^mg\/di$/i, "mg/dl")
      .replace(/^mg\/d1$/i, "mg/dl")
      .replace(/^ng\/mi$/i, "ng/ml")
      .replace(/^u\/i$/i, "u/l")
      .replace(/^ui\/i$/i, "ui/l")
      .replace("litre", "l")
      .replace("liter", "l")
      .replace(/\.$/, "")
      .replace(/^ml\/min\/1[.,]73(?:m(?:\^?2|²))?$/, "ml/min/1.73m2")
      .replace(/^mg\/gcrea(?:t(?:inina)?)?$/, "mg/g");
  }

  function normalizedUnitLoose(unit) {
    return normalizeUnit(unit)
      .replace("μ", "u")
      .replace("µ", "u");
  }

  function unitCompatibleWithConcept(concept, unit, label = "", targetLabel = "") {
    if (!concept) return true;

    const u = normalizedUnitLoose(unit);
    if (!u) return true;

    if (concept === "ACR" && /MICROALBUMIN|ALBUMINUR/i.test(label) && !/RAPPORTO|RAC/i.test(label) && ["mg/l", "mg/dl", "ug/ml"].includes(u)) return !targetLabel || /MICROALBUMIN|ALBUMINUR/i.test(targetLabel);

    const allowed = {
      PARVOVIRUS_B19_IGG: ["ui/ml"],
      PARVOVIRUS_B19_IGM: ["ui/ml"],
      TSH: [
        "mu/l", "mcru/ml",
        "uiu/ml", "uiu/l",
        "uui/ml", "uui/l",
        "miu/l", "miu/ml",
        "mui/l", "mui/ml"
      ],
      TTG_IGA: ["u/ml", "au/ml", "ku/l"],
      TTG_IGG: ["u/ml", "au/ml", "ku/l"],
      FT4: [
        "pmol/l", "ng/dl", "ng/l", "pg/ml"
      ],
      FT3: [
        "pmol/l", "pg/ml", "ng/l"
      ],
      HBA1C: [
        "%", "mmol/mol"
      ],
      CA_19_9: ["ku/l", "u/ml"],
      CA_125: ["ku/l", "u/ml"],
      TESTOSTERONE_FREE: [
        "ng/l", "pg/ml", "pmol/l", "nmol/l"
      ],
      TESTOSTERONE_TOTAL: [
        "ng/ml", "ng/dl", "nmol/l"
      ],
      FSH: [
        "mui/ml", "miu/ml", "iu/l", "ui/l"
      ],
      ESTRADIOL: [
        "pg/ml", "pmol/l"
      ],
      GLUCOSE: [
        "mg/dl", "mmol/l"
      ],
      BILIRUBIN_TOTAL: [
        "mg/dl", "umol/l"
      ],
      BILIRUBIN_DIRECT: [
        "mg/dl", "umol/l"
      ],
      BILIRUBIN_INDIRECT: [
        "mg/dl", "umol/l"
      ],
      PHOSPHATE: [
        "mg/dl", "mmol/l"
      ],
      AMYLASE: ["u/l", "ui/l"],
      CORTISOL: ["ug/dl", "nmol/l", "ng/ml"],
      PTH: [
        "pg/ml", "ng/l", "pmol/l"
      ],
      IRON: ["ug/dl", "umol/l"],
      COPPER: ["ug/dl", "ug/l", "umol/l"],
      ZINC: ["ug/l", "ug/dl", "umol/l"],
      FECAL_CALPROTECTIN: ["ug/g", "mg/kg"],
      GASTRIC_PARIETAL_ANTIBODIES: ["ku/l", "u/ml"],
      H_PYLORI_ANTIBODIES: ["eiu", "u/ml"],
      URIC_ACID: ["mg/dl", "umol/l", "mmol/l"],
      UREA: ["mg/dl", "mmol/l"],
      PCR: ["mg/dl", "mg/l"],
      ACR: ["mg/g", "mg/gcreat", "mg/gcreatinina"],
      BNP: ["ng/l", "pg/ml"],
      SODIUM: ["mmol/l", "meq/l"],
      POTASSIUM: ["mmol/l", "meq/l"],
      CHLORIDE: ["mmol/l", "meq/l"],
      CALCIUM_TOTAL: ["mg/dl", "mmol/l"],
      CREATININE: ["mg/dl", "umol/l", "mg/l"],
      EGFR: ["ml/min/1.73m2"],
      CHOLESTEROL_TOTAL: ["mg/dl", "mmol/l"],
      HDL: ["mg/dl", "mmol/l"],
      LDL: ["mg/dl", "mmol/l"],
      TRIGLYCERIDES: ["mg/dl", "mmol/l"],
      VITAMIN_D: ["ng/ml", "ug/l", "nmol/l"],
      ALT: ["u/l", "ui/l"],
      AST: ["u/l", "ui/l"],
      GGT: ["u/l", "ui/l"],
      CK: ["u/l", "ui/l"],
      ALP: ["u/l", "ui/l"],
      PSA_TOTAL: ["ng/ml", "ug/l", "ng/l", "ug/ml"],
      PSA_FREE: ["ng/ml", "ug/l", "ng/l", "ug/ml"]
    };

    const list = allowed[concept];
    if (!list) return true;

    return list.some(x => u === x);
  }

  function conceptsCompatible(aiExam, rawLabel) {
    const aiConcept = getExamConcept(aiExam);
    const rawConcept = getExamConcept(rawLabel);

    if (!aiConcept || !rawConcept) {
      return {
        ok: true,
        aiConcept,
        rawConcept
      };
    }

    return {
      ok: aiConcept === rawConcept,
      aiConcept,
      rawConcept
    };
  }

  function isTshReflexLabel(text) {
    return getExamConcept(text) === "TSH" && /\b(?:REFLEX|RIFLESS\w*)\b/.test(normalizeExamName(text));
  }

  const CATALOG_QUERY_ALIASES = {
    "SIDEREMIA": "FERRO",
    "VITAMINA B12": "COBALAMINA VIT B12",
    "B12": "COBALAMINA VIT B12",
    "NT PROBNP": "PEPTIDE NATRIURETICO TIPO B BNP O NT PROBNP",
    "NTPROBNP": "PEPTIDE NATRIURETICO TIPO B BNP O NT PROBNP",
    "LAD": "LATTATO DEIDROGENASI LDH",
    "P LAD": "LATTATO DEIDROGENASI LDH",
    "FLC KAPPA": "CATENE LEGGERE LIBERE KAPPA",
    "FLC LAMBDA": "CATENE LEGGERE LIBERE LAMBA",
    "FLC LAMBA": "CATENE LEGGERE LIBERE LAMBA",
    "MICROALBUMINURIA": "ALBUMINURIA MICROALBUMINURIA",
    "ALBUMINA URINARIA MICROALBUMINURIA": "ALBUMINURIA MICROALBUMINURIA",
    "CEA": "ANTIGENE CARCINO EMBRIONARIO CEA",
    "ANTIGENE CARCINOEMBRIONALE CEA": "ANTIGENE CARCINO EMBRIONARIO CEA",
    "CA 15 3": "ANTIGENE CARBOIDRATICO 15 3 CA 15 3",
    "PSA REFLEX": "ANTIGENE PROSTATICO SPECIFICO PSA REFLEX",
    "PSA": "ANTIGENE PROSTATICO SPECIFICO PSA REFLEX",
    "VELOCITA DI FILTRAZIONE GLOMERULARE": "CREATININA S CON EVENTUALE EGFR",
    "FILTRAZIONE GLOMERULARE": "CREATININA S CON EVENTUALE EGFR",
    "EGFR": "CREATININA S CON EVENTUALE EGFR"
  };

  function significantTokens(text) {
    const ignored = new Set([
      "P", "S", "U", "PLASMA", "SIERO", "SANGUE", "DOSAGGIO", "TEST"
    ]);

    return normalizeExamName(text)
      .split(" ")
      .filter(token => token.length >= 3 && !ignored.has(token));
  }

  function catalogScore(query, alias, options = {}) {
    let q = stripSpecimenPrefix(query);
    const a = stripSpecimenPrefix(alias);

    if (!q || !a) return 0;

    const aliasTarget = CATALOG_QUERY_ALIASES[q];
    if (aliasTarget) q = normalizeExamName(aliasTarget);

    if (q === a) return 1000;
    const containsPhrase = (text, phrase) => (` ${text} `).includes(` ${phrase} `);
    const contained = options.wholeWords
      ? containsPhrase(a, q) || containsPhrase(q, a)
      : a.includes(q) || q.includes(a);
    if (contained) {
      const minLen = Math.min(a.length, q.length);
      return 800 + Math.min(150, minLen);
    }

    const qTokens = significantTokens(q);
    const aTokens = significantTokens(a);

    if (!qTokens.length || !aTokens.length) return 0;

    const aSet = new Set(aTokens);
    const matched = qTokens.filter(token => aSet.has(token)).length;
    const coverage = matched / qTokens.length;
    const reverse = matched / aTokens.length;

    if (coverage === 1) return 650 + Math.round(reverse * 100);
    if (coverage >= 0.75 && matched >= 2) return 500 + Math.round(coverage * 100);

    return 0;
  }

  return {
    urinalysisSections,
    isUrineComponentLabel,
    normalizeExamName,
    detectSpecimen,
    specimenCompatible,
    stripSpecimenPrefix,
    getExamConcept,
    normalizeUnit,
    normalizedUnitLoose,
    unitCompatibleWithConcept,
    isTshReflexLabel,
    conceptsCompatible,
    significantTokens,
    catalogScore
  };
})();

if (typeof module !== "undefined") module.exports = SegretarioLab;
