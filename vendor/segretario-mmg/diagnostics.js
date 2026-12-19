const SegretarioDiagnostics = (() => {
  "use strict";

  function diagnosticSummaryFromText(text) {
    const result = {};
    const counts = text.match(/Righe create e confermate:\s*(\d+)\s*\/\s*(\d+)/i);
    if (counts) { result.completed = Number(counts[1]); result.requested = Number(counts[2]); }
    const numeric = text.match(/Risultati numerici:\s*(\d+)/i);
    const complex = text.match(/Referti complessi:\s*(\d+)/i);
    const uncertain = text.match(/(\d+)\s+esami\/dati non inseriti automaticamente/i);
    if (numeric) result.numeric = Number(numeric[1]);
    if (complex) result.complex = Number(complex[1]);
    if (uncertain) result.uncertain = Number(uncertain[1]);
    const retries = text.match(/Retry automatici:\s*(\d+)\s*su\s*(\d+)/i);
    if (retries) { result.retries = Number(retries[1]); result.retriedRows = Number(retries[2]); }
    const selection = text.match(/Tempo selezione catalogo:\s*(\d+(?:[.,]\d+)?)\s*s/i);
    if (selection) result.catalogSelectionMs = Math.round(Number(selection[1].replace(",", ".")) * 1000);
    result.interrupted = /interrott[oa]|Stop su|Conferma inviata, ma/i.test(text);
    result.error = /Errore durante|non completat[oa]/i.test(text);
    return result;
  }

  function createDiagnosticReport(version, mode, model, events) {
    return ["SEGRETARIO MMG - REPORT DIAGNOSTICO", `Versione: ${version}`, `Modalita: ${mode || "non selezionata"}`,
      `Modello IA: ${model}`, "Ragionamento esteso nelle richieste: disattivato",
      "Contenuto: tempi relativi, conteggi e stato delle operazioni. Nessun testo o valore del referto, nome file, URL o dato del paziente.",
      "Gli eventi descrivono questa pagina dall'apertura; massimo 300 eventi. Il report non sostituisce la verifica dei risultati.",
      "Diagnostica prescrizione: rowIndex = numero progressivo anonimo; attempt = tentativo; queryIndex = ricerca nello stesso tentativo; targetIsCode = ricerca per codice; pageHidden = scheda in background.",
      "catalogo_selezione step: 1 filtro non avviato; 2 proposte disponibili; 3 verifica dopo click; 4 verifica dopo Tab; 5 verifica dopo ricostruzione menu. fieldMatched = testo del campo corrispondente; fieldIsCode = solo codice digitato; popupVisible = menu ancora visibile. Questi stati non provano la creazione della riga.",
      "catalogo_non_prescritto step: 1 nessuna proposta certa; 2 proposta trovata ma non confermata; 3 proposta cliccata. I dati della ricerca non sono inclusi; la conferma richiede la nuova riga nella tabella.",
      "prescrizione_conferma = conferma locale inviata; prescrizione_riga success = nuova riga verificata. Nomi esami, codici e contenuto dei campi non sono inclusi.",
      "Selezione: codeMatchesCount = codici coincidenti; codeAbsentCount = proposte senza codice visibile; codeConflictCount = codici diversi; captionMatchesCount = nomi compatibili; bestScore = punteggio migliore. matchingOptions conta le sole proposte a pari punteggio migliore.",
      "ignoredReferenceCodesCount = codici citati nelle note amministrative (Incluso / Non associabile), esclusi dal riconoscimento della proposta.",
      "prescrizione_duplicati: matchingRows = righe corrispondenti; todayMatches = Data presc. odierna; unknownDateMatches = Data presc. non leggibile. Le date effettive non sono incluse.",
      "parser_referto: formato riconosciuto, conteggi e uso IA. ia_validazione: proposte accettate/scartate dopo controllo sul testo sorgente; nessuna risposta IA o contenuto sorgente viene incluso.",
      "Per assistenza: incollare separatamente nomi esami, valori, unita e intervalli, dopo anonimizzazione. Non allegare documenti identificabili.",
      "", JSON.stringify(events, null, 2)].join("\n");
  }

  function createSession(getMode) {
    const diagnosticEvents = [];
    const diagnosticSessionStarted = Date.now();

    function recordDiagnosticEvent(kind, data = {}) {
      const allowedKinds = ["operazione_avviata", "operazione_terminata", "ia_completata", "ia_errore", "catalogo_selezione", "catalogo_non_prescritto", "prescrizione_tentativo", "prescrizione_conferma", "prescrizione_riga", "prescrizione_duplicati", "ia_validazione", "parser_referto"];
      if (!allowedKinds.includes(kind)) return;
      const allowedKeys = ["durationMs", "inputCharacters", "outputCharacters", "images", "numeric", "complex", "uncertain", "requested", "completed", "retries", "retriedRows", "catalogSelectionMs", "interrupted", "error", "rowIndex", "attempt", "queryIndex", "targetIsCode", "step", "optionsCount", "matchingOptions", "bestScore", "codeMatchesCount", "captionMatchesCount", "codeAbsentCount", "codeConflictCount", "ignoredReferenceCodesCount", "matchingRows", "todayMatches", "unknownDateMatches", "acceptedNumeric", "acceptedComplex", "rejectedNumeric", "rejectedComplex", "rejectedUncertain", "knownLayout", "rawResults", "qwenUsed", "qwenResidualEvidence", "fieldPresent", "fieldIsCode", "fieldMatched", "popupVisible", "success", "confirmationSent", "pageHidden"];
      const safe = {};
      for (const key of allowedKeys) {
        const value = data[key];
        if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") safe[key] = value;
      }
      const currentMode = getMode();
      const mode = ["prescribed", "unprescribed", "prescription_list"].includes(currentMode) ? currentMode : "non_selezionata";
      diagnosticEvents.push({ elapsedMs: Date.now() - diagnosticSessionStarted, mode, kind, ...safe });
      if (diagnosticEvents.length > 300) diagnosticEvents.shift();
    }

    return Object.freeze({
      record: recordDiagnosticEvent,
      report: (version, model) => createDiagnosticReport(version, getMode(), model, diagnosticEvents)
    });
  }

  return Object.freeze({ createSession, summaryFromText: diagnosticSummaryFromText });
})();
