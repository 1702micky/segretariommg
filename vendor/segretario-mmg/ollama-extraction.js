"use strict";

  // ============================================================
  // Structured output compatto + split adattivo (v0.8.5)
  // ============================================================

  const LAB_SCHEMA = {
    type: "object",
    properties: {
      d: { type: "string" },
      de: { type: "string" },
      r: {
        type: "array",
        items: {
          type: "array",
          prefixItems: [
            { type: "string" },
            { type: "string" },
            { type: "string" },
            { type: "string" },
            { type: "string" },
            { type: "string" },
            { type: "string" }
          ],
          minItems: 7,
          maxItems: 7
        }
      },
      l: {
        type: "array",
        items: {
          type: "array",
          prefixItems: [
            {
              type: "string",
              enum: [
                "EMOCROMO",
                "URINE",
                "PROTIDOGRAMMA",
                "TIPIZZAZIONE_LINFOCITARIA",
                "TIPIZZAZIONE_MONOCLONALE",
                "BENCE_JONES",
                "PSA_REFLEX",
                "IGE_SPECIFICHE",
                "TOXO_PAIR",
                "CMV_PAIR",
                "COOMBS_INDIRECT",
                "URINE_CULTURE"
              ]
            },
            { type: "string" },
            { type: "integer", minimum: 1 },
            { type: "integer", minimum: 1 }
          ],
          minItems: 4,
          maxItems: 4
        }
      },
      u: {
        type: "array",
        items: {
          type: "array",
          prefixItems: [
            { type: "string" },
            { type: "string" }
          ],
          minItems: 2,
          maxItems: 2
        }
      }
    },
    required: ["d", "de", "r", "l", "u"]
  };

  function expandCompactLabPayload(parsed) {
    const p = parsed && typeof parsed === "object" ? parsed : {};

    return {
      report_date: String(p.d ?? ""),
      report_date_evidence: String(p.de ?? ""),

      results: Array.isArray(p.r)
        ? p.r.map(row => ({
            exam: String(row?.[0] ?? ""),
            value: String(row?.[1] ?? ""),
            unit: String(row?.[2] ?? ""),
            ref_min: String(row?.[3] ?? ""),
            ref_max: String(row?.[4] ?? ""),
            ref_unit: String(row?.[5] ?? ""),
            raw_label: String(row?.[6] ?? "")
          }))
        : [],

      long_reports: Array.isArray(p.l)
        ? p.l.map(row => ({
            kind: String(row?.[0] ?? ""),
            exam: String(row?.[1] ?? ""),
            line_start: Number(row?.[2]),
            line_end: Number(row?.[3])
          }))
        : [],

      uncertain: Array.isArray(p.u)
        ? p.u.map(row => ({
            text: String(row?.[0] ?? ""),
            reason: String(row?.[1] ?? "")
          }))
        : []
    };
  }

  function extractJSONObject(text) {
    const clean = String(text ?? "")
      .replace(/```json/gi, "")
      .replace(/```/g, "")
      .trim();

    const start = clean.indexOf("{");
    const end = clean.lastIndexOf("}");

    if (start === -1 || end === -1 || end <= start) {
      throw new Error("IA non ha restituito JSON completo.");
    }

    return JSON.parse(clean.slice(start, end + 1));
  }

  function attachOriginalLongReportText(parsed, sourceLines) {
    const safeLines = Array.isArray(sourceLines) ? sourceLines : [];

    parsed.long_reports = (parsed.long_reports || []).map(item => {
      const start = Number(item?.line_start);
      const end = Number(item?.line_end);

      if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 1 ||
        end < start ||
        end > safeLines.length
      ) {
        return {
          ...item,
          text: "",
          invalid_range: true
        };
      }

      return {
        ...item,
        text: safeLines.slice(start - 1, end).join("\n").trim(),
        invalid_range: false
      };
    });

    return parsed;
  }

  function mergeAdaptivePayloads(payloads) {
    const merged = {
      report_date: "",
      report_date_evidence: "",
      results: [],
      long_reports: [],
      uncertain: []
    };

    const dates = [];

    for (const payload of payloads) {
      if (!payload) continue;

      merged.results.push(...(payload.results || []));
      merged.long_reports.push(...(payload.long_reports || []));
      merged.uncertain.push(...(payload.uncertain || []));

      const date = String(payload.report_date || "").trim();
      if (date) {
        dates.push({
          date,
          evidence: String(payload.report_date_evidence || "").trim()
        });
      }
    }

    const uniqueDates = [...new Set(dates.map(x => x.date))];

    if (uniqueDates.length === 1) {
      merged.report_date = uniqueDates[0];
      merged.report_date_evidence =
        dates.find(x => x.date === uniqueDates[0])?.evidence || "";
    } else if (uniqueDates.length > 1) {
      const parsedDates = uniqueDates
        .map(value => ({
          value,
          time: Date.parse(`${value}T00:00:00`)
        }))
        .filter(x => Number.isFinite(x.time))
        .sort((a, b) => a.time - b.time);

      const first = parsedDates[0];
      const last = parsedDates[parsedDates.length - 1];
      const spreadDays =
        first && last
          ? Math.round((last.time - first.time) / 86400000)
          : 0;

      // Nei referti scannerizzati sono frequenti date storiche / risultati
      // precedenti. Se le date candidate sono molto lontane (> 90 giorni),
      // assumiamo come data del referto corrente la più recente.
      // Date ravvicinate restano invece ambigue.
      if (
        parsedDates.length === uniqueDates.length &&
        spreadDays > 90
      ) {
        merged.report_date = last.value;
        merged.report_date_evidence =
          dates.find(x => x.date === last.value)?.evidence || "";

        log(
          "Date OCR discordanti: scelta la più recente come data referto corrente.",
          uniqueDates,
          "->",
          last.value
        );
      } else {
        merged.uncertain.push({
          text: "Data del referto",
          reason:
            "Sottoblocchi con date di refertazione discordanti: " +
            uniqueDates.join(", ")
        });
      }
    }

    return merged;
  }

  function splitTextAdaptive(text) {
    const lines = String(text ?? "").replace(/\r/g, "").split("\n");

    if (lines.length <= 1) {
      const s = String(text ?? "");
      const mid = Math.max(1, Math.floor(s.length / 2));
      return [s.slice(0, mid), s.slice(mid)];
    }

    const mid = Math.max(1, Math.floor(lines.length / 2));

    // Una riga di sovrapposizione aiuta quando un'intestazione cade
    // esattamente sul confine. La deduplicazione successiva la assorbe.
    const left = lines.slice(0, Math.min(lines.length, mid + 1)).join("\n");
    const right = lines.slice(Math.max(0, mid - 1)).join("\n");

    return [left, right];
  }

  const OCR_SCHEMA = {
    type: "object",
    properties: {
      text: { type: "string" }
    },
    required: ["text"]
  };

  async function ollamaChatOnce(
    messages,
    onProgress = null,
    numPredict = CONFIG.aiMaxTokens,
    formatSchema = null,
    generationOptions = {}
  ) {
    const aiRequestStarted = Date.now();
    await aiModelInitialization;
    await aiModelSelectionTask;
    if (!selectedAiModelInfo || selectedAiModelInfo.completion === false) {
      throw new Error("Scegli un modello IA disponibile nella schermata iniziale. Se Ollama non risponde, avvialo e aggiorna l’elenco.");
    }
    if (selectedAiModelInfo.vision === false && messages.some(message => message.images?.length)) {
      throw new Error("Il modello scelto legge soltanto testo. Torna alla schermata iniziale e seleziona un modello che legga anche immagini.");
    }
    return new Promise((resolve, reject) => {
      try {
        assertExtensionContext(
          "connessione a IA/Ollama"
        );
      } catch (error) {
        reject(error);
        return;
      }

      const requestId =
        `mmg-${Date.now()}-${Math.random().toString(36).slice(2)}`;

      let port;

      try {
        port = chrome.runtime.connect({
          name: "segretario-mmg-ollama"
        });
      } catch (error) {
        if (isExtensionContextInvalidatedError(error)) {
          reject(
            makeExtensionContextError(
              "connessione a IA/Ollama"
            )
          );
        } else {
          reject(error);
        }
        return;
      }

      let finished = false;

      function cleanup() {
        if (finished) return;
        finished = true;
        try { port.disconnect(); } catch {}
      }

      port.onMessage.addListener(message => {
        if (message?.requestId !== requestId) return;

        if (message.type === "OLLAMA_PROGRESS") {
          onProgress?.(message);
          return;
        }

        if (message.type === "OLLAMA_RESULT") {
          recordDiagnosticEvent("ia_completata", { durationMs: Date.now() - aiRequestStarted,
            inputCharacters: messages.reduce((n, item) => n + String(item.content || "").length, 0),
            outputCharacters: String(message.content || "").length,
            images: messages.reduce((n, item) => n + (item.images?.length || 0), 0) });
          const content = message.content;
          cleanup();
          resolve(content);
          return;
        }

        if (message.type === "OLLAMA_ERROR") {
          recordDiagnosticEvent("ia_errore", { durationMs: Date.now() - aiRequestStarted });
          cleanup();
          reject(
            new Error(
              message.message ||
              "Errore Ollama."
            )
          );
        }
      });

      port.onDisconnect.addListener(() => {
        if (finished) return;

        finished = true;

        let lastErrorMessage = "";
        try {
          lastErrorMessage =
            chrome.runtime.lastError?.message || "";
        } catch {}

        if (
          !extensionContextIsValid() ||
          /extension context invalidated/i.test(
            lastErrorMessage
          )
        ) {
          reject(
            makeExtensionContextError(
              "durante l'analisi IA"
            )
          );
          return;
        }

        reject(
          new Error(
            lastErrorMessage ||
            "Connessione interna all'estensione interrotta durante l'analisi."
          )
        );
      });

      try {
        port.postMessage({
          type: "OLLAMA_CHAT",
          requestId,
          payload: {
            model: CONFIG.aiModel,
            messages,
            options: generationOptions,
            num_predict: numPredict,
            keep_alive: "30m",
            format: formatSchema
          }
        });
      } catch (error) {
        cleanup();

        if (isExtensionContextInvalidatedError(error)) {
          reject(
            makeExtensionContextError(
              "invio richiesta a IA"
            )
          );
        } else {
          reject(error);
        }
      }
    });
  }

  async function ollamaChat(
    messages,
    onProgress = null,
    numPredict = CONFIG.aiMaxTokens,
    formatSchema = null,
    generationOptions = {}
  ) {
    let lastError = null;

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await ollamaChatOnce(
          messages,
          onProgress,
          numPredict,
          formatSchema,
          generationOptions
        );
      } catch (error) {
        lastError = error;

        // Un contesto invalidato non può essere recuperato dal vecchio
        // content script: serve ricaricare Eumed. Non fare retry inutile.
        if (
          isExtensionContextInvalidatedError(error)
        ) {
          throw error;
        }

        const transient =
          /connessione interna all'estensione interrotta/i.test(
            String(error?.message || error)
          );

        if (!transient || attempt > 0) {
          throw error;
        }

        await sleep(450);
      }
    }

    throw lastError ||
      new Error("Errore IA/Ollama.");
  }

  function buildLabSystemPrompt() {
    return `
Sei un estrattore locale di dati di laboratorio per un medico.

NON fare diagnosi.
NON dare consigli clinici.
NON inventare dati.
NON convertire unità.

Restituisci ESCLUSIVAMENTE lo structured output richiesto.
Il formato è compatto:
- d = data di refertazione/validazione/firma/emissione in YYYY-MM-DD, oppure ""
- de = brevissima evidenza della data, oppure ""
- r = risultati singoli: [exam,value,unit,ref_min,ref_max,ref_unit,raw_label]
- l = referti lunghi: [kind,exam,line_start,line_end]
- u = dati incerti: [text,reason]

DATA DEL REFERTO:
Usa SOLO una data esplicitamente associata a referto, refertazione, validazione,
firma o emissione. Non usare prelievo, raccolta, accettazione, prescrizione o richiesta.

REFERTI LUNGHI:
I seguenti gruppi NON devono essere scomposti in risultati singoli:
- EMOCROMO: emocromo/formula, WBC, RBC, Hb/Hgb, Hct, PLT, MCV, MCH, MCHC,
  RDW, MPV, neutrofili, linfociti, monociti, eosinofili, basofili e assoluti.
- URINE: esame urine completo, pH, densità/peso specifico, glucosio urinario,
  proteine/albumina del test urine, emoglobina, chetoni, urobilinogeno,
  nitriti, esterasi leucocitaria, sedimento.
  NON inglobare microalbuminuria/ACR o creatinina urinaria autonome.
- PROTIDOGRAMMA: elettroforesi/protidogramma e frazioni albumina, alfa, beta,
  gamma, rapporto A/G.
- TIPIZZAZIONE_LINFOCITARIA: immunofenotipizzazione/tipizzazione T/B/NK,
  CD3, CD4, CD8, CD19, CD16/CD56 e rapporti correlati.
- TIPIZZAZIONE_MONOCLONALE: tipizzazione/immunosottrazione/immunofissazione
  delle componenti monoclonali, con eventuale commento qualitativo.
- BENCE_JONES: ricerca della proteinuria di Bence-Jones e relativo esito
  qualitativo/commento (incluse catene leggere monoclonali urinarie).
- PSA_REFLEX: PSA totale e libero, con rapporto solo se presente nel testo.
- IGE_SPECIFICHE: allergeni e risultati delle IgE specifiche; non attribuire
  un valore agli allergeni per cui il risultato non è leggibile.
- TOXO_PAIR e CMV_PAIR: conserva insieme le righe IgG e IgM, con i rispettivi
  valori, unità e limiti. L'unità può essere stampata sulla riga precedente.
- COOMBS_INDIRECT: conserva l'esito qualitativo del test indiretto.
- URINE_CULTURE: conserva il campione urinario e l'esito colturale.

Per un referto lungo usa UNA sola voce l per gruppo presente nel blocco.
Il testo ricevuto è numerato [L1], [L2], ...; line_start/line_end devono indicare
la prima e ultima riga appartenenti al gruppo. NON trascrivere il testo del gruppo.
NON duplicare i suoi componenti in r.

RISULTATI SINGOLI:
- soltanto risultato corrente numerico semplice;
- raw_label deve copiare il nome esatto che compare nel testo sorgente;
- il laboratorio puo scrivere nome-valore-unita oppure nome-unita-valore: non scambiare valore e unita;
- nei referti tabellari l'unità può trovarsi sulla riga immediatamente precedente
  al nome dell'esame: verifica il blocco prima di attribuirla;
- non confondere risultato con range, data, età o valore storico;
- ref_min/ref_max per intervallo bilaterale chiaro; per un unico limite <x o >x compila solo max o min, lasciando vuoto l altro estremo;
- per fasce multiple o range condizionali lascia min/max vuoti;
- conserva fedelmente valore e unità originali;
- non inserire POSITIVO/NEGATIVO/ASSENTE/PRESENTE come risultato numerico;
- se incerto usa u invece di indovinare.

ARRAY u (INCERTI):
- usa u SOLO se nel BLOCCO è realmente presente un dato o una riga ambigua;
- NON elencare esami della Grid che non compaiono nel blocco;
- NON scrivere mai "Non presente nel testo fornito";
- NON inserire in u note generiche sui valori di riferimento;
- NON inserire in u componenti di EMOCROMO/URINE/PROTIDOGRAMMA/TIPIZZAZIONE
  LINFOCITARIA/TIPIZZAZIONE MONOCLONALE/BENCE-JONES se il gruppo è già stato
  classificato come referto lungo;
- NON interpretare clinicamente i reperti qualitativi dell'esame urine:
  fanno parte del referto lungo URINE.

MATRICE BIOLOGICA:
- il prefisso s-/si-/p- indica sangue/siero/plasma;
- il prefisso u- e le righe interne a ESAME URINE appartengono alle urine;
- NON usare mai Glucosio/Bilirubina/Albumina/Emoglobina dell'esame urine per
  compilare omonime prestazioni sieriche/plasmatiche.

ESAMI FREQUENTI:
- nella richiesta utente riceverai una lista "ESAMI FREQUENTI PRIORITARI";
- se il laboratorio usa un sinonimo/abbreviazione chiaramente equivalente,
  restituisci il nome canonico di quella lista;
- non inventare equivalenze e non scegliere un esame prioritario se matrice,
  metodo (es. diretto/indiretto) o REFLEX non sono compatibili.

REGOLE OCR / SCANSIONI:
- non riutilizzare mai il valore numerico di una riga per un esame diverso;
- ogni risultato deve essere associato all'etichetta presente nella stessa riga
  o nello stesso blocco visivo;
- se leggi FOSFATO/FOSFORO non trasformarlo in BILIRUBINA anche se il valore
  numerico potrebbe essere plausibile;
- date di risultati precedenti/storici NON sono date di refertazione;
- per la data referto usa solo data esplicitamente associata a referto,
  validazione, firma o emissione.

RICERCA EUMED-FIRST:
- la lista ricevuta contiene gli accertamenti vuoti di Eumed da cercare;
- considera OGNI target separatamente, anche se un altro lettore/parsing potrebbe averlo già trovato;
- se il target è presente, restituisci soltanto il risultato supportato dal testo del referto;
- se il target non è presente, non inventarlo e non aggiungere una voce "non trovato";
- il valore deve provenire dalla stessa riga/blocco dell'etichetta sorgente;
- per una prestazione composta come BILIRUBINA REFLEX, il risultato numerico principale è la bilirubina TOTALE; diretta/coniugata e indiretta/non coniugata sono componenti, non valori concorrenti della totale.

REGOLE CATALOGO / PRESTAZIONI:
- "BILIRUBINA TOTALE" può corrispondere alla prestazione "BILIRUBINA REFLEX";
  la bilirubina diretta/indiretta è inclusa nella prestazione reflex e NON va
  duplicata come secondo risultato se la Grid contiene la voce REFLEX.
- SIDEREMIA = FERRO [S].
- "TSH 3° Generazione Riflesso" = TIREOTROPINA [TSH] TEST REFLEX.
- "ORMONE FOLLICOLOSTIMOLANTE (FSH)" = FOLLITROPINA (FSH).
- "17 BETA ESTRADIOLO" = ESTRADIOLO (E2).
- Per ferritina, vitamina D, FSH, estradiolo e testosterone i range possono
  dipendere da categorie/fase/sesso/età: non inventare un unico ref_min/ref_max.
`;
  }

  async function extractReportChunkOnce(
    reportText,
    availableExams,
    chunkIndex,
    totalChunks,
    progressCallback = null,
    numPredict = CONFIG.aiMaxTokens
  ) {
    const priorityHints =
      getFrequentExamPriorityHints(availableExams);

    const priorityExamList = priorityHints.length
      ? priorityHints
          .map((x, i) =>
            `${i + 1}. ${x.exam}${x.code ? ` [catalogo ${x.code}]` : ""}`
          )
          .join("\n")
      : "(nessuno degli esami prioritari è presente in Eumed)";

    const examList = availableExams
      .map((x, i) => `${i + 1}. ${x}`)
      .join("\n");

    const sourceLines = String(reportText ?? "")
      .replace(/\r/g, "")
      .split("\n");

    const numberedReportText = sourceLines
      .map((line, i) => `[L${i + 1}] ${line}`)
      .join("\n");

    const userPrompt = `
ESAMI FREQUENTI PRIORITARI PRESENTI IN EUMED
(nomi canonici da preferire quando una dicitura del laboratorio è equivalente):

${priorityExamList}

REGOLE PER I CANDIDATI PRIORITARI:
- se una dicitura del laboratorio è chiaramente equivalente a uno di questi esami,
  usa ESATTAMENTE il nome canonico mostrato sopra;
- non forzare un candidato solo perché è frequente;
- rispetta sempre matrice biologica, REFLEX/non REFLEX, diretto/indiretto e unità;
- se nessun candidato prioritario è semanticamente corretto, usa l'elenco completo di Eumed
  o lascia il dato incerto.

ESAMI ATTUALMENTE PRESENTI IN EUMED:

${examList}

==============================
BLOCCO ${chunkIndex}/${totalChunks}
DEL REFERTO
==============================

${numberedReportText}
`;

    const content = await ollamaChat(
      [
        { role: "system", content: buildLabSystemPrompt() },
        { role: "user", content: userPrompt }
      ],
      progressCallback,
      numPredict,
      LAB_SCHEMA
    );

    const parsed = expandCompactLabPayload(extractJSONObject(content));

    return attachOriginalLongReportText(parsed, sourceLines);
  }

  async function extractReportChunkAdaptive(
    reportText,
    availableExams,
    chunkIndex,
    totalChunks,
    progressCallback = null,
    depth = 0
  ) {
    try {
      return await extractReportChunkOnce(
        reportText,
        availableExams,
        chunkIndex,
        totalChunks,
        progressCallback,
        depth === 0 ? CONFIG.aiMaxTokens : CONFIG.aiRetryMaxTokens
      );

    } catch (error) {
      const text = String(reportText ?? "").trim();

      log(
        `Blocco ${chunkIndex}/${totalChunks} non valido a profondità ${depth}; ` +
        "split adattivo.",
        error?.message || error
      );

      if (
        depth >= CONFIG.adaptiveMaxDepth ||
        text.length <= CONFIG.adaptiveMinChunkChars
      ) {
        throw new Error(
          `IA non ha prodotto structured output valido anche dopo split adattivo ` +
          `(profondità ${depth}). ${error?.message || error}`
        );
      }

      const [left, right] = splitTextAdaptive(text);

      if (!left.trim() || !right.trim() || left === text || right === text) {
        throw error;
      }

      progressCallback?.({
        phase: "adaptive_split",
        current: chunkIndex,
        total: totalChunks,
        depth: depth + 1
      });

      const leftParsed = await extractReportChunkAdaptive(
        left,
        availableExams,
        chunkIndex,
        totalChunks,
        progressCallback,
        depth + 1
      );

      const rightParsed = await extractReportChunkAdaptive(
        right,
        availableExams,
        chunkIndex,
        totalChunks,
        progressCallback,
        depth + 1
      );

      return mergeAdaptivePayloads([leftParsed, rightParsed]);
    }
  }

  async function extractReportChunk(
    reportText,
    availableExams,
    chunkIndex,
    totalChunks,
    progressCallback = null
  ) {
    return extractReportChunkAdaptive(
      reportText,
      availableExams,
      chunkIndex,
      totalChunks,
      progressCallback,
      0
    );
  }



  // v0.15.15 - Qwen come resolver semantico VINCOLATO ai target Eumed.
  // Nei residui Qwen non restituisce più un nome esame libero: sceglie un ID
  // T1..Tn che il codice riconverte nella voce Eumed esatta. Questo evita
  // falsi rifiuti per sinonimi/abbreviazioni (es. LAD -> LDH, LAMBDA -> LAMBA).
  function sourceLabelForAiRow(item, sourceText) {
    // The source row owns its label. A model may propose a target, never rename this evidence.
    const line = String(sourceText || '').replace(/\r/g, '').split('\n')[Number(item.line_start) - 1];
    if (!line || !Number.isInteger(Number(item.line_start))) return String(item.raw_label || '');
    if (item._qwenUnprescribed && /\t[*↑↓]?\s*\d{1,3}[ \u00a0\u202f]\d{3}[.,]\d+\t/.test(line)) {
      return line.split("\t")[0].trim();
    }
    const escapedUnit = String(item.unit || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!escapedUnit) return String(item.raw_label || '');
    const match = line.match(new RegExp('^(.+?)\\s+(?:[↑↓*]\\s*)?([<>≤≥]?\\s*[+-]?\\d+(?:[.,]\\d+)?)\\s*\\*?\\s*' + escapedUnit + '(?:\\s|$)', 'i'));
    const canonical = value => String(value || '').replace(/\s/g,'').replace(',','.');
    return match && canonical(match[2]) === canonical(item.value) ? match[1].trim() : String(item.raw_label || '');
  }

  function validateAiMeasurementEvidence(item, sourceText) {
    // Stage 1: reconstruct immutable evidence independently of the proposed target.
    const lines = String(sourceText || '').replace(/\r/g, '').split('\n');
    // Qwen può citare la sola riga del risultato. Risali al nome solo
    // se il metodo è isolato e il valore non porta un'altra etichetta.
    const valueIndex = Number(item.line_start) - 1;
    const isolatedMethod = /^\s*\(Metodo\s*:\s*[^()\d\t]{1,60}\)\s*$/i;
    const startsWithMeasure = /^\s*[*↑↓]?\s*[<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?\s+[a-zµμ%]/i;
    if (item._qwenUnprescribed && valueIndex >= 2 && item.line_start === item.line_end &&
        startsWithMeasure.test(lines[valueIndex]) && isolatedMethod.test(lines[valueIndex - 1])) {
      const original = lines[valueIndex - 2].trim();
      if (/^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ -]{2,60}$/.test(original) &&
          [item.exam, item.raw_label].some(name => normalizeExamName(name) === normalizeExamName(original))) {
        item = {...item, raw_label:original, line_start:valueIndex - 1};
      }
    }
    const label = sourceLabelForAiRow(item, sourceText).trim();
    const key = normalizeExamName(label);
    if (!key) return null;
    const starts = lines.map((line, index) => normalizeExamName(line).includes(key) ? index : -1).filter(i => i >= 0);
    const urineSections = SegretarioLab.isUrineComponentLabel(label) ? SegretarioLab.urinalysisSections(lines) : [];
    const candidates = [];
    for (const start of starts) {
      const explicitAcr = item._qwenUnprescribed && /^(?:RAPP(?:ORTO)? ALBUMINA CREATININA|ACR)$/.test(key) &&
        /^mg\/(?:g|mmol)$/i.test(item.unit) && lines[start].split("\t")[0].trim() === label;
      if (!explicitAcr && urineSections.some(section => start >= section.start && start <= section.end)) continue;
      if (item.line_start != null && Number(item.line_start) !== start + 1) continue;
      let end = start;
      // Accetta solo una riga di metodo isolata tra nome esatto e misura citata.
      const methodBridge = item._qwenUnprescribed && Number(item.line_end) === start + 3 &&
        lines[start].trim() === label && isolatedMethod.test(lines[start+1]) &&
        startsWithMeasure.test(lines[start+2]);
      const splitRow=item._qwenUnprescribed && lines[start].trim()===label && /^[PSB]\s*-\s*[a-z]/i.test(label) &&
        Number(item.line_end)===start+2 && startsWithMeasure.test(lines[start+1]);
      const pairedRow=item._qwenUnprescribed && lines[start].trim()===label && /^[PSB]\s*-\s*[a-z]/i.test(label) &&
        Number(item.line_end)===start+3 && !methodBridge && printedLabMeasurement(label,lines[start+1],lines[start+2]);
      if (splitRow) end=start+1;
      if (pairedRow) end=start+2;
      if (methodBridge) end = start + 2;
      // Continuations may contain units/numbers, never another named examination.
      while (end + 1 < lines.length && end < start + 3 && /^\s*(?:[<>≤≥+\-\d.,*\s]+|(?:mg|g|ng|pg|ug|µg|μg|mmol|umol|µmol|pmol|nmol|U|UI|mUI|mIU)\s*\/\s*(?:L|dL|mL)(?:\s+[\d.,<>≤≥*\s-]+)?)\s*$/i.test(lines[end + 1])) end++;
      if (item.line_end != null && (Number(item.line_end) < start + 1 || Number(item.line_end) > end + 1)) continue;
      if (item.line_end != null) end = Number(item.line_end) - 1;
      const quote = lines.slice(start, end + 1).join('\n');
      if (item.quote != null && String(item.quote).trim() !== quote.trim()) continue;
      const position = lines[start].toLocaleLowerCase().indexOf(label.toLocaleLowerCase());
      if (position < 0) continue;
      const tail = (methodBridge || splitRow || pairedRow ? lines[end] : quote.slice(position + label.length)).replace(/^\s*[:=]?\s*/, '');
      // Una sola cella, gruppi esatti di tre cifre e decimali espliciti:
      // mai unire un risultato e la colonna adiacente.
      const current = item._qwenUnprescribed
        ? tail.replace(/^([*↑↓]?\s*)(\d{1,3}(?:[ \u00a0\u202f]\d{3})+[.,]\d+)(?=\t)/,
            (_,flag,num)=>flag+num.replace(/\s/g,"")) : tail;
      const valueFirst = current.match(/^\s*(?:[↑↓*]\s*)?([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*\*?\s*([^\s]+)\s*([\s\S]*)$/);
      const unitFirst = tail.match(/^\s*([A-Za-zµμ%][^\s]*)\s+([<>≤≥]?\s*[+-]?\d+(?:[.,]\d+)?)\s*([\s\S]*)$/);
      // Un rapporto adimensionale deve avere nome e intervallo espliciti.
      const ratio = !item.unit && /\b(?:RATIO|INR|RAPPORTO)\b/i.test(label)
        && lines[start].trimStart().startsWith(label)
        && tail.match(/^\*?\s*(\d+(?:[.,]\d+)?)\s*\*?\s+(\d+(?:[.,]\d+)?\s*[-–]\s*\d+(?:[.,]\d+)?)\s*$/);
      const measurement = ratio ? [ratio[0], ratio[1], '', ratio[2]] : valueFirst || (unitFirst && [unitFirst[0], unitFirst[2], unitFirst[1], unitFirst[3]]);
      if (!measurement) continue;
      if (item._qwenUnprescribed && /^\(.*\)$/.test(label)) continue;
      if (item._qwenUnprescribed && /\t[RSI]\t[<>≤≥=]*\d/i.test(quote)) continue;
      if (current !== tail) item = {...item,value:String(item.value).replace(/\s/g,"")};
      const canonical = value => String(value || '').replace(/\s/g, '').replace(',', '.').replace('≤','<=').replace('≥','>=');
      if (canonical(measurement[1]) !== canonical(item.value) || normalizeUnit(measurement[2]) !== normalizeUnit(item.unit)) continue;
      let rangeText = measurement[3].trim().replace(/^[\[(]\s*([\s\S]*?)\s*[\])]$/, '$1');
      if (item._qwenUnprescribed) {
        // Una colonna storica datata non è un limite. Nella formula la
        // seconda terna è una conta assoluta, separata dalla percentuale.
        rangeText = rangeText.replace(/\t[<>≤≥]?\s*\d+(?:[.,]\d+)?\t\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/, "");
        // A volte il riferimento e lo storico condividono una cella.
        // Rimuovi lo storico solo con soglia completa e data separata.
        rangeText = rangeText.replace(/^((?:(?:ottimale|desiderabile)\s*:?\s*)?[<>≤≥]=?\s*\d+[.,]\d+) +\d+[.,]\d+\t\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/i,"$1");
        rangeText = rangeText.replace(/^Raccomandato\s*:\s*/i,"");
        rangeText = rangeText.replace(/^(?:fino\s+a|inf\.\s*a)\s+(?=\d)/i,"< ")
          .replace(/^sup\.\s*a\s+(?=\d)/i,"> ");
        if (measurement[2] === "%") {
          rangeText = rangeText.replace(/\t\d+(?:[.,]\d+)?\s*\*?\t(?:10(?:\^?3|³|\^?9|⁹)|[kK])\/(?:[µμu]l|l)\t\d+(?:[.,]\d+)?\s*[-–]\s*\d+(?:[.,]\d+)?$/i, "");
        }
        rangeText = rangeText.replace(/^(?:ottimale|desiderabile)\s*:?\s*(?=[<>≤≥])/i,"");
      }
      const plainRange = /^(?:[+-]?\d+(?:[.,]\d+)?\s*[-–]\s*[+-]?\d+(?:[.,]\d+)?|(?:<=|>=|[<>≤≥])\s*[+-]?\d+(?:[.,]\d+)?)$/.test(rangeText);
      const range = plainRange ? parseBilateralRangeFromTail(rangeText) : null;
      if (item._qwenUnprescribed && range) {
        // Copia solo i limiti della misura confermata, anche se il modello
        // li ha omessi o attribuiti all'altra colonna.
        const reversed = Boolean(range.min && range.max &&
          Number(range.min.replace(",", ".")) > Number(range.max.replace(",", ".")));
        candidates.push({...item, raw_label:label, ref_min:reversed ? "" : range.min,
          ref_max:reversed ? "" : range.max, ref_unit:reversed ? "" : measurement[2],
          evidence:quote, _sourceEvidence:Object.freeze({line_start:start+1,line_end:end+1,quote}),
          _rangeRejected:reversed});
        continue;
      }
      const min = String(item.ref_min || ''), max = String(item.ref_max || '');
      const single = measurement[3].trim().match(/^([<>≤≥])\s*(\d+(?:[.,]\d+)?)\s*$/);
      const expectedMin = range?.min || (single && /[>≥]/.test(single[1]) ? single[2] : '');
      const expectedMax = range?.max || (single && /[<≤]/.test(single[1]) ? single[2] : '');
      const rangeSupported = (!min || canonical(min) === canonical(expectedMin)) && (!max || canonical(max) === canonical(expectedMax)) &&
        (!item.ref_unit || normalizeUnit(item.ref_unit) === normalizeUnit(item.unit));
      candidates.push({...item, raw_label:label, ref_min: rangeSupported ? min : '', ref_max: rangeSupported ? max : '', ref_unit: rangeSupported ? item.ref_unit : '',
        evidence: quote, _sourceEvidence: Object.freeze({line_start:start + 1,line_end:end + 1,quote}), _rangeRejected: !rangeSupported});
    }
    return candidates.length === 1 ? candidates[0] : null;
  }

  function validatedAiReportDate(date, evidence, sourceText) {
    const iso = normalizeDateValue(date);
    let quote = String(evidence || '').trim();
    const citation = quote.match(/^\[L(\d+)\]\s*/);
    if (citation) {
      quote = quote.slice(citation[0].length);
      const originalLine = String(sourceText || '').replace(/\r/g,'').split('\n')[Number(citation[1]) - 1];
      if (originalLine?.trim() !== quote) return '';
    }
    if (!iso || !quote || !String(sourceText || '').includes(quote)) return '';
    const explicit = parseExplicitReportDateText(quote);
    return explicit?.date === iso ? iso : '';
  }

  function buildResidualResolverSchema(targetIds) {
    const str={type:'string'}, id={type:'string',enum:targetIds.length?targetIds:['T1']};
    const object=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
    return object({d:str,de:str,r:{type:'array',items:object({id,raw_label:str,value:str,unit:str,ref_min:str,ref_max:str,ref_unit:str,line_start:{type:"integer",minimum:1},line_end:{type:"integer",minimum:1}})},l:{type:'array',items:object({id,line_start:{type:'integer',minimum:1},line_end:{type:'integer',minimum:1}})},u:{type:'array',items:object({id,reason:str})}});
  }

  function residualResolverTargetRows(targetExams) {
    return (targetExams || []).map((exam, index) => {
      const id = `T${index + 1}`;
      const kind = getLongReportKind(exam);
      const concept = getExamConcept(exam);
      const aliases = targetConceptTerms(exam)
        .map(x => String(x || "").trim())
        .filter(Boolean)
        .slice(0, 10);
      const cat = matchCatalog(exam)?.entry || null;

      return {
        id,
        exam,
        kind: kind || "",
        concept: concept || "",
        code: String(cat?.code || "").trim(),
        aliases
      };
    });
  }

  function buildReferenceIntervalPrompt() {
    return `INTERVALLI DI RIFERIMENTO (ref_min, ref_max, ref_unit):
- ref_min e ref_max sono stringhe con SOLO numeri, senza <, >, <=, >=, unita o testo.
- "0,67 - 1,17" -> ref_min="0,67", ref_max="1,17".
- "<200", "<=200" o "≤200" -> ref_min="", ref_max="200".
- ">40", ">=40" o "≥40" -> ref_min="40", ref_max="".
- NON inventare zero come minimo per <200. NON scambiare una soglia del range con il risultato value.
- ref_unit e l'unita del range; se identica al risultato copia unit. Se entrambi i limiti mancano usa ref_unit="".
- Copia solo il range della stessa misurazione. Se assente, ambiguo o con piu fasce per eta/sesso, entrambi i limiti vuoti. Non interpretare note cliniche.`;
  }

  function buildResidualResolverSystemPrompt() {
    return `Associa i risultati del referto ai target Eumed usando esclusivamente gli ID forniti. Rispondi in JSON conforme allo schema.
Leggi tutto il documento, incluse urine e firma finale. Ometti target assenti, senza inventare risultati.
Ogni risultato r contiene line_start e line_end del solo blocco sorgente numerato (massimo 4 righe, estremi INCLUSIVI: se il risultato e su L2, line_start=2 e line_end=2), id, raw_label (nome originale dell'esame, mai una unita), value, unit, ref_min, ref_max, ref_unit. Copia valore e unita dalla stessa riga del nome; non convertire.
${buildReferenceIntervalPrompt()}
Solo target marcati COMPLESSO possono andare in l con line_start e line_end; il blocco deve contenere il relativo esame. Ometti TSH/PSA se assenti. Non duplicare in r componenti di emocromo, urine complete o elettroforesi. Creatinina urinaria e rapporto ACR sono risultati autonomi anche dentro sezioni urine.
Matrice [S]/[P]=siero/plasma, [U]=urine. U/L e una unita enzimatica. Creatinina sierica con eventuale eGFR richiede il valore della creatinina, mai eGFR. Creatinina urinaria per ACR richiede la concentrazione urinaria; il rapporto ACR/RAC in mg/g e distinto. Il target microalbuminuria per calcolo ACR puo ricevere il rapporto ACR come previsto dal gestionale.
d e la data referto/firma/validazione ISO; de e la riga originale completa contenente quella data. Non usare nascita, accettazione o revisione. Data e ora possono precedere la firma sulla stessa riga. Se mancante usa stringhe vuote.
u contiene solo target con dati presenti ma ambigui, con motivo breve. Nessuna diagnosi o interpretazione.`;
  }

  async function extractResidualResolverBatch(
    reportText,
    targetExams,
    chunkIndex,
    totalChunks,
    progressCallback = null
  ) {
    const rows = residualResolverTargetRows(targetExams);
    const idToTarget = new Map(rows.map(row => [row.id, row]));
    const sourceLines = String(reportText || "")
      .replace(/\r/g, "")
      .split("\n");
    const numberedReportText = sourceLines
      .map((line, i) => `[L${i + 1}] ${line}`)
      .join("\n");

    const targetList = rows.map(row => {
      const meta = [];
      if (row.code) meta.push(`catalogo ${row.code}`);
      if (row.kind) meta.push(`COMPLESSO ${row.kind}`);
      if (row.aliases.length) meta.push(`indizi: ${row.aliases.join(" / ")}`);
      return `${row.id} = ${row.exam}${meta.length ? ` [${meta.join("; ")}]` : ""}`;
    }).join("\n");

    const userPrompt = `
TARGET EUMED RESIDUI - scegli SOLO tramite ID:
${targetList}

DATA REFERTO: d = data ISO YYYY-MM-DD, de = riga testuale INTERA contenente sia la data sia la firma/refertazione. Non omettere data e ora dalla citazione.
Se non presente, d e de vuoti. Non usare nascita, accettazione o revisione documento.

FORMATO r (risultati numerici):
{id, raw_label, value, unit, ref_min, ref_max, ref_unit, line_start, line_end}

FORMATO l (referti complessi):
{id, line_start, line_end}

FORMATO u (solo se davvero necessario):
{id, reason}

==============================
BLOCCO ${chunkIndex}/${totalChunks}
DEL REFERTO
==============================
${numberedReportText}
`;

    const schema = buildResidualResolverSchema(rows.map(row => row.id));
    const numericIds=rows.filter(row=>!row.kind).map(row=>row.id);
    const complexIds=rows.filter(row=>row.kind).map(row=>row.id);
    if(numericIds.length) schema.properties.r.items.properties.id={type:"string",enum:numericIds};
    else schema.properties.r.maxItems=0;
    if(complexIds.length) schema.properties.l.items.properties.id={type:"string",enum:complexIds};
    else schema.properties.l.maxItems=0;
    const content = await ollamaChat(
      [
        { role: "system", content: buildResidualResolverSystemPrompt() },
        { role: "user", content: userPrompt }
      ],
      progressCallback,
      CONFIG.aiMaxTokens,
      schema
    );

    const parsed = extractJSONObject(content);
    parsed.r=(parsed.r||[]).map(x=>[x.id,x.value,x.unit,x.ref_min,x.ref_max,x.ref_unit,x.raw_label,x.line_start,x.line_end]);
    parsed.l=(parsed.l||[]).map(x=>[x.id,x.line_start,x.line_end]);
    parsed.u=(parsed.u||[]).map(x=>[x.id,x.reason]);
    const results = [];
    const long_reports = [];
    const uncertain = [];

    for (const row of Array.isArray(parsed?.r) ? parsed.r : []) {
      const target = idToTarget.get(String(row?.[0] || "").trim());
      if (!target) continue;

      // Un target complesso non deve essere valorizzato con un numero isolato.
      if (target.kind) continue;

      const rawLabel = sourceLabelForAiRow({raw_label:row?.[6],value:row?.[1],unit:row?.[2],line_start:row?.[7]}, reportText);
      const normalizedRawLabel = normalizeExamName(rawLabel);
      const normalizedSource = normalizeExamName(reportText);

      // La label sorgente deve essere realmente contenuta nel testo inviato
      // al modello. In questo modo l'ID vincolato non diventa un permesso a
      // creare un dato senza evidenza testuale.
      if (
        !normalizedRawLabel ||
        normalizedRawLabel.length < 2 ||
        !normalizedSource.includes(normalizedRawLabel)
      ) {
        uncertain.push({
          text: target.exam,
          reason: "IA ha scelto il target ma la raw_label dichiarata non è presente nel testo sorgente"
        });
        continue;
      }

      const extracted = validateAiMeasurementEvidence({raw_label:rawLabel,value:String(row[1] ?? ""),unit:String(row[2] ?? ""),
        ref_min:String(row[3] ?? ""),ref_max:String(row[4] ?? ""),ref_unit:String(row[5] ?? ""),line_start:row[7],line_end:row[8]},reportText);
      if (!extracted) {
        uncertain.push({text:target.exam,reason:"Valore, unita o riga sorgente IA non verificabili insieme."});
        continue;
      }
      if (extracted._rangeRejected) uncertain.push({text:target.exam,reason:"Intervallo normale IA non confermato sulla riga sorgente: limiti lasciati vuoti."});
      // Stage 2: bind only verified extraction; concept/specimen checks still run downstream.
      results.push({...extracted, exam:target.exam,_qwenTargetId:target.id,_qwenBoundTarget:true});
    }

    for (const row of Array.isArray(parsed?.l) ? parsed.l : []) {
      const target = idToTarget.get(String(row?.[0] || "").trim());
      if (!target || !target.kind) continue;

      const start = Number(row?.[1]);
      const end = Number(row?.[2]);
      const validRange = Number.isInteger(start) && Number.isInteger(end) &&
        start >= 1 && end >= start && end <= sourceLines.length;

      long_reports.push({
        kind: target.kind,
        exam: target.exam,
        line_start: start,
        line_end: end,
        text: validRange
          ? sourceLines.slice(start - 1, end).join("\n").trim()
          : "",
        invalid_range: !validRange,
        _qwenTargetId: target.id,
        _qwenBoundTarget: true
      });
    }

    for (const row of Array.isArray(parsed?.u) ? parsed.u : []) {
      const key = String(row?.[0] ?? "").trim();
      const target = idToTarget.get(key);
      if (!target) continue;
      uncertain.push({
        text: target.exam,
        reason: String(row?.[1] ?? "").trim()
      });
    }

    return {
      report_date: validatedAiReportDate(parsed.d, parsed.de, reportText),
      report_date_evidence: String(parsed.de || ""),
      results,
      long_reports,
      uncertain
    };
  }


  async function extractResidualResolverBatchAdaptive(
    reportText,
    targetExams,
    chunkIndex,
    totalChunks,
    progressCallback = null,
    depth = 0
  ) {
    try {
      return await extractResidualResolverBatch(
        reportText,
        targetExams,
        chunkIndex,
        totalChunks,
        progressCallback
      );
    } catch (error) {
      const text = String(reportText || "").trim();

      log(
        `Resolver IA target-bound blocco ${chunkIndex}/${totalChunks} non valido ` +
        `a profondità ${depth}; split adattivo.`,
        error?.message || error
      );

      if (
        depth >= CONFIG.adaptiveMaxDepth ||
        text.length <= CONFIG.adaptiveMinChunkChars
      ) {
        throw new Error(
          `IA resolver target-bound non ha prodotto structured output valido ` +
          `anche dopo split adattivo (profondità ${depth}). ` +
          `${error?.message || error}`
        );
      }

      const [left, right] = splitTextAdaptive(text);
      if (!left.trim() || !right.trim() || left === text || right === text) {
        throw error;
      }

      progressCallback?.({
        phase: "adaptive_split",
        current: chunkIndex,
        total: totalChunks,
        depth: depth + 1,
        resolverMode: "bound_targets"
      });

      const a = await extractResidualResolverBatchAdaptive(
        left,
        targetExams,
        chunkIndex,
        totalChunks,
        progressCallback,
        depth + 1
      );
      const b = await extractResidualResolverBatchAdaptive(
        right,
        targetExams,
        chunkIndex,
        totalChunks,
        progressCallback,
        depth + 1
      );

      return {
        report_date: "",
        report_date_evidence: "",
        results: [...(a.results || []), ...(b.results || [])],
        long_reports: [...(a.long_reports || []), ...(b.long_reports || [])],
        uncertain: [...(a.uncertain || []), ...(b.uncertain || [])]
      };
    }
  }

  async function extractGridFirstResidualsBound(
    reportText,
    targetExams,
    progressCallback = null
  ) {
    const results = [];
    const long_reports = [];
    const uncertain = [];
    const dateCandidates = [];
    const candidates = (targetExams || []).filter(Boolean);
    const batchSize = 6;
    let batchesRun = 0;

    for (let offset = 0; offset < candidates.length; offset += batchSize) {
      const batch = candidates.slice(offset, offset + batchSize);
      const context = buildTargetedReportContext(reportText, batch);
      if (context.length < 25) continue;

      batchesRun++;
      const current = Math.floor(offset / batchSize) + 1;
      const total = Math.ceil(candidates.length / batchSize);

      progressCallback?.({
        phase: "target_ai_start",
        current,
        total,
        targets: batch,
        resolverMode: "bound_targets"
      });

      const parsed = await extractResidualResolverBatchAdaptive(
        context,
        batch,
        current,
        total,
        info => progressCallback?.({
          phase: "target_ai_stream",
          targets: batch,
          chars: info?.chars || 0,
          resolverMode: "bound_targets"
        })
      );

      results.push(...(parsed.results || []));
      long_reports.push(...(parsed.long_reports || []));
      uncertain.push(...(parsed.uncertain || []));
    }

    return {
      results,
      long_reports,
      uncertain,
      dateCandidates,
      batchesRun
    };
  }
