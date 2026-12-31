"use strict";

  // ============================================================
  // REFERTO LUNGO VAADIN
  // ============================================================

  function isVisibleElement(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);

    return (
      r.width > 0 &&
      r.height > 0 &&
      s.display !== "none" &&
      s.visibility !== "hidden"
    );
  }

  function dispatchLegacyKey(input, type, key, code, keyCode) {
    const event = new KeyboardEvent(type, {
      key,
      code,
      bubbles: true,
      cancelable: true
    });

    for (const prop of ["keyCode", "which", "charCode"]) {
      try {
        Object.defineProperty(event, prop, {
          configurable: true,
          get: () => keyCode
        });
      } catch {}
    }

    eumedAction(input, "dispatchEvent", event);
  }

  function filterSelectCandidateScore(candidateText, targetText) {
    const primaryCandidate = sanitizeCreationCatalogAlias(candidateText);
    const rawCandidate = String(primaryCandidate || "").trim().toUpperCase();
    const rawTarget = String(targetText || "").trim().toUpperCase();

    // v0.15.33: quando il filtro è un codice CVP/Eumed, il codice della
    // proposta deve coincidere ESATTAMENTE. Un codice padre/prefisso non deve
    // poter selezionare un fratello (es. 90.56.3_2 CEA vs 90.56.3_3 GLYPICAN).
    const codePattern = /^\d{2}\.\d{2}\.[A-Z0-9]+(?:_[A-Z0-9]+)?$/;
    if (codePattern.test(rawTarget)) {
      const codes = rawCandidate.match(/\b\d{2}\.\d{2}\.[A-Z0-9]+(?:_[A-Z0-9]+)?\b/g) || [];
      return codes.includes(rawTarget) ? 12000 : 0;
    }

    const text = normalizeExamName(primaryCandidate);
    const target = normalizeExamName(targetText);
    if (!text || !target) return 0;

    if (text === target) return 10000;

    // Vaadin/GWT puo' aggiungere alla stessa cella codice amministrativo,
    // spazi o markup non visibili: se il nome catalogo completo e' contenuto
    // nella proposta, la consideriamo comunque una corrispondenza fortissima.
    if (text.includes(target)) {
      return 9000 - Math.min(1000, Math.max(0, text.length - target.length));
    }

    if (target.includes(text) && text.length >= Math.min(18, target.length)) {
      return 8000 - Math.min(1000, Math.max(0, target.length - text.length));
    }

    const tTokens = significantTokens(target);
    const cTokens = significantTokens(text);
    if (!tTokens.length || !cTokens.length) return 0;

    const cSet = new Set(cTokens);
    const matched = tTokens.filter(token => cSet.has(token)).length;
    const coverage = matched / tTokens.length;
    const reverse = matched / cTokens.length;

    if (coverage === 1 && reverse >= 0.55) {
      return 7000 + Math.round(reverse * 500);
    }
    if (coverage >= 0.8 && matched >= 3 && reverse >= 0.5) {
      return 5000 + Math.round(coverage * 500 + reverse * 250);
    }

    return 0;
  }

  function findVisibleFilterSelectOption(targetText) {
    const selectors = [
      ".v-filterselect-suggestpopup .gwt-MenuItem",
      ".v-filterselect-suggestpopup td",
      ".v-filterselect-suggestpopup tr",
      ".gwt-SuggestBoxPopup .gwt-MenuItem",
      ".gwt-SuggestBoxPopup td",
      ".gwt-SuggestBoxPopup tr",
      ".v-filterselect-suggestmenu .gwt-MenuItem",
      ".v-filterselect-suggestmenu td",
      "[role='option']"
    ];

    const seen = new Set();
    let best = null;
    let bestScore = 0;

    for (const selector of selectors) {
      for (const candidate of document.querySelectorAll(selector)) {
        const clickable = candidate.closest(
          ".gwt-MenuItem, td.gwt-MenuItem, [role='option'], tr"
        ) || candidate;
        if (seen.has(clickable)) continue;
        seen.add(clickable);
        if (!isActuallyVisibleInViewport(clickable) && !isVisibleElement(clickable)) continue;

        const score = filterSelectCandidateScore(
          String(clickable.textContent || "").trim(),
          targetText
        );
        if (!score || score <= bestScore) continue;

        if (clickable.closest(".v-grid-body")) continue;

        best = clickable;
        bestScore = score;
      }
    }

    return best;
  }

  async function waitForFilterSelectOption(targetText, timeoutMs = 1800) {
    const loops = Math.ceil(timeoutMs / 100);

    for (let i = 0; i < loops; i++) {
      const option = findVisibleFilterSelectOption(targetText);
      if (option) return option;
      await sleep(100);
    }

    return null;
  }

  async function typeFilterText(input, targetText, verify) {
    vaadinClick(input);
    await sleep(80);
    input.select();
    await sleep(30);

    for (const char of targetText) {
      typeVaadinChar(input, char, verify);
    }

    await sleep(220);
  }

  async function chooseFilterSelectOption(input, targetText, verify = null) {
    verify?.();
    const wrapper = input.closest(".v-filterselect");
    const dropButton = wrapper?.querySelector(".v-filterselect-button");

    // 1) Apri la vera tendina e prova a cliccare la voce reale.
    vaadinClick(input);
    await sleep(80);

    if (dropButton) {
      vaadinClick(dropButton);
      await sleep(180);
    }

    let option = await waitForFilterSelectOption(targetText, 1000);

    if (option) {
      verify?.();
      vaadinClick(option);
      await sleep(300);

      // Non richiediamo che il vecchio input conservi il valore:
      // Vaadin può chiudere/ricreare l'editor subito dopo la selezione.
      return true;
    }

    // 2) Filtra digitando e clicca la proposta reale.
    verify?.();
    await typeFilterText(input, targetText, verify);
    option = await waitForFilterSelectOption(targetText, 1200);

    if (option) {
      verify?.();
      vaadinClick(option);
      await sleep(300);
      return true;
    }

    // 3) Fallback GWT: testo filtrato + ArrowDown + Enter con keyCode/which.
    // È importante usare gli eventi legacy perché Vaadin 8/GWT spesso
    // non legge soltanto KeyboardEvent.key.
    verify?.();
    dispatchLegacyKey(input, "keydown", "ArrowDown", "ArrowDown", 40);
    dispatchLegacyKey(input, "keyup", "ArrowDown", "ArrowDown", 40);
    await sleep(100);

    dispatchLegacyKey(input, "keydown", "Enter", "Enter", 13);
    dispatchLegacyKey(input, "keypress", "Enter", "Enter", 13);
    dispatchLegacyKey(input, "keyup", "Enter", "Enter", 13);
    await sleep(320);

    // A questo punto la verifica vera viene fatta sulla Grid dal chiamante.
    return true;
  }

  async function waitForGridText(examName, column, expectedText, timeoutMs = 3000) {
    const expected = normalizeExamName(expectedText);
    const loops = Math.ceil(timeoutMs / 100);

    for (let i = 0; i < loops; i++) {
      const value = readExamRow(examName)?.[column]?.trim() || "";
      if (normalizeExamName(value) === expected) return value;
      await sleep(100);
    }

    return "";
  }

  async function setExamResultVediReferto(examName) {
    await ensureExamRowVisible(examName);

    const current = readExamRow(examName)?.[CONFIG.resultColumn]?.trim() || "";
    if (normalizeExamName(current) === "VEDI REFERTO") return true;

    for (let attempt = 1; attempt <= 2; attempt++) {
      const opened = await openGridEditorForExam(examName, CONFIG.resultColumn, "result");

      if (!opened?.filter) {
        console.error(`Segretario MMG: Risultato "${examName}": editor Risultato non aperto.`);
        return false;
      }

      const input = opened.filter;
      await chooseFilterSelectOption(input, "Vedi referto",()=>assertExamEditor(opened.row,examName,CONFIG.resultColumn,input));
      await sleep(250);

      // Forza la chiusura/commit dell'editor cliccando una cella non editabile.
      const freshRow = getPreferredExamRow(examName);
      const commitCell = freshRow
        ? examGridCells(freshRow)[CONFIG.prescriptionDateColumn]
        : null;

      if (commitCell) {
        vaadinClick(commitCell);
        await sleep(250);
      }

      const gridResult = await waitForGridText(
        examName,
        CONFIG.resultColumn,
        "Vedi referto",
        2600
      );

      if (gridResult) {
        log("Risultato Vedi referto verificato", examName);
        return true;
      }

      if (attempt === 1) {
        log("Primo tentativo Vedi referto non confermato; riprovo.", examName);
        await sleep(250);
      }
    }

    const currentValue = readExamRow(examName)?.[CONFIG.resultColumn]?.trim() || "";
    const popups = [
      ...document.querySelectorAll(
        ".v-filterselect-suggestpopup, .gwt-SuggestBoxPopup"
      )
    ]
      .filter(isVisibleElement)
      .map(x => x.outerHTML.slice(0, 6000));

    console.error(
      `Segretario MMG: STOP Risultato, Grid="${currentValue}", atteso="Vedi referto".`,
      popups.length ? popups : "Nessun popup FilterSelect visibile"
    );
    return false;
  }

  async function waitForLongReportPopup() {
    const loops = Math.ceil(CONFIG.editorWaitMs / 100);

    for (let i = 0; i < loops; i++) {
      await sleep(100);

      const windows = [
        ...document.querySelectorAll(".v-window[role='dialog'], .v-window")
      ].filter(isVisibleElement);

      const reports=windows.filter(w=>/^REFERTO(?: LUNGO)?$/.test(normalizeExamName(w.querySelector(".v-window-header")?.textContent || "")));
      if (reports.length!==1) continue;
      for (const popup of reports) {
        const header =
          popup.querySelector(".v-window-header")?.textContent?.trim() || "";

        const textareas = [...popup.querySelectorAll("textarea")].filter(isVisibleElement);
        const textarea = textareas.length === 1 ? textareas[0] : null;

        if (
          /^REFERTO(?: LUNGO)?$/.test(normalizeExamName(header)) &&
          textarea &&
          isVisibleElement(textarea)
        ) {
          return { popup, textarea };
        }
      }
    }

    return null;
  }

  function longReportButton(row) {
    const buttons=Array.from(row.querySelectorAll("td.v-grid-cell button, td.v-grid-cell .v-nativebutton, td.v-grid-cell .v-button, td.v-grid-cell [role='button']"));
    const matches=buttons.filter(button=>{
      if (!isVisibleElement(button) || button.disabled) return false;
      const label=[button,button.closest("td"),...button.querySelectorAll("[title],[aria-label],[alt]")].filter(Boolean)
        .flatMap(el=>["title","aria-label","alt"].map(k=>el.getAttribute(k))).filter(Boolean);
      const ids=(button.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
      for (const id of ids) {
        const node=button.ownerDocument?.getElementById(id);
        if (node) label.push(node.textContent);
      }
      const names=[...label,button.textContent].filter(Boolean).map(v=>v.trim().replace(/\s+/g," "));
      if (button.getAttribute("aria-disabled")==="true" || names.some(v=>/\b(?:salva|save|elimina|allegati)\b/i.test(v))) return false;
      return names.some(v=>/^(?:(?:visualizza|apri|modifica|inserisci|vedi) (?:il )?)?referto lungo[.:…]*$/i.test(v));
    });
    return matches.length===1 ? matches[0] : null;
  }

  async function openLongReportPopup(examName, failure = {}) {
    await ensureExamRowVisible(examName);

    const row = getPreferredExamRow(examName);

    if (!row) {
      console.error(
        `Segretario MMG: apertura referto lungo "${examName}": nessuna riga trovata.`
      );
      return null;
    }
    failure.step="pulsante del referto lungo assente o ambiguo";
    const button=longReportButton(row);
    if (!button) return null;
    vaadinClick(button);

    failure.step="finestra Referto o campo di testo non riconosciuto";
    const found = await waitForLongReportPopup();

    if (!found) {
      console.error("Segretario MMG: popup Referto non comparso.");
      return null;
    }

    return found;
  }

  function normalizeLongReportText(text) {
    return String(text ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .trim();
  }

  async function closeLongReportPopup(popup) {
    const boxes = [...popup.querySelectorAll(".v-window-closebox")].filter(isVisibleElement);
    const closeBox = boxes.length === 1 ? boxes[0] : null;

    if (!closeBox) {
      console.error("Segretario MMG: X di chiusura popup Referto non trovata.");
      return false;
    }

    vaadinClick(closeBox);

    for (let i = 0; i < 20; i++) {
      await sleep(100);
      if (!isVisibleElement(popup)) return true;
    }

    return !isVisibleElement(popup);
  }

  async function writeLongReportText(examName, text, failure = {}) {
    const target = normalizeLongReportText(text);

    if (!target) {
      console.error("Segretario MMG: referto lungo vuoto.");
      return false;
    }

    let opened = await openLongReportPopup(examName, failure);
    if (!opened) return false;

    failure.step="campo del referto non attivo";
    const { popup, textarea } = opened;

    vaadinClick(textarea);
    eumedAction(textarea, "focus");
    textarea.select();
    await sleep(40);

    if (!popup.contains(textarea) || !textarea.isConnected || document.activeElement!==textarea) return false;
    let inserted = false;

    try {
      inserted = eumedAction(document, "execCommand", "insertText", false, target);
    } catch {
      inserted = false;
    }

    if (!inserted || normalizeLongReportText(textarea.value) !== target) {
      if (typeof checkEumedWriteTarget === "function") checkEumedWriteTarget(textarea);
      textarea.value = target;
      eumedAction(textarea, "dispatchEvent", new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: target
      }));
    }

    eumedAction(textarea, "dispatchEvent", new Event("change", { bubbles: true }));
    eumedAction(textarea, "dispatchEvent", new FocusEvent("focusout", {
      bubbles: true,
      relatedTarget: document.body
    }));
    eumedAction(textarea, "blur");

    await sleep(250);

    failure.step="testo non confermato nel campo";
    if (normalizeLongReportText(textarea.value) !== target) {
      console.error("Segretario MMG: testo del referto non presente nel textarea dopo la scrittura.");
      return false;
    }

    failure.step="chiusura finestra Referto non verificata";
    if (!(await closeLongReportPopup(popup))) {
      console.error("Segretario MMG: impossibile chiudere il popup Referto.");
      return false;
    }

    await sleep(300);

    // Verifica forte: riapri e controlla che Vaadin abbia mantenuto il testo.
    opened = await openLongReportPopup(examName, failure);
    if (!opened) return false;

    failure.step="testo diverso alla riapertura";
    const persisted =
      normalizeLongReportText(opened.textarea.value) === target;

    if (!persisted) {
      console.error(
        "Segretario MMG: STOP, il testo del referto lungo non è persistito dopo la chiusura."
      );
    }

    await closeLongReportPopup(opened.popup);
    await sleep(200);

    return persisted;
  }

  async function setExamResultVediRefertoResilient(examName, attempts = 3) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const ok = await setExamResultVediReferto(examName);
      if (ok) return true;
      await resetGridEditorForFieldRetry(examName);
      await sleep(180);
    }
    return false;
  }

  async function writeLongReportTextResilient(examName, text, attempts = 2, failure = {}) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const ok = await writeLongReportText(examName, text, failure);
      if (ok) return true;
      await resetGridEditorForFieldRetry(examName);
      await sleep(220);
    }
    return false;
  }

  async function setLongReportRecordDetailed(item) {
    if (item.reportDate) {
      setPreferredReportDateForExam(
        item.exam,
        item.reportDate
      );
    }

    const compatibleRow =
      await ensureExamRowVisible(
        item.exam,
        2,
        item.reportDate || ""
      );

    const status = {
      exam: item.exam,
      resultVerified: false,
      textVerified: false,
      dateVerified: !item.reportDate,
      warnings: []
    };

    if (!compatibleRow) {
      status.warnings.push({
        exam: item.exam,
        field: "Data prescriz./riga Eumed"
      });
      return status;
    }

    const row=getPreferredExamRow(item.exam,item.reportDate || "");
    const cells=row && examGridCells(row);
    if (!cells?.[CONFIG.resultColumn] || (item.reportDate && !cells[CONFIG.resultDateColumn])) {
      status.warnings.push({exam:item.exam,field:"Risultato o Data esito non identificabile"});
      return status;
    }
    // Anche per i referti lunghi la Data esito è la PRIMA modifica
    // effettuata sulla riga.
    if (item.reportDate) {
      status.dateVerified =
        await setExamDateResilient(
          item.exam,
          item.reportDate,
          3
        );

      if (!status.dateVerified) {
        status.warnings.push({
          exam: item.exam,
          field: "Data esito"
        });
      }

      await sleep(100);
    }

    status.resultVerified =
      await setExamResultVediRefertoResilient(
        item.exam,
        3
      );

    if (!status.resultVerified) {
      status.warnings.push({
        exam: item.exam,
        field: "Vedi referto"
      });
      return status;
    }

    await sleep(180);

    const failure={step:"riga non disponibile"};
    status.textVerified = await writeLongReportTextResilient(item.exam,item.text,2,failure);

    if (!status.textVerified) {
      status.warnings.push({
        exam: item.exam,
        field: "Testo referto lungo — "+failure.step
      });
      return status;
    }

    return status;
  }

  async function setLongReportRecord(item) {
    const status = await setLongReportRecordDetailed(item);
    return status.resultVerified && status.textVerified;
  }

  async function setLongReportRecords(items, onProgress = null) {
    const completed = [];

    for (let i = 0; i < items.length; i++) {
      onProgress?.(i + 1, items.length, items[i]);

      const ok = await setLongReportRecord(items[i]);

      if (!ok) {
        return {
          success: false,
          completed,
          failed: items[i]
        };
      }

      completed.push(items[i]);
      await sleep(300);
    }

    return {
      success: true,
      completed
    };
  }
