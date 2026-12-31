"use strict";

  async function extractUnknownLayoutSourceFirst(reportText, targetExams, progressCallback = null) {
    const chunks = splitReportText(reportText, 3000).filter(Boolean);
    const results = [], long_reports = [], uncertain = [], dateCandidates = [];
    for (let i = 0; i < chunks.length; i++) {
      progressCallback?.({phase:"target_ai_start",current:i+1,total:chunks.length,
        targets:targetExams,resolverMode:"source_first"});
      const parsed = await extractReportChunk(
        chunks[i], targetExams, i + 1, chunks.length,
        info => progressCallback?.({phase:"target_ai_stream",targets:targetExams,
          chars:info?.chars||0,resolverMode:"source_first"})
      );
      for (const item of parsed.results || []) {
        const verified = validateAiMeasurementEvidence(item, chunks[i]);
        if (verified) {
          results.push({...verified, exam:item.exam, _sourceFirstVerified:true});
        } else if (normalizeExamName(chunks[i]).includes(normalizeExamName(item.raw_label || "")) && item.raw_label) {
          uncertain.push({text:item.raw_label,
            reason:"Valore, unita o riga sorgente IA non verificabili insieme."});
        }
      }
      for (const item of parsed.long_reports || []) {
        const kind = String(item.kind || "");
        if (kind && reportReallyContainsLongReportKind(item.text || "",kind) &&
            String(item.text || "").trim() && chunks[i].includes(String(item.text).trim())) {
          long_reports.push(item);
        }
      }
      uncertain.push(...(parsed.uncertain || []));
      if (parsed.report_date) dateCandidates.push({date:parsed.report_date,evidence:parsed.report_date_evidence});
    }
    return {results,long_reports,uncertain,dateCandidates,batchesRun:chunks.length};
  }

  async function extractGridFirstResiduals(reportText, targetExams, progressCallback=null) {
    const results=[], long_reports=[], uncertain=[], dateCandidates=[];
    const candidates=(targetExams||[]).filter(Boolean);
    const batchSize=6;
    let batchesRun=0;
    for(let offset=0;offset<candidates.length;offset+=batchSize){
      const batch=candidates.slice(offset,offset+batchSize);
      const context=buildTargetedReportContext(reportText,batch);
      if(context.length<25)continue;
      batchesRun++;
      progressCallback?.({phase:"target_ai_start",current:offset/batchSize+1,total:Math.ceil(candidates.length/batchSize),targets:batch});
      const parsed=await extractReportChunk(context,batch,Math.floor(offset/batchSize)+1,Math.ceil(candidates.length/batchSize),info=>progressCallback?.({phase:"target_ai_stream",targets:batch,chars:info?.chars||0}));
      results.push(...(parsed.results||[]));
      long_reports.push(...(parsed.long_reports||[]));
      uncertain.push(...(parsed.uncertain||[]));
      if(String(parsed.report_date||"").trim())dateCandidates.push({date:parsed.report_date,evidence:parsed.report_date_evidence});
    }
    return {results,long_reports,uncertain,dateCandidates,batchesRun};
  }

  function extractDatedResultList(reportText) {
    const lines = String(reportText || "").replace(/\r/g, "").split("\n").map(x => x.trim()).filter(Boolean);
    const dated = lines.filter(line => /^\d{1,2}\/\d{1,2}\/\d{4}\s+/.test(line));
    if (dated.length < 3 || dated.length < lines.length * 0.7) return [];

    const units = "mmol/mol|mmol/l|mUI/ml|pmol/l|mg/dl|mg/g|UI/L|g/dl|kU/L|%";
    const re = new RegExp(`^(\\d{1,2})\\/(\\d{1,2})\\/(\\d{4})\\s+(.+?)\\s+(${units})\\s+([<>≤≥]?\\s*[+-]?\\d+(?:[.,]\\d+)?)$`, "i");
    const results = [];
    for (const line of dated) {
      const m = line.match(re);
      if (!m) continue;
      const date = `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
      if (!normalizeDateValue(date)) continue;
      const rawLabel = m[4].trim();
      const exam = rawLabel
        .replace(/^Emoglob\.?\s*Glicata/i, "Emoglobina Glicata")
        .replace(/^SGOT\b/i, "GOT")
        .replace(/^Ac\.?\s*Urico\b/i, "Acido Urico");
      if (!getExamConcept(exam)) continue;
      results.push({exam, raw_label: exam, value: m[6].replace(/\s+/g, ""), unit: m[5],
        evidence: line, ref_min: "", ref_max: "", ref_unit: "",
        reportDate: date, _deterministic: true, _layout: "DATED_RESULT_LIST"});
    }
    return results;
  }

  function aouSignedPages(reportText) {
    return String(reportText).split(/^=== PAGINA \d+ - [^\n]+===\s*$/m).slice(1).map(text=>{
      const lines=cleanReportLines(text);
      const dates=new Set();
      for (let i=0;i<lines.length;i++) {
        if (!/firmato\s+digitalmente/i.test(lines[i])) continue;
        const stamp=lines[i].match(/\bil\s+(\d{2}\/\d{2}\/\d{4})\s+\d{1,2}[:.]\d{2}\b/i) ||
          (lines[i+1]||"").match(/^(?:[il1][il1]?\s*)?(\d{2}\/\d{2}\/\d{4})\s+\d{1,2}[:.]\d{2}\b/i);
        if (stamp) dates.add(normalizeDateValue(stamp[1]));
      }
      return {lines, date:dates.size===1?[...dates][0]:""};
    });
  }

  async function extractFromReport(reportText, progressCallback = null, options = {}) {
    const deterministicOnly=!!options.deterministicOnly;
    const availableExams=getAvailableExams();
    if(!availableExams.length)throw new Error("Nessun esame trovato in Eumed.");
    await ensureLabCatalog();

    const knownLayout=detectKnownLabLayout(reportText);
    const fastMode=!!knownLayout;
    const chunks=[];
    let rawResults=[];
    const rawLongReports=[];
    const uncertain=[];
    const reportDateCandidates=[];
    const longReportSourceChunks=new Map();
    const explicitReportDate=parseExplicitReportDateText(reportText);

    const aou = /^AOU_PADOVA/.test(knownLayout);
    const pages = aou ? aouSignedPages(reportText) : [];
    const separateDates = pages.length>1 && pages.some(p=>p.date && p.date!==explicitReportDate?.date);
    const dateFor = label => {
      if (!separateDates || !label) return "";
      const matches=pages.filter(page=>page.lines.some(line=>
        normalizeExamName(line).startsWith(normalizeExamName(label)+" ")));
      return matches.length===1 ? matches[0].date : "";
    };
    const toxoTargets=availableExams.filter(exam=>getLongReportKind(exam)==="TOXO_PAIR");
    const toxo=aou && toxoTargets.length===1 ? aouToxoPair(reportText) : "";
    const ambiguousToxo = aou && !toxo && /Toxoplasma.*\b[Il]g[MG]\b/i.test(reportText);
    if (ambiguousToxo) {
      for (const target of toxoTargets) {
        uncertain.push({text:target,reason:"Verificare IgM e IgG sul documento originale. Coppia di esiti, unità o riga Eumed non univoche.",_manualQualitativeTarget:target});
      }
    }

    progressCallback?.({phase:"grid_first_parse",layout:knownLayout});

    // 1) Parser deterministico. Anche per layout non noti proviamo prima
    // le righe con matrice (s-/p-/b-/u-), senza IA.
    if(knownLayout==="SYNLAB_DATA_MEDICA"){
      rawResults.push(...extractSpecimenAnchoredResults(reportText));
    } else if(knownLayout==="AOU_PADOVA"){
      rawResults.push(...extractAouPadovaResults(reportText));
      const acr=extractAcrResult(reportText,"AOU_PADOVA"); if(acr)rawResults.push(acr);
    } else if(knownLayout==="AOU_PADOVA_SEROLOGY"){
      uncertain.push(...extractAouSerologyManualResults(reportText,availableExams)
        .filter(x=>!toxoTargets.includes(x._manualQualitativeTarget)));
    } else if(knownLayout==="ULSS6_SCHIAVONIA"){
      rawResults.push(...extractSpecimenAnchoredResults(reportText));
      rawResults.push(...extractUlss6DirectResults(reportText));
      const splitColumns = extractUlss6SplitColumnResults(reportText);
      const repairedLabels = new Set(splitColumns.map(item => normalizeExamName(item.raw_label)));
      rawResults = rawResults.filter(item => !repairedLabels.has(normalizeExamName(item.raw_label || item.exam)));
      rawResults.push(...splitColumns);
      const acr=extractAcrResult(reportText,"ULSS6_SCHIAVONIA"); if(acr)rawResults.push(acr);
    } else {
      rawResults.push(...extractSpecimenAnchoredResults(reportText));
    }

    // v0.12.7: se il testo proviene dal PaddleOCR layout-aware, prova anche
    // la lettura deterministica delle colonne nome/valore/unità/range.
    rawResults.push(...extractPaddleTabularResults(reportText));
    rawResults.push(...extractDatedResultList(reportText));
    const ptInr = extractPtInrResult(reportText);
    if (ptInr) rawResults.push(ptInr);

    for(const kind of knownLongReportKinds(knownLayout,reportText)){
      rawLongReports.push({kind,exam:""});
      longReportSourceChunks.set(kind,[reportText]);
    }

    // I referti lunghi possono essere individuati dalla Grid anche in layout
    // non ancora noti, senza chiedere a Qwen di scoprirli.
    for(const exam of availableExams){
      const kind=getLongReportKind(exam);
      if(kind&&!(knownLayout === "EEC_LAB" &&
          ["TOXO_PAIR","CMV_PAIR","COOMBS_INDIRECT","URINE_CULTURE"].includes(kind)) &&
          reportReallyContainsLongReportKind(reportText,kind)){
        if(!rawLongReports.some(x=>(x.kind||getLongReportKind(x.exam||""))===kind)) rawLongReports.push({kind,exam});
        if(!longReportSourceChunks.has(kind))longReportSourceChunks.set(kind,[reportText]);
      }
    }

    // Ogni layout è già stato parsato una volta nel blocco precedente.
    // Non rieseguire extractSpecimenAnchoredResults(): su AOU questo
    // reintroduceva componenti U-* (es. U-GLUCOSIO 0) accanto al
    // corrispondente esame plasmatico.
    rawResults=removeUnsupportedDuplicateAssignments(
      rawResults,
      reportText
    );

    const parsedPsaReflex =
      buildPsaReflexLongReportFromRawResults(
        rawResults,
        reportText
      );

    if (parsedPsaReflex.text) {
      const psaReflexExam =
        availableExams.find(
          exam => getLongReportKind(exam) === "PSA_REFLEX"
        ) || "";

      if (
        psaReflexExam &&
        !rawLongReports.some(
          x =>
            (
              x.kind ||
              getLongReportKind(x.exam || "")
            ) === "PSA_REFLEX"
        )
      ) {
        rawLongReports.push({
          kind: "PSA_REFLEX",
          exam: psaReflexExam,
          _deterministicText:
            parsedPsaReflex.text
        });

        longReportSourceChunks.set(
          "PSA_REFLEX",
          [reportText]
        );
      }
    }

    const deterministicResolved=estimateResolvedGridTargets(rawResults);
    const longResolved=new Set();
    for(const item of rawLongReports){
      const kind=String(item?.kind||"").trim()||getLongReportKind(item?.exam||"");
      if(!kind)continue;
      const r=resolveLongReportEntry(kind,item?.exam||"",availableExams);
      if(r.success)longResolved.add(r.exam);
    }

    let aiBatches = 0;
    let aiTargets = [];
    let aiResolvedTargets = [];
    let aiLongResolvedTargets = [];

    if (!deterministicOnly) {
      const overrideTargets =
        Array.isArray(options.aiTargetsOverride)
          ? options.aiTargetsOverride.filter(Boolean)
          : null;

      aiTargets =
        overrideTargets ||
        availableExams.filter(
          exam =>
            !deterministicResolved.has(exam) &&
            !longResolved.has(exam)
        );

      progressCallback?.({
        phase: "target_ai_plan",
        targets: aiTargets,
        total: aiTargets.length
      });

      const aiSourceText =
        String(
          options.aiReportTextOverride ||
          reportText ||
          ""
        ).trim();

      progressCallback?.({
        phase: "target_ai_input",
        originalChars: String(reportText || "").length,
        aiChars: aiSourceText.length,
        targets: aiTargets
      });

      const ai =
        await (options.sourceFirstUnknownLayout && (!knownLayout || knownLayout === "EEC_LAB")
          ? extractUnknownLayoutSourceFirst(
              aiSourceText,
              aiTargets,
              progressCallback
            )
          : overrideTargets
          ? extractGridFirstResidualsBound(
              aiSourceText,
              aiTargets,
              progressCallback
            )
          : extractGridFirstResiduals(
              aiSourceText,
              aiTargets,
              progressCallback
            ));

      aiBatches = ai.batchesRun;

      aiResolvedTargets = [
        ...estimateResolvedGridTargets(ai.results)
      ];

      for (const lr of ai.long_reports || []) {
        const kind =
          String(lr?.kind || "").trim() ||
          getLongReportKind(lr?.exam || "");

        if (!kind) continue;

        const resolved =
          resolveLongReportEntry(
            kind,
            lr?.exam || "",
            availableExams
          );

        if (resolved.success) {
          aiLongResolvedTargets.push(resolved.exam);
          longReportSourceChunks.set(kind, [reportText]);
        }
      }

      rawResults.push(...ai.results);
      rawLongReports.push(...ai.long_reports);
      uncertain.push(...ai.uncertain);
      reportDateCandidates.push(...ai.dateCandidates);
    }

    // HbA1c nei PDF tabellari è frequentemente spezzata in più righe
    // (es. "Hb Totale", data storica, %, IFCC). Le rappresentazioni Qwen
    // diventano quindi rumorose/ambigue. Per HbA1c usiamo sempre una sola
    // estrazione deterministica dal testo originale e scartiamo tutte le
    // righe modello correlate.
    const reportContainsHbA1c = isHbA1cLabel(reportText);

    if (reportContainsHbA1c) {
      const fallbackHbA1c = extractHbA1cFallback(reportText);
      if (fallbackHbA1c && !rawResults.some(item =>
        item._layout === "DATED_RESULT_LIST" && isHbA1cLabel(item.exam)
      )) {
      for (let i = rawResults.length - 1; i >= 0; i--) {
        const originalText = `${rawResults[i]?.exam || ""} ${rawResults[i]?.raw_label || ""}`;
        const cleanedText = cleanModelLabLabel(originalText);

        if (
          isHbA1cLabel(originalText) ||
          isHbA1cLabel(cleanedText) ||
          isHbA1cAuxiliaryLine(originalText) ||
          isHbA1cAuxiliaryLine(cleanedText)
        ) {
          rawResults.splice(i, 1);
        }
      }

      rawResults.push(fallbackHbA1c);
      }
    }

    let reportDateInfo;

    if (separateDates) {
      reportDateInfo={date:"",evidence:""};
    } else if (explicitReportDate?.date) {
      reportDateInfo = {
        date: explicitReportDate.date,
        evidence: explicitReportDate.evidence || ""
      };
    } else {
      const safeDateCandidates = reportDateCandidates.filter(item =>
        reportDateEvidenceIsExplicit(item?.evidence || "")
      );

      reportDateInfo = resolveReportDateCandidates(
        safeDateCandidates,
        uncertain
      );
    }

    const longReportGroups = new Map();

    for (const item of rawLongReports) {
      const kind =
        String(item?.kind || "").trim() ||
        getLongReportKind(item?.exam || "");

      if (!kind) continue;

      // Non accettare un referto lungo solo perché Qwen lo ha nominato:
      // deve esserci davvero un'intestazione/cluster compatibile nel testo.
      if (!reportReallyContainsLongReportKind(reportText, kind)) {
        continue;
      }

      if (!longReportGroups.has(kind)) longReportGroups.set(kind, []);
      longReportGroups.get(kind).push(item);
    }

    if (fastMode) {
      for (const kind of knownLongReportKinds(knownLayout, reportText)) {
        if (!longReportGroups.has(kind)) longReportGroups.set(kind, [{kind,exam:""}]);
        longReportSourceChunks.set(kind, [reportText]);
      }
    }

    // Fallback: se il testo contiene esplicitamente una prestazione lunga
    // presente nella Grid, considerala anche se Qwen l'ha persa in uno split.
    for (const exam of availableExams) {
      const kind = getLongReportKind(exam);
      if (!kind) continue;

      const nReport = normalizeExamName(reportText);
      const nExam = normalizeExamName(exam);

      const keywordPresent =
        (kind === "EMOCROMO" && (/EMOCROM/.test(nReport) || reportContainsLongReportCluster(reportText, "EMOCROMO"))) ||
        (kind === "URINE" && (nReport.includes("ESAME URINE") || reportContainsLongReportCluster(reportText, "URINE"))) ||
        (kind === "PROTIDOGRAMMA" && (nReport.includes("PROTIDOGRAM") || nReport.includes("ELETTROFORESI"))) ||
        (kind === "TIPIZZAZIONE_LINFOCITARIA" && (nReport.includes("IMMUNOFENOTIP") || nReport.includes("TBNK"))) ||
        (kind === "PSA_REFLEX" && reportReallyContainsLongReportKind(reportText, "PSA_REFLEX"));

      if (keywordPresent && !longReportGroups.has(kind)) {
        longReportGroups.set(kind, [{ kind, exam }]);
        longReportSourceChunks.set(kind, fastMode ? [reportText] : chunks.slice());
      }
    }

    if (toxo) longReportGroups.set("TOXO_PAIR",[{kind:"TOXO_PAIR",exam:toxoTargets[0]}]);
    const detectedLongKinds = new Set(longReportGroups.keys());
    const longReports = [];

    for (const [kind, items] of longReportGroups.entries()) {
      if (ambiguousToxo && kind==="TOXO_PAIR") continue;
      if (aou && kind==="URINE_CULTURE" && /Esame microbiologico delle urine/i.test(reportText) &&
          !extractKnownLongReportText(knownLayout,kind,reportText)) {
        uncertain.push({text:"Urinocoltura",reason:"Verificare manualmente il risultato colturale completo, distinto dal preliminare."});
        continue;
      }
      const examHint =
        items.map(x => String(x?.exam || "").trim()).find(Boolean) || "";

      const resolution = resolveLongReportEntry(
        kind,
        examHint,
        availableExams
      );

      if (!resolution.success) {
        uncertain.push({
          text: longReportKindLabel(kind),
          reason:
            resolution.reason === "ambiguous"
              ? "Più righe compatibili presenti in Eumed: " +
                (resolution.candidates || []).join(" | ")
              : "Referto lungo riconosciuto, ma la relativa prestazione non è presente in Eumed."
        });
        continue;
      }

      let source = normalizeLongReportSourceChunks(
        longReportSourceChunks.get(kind) || []
      );

      if (!source) source = String(reportText || "").trim();

      progressCallback?.({
        phase: "long_report_extract",
        current: longReports.length + 1,
        total: longReportGroups.size,
        kind
      });

      let text = knownLayout === "ULSS6_SCHIAVONIA" && ["EMOCROMO","TIPIZZAZIONE_LINFOCITARIA","PROTIDOGRAMMA"].includes(kind)
        ? extractKnownLongReportText(knownLayout,kind,reportText) : "";
      if (kind==="TOXO_PAIR" && toxo) text=toxo;
      if (kind==="EMOCROMO" && knownLayout==="AOU_PADOVA") text=buildAouCbcLongReport(reportText);
      let usedLongReportAi = false;

      const skipLongReportAi =
        Array.isArray(options.skipLongReportAiKinds) &&
        options.skipLongReportAiKinds.includes(kind);

      if (kind === "PSA_REFLEX") {
        text =
          items
            .map(x => String(x?._deterministicText || "").trim())
            .find(Boolean) ||
          buildPsaReflexLongReportFromRawResults(
            rawResults,
            reportText
          ).text ||
          buildPsaReflexLongReport(reportText);
      }

      // Su scansioni OCR con intestazione danneggiata, se il cluster è
      // inequivocabile ricostruisci prima il blocco dal testo Paddle.
      if (
        !text && (kind === "EMOCROMO" || kind === "URINE") &&
        reportContainsLongReportCluster(reportText, kind)
      ) {
        text = genericLongReportSlice(reportText, kind);
      }

      if (!text && options.sourceFirstUnknownLayout && (!knownLayout || knownLayout === "EEC_LAB")) {
        text = mergeLongReportTexts(items);
      }

      if (!text && fastMode) {
        text =
          extractKnownLongReportText(
            knownLayout,
            kind,
            reportText
          );

        // Se il parser del laboratorio riconosce il blocco ma non riesce
        // a ricostruirne il testo, nella modalità completa usa Qwen
        // SOLO per quel referto lungo.
        if (!text && !deterministicOnly && !skipLongReportAi) {
          progressCallback?.({
            phase: "long_report_ai_fallback",
            kind
          });

          text = await extractLongReportPlainText(
            kind,
            source,
            streamInfo =>
              progressCallback?.({
                phase: "long_report_stream",
                kind,
                chars: streamInfo.chars || 0
              })
          );

          usedLongReportAi = !!text;
        }
      } else if (!text && !deterministicOnly && !skipLongReportAi) {
        text = await extractLongReportPlainText(
          kind,
          source,
          streamInfo =>
            progressCallback?.({
              phase: "long_report_stream",
              kind,
              chars: streamInfo.chars || 0
            })
        );

        usedLongReportAi = !!text;
      }

      if (!text) text = mergeLongReportTexts(items);

      if (!text) {
        uncertain.push({
          text: longReportKindLabel(kind),
          reason: "Referto lungo riconosciuto ma testo non estratto con sufficiente affidabilità."
        });
        continue;
      }

      longReports.push({
        kind,
        exam: resolution.exam,
        text,
        reportDate: separateDates && kind==="URINE_CULTURE"
          ? dateFor("Esame colturale")
          : separateDates && kind==="TOXO_PAIR" && toxo ? pages.find(page=>aouToxoPair(page.lines.join("\n"))===toxo)?.date || "" : reportDateInfo.date,
        evidence: "",
        aiFallback: usedLongReportAi
      });
    }

    const candidates = [];
    const rejected = [];
    const recognizedNotInGrid = [];

    const nonUrineKinds = new Set(detectedLongKinds);
    nonUrineKinds.delete("URINE");
    for (const item of rawResults) {
      if (aou && toxoTargets.length && /Toxoplasma/i.test(item.raw_label || item.exam || "")) continue;
      const itemLongKinds = item._outsideUrinePanel ? nonUrineKinds : detectedLongKinds;
      let aiExam = cleanModelLabLabel(item.exam ?? "");
      let rawLabel = cleanModelLabLabel(item.raw_label ?? "");
      let rawValue = String(item.value ?? "").trim();
      const unit = String(item.unit ?? "").trim();

      let comparatorOriginal = "";
      let comparatorOperator = "";

      if (isHbA1cLabel(`${aiExam} ${rawLabel}`)) {
        aiExam = "EMOGLOBINA GLICATA (HbA1c)";
      }

      const comparatorMatch = rawValue.match(
        /^([<≤>≥])\s*([+-]?\d+(?:[.,]\d+)?)$/
      );

      if (comparatorMatch) {
        if (
          isLongReportComponent(`${rawLabel} ${aiExam}`, itemLongKinds) ||
          isHbA1cLabel(`${rawLabel} ${aiExam}`) ||
          isHbA1cAuxiliaryLine(`${rawLabel} ${aiExam}`)
        ) {
          continue;
        }

        comparatorOriginal = rawValue;
        comparatorOperator = comparatorMatch[1];

        // Preferenza operativa: <x / ≤x viene scritto come x nel campo Valore,
        // conservando però il referto originale nell'anteprima. Per > / ≥
        // manteniamo il controllo manuale perché la stessa semplificazione è
        // meno intuitiva e non è stata richiesta.
        if (comparatorOperator === "<" || comparatorOperator === "≤") {
          rawValue = comparatorMatch[2];
        } else {
          uncertain.push(
            resolveComparatorResultForPreview(
              aiExam,
              rawLabel,
              rawValue,
              unit
            )
          );
          continue;
        }
      }

      if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(rawValue)) {
        if (
          isLongReportComponent(
            `${rawLabel} ${aiExam}`,
            itemLongKinds
          )
        ) {
          continue;
        }

        if (
          isHbA1cLabel(`${rawLabel} ${aiExam}`) ||
          isHbA1cAuxiliaryLine(`${rawLabel} ${aiExam}`)
        ) {
          continue;
        }

        // Le risposte del modello possono contenere frammenti di colonne,
        // intestazioni o range. Non mostrarli come errori rossi.
        // Manteniamo soltanto eventuali risultati qualitativi reali come incerti.
        if (/^(POSITIV|NEGATIV|PRESENT|ASSENT|DUBBI|REATTIV)/i.test(rawValue)) {
          uncertain.push({
            text: rawLabel || aiExam || "Risultato qualitativo",
            reason: `Risultato qualitativo riconosciuto: ${rawValue}. Non compilato automaticamente.`
          });
        }
        continue;
      }

      if (
        isHbA1cAuxiliaryLine(`${rawLabel} ${aiExam}`) &&
        rawResults.some(x => isHbA1cLabel(`${x?.exam || ""} ${x?.raw_label || ""}`))
      ) {
        continue;
      }

      // Il rapporto FLC kappa/lambda è spesso riportato come dato accessorio
      // insieme alle due catene. Se non esiste una riga prescritta specifica
      // per il rapporto, non deve diventare un falso errore "non presente in
      // Eumed". Kappa e Lambda restano invece risultati numerici autonomi.
      const rawConceptBeforeResolution = getExamConcept(`${rawLabel} ${aiExam}`);
      if (rawConceptBeforeResolution === "FLC_RATIO") {
        const hasRatioTarget = getAvailableExams().some(exam =>
          getExamConcept(exam) === "FLC_RATIO"
        );
        if (!hasRatioTarget) continue;
      }

      const resolvedModel = item?._qwenBoundTarget
        ? chooseBoundQwenTargetResolution({
            ...item,
            exam: aiExam,
            raw_label: rawLabel,
            unit
          })
        : chooseResolutionForModelResult(
            aiExam,
            rawLabel,
            unit
          );

      let resolution = resolvedModel.resolution;
      if (aou && item._deterministic && /^P-APTT Ratio$/i.test(rawLabel) &&
          !resolution.success && resolution.reason==="not_found" &&
          !availableExams.some(exam=>getExamConcept(exam)==="APTT")) {
        const entry=findCatalogEntryByCode("90.76.1_0");
        if (entry) resolution={success:false,reason:"known_not_in_grid",catalogEntry:entry};
      }

      if (
        resolution.success &&
        getLongReportKind(resolution.exam) &&
        isLongReportComponent(
          `${rawLabel} ${aiExam}`,
          itemLongKinds
        )
      ) {
        // Es. PSA totale/libero -> PSA Reflex:
        // non creare un risultato numerico per una riga Eumed complessa.
        continue;
      }

      if (!resolution.success) {
        const componentText = `${rawLabel} ${aiExam}`;

        if (
          isLongReportComponent(
            componentText,
            itemLongKinds
          )
        ) {
          continue;
        }

        const reportedConcept = getExamConcept(rawLabel);
        if (["EGFR", "NON_HDL"].includes(reportedConcept) && resolution.reason === "not_found" && item._deterministic) {
          uncertain.push({
            text: rawLabel,
            reason: `Valore letto: ${rawValue} ${unit}. Serve una riga dedicata in Eumed.`
          });
          continue;
        }

        if (
          resolution.reason === "known_not_in_grid" &&
          resolution.catalogEntry
        ) {
          recognizedNotInGrid.push({
            ...item,
            exam: aiExam,
            raw_label: rawLabel,
            catalogName: resolution.catalogEntry.name || "",
            catalogCode: resolution.catalogEntry.code || "",
            reason: "Esame di laboratorio riconosciuto dal catalogo, ma non presente in Eumed"
          });
          continue;
        }

        rejected.push({
          ...item,
          exam: aiExam,
          raw_label: rawLabel,
          reason:
            resolution.reason === "ambiguous"
              ? "Esame ambiguo in Eumed"
              : resolution.reason === "concept_mismatch"
                ? "Etichetta originale e nome interpretato da IA non coerenti"
                : resolution.reason === "specimen_mismatch"
                  ? "Matrice biologica non compatibile con la prestazione in Eumed"
                  : resolution.reason === "unit_mismatch"
                    ? "Unità incompatibile con l'esame interpretato"
                    : "Esame non presente in Eumed",
          candidates: resolution.candidates || []
        });
        continue;
      }

      const resolvedExam = resolution.exam;
      const concept =
        resolvedModel.concept ||
        getExamConcept(`${resolvedExam} ${rawLabel || aiExam}`);

      const resultConversion = convertMeasurement(
        concept,
        rawValue,
        unit
      );

      if (!resultConversion.ok) {
        rejected.push({
          ...item,
          exam: resolvedExam,
          reason: resultConversion.reason
        });
        continue;
      }

      const rangeInput = prepareRangeInput(item, unit);

      const rangeConversion = convertRange(
        concept,
        rangeInput.min,
        rangeInput.max,
        rangeInput.unit,
        // IMPORTANT: il risultato può essere stato normalizzato, ad esempio
        // colesterolo 4,29 mmol/L -> 166 mg/dL. Min/Max devono seguire
        // l'unità FINALE del valore, non quella originale del laboratorio.
        resultConversion.unit, rangeInput.direct
      );

      // Guardia finale: un range automatico non può essere scritto se
      // la sua unità finale non coincide con quella del risultato.
      // Per concetti convertibili riprova esplicitamente nella unità
      // preferita; in caso contrario sopprime Min/Max.
      if (
        rangeConversion.available &&
        !unitsCompatible(
          rangeConversion.unit,
          resultConversion.unit
        )
      ) {
        const repairedRange =
          convertRange(
            concept,
            rangeInput.min,
            rangeInput.max,
            rangeInput.unit,
            resultConversion.unit, rangeInput.direct
          );

        if (
          repairedRange.available &&
          unitsCompatible(
            repairedRange.unit,
            resultConversion.unit
          )
        ) {
          Object.assign(
            rangeConversion,
            repairedRange
          );
        } else {
          rangeConversion.available = false;
          rangeConversion.reason =
            `Min/Max soppressi: unità intervallo (${rangeConversion.unit}) diversa dal valore (${resultConversion.unit})`;
        }
      }

      candidates.push({
        exam: resolvedExam,

        value: resultConversion.value,
        unit: resultConversion.unit,

        originalValue: resultConversion.originalValue,
        originalUnit: resultConversion.originalUnit,
        converted: resultConversion.converted,

        refMin: rangeConversion.available ? rangeConversion.min : "",
        refMax: rangeConversion.available ? rangeConversion.max : "",
        refUnit: rangeConversion.available ? rangeConversion.unit : "",

        originalRefMin:
          rangeConversion.available ? rangeConversion.originalMin : "",
        originalRefMax:
          rangeConversion.available ? rangeConversion.originalMax : "",
        originalRefUnit:
          rangeConversion.available ? rangeConversion.originalUnit : "",

        rangeConverted:
          rangeConversion.available ? rangeConversion.converted : false,

        rangeAvailable: rangeConversion.available,
        rangeReason: rangeConversion.reason || "",

        referenceText: String(item.reference_text ?? "").trim(),
        raw_label: rawLabel,
        evidence: String(item.evidence ?? ""),
        sourceEvidence: item._sourceEvidence || null,
        ai_exam: aiExam,
        concept,

        comparatorOriginal,
        comparatorOperator,
        comparatorOriginalWithUnit:
          comparatorOriginal
            ? `${comparatorOriginal}${unit ? " " + unit : ""}`
            : "",

        reportDate: item.reportDate || (separateDates && item._deterministic
          ? dateFor(rawLabel) : reportDateInfo.date)
      });
    }

    const hasBilirubinTotalCandidate = candidates.some(item =>
      item.concept === "BILIRUBIN_TOTAL" &&
      normalizeExamName(item.exam || "").includes("BILIRUBINA REFLEX")
    );

    if (hasBilirubinTotalCandidate) {
      for (let i = rejected.length - 1; i >= 0; i--) {
        const concept = getExamConcept(
          `${rejected[i]?.raw_label || ""} ${rejected[i]?.exam || ""}`
        );
        if (["BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(concept)) {
          rejected.splice(i, 1);
        }
      }

      for (let i = recognizedNotInGrid.length - 1; i >= 0; i--) {
        const concept = getExamConcept(
          `${recognizedNotInGrid[i]?.catalogName || ""} ${recognizedNotInGrid[i]?.raw_label || ""} ${recognizedNotInGrid[i]?.exam || ""}`
        );
        if (["BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(concept)) {
          recognizedNotInGrid.splice(i, 1);
        }
      }
    }

    const grouped = new Map();

    for (const item of candidates) {
      if (!grouped.has(item.exam)) grouped.set(item.exam, []);
      grouped.get(item.exam).push(item);
    }

    const results = [];

    for (const [exam, items] of grouped.entries()) {
      const first = items[0];
      const concept = first.concept;

      const preferredUnit =
        normalizeUnit(PREFERRED_UNITS[concept] || "");

      const directPreferred = preferredUnit
        ? items.filter(item =>
            !item.converted &&
            normalizeUnit(item.unit) === preferredUnit
          )
        : [];

      const comparisonItems =
        directPreferred.length
          ? directPreferred
          : items;

      const comparisonFirst = comparisonItems[0];

      const sameResults = comparisonItems.every(
        item => valuesClinicallyEquivalent(
          item.value,
          comparisonFirst.value,
          concept
        )
      );

      if (!sameResults) {
        uncertain.push({
          text: exam,
          reason:
            "Più risultati differenti rilevati nel referto: " +
            comparisonItems
              .map(x => `${x.value}${x.unit ? " " + x.unit : ""}`)
              .join(", ")
        });
        continue;
      }

      const best =
        directPreferred[0] ||
        chooseBestEquivalentItem(items);
      const validRanges = items.filter(item => item.rangeAvailable);

      // Se il laboratorio riporta anche una seconda rappresentazione già
      // nell'unità preferita (es. glucosio 76 mg/dL), conserva comunque
      // il range convertito della rappresentazione mmol/L equivalente.
      if (!best.rangeAvailable && validRanges.length === 1) {
        const sourceRange = validRanges[0];

        // Copia il range solo se è già nella stessa unità del risultato
        // selezionato. Per lipidi/glucosio/etc. il range viene convertito
        // prima in mg/dL.
        if (
          unitsCompatible(
            sourceRange.refUnit,
            best.unit
          )
        ) {
          best.refMin = sourceRange.refMin;
          best.refMax = sourceRange.refMax;
          best.refUnit = sourceRange.refUnit;
          best.originalRefMin = sourceRange.originalRefMin;
          best.originalRefMax = sourceRange.originalRefMax;
          best.originalRefUnit = sourceRange.originalRefUnit;
          best.rangeConverted = sourceRange.rangeConverted;
          best.rangeAvailable = true;
          best.rangeReason = sourceRange.rangeReason || "";
        } else {
          best.rangeReason =
            `Intervallo disponibile solo in ${sourceRange.refUnit}; risultato normalizzato in ${best.unit}`;
        }
      }

      if (validRanges.length > 1) {
        const baseRange = validRanges[0];

        const rangesAgree = validRanges.every(item =>
          sameNumericValue(item.refMin, baseRange.refMin) &&
          sameNumericValue(item.refMax, baseRange.refMax)
        );

        if (!rangesAgree) {
          best.refMin = "";
          best.refMax = "";
          best.refUnit = "";
          best.rangeAvailable = false;
          best.rangeReason =
            "Intervalli di riferimento discordanti rilevati nel referto";
        }
      }

      const comparatorSource =
        items.find(item => item.comparatorOriginal) || null;

      if (comparatorSource) {
        best.comparatorOriginal =
          comparatorSource.comparatorOriginal;
        best.comparatorOperator =
          comparatorSource.comparatorOperator;
        best.comparatorOriginalWithUnit =
          comparatorSource.comparatorOriginalWithUnit;
      }

      best.reportDate = best.reportDate || reportDateInfo.date;
      results.push(best);
    }

    const hasBilirubinReflexResult = results.some(item =>
      getExamConcept(`${item.exam || ""} ${item.raw_label || ""}`) === "BILIRUBIN_TOTAL" &&
      normalizeExamName(item.exam || "").includes("BILIRUBINA REFLEX")
    );

    function recognizedItemShadowedByResolved(item) {
      const itemConcept = getExamConcept(
        `${item?.catalogName || ""} ${item?.raw_label || ""} ${item?.exam || ""}`
      );

      if (!itemConcept) return false;

      const itemSpecimen =
        detectSpecimen(item?.raw_label || item?.exam || "");

      return results.some(result => {
        const resultConcept = getExamConcept(
          `${result?.exam || ""} ${result?.raw_label || ""}`
        );

        if (resultConcept !== itemConcept) return false;

        const resultSpecimen =
          detectSpecimen(result?.raw_label || result?.exam || "");

        // Mai assorbire un risultato urinario dentro uno sierico o viceversa.
        if (
          itemSpecimen &&
          resultSpecimen &&
          itemSpecimen !== resultSpecimen
        ) {
          return false;
        }

        return true;
      });
    }

    const recognizedAfterInclusions = hasBilirubinReflexResult
      ? recognizedNotInGrid.filter(item => {
          const concept = getExamConcept(
            `${item.catalogName || ""} ${item.raw_label || ""} ${item.exam || ""}`
          );
          return !["BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(concept);
        })
      : recognizedNotInGrid;

    if (hasBilirubinReflexResult) {
      for (let i = rejected.length - 1; i >= 0; i--) {
        const concept = getExamConcept(
          `${rejected[i]?.raw_label || ""} ${rejected[i]?.exam || ""}`
        );

        if (["BILIRUBIN_DIRECT", "BILIRUBIN_INDIRECT"].includes(concept)) {
          rejected.splice(i, 1);
        }
      }
    }

    const cleanedRecognized =
      dedupeRecognizedNotInGrid(
        recognizedAfterInclusions.filter(
          item => !recognizedItemShadowedByResolved(item)
        )
      );

    const cleanedUncertain = cleanUncertainItems(
      uncertain,
      {
        results,
        longReports,
        recognizedNotInGrid: cleanedRecognized
      }
    );

    const cleanedRejected = cleanRejectedItems(
      rejected,
      reportText,
      {
        results,
        longReports,
        recognizedNotInGrid: cleanedRecognized,
        uncertain: cleanedUncertain
      }
    );

    const fecalSamples = extractFecalOccultSamples(reportText);
    const fecalWarnings = fecalSamples.flatMap(sample => {
      const target = availableExams.find(exam => {
        const n = normalizeExamName(exam);
        return n.includes("SANGUE OCCULTO") && n.includes(`${sample.ordinal} CAMPIONE`);
      });
      return target ? [{
        text: target,
        reason: `Nel referto: ${sample.ordinal.toLowerCase()} campione ${sample.result.toLowerCase()}. Esito qualitativo da compilare manualmente.`
      }] : [];
    });

    return {
      results,
      longReports,
      recognizedNotInGrid: cleanedRecognized,
      rejected: fecalWarnings.length ? cleanedRejected.filter(item => !isFecalOccultSampleWarning(`${item?.exam || ""} ${item?.raw_label || ""}`)) : cleanedRejected,
      uncertain: fecalWarnings.length
        ? [...cleanedUncertain.filter(item => !isFecalOccultSampleWarning(item?.text || "")), ...fecalWarnings]
        : cleanedUncertain,
      chunks: chunks.length,
      analysisMode: deterministicOnly ? "grid_first_deterministic" : "grid_first_hybrid",
      deterministicResolvedCount: deterministicResolved.size,
      targetedAiBatches: aiBatches,
      targetedAiTargets: aiTargets,
      targetedAiResolvedTargets: aiResolvedTargets,
      targetedAiLongResolvedTargets:
        [...new Set(aiLongResolvedTargets)],
      longReportAiFallbacks:
        longReports.filter(x => x.aiFallback).length,
      labLayout: knownLayout,
      labLayoutName: getKnownLayoutDisplayName(knownLayout),
      reportDate: reportDateInfo.date,
      reportDateEvidence: reportDateInfo.evidence
    };
  }
