"use strict";

  // ============================================================
  // v0.15.13 - alias LAD/FLC e nuovi complessi monoclonali/Bence-Jones
  // v0.15.12 - preferenze cliniche: <x come x, TSH reflex contestuale, sierologie IgG/IgM
  // v0.15.11 - audit hardening: comparatori, catalogo, sierologie, retry e guardie writer
  // v0.15.0 - WORKFLOW REFERTO NON PRESCRITTO
  // ============================================================

  const WORKFLOW_MODE = {
    PRESCRIBED: "prescribed",
    UNPRESCRIBED: "unprescribed",
    PRESCRIPTION_LIST: "prescription_list"
  };

  // Voci principali della branca 11 Laboratorio ricontrollate nel catalogo
  // locale CVP 2026-10-30. Per i referti composti si crea UNA sola riga Eumed
  // e il dettaglio viene scritto nel campo Referto.
  const UNPRESCRIBED_FIXED_COMPLEX_CODES = {
    EMOCROMO: "90.62.2_2",
    PROTIDOGRAMMA: "90.38.4_0",
    URINE: "90.44.3_0",
    PSA_REFLEX: "90.56.9_0",
    BILIRUBINA: "90.10.5_3",
    TIPIZZAZIONE_LINFOCITARIA: "91.47.C_2",
    TIPIZZAZIONE_MONOCLONALE: "90.69.2_2",
    BENCE_JONES: "90.69.2_3"
  };

  function findCatalogEntryByCode(code) {
    const wanted = String(code || "").trim();
    if (!wanted) return null;
    return labCatalog.find(entry => String(entry?.code || "") === wanted) || null;
  }

  function catalogEntrySpecimen(entry) {
    const raw = String(entry?.name || "").toUpperCase();
    const n = normalizeExamName(raw);

    const serumSpecific =
      raw.includes("[S]") ||
      raw.includes("[P]") ||
      n.includes("SIERO") ||
      n.includes("PLASMA");

    const urineSpecific =
      raw.includes("[U]") ||
      raw.includes("[DU]") ||
      n.includes("URINE") ||
      n.includes("URINARIO") ||
      n.includes("URINARIA");

    if (serumSpecific && !urineSpecific) return "SERUM";
    if (urineSpecific && !serumSpecific) return "URINE";
    if (serumSpecific && urineSpecific) return "MULTI";
    return "";
  }

  function sanitizeCreationCatalogAlias(alias) {
    let s = String(alias || "").trim();
    if (!s) return "";

    // Molte aliases CVP contengono istruzioni amministrative che citano ALTRI
    // esami ("Non associabile a...", "Incluso: ..."). Quelle parole non sono
    // sinonimi e non devono influenzare il resolver che CREA una nuova riga.
    s = s.split(/(?:[.;]\s*|\s+-\s+|\s+)(?:Non associabile|Inclus[oa]|Erogabile|Salvo range|Se TSH|Per la valutazione|Nell'ambito)\b/i)[0];
    return s.trim();
  }

  function buildUnprescribedDecisionContext(reportText, rawResults = []) {
    const rawLabels = (rawResults || [])
      .map(item => `${item?.raw_label || ""} ${item?.exam || ""}`.trim())
      .filter(Boolean)
      .join("\n");
    const source = `${String(reportText || "")}\n${rawLabels}`;
    const n = normalizeExamName(source);

    const thyroidHasFreeHormones =
      /(?:^|\s)FT4(?:\s|$)/.test(n) ||
      /(?:^|\s)FT3(?:\s|$)/.test(n) ||
      n.includes("TIROXINA LIBERA") ||
      n.includes("TRIIODOTIRONINA LIBERA");

    const lines = String(source || "").replace(/\r/g, "").split("\n");
    const serology = {
      ROSOLIA: { igg: false, igm: false },
      VARICELLA: { igg: false, igm: false },
      HAV: { igg: false, igm: false }
    };

    for (const rawLine of lines) {
      const line = normalizeExamName(rawLine || "");
      if (!line) continue;

      let family = "";
      if (line.includes("ROSOLIA") || line.includes("RUBELL")) family = "ROSOLIA";
      else if (line.includes("VARICELL") || /(?:^|\s)VZV(?:\s|$)/.test(line)) family = "VARICELLA";
      else if (/(?:^|\s)HAV(?:\s|$)/.test(line) || line.includes("EPATITE A")) family = "HAV";
      if (!family) continue;

      if (/(?:^|\s)IGG(?:\s|$)/.test(line)) serology[family].igg = true;
      if (/(?:^|\s)IGM(?:\s|$)/.test(line)) serology[family].igm = true;
    }

    // Metodo LDL: nei referti AOU la dicitura "(metodo diretto)" può stare
    // sulla riga immediatamente successiva a P-LDL COLESTEROLO. Conserviamo
    // questa informazione nel contesto così il resolver può scegliere la voce
    // prescrivibile corretta invece di dichiarare ambiguità diretto/indiretto.
    let ldlMethod = "";
    for (let i = 0; i < lines.length; i++) {
      const line = normalizeExamName(lines[i] || "");
      if (!/\bLDL\b/.test(line)) continue;
      const window = normalizeExamName(lines.slice(i, i + 3).join(" "));
      if (/METODO DIRETT|DETERMINAZIONE DIRETT/.test(window) && !/INDIRETT/.test(window)) {
        ldlMethod = "direct";
        break;
      }
      if (/INDIRETT|CALCOLAT|FRIEDEWALD/.test(window)) {
        ldlMethod = "indirect";
        break;
      }
    }

    const urineCreatinineForAcr = lines.some((line, index) => {
      if (!/^U\s+CREATININA\b/.test(normalizeExamName(line))) return false;
      const nearby = normalizeExamName(lines.slice(Math.max(0, index - 3), index + 5).join("\n"));
      return /RAPP(?:ORTO)?\s+(?:U\s+)?ALBUMINA\s+(?:U\s+)?CREATININA/.test(nearby);
    });
    return { thyroidHasFreeHormones, serology, ldlMethod, urineCreatinineForAcr };
  }

  function serologyFamilyState(context, family) {
    return context?.serology?.[family] || { igg: false, igm: false };
  }

  function preferredCreationCatalogDecision(query, context = {}) {
    const n = normalizeExamName(query || "");
    if (!n) return null;
    const concept = getExamConcept(query || "");

    const exact = code => {
      const entry = findCatalogEntryByCode(code);
      return entry ? { entry, score: 3000, preferred: true } : null;
    };

    // INR is the reported measure of prothrombin time, often printed on a
    // separate row beneath the PT heading in scanned laboratory reports.
    if (/^(?:I\s*N\s*R|INTERNATIONAL NORMALI[ZS]ED RATIO)$/.test(n)) return exact("90.75.4_0");

    // Queste denominazioni condividono parole con prestazioni genetiche e con
    // varianti di matrice: la voce esatta deve prevalere sul fuzzy matching.
    const urine = detectSpecimen(query) === "URINE";
    const timed = /\b24\s*H\b|\b24\s*ORE\b|\bGIORNALIER/.test(n);
    if (concept === "CORTISOL") {
      if (/\bMATTINO\b/.test(n)) return exact("90.15.3_2");
      if (/\bPOMERIGGIO\b/.test(n)) return exact("90.15.3_3");
      return {blocked:true,reason:"Cortisolo sierico: orario del prelievo non indicato nell'etichetta; scegliere manualmente mattino o pomeriggio."};
    }
    if (concept === "AMYLASE" && !urine) return exact("90.06.4_2");
    if (concept === "ALP" && !/OSSE|OSSO|ISOENZIM/.test(n)) return exact("90.23.5_0");
    if (concept === "GGT") return exact(urine ? "90.25.5_3" : "90.25.5_2");
    if (/^(?:FOSFORO|FOSFOREMIA|FOSFATEMIA|FOSFATO(?: INORGANICO)?)$/.test(n) && !urine) return exact("90.24.3_2");
    if (urine && /FOSFAT|FOSFORO/.test(n)) return exact(timed ? "90.24.3_4" : "90.24.3_3");
    if (urine && /ACIDO URICO|URATO|URICOSUR/.test(n)) return exact(timed ? "90.43.5_4" : "90.43.5_3");
    if (urine && /CALCIO|CALCIUR/.test(n) && timed) return exact("90.11.4_3");
    if (urine && /ACIDO CITRICO|CITRAT/.test(n) && timed) return exact("90.02.2_3");
    if (urine && /ACIDO OSSALICO|OSSALAT/.test(n)) return exact("90.35.3_0");

    if (/\bNON HDL\b/.test(n)) return { blocked: true, reason: "Colesterolo non-HDL: dato derivato senza prestazione autonoma univoca nel catalogo. Consulta il valore nel referto originale." };
    if (detectSpecimen(query) !== "URINE" && /^COLESTEROLO(?: TOTALE)?(?: S)?$/.test(stripSpecimenPrefix(query))) return exact("90.14.3_0");

    // Il rapporto albumina/creatinina non e' il dosaggio della creatinina
    // urinaria per ACR. Questa guardia deve precedere i mapping creatinina.
    if (/RAPP(?:ORTO)?\s+(?:U\s+)?ALBUMINA\s+(?:U\s+)?CREATININA|RAPPORTO\s+ALB\s+CRE|^(?:ACR|RAC)(?:\s|$)/.test(n)) {
      return { blocked: true, reason: "Rapporto albumina/creatinina urinario (ACR), non creatinina sierica: nessuna voce catalogo univoca per il rapporto" };
    }
    if (concept === "FT3") return exact("90.43.3_0");

    // Sierologie con voce diversa per stato immune vs ricerca di infezione.
    // Regola operativa: solo IgG nel referto => stato immune; IgG + IgM =>
    // ricerca di infezione attiva. Non dipendiamo da un quesito clinico che
    // normalmente non compare nel referto ematochimico.
    if (n.includes("ROSOLIA") || n.includes("RUBELL")) {
      const state = serologyFamilyState(context, "ROSOLIA");
      const hasIgM = /\bIGM\b/.test(n) || state.igm;
      const hasIgG = /\bIGG\b/.test(n) || state.igg;
      if (hasIgM) return exact("91.26.D_0");
      if (hasIgG) return exact("91.26.E_0");
    }

    if (n.includes("VARICELL") || /\bVZV\b/.test(n)) {
      const state = serologyFamilyState(context, "VARICELLA");
      const lineIgM = /\bIGM\b/.test(n);
      const lineIgG = /\bIGG\b/.test(n);
      if (lineIgM) return exact("91.26.C_4");
      if (lineIgG) return exact(state.igm ? "91.26.C_3" : "91.26.C_2");
    }

    if (/\bHAV\b/.test(n) || n.includes("EPATITE A")) {
      const state = serologyFamilyState(context, "HAV");
      const lineIgM = /\bIGM\b/.test(n);
      const lineIgG = /\bIGG\b/.test(n);
      if (lineIgM) return exact("91.17.6_3");
      if (lineIgG) return exact(state.igm ? "91.17.6_2" : "91.17.8_0");
    }

    if (/ANTI ?HBC|\bHBCAB\b/.test(n)) {
      return { blocked: true, reason: "Anti-HBc isolato: nessuna voce prescrivibile individuale univoca nel catalogo locale" };
    }

    // Voci routine che nel CVP hanno aliases/varianti abbastanza vicine da
    // rendere il fuzzy matching pericoloso in creazione riga.
    if (/\bHBA1C\b/.test(n) || n.includes("EMOGLOBINA GLICATA")) return exact("90.28.1_0");

    // Marcatori tumorali: nel catalogo CEA ha più aliases/varianti quasi
    // equivalenti (e persino aliases amministrativi su altre voci). Per la
    // routine sierica scegliamo esplicitamente la prestazione corretta.
    if (/\bCEA\b/.test(n) || n.includes("CARCINO EMBRION") || n.includes("CARCINOEMBRION")) {
      return exact("90.56.3_2");
    }
    if (/\bCA 15 3\b/.test(n) || n.includes("ANTIGENE CARBOIDRATICO 15 3")) {
      return exact("90.55.2_0");
    }

    // 1,25-diidrossivitamina D è una prestazione diversa dalla 25-OH vitamina D.
    if ((/\b1 25\b/.test(n) || n.includes("1 25 VITAMINA D")) && n.includes("VITAMINA D")) {
      return exact("90.44.5_2");
    }

    // Vitamina D di routine / 25-OH: va distinta dalla 1,25-OH.
    // Nei referti AOU/Synlab la riga può essere semplicemente "S-VITAMINA D"
    // e la specifica "25 idrossicalciferolo" può comparire sulla riga seguente:
    // il concetto VITAMIN_D identifica quindi la prestazione 25-OH.
    if (concept === "VITAMIN_D" || n.includes("25 IDROSSICALCIFEROLO") || /\b25 OH\b/.test(n)) {
      return exact("90.44.6_2");
    }

    // Analiti che nel catalogo hanno voce padre + variante specifica per siero/plasma.
    // In creazione riga scegliamo direttamente il codice figlio mostrato da Eumed,
    // evitando ambiguità con la voce padre o con varianti non pertinenti.
    if (concept === "B12" || n.includes("COBALAMINA") || /\bB ?12\b/.test(n)) {
      return exact("90.13.5_2");
    }

    if (concept === "LDH" || /\bLDH\b/.test(n) || /\bLAD\b/.test(n) || n.includes("LATTATO DEIDROGENASI") || n.includes("LATTATODEIDROGENASI")) {
      return exact("90.29.2_2");
    }

    if (concept === "VES" || /\bV E S\b/.test(n)) return exact("90.82.5_0");

    if ((/\bCK\b/.test(n) || n.includes("CREATINFOSFOCHINASI") || n.includes("CREATINCHINASI")) &&
        !/CK.?MB|ISOENZ|DOPO SFORZO/.test(n)) return exact("90.15.4_2");

    if (concept === "TSH" || /\bTSH\b/.test(n) || n.includes("TIREOTROPINA")) {
      if (n.includes("REFLEX") || n.includes("RIFLESS")) return exact("90.41.8_0");
      // Preferenza operativa: TSH isolato => TSH Reflex; se nello stesso
      // referto compaiono FT4 e/o FT3 => TSH standard non-reflex.
      return context?.thyroidHasFreeHormones
        ? exact("90.42.1_0")
        : exact("90.41.8_0");
    }

    if ((concept === "CRP" || n.includes("PROTEINA C REATTIVA")) &&
        /ALTA SENS|ULTRA SENS|ULTRASENS|HS.?CRP|HS PCR/.test(n)) return exact("90.72.3_3");

    if (n.includes("PROCALCITONINA")) return exact("90.38.Z_2");

    if ((concept === "APTT" || /\bAPTT\b/.test(n) || n.includes("TROMBOPLASTINA PARZIALE")) &&
        !/LAC|LUPUS|ANTICOAGULANT/.test(n)) return exact("90.76.1_0");

    if ((concept === "PT" || /\bTEMPO DI PROTROMBINA\b/.test(n) || /(?:^| )PT(?: |$)/.test(n)) &&
        !/PROTEINA C|PROTEINA S/.test(n)) return exact("90.75.4_0");

    if (n.includes("SATURAZIONE TRANSFERRINA") || /\bTIBC\b/.test(n)) return exact("SATTRANSF");

    // Creatinina urinaria: il catalogo distingue 24h e voce per calcolo ACR.
    // Se il referto dice solo "U-creatinina" non inventiamo quale delle due.
    if (n.includes("CREATININA") && /ACR|ALBUMIN.?CREAT/.test(n)) return exact("90.16.3_7");
    if (concept === "CREATININE_URINE" || (concept === "CREATININE" && detectSpecimen(query) === "URINE")) {
      if (/24 ?H|24 ORE|GIORNALIER/.test(n)) return exact("90.16.3_3");
      if (/ACR|ALBUMIN.?CREAT|RAPPORTO/.test(n)) return exact("90.16.3_7");
      if (context?.urineCreatinineForAcr && !/MINZ|DROGHE|PERITONE|DIALISI/.test(n)) return exact("90.16.3_7");
      return { blocked: true, reason: "Creatinina urinaria senza tipologia prescrivibile univoca" };
    }

    // Il rapporto ACR non ha nel catalogo locale una voce unica inequivoca.
    if (/RAPPORTO.*ALBUMIN.*CREAT|ALBUMIN.*CREAT.*RAPPORTO|\bACR\b/.test(n)) {
      return { blocked: true, reason: "Rapporto albumina/creatinina senza voce catalogo univoca" };
    }

    // LDL: se il referto specifica diretto/indiretto possiamo decidere; altrimenti
    // lasciamo l'ambiguità esplicita anziché scegliere arbitrariamente.
    if (concept === "LDL") {
      if ((/DIRETT/.test(n) && !/INDIRETT/.test(n)) || context?.ldlMethod === "direct") {
        return exact("90.13.C_0");
      }
      if (/INDIRETT|CALCOLAT|FRIEDEWALD/.test(n) || context?.ldlMethod === "indirect") {
        return exact("90.13.B_0");
      }
    }

    return null;
  }

  function creationCatalogScore(query, entry) {
    const aliases = [
      entry?.name,
      ...(Array.isArray(entry?.aliases) ? entry.aliases : [])
    ]
      .map(sanitizeCreationCatalogAlias)
      .filter(Boolean);

    let base = 0;
    for (const alias of aliases) {
      // Non accettare "glicemia" dentro "ipoglicemia": in creazione di
      // prestazioni valgono parole intere, non sottostringhe di altre parole.
      base = Math.max(base, catalogScore(query, alias, { wholeWords: true }));
    }
    if (!base) return 0;

    const qSpecimen = detectSpecimen(query);
    const eSpecimen = catalogEntrySpecimen(entry);
    let bonus = 0;

    // In creazione riga la matrice specifica è importante: se il referto
    // è P-/S- preferisci la prestazione [S], se è U- preferisci [U].
    if (qSpecimen === "SERUM") {
      if (eSpecimen === "SERUM") bonus += 170;
      else if (eSpecimen === "MULTI") bonus += 45;
      else if (eSpecimen === "URINE") return 0;
    } else if (qSpecimen === "URINE") {
      if (eSpecimen === "URINE") bonus += 170;
      else if (eSpecimen === "MULTI") bonus += 45;
      else if (eSpecimen === "SERUM") return 0;
    }

    const queryConcept = getExamConcept(query);
    const entryConcept = getExamConcept(entry?.name || "");
    if (queryConcept && entryConcept && queryConcept === entryConcept) {
      bonus += 80;
    }

    // Penalizza qualificatori clinicamente diversi che possono condividere
    // lo stesso alias amministrativo del catalogo. Esempio reale: "VITAMINA B12"
    // non deve diventare "COBALAMINA (VIT. B12) ATTIVA [S]" solo perché [S]
    // riceve un bonus di matrice.
    const qn = normalizeExamName(query);
    const en = normalizeExamName(entry?.name || "");
    const qualifiers = [
      ["ATTIVA", 320],
      ["REFLEX", 180],
      ["24H", 220],
      ["POST PRANDIALE", 220],
      ["POCT", 220],
      ["LIQUOR", 260],
      ["LIQ AMNIOTICO", 260],
      ["PERITONEALE", 260],
      ["ERITROCITARIO", 260],
      ["INTRAERITROCITARIO", 260]
    ];

    for (const [qualifier, penalty] of qualifiers) {
      if (en.includes(qualifier) && !qn.includes(qualifier)) bonus -= penalty;
    }

    // Le voci figlie/specifiche del CVP sono in genere quelle mostrate
    // nell'autocomplete Eumed quando esiste una variante di matrice.
    if (String(entry?.code || "").includes("_")) bonus += 8;

    return base + bonus;
  }

  function matchCatalogForCreation(query, context = {}) {
    if (!labCatalog.length) return null;

    const preferred = preferredCreationCatalogDecision(query, context);
    if (preferred?.blocked) {
      return { blocked: true, reason: preferred.reason || "Voce catalogo non univoca" };
    }
    if (preferred?.entry) {
      return {
        entry: preferred.entry,
        score: preferred.score || 3000,
        candidates: [{ entry: preferred.entry, score: preferred.score || 3000 }],
        preferred: true
      };
    }

    const ranked = labCatalog
      .map(entry => ({ entry, score: creationCatalogScore(query, entry) }))
      .filter(x => x.score >= 650)
      .sort((a, b) => b.score - a.score);

    if (!ranked.length) return null;

    const best = ranked[0];
    const second = ranked[1];

    // Se due voci hanno lo stesso parent_code, scegli la più specifica per
    // matrice anziché dichiarare ambiguità (es. POTASSIO [S] vs S/U/dU).
    if (second && best.score - second.score < 55) {
      const sameParent =
        String(best.entry?.parent_code || "") &&
        String(best.entry?.parent_code || "") ===
          String(second.entry?.parent_code || "");

      const qSpec = detectSpecimen(query);
      const bestSpec = catalogEntrySpecimen(best.entry);
      const secondSpec = catalogEntrySpecimen(second.entry);

      const bestClearlySpecific =
        (qSpec === "SERUM" && bestSpec === "SERUM" && secondSpec !== "SERUM") ||
        (qSpec === "URINE" && bestSpec === "URINE" && secondSpec !== "URINE");

      if (!sameParent && !bestClearlySpecific && best.score < 980) {
        return {
          ambiguous: true,
          candidates: ranked.slice(0, 5)
        };
      }
    }

    return {
      entry: best.entry,
      score: best.score,
      candidates: ranked.slice(0, 5)
    };
  }

  function isMolecularMicrobiologyText(text) {
    const n = normalizeExamName(text || "");
    return /(?:^| )(DNA|RNA)(?: |$)|\bPCR\b|ACIDI NUCLEICI|ANALISI QUALITATIVA.*DNA|ANALISI QUANTITATIVA.*DNA|ANALISI QUALITATIVA.*RNA|ANALISI QUANTITATIVA.*RNA|AMPLIFICAZ|GENOM/.test(n);
  }

  function looksLikeSerologyText(text) {
    const n = normalizeExamName(text);
    if (!n) return false;
    if (isMolecularMicrobiologyText(text)) return false;

    if (
      n.includes("ANTICORP") ||
      n.includes("IMMUNOBLOT") ||
      n.includes("WESTERN BLOT") ||
      n.includes("SIEROLOG") ||
      n.includes("VDRL") ||
      n.includes("TPHA") ||
      n.includes("TPPA") ||
      /\bRPR\b/.test(n) ||
      /\bANA\b/.test(n) ||
      /\bENA\b/.test(n) ||
      /\bANCA\b/.test(n) ||
      /\bASLO\b/.test(n) ||
      n.includes("ANTINUCLE") ||
      n.includes("ANTI NUCLE") ||
      n.includes("TRANSGLUTAMIN") ||
      n.includes("ENDOMIS") ||
      n.includes("GLIADIN") ||
      n.includes("STREPTOLIS") ||
      n.includes("COOMBS INDIRETTO")
    ) {
      return true;
    }

    if (
      /\b(HBSAG|HBEAG)\b/.test(n) ||
      /ANTI ?HB[SEC]/.test(n) || /\bHB[SEC]AB\b/.test(n) ||
      (n.includes("HIV") && (n.includes("P24") || n.includes("ANTIGEN"))) ||
      (n.includes("HCV") && n.includes("ANTIGEN"))
    ) {
      return true;
    }

    const infectious =
      /(CITOMEGAL|\bCMV\b|TOXOPLAS|ROSOL|RUBELL|EPSTEIN|\bEBV\b|HERPES|\bHSV\b|VARICELL|PARVOVIR|BORREL|TREPON|SIFIL|CHLAMYD|MYCOPLAS|HELICOBACT|EPATITE|\bHAV\b|\bHBV\b|\bHCV\b|\bHIV\b|SARS COV)/.test(n);

    return infectious && /(\bAC\s+ANTI\b|\bANTI\s*HCV\b|IGG|IGM|IGA|ANTIC|ANTIGEN|REATTIV|POSITIV|NEGATIV)/.test(n);
  }

  function isSerologyCatalogEntry(entry) {
    const n = normalizeExamName(entry?.name || "");
    if (!n) return false;

    if (n.includes("ANTICORP") || n.includes("IMMUNOBLOT")) return true;

    return (
      /(VIRUS|TOXOPLAS|TREPON|BORREL|CHLAMYD|MYCOPLAS|HELICOBACT|SIFIL)/.test(n) &&
      /(ANTIGEN|IGG|IGM|P24|VDRL|RPR|TPHA|TPPA)/.test(n)
    );
  }

  function cleanupSerologyQuery(text) {
    let s = String(text || "")
      .replace(/\t+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Togli la parte chiaramente risultativa lasciando il nome dell'esame.
    s = s.replace(
      /\s+(?:POSITIV[OA]?|NEGATIV[OA]?|REATTIV[OA]?|NON\s+REATTIV[OA]?|DUBBI[OA]?|ASSENT[EI]|PRESENT[EI])\b.*$/i,
      ""
    );

    s = s.replace(
      /\s+[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?\s*(?:AU\/ML|IU\/ML|UI\/ML|U\/ML|INDEX|COI|S\/CO|RATIO|TITOLO|UA\/ML|U\/L|KU\/L)?\b.*$/i,
      ""
    );

    s = s
      .replace(/\bCMV\b/gi, "CITOMEGALOVIRUS")
      .replace(/\bEBV\b/gi, "VIRUS EPSTEIN BARR")
      .replace(/^ANA$/i, "ANTICORPI ANTI ANTIGENI INTRACELLULARI ANA")
      .replace(/^ENA$/i, "ANTICORPI ANTI ANTIGENI INTRACELLULARI SPECIFICI ENA")
      .replace(/^ANCA$/i, "ANTICORPI ANTI CITOPLASMA DEI NEUTROFILI ANCA")
      .replace(/^ASLO$/i, "ANTISTREPTOLISINA O ASLO")
      .trim();

    return s;
  }

  function preferredSerologyCatalogEntry(text, context = {}) {
    const n = normalizeExamName(text || "");
    if (!n || isMolecularMicrobiologyText(text)) return null;

    // Per Rosolia, Varicella e HAV scegliamo la variante catalogo in base
    // alla combinazione effettivamente presente nel referto: solo IgG = stato
    // immune; presenza di IgM (tipicamente insieme alle IgG) = infezione attiva.
    if (n.includes("ROSOLIA") || n.includes("RUBELL")) {
      const state = serologyFamilyState(context, "ROSOLIA");
      if (/\bIGM\b/.test(n) || state.igm) return findCatalogEntryByCode("91.26.D_0");
      if (/\bIGG\b/.test(n) || state.igg) return findCatalogEntryByCode("91.26.E_0");
    }
    if (n.includes("VARICELL") || /\bVZV\b/.test(n)) {
      if (/\bIGM\b/.test(n)) return findCatalogEntryByCode("91.26.C_4");
      if (/\bIGG\b/.test(n)) {
        const state = serologyFamilyState(context, "VARICELLA");
        return findCatalogEntryByCode(state.igm ? "91.26.C_3" : "91.26.C_2");
      }
    }
    if (/\bHAV\b/.test(n) || n.includes("EPATITE A")) {
      if (/\bIGM\b/.test(n)) return findCatalogEntryByCode("91.17.6_3");
      if (/\bIGG\b/.test(n)) {
        const state = serologyFamilyState(context, "HAV");
        return findCatalogEntryByCode(state.igm ? "91.17.6_2" : "91.17.8_0");
      }
    }

    // Profili/virus più comuni. Una PCR/DNA/RNA non è sierologia e viene
    // esclusa sopra: non deve mai diventare automaticamente "anticorpi".
    if ((/\bHIV\b/.test(n) || n.includes("IMMUNODEFIC")) && (n.includes("P24") || n.includes("ANTICORP") || n.includes("ANTIGEN"))) {
      return findCatalogEntryByCode("91.23.F_0");
    }
    if ((/\bHCV\b/.test(n) || n.includes("EPATITE C")) && n.includes("ANTIGEN")) {
      return findCatalogEntryByCode("91.19.6_0");
    }
    if ((/\bHCV\b/.test(n) || n.includes("EPATITE C")) && (n.includes("ANTICORP") || /ANTI ?HCV/.test(n) || /\bIG[GM]\b/.test(n))) {
      return findCatalogEntryByCode("91.19.5_0");
    }
    if ((/\bCMV\b/.test(n) || n.includes("CITOMEGALOVIRUS")) && (n.includes("ANTICORP") || /\bIG[GM]\b/.test(n) || n.includes("SIEROLOG"))) {
      return findCatalogEntryByCode("91.15.F_0");
    }
    if (n.includes("TOXOPLAS") && (n.includes("ANTICORP") || /\bIG[GM]\b/.test(n) || n.includes("SIEROLOG"))) {
      return findCatalogEntryByCode("91.09.D_0");
    }
    if ((/\bEBV\b/.test(n) || n.includes("EPSTEIN BARR")) && (n.includes("ANTICORP") || /\bIG[GM]\b/.test(n) || /VCA|EBNA/.test(n))) {
      return findCatalogEntryByCode("91.21.6_0");
    }

    // Marcatori HBV singoli: distinguere antigeni e anticorpi.
    if (/ANTI ?HBS|\bHBSAB\b/.test(n) || (n.includes("ANTICORP") && n.includes("HBS"))) return findCatalogEntryByCode("91.18.3_0");
    if (/\bHBSAG\b/.test(n) && !/ANTI ?HBS|\bHBSAB\b/.test(n)) return findCatalogEntryByCode("91.18.5_0");
    if (/ANTI ?HBE|\bHBEAB\b/.test(n) || (n.includes("ANTICORP") && n.includes("HBE"))) return findCatalogEntryByCode("91.18.2_0");
    if (/\bHBEAG\b/.test(n) && !/ANTI ?HBE|\bHBEAB\b/.test(n)) return findCatalogEntryByCode("91.18.4_0");

    if ((n.includes("SARS COV") || n.includes("COVID")) && (n.includes("ANTICORP") || /\bIGG\b/.test(n))) {
      return findCatalogEntryByCode("91.13.1_48");
    }
    if (n.includes("HELICOBACTER") && (n.includes("ANTICORP") || /\bIG[GM]\b/.test(n))) {
      return findCatalogEntryByCode("90.84.8_4");
    }

    if (n.includes("TREPONEMA") || n.includes("SIFIL") || n.includes("TPHA") || n.includes("TPPA")) {
      return findCatalogEntryByCode("91.10.B_2");
    }

    // Autoimmunità / sierologia classica.
    if (/\bANA\b/.test(n) || n.includes("ANTI NUCLE") || n.includes("ANTINUCLE")) {
      if (n.includes("REFLEX") || n.includes("RIFLESS")) {
        return findCatalogEntryByCode("90.524_0") || findCatalogEntryByCode("90.52.4_0");
      }
      return findCatalogEntryByCode("90.52.4_0");
    }
    if (/\bENA\b/.test(n) || n.includes("ANTIGENI INTRACELLULARI SPECIFICI") || n.includes("CTD SCREEN")) {
      return findCatalogEntryByCode("90.47.3_0");
    }
    if (/\bP[ -]?ANCA\b/.test(n)) return findCatalogEntryByCode("90.48.2_2");
    if (/\bC[ -]?ANCA\b/.test(n)) return findCatalogEntryByCode("90.48.2_3");
    if (/\bANCA\b/.test(n)) return findCatalogEntryByCode("ANCA") || findCatalogEntryByCode("90.48.2");

    if (n.includes("TRANSGLUTAMIN")) {
      if (/\bIGG\b/.test(n)) return findCatalogEntryByCode("90.53.D_3");
      if (/\bIGA\b/.test(n)) return findCatalogEntryByCode("90.53.D_2");
    }

    if (/\bASLO\b/.test(n) || n.includes("ANTISTREPTOLIS")) {
      return findCatalogEntryByCode("91.08.5_0");
    }

    return null;
  }

  function buildSerologyExcerpt(lines, index) {
    const out = [];
    const current = String(lines[index] || "").trim();
    if (current) out.push(current);

    // Aggiungi solo eventuali righe di continuazione del RISULTATO corrente.
    // Non includere la sierologia precedente/successiva: ogni prestazione deve
    // avere il proprio referto, senza contaminazioni da test vicini.
    let hasDetail = false;
    for (let i = index + 1; i < Math.min(lines.length, index + 7); i++) {
      const line = String(lines[i] || "").trim();
      if (!line) continue;
      if (/^(?:Pag(?:ina)?\.?\s+\d+|Validat|Firmat|Rappresentazione)/i.test(line)) break;
      // Il metodo può separare l'esito dal titolo, indice o concentrazione.
      if (i === index + 1 && /^Metodo\s*:/i.test(line)) continue;
      if (/^(?:Concentrazione|Titolo|Index|Indice|COI|S\/CO|Ratio)\s*:?\s*[<>≤≥=]?\s*\d/i.test(line)) {
        out.push(line);
        hasDetail = true;
        continue;
      }
      if (hasDetail && /^(?:(?:ASSENT[EI]|PRESENT[EI]|DUBBI[OA]|NEGATIV[OA]|POSITIV[OA])\s+(?:DA|FINO|INFERIOR[EI](?:\s+A)?|SUPERIOR[EI](?:\s+A)?)|(?:SUP|INF)\.?\s+A)\s+\d/i.test(line)) {
        out.push(line);
        continue;
      }
      if (hasDetail) break;
      if (looksLikeSerologyText(line)) break;
      if (/^[BPSU]-\S+/i.test(line) || /^PROFILO\s+/i.test(line)) break;

      // Righe tipiche di prosecuzione: esito qualitativo, titolo, indice o valore.
      if (
        /^(?:POSITIV|NEGATIV|REATTIV|NON\s+REATTIV|DUBBI|ASSENT|PRESENT)/i.test(line) ||
        /^(?:TITOLO|INDEX|COI|S\/CO|RATIO)\b/i.test(line) ||
        /^[<>≤≥]?[+-]?\d+(?:[.,]\d+)?\b/.test(line)
      ) {
        out.push(line);
        continue;
      }

      break;
    }

    return [...new Set(out)].join("\n").trim();
  }

  function mergeUniqueLongReportText(...parts) {
    const seen = new Set();
    const out = [];
    for (const part of parts) {
      for (const line of String(part || "").replace(/\r/g, "").split("\n")) {
        const clean = line.replace(/\s+/g, " ").trim();
        if (!clean) continue;
        const key = normalizeExamName(clean);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
      }
    }
    return normalizeLongReportText(out.join("\n"));
  }

  function detectSerologyComplexItems(reportText, reportDate, context = {}) {
    const lines = cleanReportLines(reportText);
    const groups = new Map();
    const unmatched = [];

    // Profilo HBV completo: se sono presenti più componenti tipiche, usa la
    // prestazione Reflex unica del catalogo anziché creare tre righe.
    const nReport = normalizeExamName(lines.filter(line => !isMolecularMicrobiologyText(line)).join(" "));
    const hbvMarkers = [
      /\bHBSAG\b/.test(nReport),
      /ANTI\s*HBS|ANTICORPI\s*HBS/.test(nReport),
      /ANTI\s*HBC|ANTICORPI\s*HBC/.test(nReport)
    ].filter(Boolean).length;

    if (hbvMarkers >= 2) {
      const hbvEntry = findCatalogEntryByCode("91.18.6_0");
      if (hbvEntry) {
        const hbvLines = lines.flatMap((line,i) =>
          !isMolecularMicrobiologyText(line) && /HBV|EPATITE B|HBSAG|HBEAG|ANTI.?HBS|ANTI.?HBC|ANTI.?HBE/i.test(line)
            ? [buildSerologyExcerpt(lines,i)] : []
        );
        if (hbvLines.length) {
          groups.set(`CAT:${hbvEntry.code}`, {
            exam: hbvEntry.name,
            catalogCode: hbvEntry.code,
            catalogEntry: hbvEntry,
            complexKind: "SIEROLOGIA",
            reportDate,
            text: hbvLines.join("\n").trim(),
            source: "serology-local"
          });
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!looksLikeSerologyText(line)) continue;

      // Le righe HBV già incluse nel profilo reflex non vanno duplicate.
      if (hbvMarkers >= 2 && /HBV|EPATITE B|HBSAG|HBEAG|ANTI.?HBS|ANTI.?HBC|ANTI.?HBE/i.test(line)) {
        continue;
      }

      const query = cleanupSerologyQuery(line);
      const preferredEntry = preferredSerologyCatalogEntry(line, context) || preferredSerologyCatalogEntry(query, context);
      let match = preferredEntry
        ? { entry: preferredEntry, score: 2000, candidates: [{ entry: preferredEntry, score: 2000 }] }
        : matchCatalogForCreation(query, context);

      // Se la riga è molto corta, riprova con la forma originale.
      if (!match?.entry && !match?.ambiguous) {
        match = matchCatalogForCreation(line, context);
      }

      if (!match?.entry || !isSerologyCatalogEntry(match.entry)) {
        unmatched.push({ line, query, reason: match?.ambiguous ? "catalogo ambiguo" : "nessuna voce sierologica certa" });
        continue;
      }

      const key = `CAT:${match.entry.code}`;
      const excerpt = buildSerologyExcerpt(lines, i);
      const existing = groups.get(key);

      if (existing) {
        existing.text = mergeUniqueLongReportText(existing.text, excerpt);
      } else {
        groups.set(key, {
          exam: match.entry.name,
          catalogCode: match.entry.code,
          catalogEntry: match.entry,
          complexKind: "SIEROLOGIA",
          reportDate,
          text: excerpt || line,
          source: "serology-local"
        });
      }
    }

    return {
      items: [...groups.values()],
      unmatched
    };
  }

  function getFixedComplexCatalogEntry(kind) {
    const code = UNPRESCRIBED_FIXED_COMPLEX_CODES[kind];
    return code ? findCatalogEntryByCode(code) : null;
  }

  function buildRawSerologyComplexItems(rawResults, reportText, reportDate, context = {}) {
    const groups = new Map();
    const lines = cleanReportLines(reportText);

    for (const raw of rawResults || []) {
      const label = cleanModelLabLabel(raw?.raw_label || raw?.exam || "");
      if (!label || !looksLikeSerologyText(label)) continue;

      const preferredEntry = preferredSerologyCatalogEntry(label, context);
      const match = preferredEntry
        ? { entry: preferredEntry, score: 2000 }
        : matchCatalogForCreation(cleanupSerologyQuery(label), context);
      if (!match?.entry || !isSerologyCatalogEntry(match.entry)) continue;

      const key = String(match.entry.code || normalizeExamName(match.entry.name));
      const rawLine = lines.find(line => {
        const nLine = normalizeExamName(line);
        const tokens = significantTokens(normalizeExamName(label));
        return tokens.length >= 1 && tokens.slice(0, 4).every(token => nLine.includes(token));
      });

      const text = normalizeLongReportText(
        rawLine || formatRawComplexResult(raw)
      );
      if (!text) continue;

      const existing = groups.get(key);
      if (existing) {
        existing.text = mergeUniqueLongReportText(existing.text, text);
      } else {
        groups.set(key, {
          exam: match.entry.name,
          catalogCode: match.entry.code,
          catalogEntry: match.entry,
          complexKind: "SIEROLOGIA",
          reportDate,
          text,
          source: "serology-parser"
        });
      }
    }

    return [...groups.values()];
  }

  function formatRawComplexResult(item) {
    const label = String(item?.raw_label || item?.exam || "").trim();
    const value = String(item?.value || "").trim();
    const unit = String(item?.unit || "").trim();
    const min = String(item?.ref_min || "").trim();
    const max = String(item?.ref_max || "").trim();

    let line = `${label}: ${value}${unit ? ` ${unit}` : ""}`.trim();
    if (min && max) line += ` (rif. ${min} - ${max}${unit ? ` ${unit}` : ""})`;
    return line;
  }

  function buildBilirubinComplexText(rawResults, reportText) {
    const rows = (rawResults || []).filter(item =>
      ["BILIRUBIN_TOTAL", "BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(
        getExamConcept(`${item?.raw_label || ""} ${item?.exam || ""}`)
      )
    );

    if (rows.length) {
      return [...new Set(rows.map(formatRawComplexResult))].join("\n").trim();
    }

    return cleanReportLines(reportText)
      .filter(line => /BILIRUBINA/i.test(line))
      .join("\n")
      .trim();
  }

  function buildUnprescribedFixedComplexItems(reportText, layout, rawResults, reportDate) {
    const items = [];
    const presentKinds = new Set();

    for (const kind of knownLongReportKinds(layout, reportText)) {
      if (["EMOCROMO", "URINE", "PROTIDOGRAMMA", "TIPIZZAZIONE_LINFOCITARIA", "TIPIZZAZIONE_MONOCLONALE", "BENCE_JONES"].includes(kind)) {
        presentKinds.add(kind);
      }
    }

    const nReport = normalizeExamName(reportText);

    if (
      (rawResults || []).some(item =>
        ["PSA_TOTAL", "PSA_FREE"].includes(
          getExamConcept(`${item?.raw_label || ""} ${item?.exam || ""}`)
        )
      ) ||
      /\bPSA\b/.test(nReport) ||
      nReport.includes("ANTIGENE PROSTATICO SPECIFICO")
    ) {
      presentKinds.add("PSA_REFLEX");
    }

    if (
      (rawResults || []).some(item =>
        ["BILIRUBIN_TOTAL", "BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(
          getExamConcept(`${item?.raw_label || ""} ${item?.exam || ""}`)
        )
      ) ||
      nReport.includes("BILIRUBINA")
    ) {
      presentKinds.add("BILIRUBINA");
    }

    // Nei layout non ancora noti usa anche i cluster generici già presenti.
    if (reportContainsLongReportCluster(reportText, "EMOCROMO")) presentKinds.add("EMOCROMO");
    if (reportContainsLongReportCluster(reportText, "URINE")) presentKinds.add("URINE");
    if (nReport.includes("PROTIDOGRAM") || (nReport.includes("ELETTROFORESI") && nReport.includes("PROTEIN"))) presentKinds.add("PROTIDOGRAMMA");
    if (
      nReport.includes("IMMUNOFENOTIP") ||
      nReport.includes("FENOTIPIZZAZIONE LINFOCIT") ||
      nReport.includes("TBNK") ||
      nReport.includes("TIPIZZAZIONE LINFOCIT")
    ) presentKinds.add("TIPIZZAZIONE_LINFOCITARIA");
    if (
      nReport.includes("TIPIZZAZIONE COMPONENTI MONOCLONALI") ||
      nReport.includes("TEST DI IMMUNOSOTTRAZIONE")
    ) presentKinds.add("TIPIZZAZIONE_MONOCLONALE");
    if (nReport.includes("BENCE JONES")) presentKinds.add("BENCE_JONES");

    for (const kind of presentKinds) {
      const entry = getFixedComplexCatalogEntry(kind);
      if (!entry) continue;

      let text = "";

      if (["EMOCROMO", "URINE", "PROTIDOGRAMMA", "TIPIZZAZIONE_LINFOCITARIA", "TIPIZZAZIONE_MONOCLONALE", "BENCE_JONES"].includes(kind)) {
        text =
          extractKnownLongReportText(layout, kind, reportText) ||
          genericLongReportSlice(reportText, kind);
      } else if (kind === "PSA_REFLEX") {
        text =
          buildPsaReflexLongReportFromRawResults(rawResults || [], reportText).text ||
          buildPsaReflexLongReport(reportText);
      } else if (kind === "BILIRUBINA") {
        text = buildBilirubinComplexText(rawResults, reportText);
      }

      if (!text) continue;

      items.push({
        exam: entry.name,
        catalogCode: entry.code,
        catalogEntry: entry,
        complexKind: kind,
        reportDate,
        text: normalizeLongReportText(text),
        source: "parser-complex"
      });
    }

    return items;
  }

  function rawResultCoveredByUnprescribedComplex(item, complexItems) {
    const label = `${item?.raw_label || ""} ${item?.exam || ""}`;
    const concept = getExamConcept(label);
    const kinds = new Set((complexItems || []).map(x => x.complexKind));

    if (kinds.has("BILIRUBINA") && ["BILIRUBIN_TOTAL", "BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(concept)) return true;
    if (kinds.has("PSA_REFLEX") && ["PSA_TOTAL", "PSA_FREE"].includes(concept)) return true;

    if (kinds.has("EMOCROMO") && isLongReportComponent(label, new Set(["EMOCROMO"]))) return true;
    if (!item._outsideUrinePanel && kinds.has("URINE") && isLongReportComponent(label, new Set(["URINE"]))) return true;
    if (kinds.has("PROTIDOGRAMMA") && isLongReportComponent(label, new Set(["PROTIDOGRAMMA"]))) return true;
    if (kinds.has("TIPIZZAZIONE_LINFOCITARIA") && isLongReportComponent(label, new Set(["TIPIZZAZIONE_LINFOCITARIA"]))) return true;
    if (kinds.has("TIPIZZAZIONE_MONOCLONALE") && isLongReportComponent(label, new Set(["TIPIZZAZIONE_MONOCLONALE"]))) return true;
    if (kinds.has("BENCE_JONES") && isLongReportComponent(label, new Set(["BENCE_JONES"]))) return true;

    const creation = matchCatalogForCreation(item?.raw_label || item?.exam || "");
    if (creation?.entry && isSerologyCatalogEntry(creation.entry)) return true;
    if (looksLikeSerologyText(label)) return true;

    return false;
  }
