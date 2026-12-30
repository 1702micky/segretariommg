"use strict";

  function typeVaadinChar(input, char, verify = null) {
    const guard=()=>{
      if (verify) verify();
      if (document.activeElement!==input) throw new Error("Focus cambiato durante la compilazione.");
    };
    guard();
    eumedAction(input, "dispatchEvent", new KeyboardEvent("keydown", {
      key: char,
      bubbles: true,
      cancelable: true
    }));

    eumedAction(input, "dispatchEvent", new KeyboardEvent("keypress", {
      key: char,
      bubbles: true,
      cancelable: true
    }));

    eumedAction(input, "dispatchEvent", new InputEvent("beforeinput", {
      inputType: "insertText",
      data: char,
      bubbles: true,
      cancelable: true
    }));

    guard();
    eumedAction(document, "execCommand", "insertText", false, char);

    eumedAction(input, "dispatchEvent", new KeyboardEvent("keyup", {
      key: char,
      bubbles: true
    }));
  }

  function dispatchVaadinKey(input, type, key, code, keyCode) {
    const event = new KeyboardEvent(type, {
      key,
      code,
      bubbles: true,
      cancelable: true
    });

    // GWT/Vaadin 8 può leggere keyCode/which invece di key.
    for (const prop of ["keyCode", "which"]) {
      try {
        Object.defineProperty(event, prop, {
          configurable: true,
          get: () => keyCode
        });
      } catch {}
    }

    eumedAction(input, "dispatchEvent", event);
  }

  function vaadinDoubleClick(el) {
    if (!el) return;
    vaadinClick(el);
    vaadinClick(el);
    const r = el.getBoundingClientRect();
    eumedAction(el, "dispatchEvent", new MouseEvent("dblclick", {
      bubbles: true, cancelable: true, view: window,
      clientX: r.left + r.width/2,
      clientY: r.top + r.height/2,
      button: 0, detail: 2
    }));
  }

  // Vaadin may put editors in an overlay outside the row. Bind only the
  // unique visible control over this specific cell, never its DOM ordinal.
  function examEditorForCell(row, examName, column) {
    if (!row?.isConnected) return null;
    const cells=examGridCells(row);
    const cell=cells[column];
    if (!cell || cells[CONFIG.examNameColumn]?.textContent.trim()!==examName) return null;
    const grid=row.closest(".v-grid");
    if (!grid) return null;
    const selector=column===CONFIG.resultDateColumn
      ? ".v-datefield input, input.v-datefield-textfield, input[class*='datefield']"
      : column===CONFIG.resultColumn ? ".v-filterselect-input" : ".numeric-field input.v-textfield";
    const rect=cell.getBoundingClientRect();
    const rowCells=Array.from(row.querySelectorAll("td.v-grid-cell"));
    if (!isVisibleElement(cell)) return null;
    const matches=Array.from(grid.querySelectorAll(selector)).filter(input=>{
      if (!input.isConnected || input.disabled || input.readOnly || input.closest(".v-grid")!==grid ||
          input.classList.contains("v-filterselect-input-readonly") || !isVisibleElement(input)) return false;
      const owner=input.closest("td.v-grid-cell");
      if (owner && owner!==cell) return false;
      const r=input.getBoundingClientRect();
      const cx=(r.left+r.right)/2, cy=(r.top+r.bottom)/2;
      if (!(cx>rect.left && cx<rect.right && cy>rect.top && cy<rect.bottom)) return false;
      // A wide overlay spanning adjacent columns is ambiguous.
      if (rowCells.some(other=>{
        if (other===cell || !isVisibleElement(other)) return false;
        const b=other.getBoundingClientRect();
        return cx>b.left && cx<b.right && cy>b.top && cy<b.bottom;
      })) return false;
      const width=Math.min(rect.right,r.right)-Math.max(rect.left,r.left);
      return width>=0.75*r.width;
    });
    return matches.length===1 ? matches[0] : null;
  }

  function assertExamEditor(row, examName, column, input) {
    if (!input || examEditorForCell(row,examName,column)!==input) {
      throw new Error("Editor non univoco o riga cambiata. Verifica la colonna in Eumed.");
    }
  }

  async function openGridEditorForExam(examName, preferredColumn, mode = "numeric") {
    await ensureExamRowVisible(examName);
    for (let attempt=0;attempt<4;attempt++) {
      const row=getPreferredExamRow(examName);
      if (!row) return null;
      const cells=examGridCells(row);
      const preferred=cells[preferredColumn];
      if (!preferred || cells[CONFIG.examNameColumn]?.textContent.trim()!==examName) return null;
      const target=attempt<2 ? preferred : cells[CONFIG.examNameColumn];
      if (attempt%2===0) vaadinClick(target); else vaadinDoubleClick(target);
      const input=await pollUntil(()=>examEditorForCell(row,examName,preferredColumn),
        mode==="result" ? CONFIG.editorWaitMs : 900,30);
      if (input) return mode==="result" ? {row,filter:input} : {row,input};
      await sleep(40);
    }
    return null;
  }

  async function setExamField(examName, gridColumn, value, fieldLabel) {
    if (value === null || value === undefined || String(value).trim() === "") {
      return true;
    }

    value = String(value).trim();

    const opened = await openGridEditorForExam(examName, gridColumn, "numeric");

    if (!opened?.input) {
      console.error(`Segretario MMG: ${fieldLabel} "${examName}": editor numerico Vaadin non aperto.`);
      return false;
    }

    const input=opened.input;
    const verify=()=>assertExamEditor(opened.row,examName,gridColumn,input);
    verify();

    vaadinClick(input);
    await sleep(80);

    verify();
    selectWholeVaadinInput(input);
    await sleep(40);

    for (const char of value) {
      typeVaadinChar(input, char, verify);
    }

    await sleep(80);

    verify();
    if (!sameNumericValue(input.value, value)) {
      console.error(
        `Segretario MMG: STOP ${fieldLabel}, input="${input.value}", atteso="${value}".`
      );
      return false;
    }

    eumedAction(input, "dispatchEvent", new Event("change", { bubbles: true }));

    eumedAction(input, "dispatchEvent", new FocusEvent("focusout", {
      bubbles: true,
      relatedTarget: document.body
    }));

    eumedAction(input, "blur");

    await sleep(CONFIG.commitWaitMs);

    const cells = readExamRow(examName);
    if (!cells) return false;

    const gridValue = cells[gridColumn];

    if (!sameNumericValue(gridValue, value)) {
      console.error(
        `Segretario MMG: STOP ${fieldLabel}, Grid="${gridValue}", atteso="${value}".`
      );
      return false;
    }

    log(`${fieldLabel} verificato`, examName, gridValue);
    return true;
  }

  async function waitForDateInput(row,examName,timeoutMs = CONFIG.editorWaitMs) {
    return await pollUntil(()=>examEditorForCell(row,examName,CONFIG.resultDateColumn),timeoutMs,30);
  }

  function logDateEditorDiagnostics(dateCell) {
    try {
      const cr = dateCell?.getBoundingClientRect();

      const inputs = [
        ...document.querySelectorAll("input")
      ]
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(el => ({
          class: String(el.className || ""),
          value: el.value || "",
          readonly: !!el.readOnly,
          disabled: !!el.disabled,
          rect: {
            left: Math.round(el.getBoundingClientRect().left),
            top: Math.round(el.getBoundingClientRect().top),
            width: Math.round(el.getBoundingClientRect().width),
            height: Math.round(el.getBoundingClientRect().height)
          },
          html: el.outerHTML.slice(0, 1200)
        }));

      const dateButtons = [
        ...document.querySelectorAll(".v-datefield-button")
      ]
        .filter(el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(el => el.parentElement?.outerHTML?.slice(0, 2500) || el.outerHTML);

      console.error(
        "Segretario MMG: diagnostica DateField",
        {
          dateCell: cr ? {
            left: Math.round(cr.left),
            top: Math.round(cr.top),
            width: Math.round(cr.width),
            height: Math.round(cr.height)
          } : null,
          activeElement: document.activeElement?.outerHTML?.slice(0, 1500) || "",
          visibleInputs: inputs,
          visibleDateFields: dateButtons
        }
      );
    } catch {}
  }

  function selectWholeVaadinInput(input) {
    if (!input) return;

    try { eumedAction(input, "focus"); } catch {}

    try {
      input.select();
    } catch {}

    try {
      input.setSelectionRange(
        0,
        String(input.value || "").length
      );
    } catch {}

    // Evento legacy utile a GWT; la selezione vera viene comunque
    // applicata tramite select()/setSelectionRange().
    try {
      eumedAction(input, "dispatchEvent",
        new KeyboardEvent("keydown", {
          key: "a",
          code: "KeyA",
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      );
      eumedAction(input, "dispatchEvent",
        new KeyboardEvent("keyup", {
          key: "a",
          code: "KeyA",
          ctrlKey: true,
          bubbles: true,
          cancelable: true
        })
      );
    } catch {}
  }

  function setNativeInputValue(input, value) {
    if (typeof checkEumedWriteTarget === "function") checkEumedWriteTarget(input);
    try {
      const proto =
        typeof HTMLTextAreaElement !== "undefined" && input instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;

      const setter =
        Object.getOwnPropertyDescriptor(
          proto,
          "value"
        )?.set;

      if (setter) {
        setter.call(input, value);
      } else {
        input.value = value;
      }

      eumedAction(input, "dispatchEvent",
        new InputEvent("input", {
          bubbles: true,
          cancelable: false,
          inputType: "insertReplacementText",
          data: value
        })
      );

      return true;
    } catch {
      return false;
    }
  }

  async function replaceVaadinDateInputFast(
    input,
    target,
    isoDate,
    verify = null
  ) {
    const guard=()=>{
      if (verify) verify();
      if (document.activeElement!==input) throw new Error("Focus cambiato nel campo data.");
    };
    if (verify) verify();
    vaadinClick(input);
    await sleep(35);

    // FAST PATH: sostituisce l'intera data in un'unica operazione.
    selectWholeVaadinInput(input);
    await sleep(20);
    guard();

    try {
      eumedAction(document, "execCommand",
        "insertText",
        false,
        target
      );
    } catch {}

    await sleep(35);

    if (sameDateValue(input.value, isoDate)) {
      return true;
    }

    // Secondo fast path: setter nativo + evento input.
    selectWholeVaadinInput(input);
    guard();
    setNativeInputValue(input, target);
    await sleep(35);

    if (sameDateValue(input.value, isoDate)) {
      return true;
    }

    // Fallback legacy: pulizia e digitazione carattere per carattere,
    // conservata per le build Vaadin/GWT che ignorano insertText.
    selectWholeVaadinInput(input);

    guard();
    try {
      eumedAction(document, "execCommand", "delete", false);
    } catch {}

    guard();
    if (String(input.value || "").trim()) {
      try {
        const setter =
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set;

        if (typeof checkEumedWriteTarget === "function") checkEumedWriteTarget(input);
        setter?.call(input, "");
        eumedAction(input, "dispatchEvent",
          new InputEvent("input", {
            bubbles: true,
            inputType: "deleteContentBackward"
          })
        );
      } catch {}
    }

    for (const char of target) {
      typeVaadinChar(input, char, verify);
    }

    await sleep(55);

    return sameDateValue(
      input.value,
      isoDate
    );
  }

  async function setExamDate(examName, reportDate) {
    const isoDate = normalizeDateValue(reportDate);
    if (!isoDate) return true;

    setPreferredReportDateForExam(
      examName,
      isoDate
    );

    const visibleRow =
      await ensureExamRowVisible(
        examName,
        2,
        isoDate
      );

    if (!visibleRow) {
      console.error(
        `Segretario MMG: Data referto "${examName}": nessuna riga Eumed compatibile con Data prescriz. <= ${formatDateForGrid(isoDate)}.`
      );
      return false;
    }

    const target = formatDateForGrid(isoDate);
    const current = readExamRow(examName)?.[CONFIG.resultDateColumn] || "";

    if (sameDateValue(current, isoDate)) {
      log("Data già corretta", examName, current);
      return true;
    }

    const row = getPreferredExamRow(examName);

    if (!row) {
      console.error(
        `Segretario MMG: Data referto "${examName}": nessuna riga trovata.`
      );
      return false;
    }
    const cells = examGridCells(row);

    const dateCell = cells[CONFIG.resultDateColumn];

    if (!dateCell) {
      console.error(
        `Segretario MMG: STOP, cella Data esito non trovata per "${examName}".`
      );
      return false;
    }

    // Apri l'editor direttamente sulla colonna Data esito.
    // È più affidabile che aprire la riga cliccando sul nome esame.
    vaadinClick(dateCell);

    let input = await waitForDateInput(row, examName, 650);

    // Alcune build Vaadin richiedono un secondo click sulla cella già
    // focalizzata prima di materializzare l'editor. Manteniamo il fallback
    // ma senza pagare 120 ms fissi quando il primo click è sufficiente.
    if (!input) {
      vaadinClick(dateCell);
      input = await waitForDateInput(row, examName, CONFIG.editorWaitMs);
    }

    if (!input) {
      logDateEditorDiagnostics(dateCell);

      console.error(
        "Segretario MMG: STOP, campo Data esito non individuato nell'editor."
      );
      return false;
    }

    const replaced =
      await replaceVaadinDateInputFast(
        input,
        target,
        isoDate,
        ()=>assertExamEditor(row,examName,CONFIG.resultDateColumn,input)
      );

    if (!replaced) {
      console.error(
        `Segretario MMG: STOP Data referto, input="${input.value}", atteso="${target}".`
      );
      return false;
    }

    // Vaadin 8 DateField non sempre committa con il solo blur.
    // Enter forza il parsing/commit del valore digitato nel widget GWT.
    dispatchVaadinKey(input, "keydown", "Enter", "Enter", 13);
    dispatchVaadinKey(input, "keypress", "Enter", "Enter", 13);
    dispatchVaadinKey(input, "keyup", "Enter", "Enter", 13);

    eumedAction(input, "dispatchEvent", new Event("change", { bubbles: true }));
    eumedAction(input, "dispatchEvent", new FocusEvent("focusout", {
      bubbles: true,
      relatedTarget: document.body
    }));
    eumedAction(input, "blur");

    // Forza anche l'uscita dall'editor della riga, come per il FilterSelect.
    const commitCell =
      cells[CONFIG.prescriptionDateColumn ?? 1] ||
      cells[CONFIG.examNameColumn];

    if (commitCell) {
      vaadinClick(commitCell);
    }

    const verifyTimeoutMs =
      Math.max(
        CONFIG.commitWaitMs,
        1400
      );

    const startedAt = Date.now();
    let gridDate =
      readExamRow(examName)?.[CONFIG.resultDateColumn] || "";

    while (
      !sameDateValue(gridDate, isoDate) &&
      Date.now() - startedAt < verifyTimeoutMs
    ) {
      await sleep(35);
      gridDate =
        readExamRow(examName)?.[CONFIG.resultDateColumn] || "";
    }

    if (!sameDateValue(gridDate, isoDate)) {
      console.error(
        `Segretario MMG: STOP Data referto dopo commit, Grid="${gridDate}", atteso="${target}".`
      );
      return false;
    }

    log("Data referto verificata", examName, gridDate);
    return true;
  }

  async function resetGridEditorForFieldRetry(examName) {
    try {
      const row = getPreferredExamRow(examName);
      if (!row) return;

      const cells = examGridCells(row);
      const resetCell =
        cells[CONFIG.examNameColumn] ||
        cells[CONFIG.prescriptionDateColumn ?? 1];

      if (resetCell) {
        vaadinClick(resetCell);
        await sleep(180);
      }

      const target = document.activeElement || document.body;
      dispatchVaadinKey(target, "keydown", "Escape", "Escape", 27);
      dispatchVaadinKey(target, "keyup", "Escape", "Escape", 27);
      await sleep(100);
    } catch {}
  }

  async function setExamFieldResilient(
    examName,
    gridColumn,
    value,
    label,
    attempts = 3
  ) {
    if (value === null || value === undefined || String(value).trim() === "") {
      return {
        requested: false,
        verified: true,
        label,
        expected: "",
        current: ""
      };
    }

    const expected = String(value).trim();

    const already =
      readExamRow(examName)?.[gridColumn]?.trim() || "";

    if (sameNumericValue(already, expected)) {
      return {
        requested: true,
        verified: true,
        label,
        expected,
        current: already
      };
    }

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) {
        await resetGridEditorForFieldRetry(examName);
      }

      const ok = await setExamField(
        examName,
        gridColumn,
        expected,
        label
      );

      if (ok) {
        const current =
          readExamRow(examName)?.[gridColumn]?.trim() || "";

        return {
          requested: true,
          verified: true,
          label,
          expected,
          current
        };
      }

      // Vaadin può aggiornare la cella leggermente dopo il timeout interno.
      for (let i = 0; i < 6; i++) {
        await sleep(150);

        const current =
          readExamRow(examName)?.[gridColumn]?.trim() || "";

        if (sameNumericValue(current, expected)) {
          log(
            `${label} confermato in ritardo`,
            examName,
            current
          );

          return {
            requested: true,
            verified: true,
            label,
            expected,
            current
          };
        }
      }
    }

    const current =
      readExamRow(examName)?.[gridColumn]?.trim() || "";

    console.warn(
      `Segretario MMG: ${label} non verificato per "${examName}". ` +
      `Grid="${current}", atteso="${expected}". La compilazione prosegue.`
    );

    return {
      requested: true,
      verified: false,
      label,
      expected,
      current
    };
  }

  async function setExamRecord(item) {
    if (item.reportDate) {
      setPreferredReportDateForExam(
        item.exam,
        item.reportDate
      );
    }

    await ensureExamRowVisible(
      item.exam,
      2,
      item.reportDate || ""
    );

    // v0.14.1:
    // FAST PATH: apre UNA sola volta l'editor numerico Vaadin e compila
    // Min / Max / Valore nello stesso editor. Dopo un unico commit verifica
    // tutte le celle. Solo i campi non confermati ricadono nel vecchio
    // percorso resiliente, mantenendo quindi le stesse garanzie di sicurezza.
    const defs = [
      {
        key: "min",
        label: "Min",
        gridColumn: CONFIG.minColumn,
        value: item.refMin
      },
      {
        key: "max",
        label: "Max",
        gridColumn: CONFIG.maxColumn,
        value: item.refMax
      },
      {
        key: "value",
        label: "Valore",
        gridColumn: CONFIG.valueColumn,
        value: item.value
      }
    ];

    const fieldResults = {
      min: null,
      max: null,
      value: null
    };

    const pending = [];

    for (const def of defs) {
      const expected =
        def.value === null || def.value === undefined
          ? ""
          : String(def.value).trim();

      if (!expected) {
        fieldResults[def.key] = {
          requested: false,
          verified: true,
          label: def.label,
          expected: "",
          current: ""
        };
        continue;
      }

      const current =
        readExamRow(item.exam)?.[def.gridColumn]?.trim() || "";

      if (sameNumericValue(current, expected)) {
        fieldResults[def.key] = {
          requested: true,
          verified: true,
          label: def.label,
          expected,
          current
        };
        continue;
      }

      pending.push({
        ...def,
        expected
      });
    }

    if (pending.length) {
      const preferredColumn =
        pending.find(x => x.key === "value")?.gridColumn ||
        pending[0].gridColumn;

      const opened =
        await openGridEditorForExam(
          item.exam,
          preferredColumn,
          "numeric"
        );

      if (opened?.input) {
        const targets=pending.map(def=>examEditorForCell(opened.row,item.exam,def.gridColumn));
        if (targets.some(input=>!input) || new Set(targets).size!==pending.length) {
          throw new Error("Campo numerico mancante o ambiguo. Controlla Valore, Minimo e Massimo.");
        }
        for (const [index,def] of pending.entries()) {
          const input=targets[index];
          const verify=()=>assertExamEditor(opened.row,item.exam,def.gridColumn,input);
          verify();

          vaadinClick(input);
          await sleep(25);

          verify();
          selectWholeVaadinInput(input);
          await sleep(15);

          // Manteniamo la digitazione legacy che sappiamo essere accettata
          // da GWT/Vaadin; il guadagno deriva dall'aprire/committare la riga
          // una sola volta, non dal forzare setter DOM più aggressivi.
          for (const char of def.expected) {
            typeVaadinChar(input, char, verify);
          }

          await sleep(30);

          verify();
          if (sameNumericValue(input.value, def.expected)) {
            eumedAction(input, "dispatchEvent",
              new Event("change", { bubbles: true })
            );
          }
        }

        // Un solo commit dell'intera riga.
        const row =
          getPreferredExamRow(item.exam) ||
          opened.row;

        const cells =
          row
            ? examGridCells(row)
            : [];

        const commitCell =
          cells[CONFIG.examNameColumn] ||
          cells[CONFIG.prescriptionDateColumn ?? 1];

        if (commitCell) {
          vaadinClick(commitCell);
        } else {
          const active =
            document.activeElement;

          try {
            eumedAction(active, "dispatchEvent",
              new FocusEvent("focusout", {
                bubbles: true,
                relatedTarget: document.body
              })
            );
            active?.blur?.();
          } catch {}
        }

        const verifyTimeoutMs =
          Math.max(
            CONFIG.commitWaitMs + 250,
            900
          );

        const startedAt =
          Date.now();

        let allConfirmed = false;

        while (
          !allConfirmed &&
          Date.now() - startedAt < verifyTimeoutMs
        ) {
          await sleep(35);

          const currentRow =
            readExamRow(item.exam);

          allConfirmed =
            !!currentRow &&
            pending.every(def =>
              sameNumericValue(
                currentRow[def.gridColumn],
                def.expected
              )
            );
        }
      }

      // Verifica finale del fast path. Ogni campo rimasto non confermato
      // usa il percorso resiliente storico, indipendentemente dagli altri.
      for (const def of pending) {
        const current =
          readExamRow(item.exam)?.[def.gridColumn]?.trim() || "";

        if (sameNumericValue(current, def.expected)) {
          fieldResults[def.key] = {
            requested: true,
            verified: true,
            label: def.label,
            expected: def.expected,
            current
          };

          log(
            `${def.label} verificato (fast row)`,
            item.exam,
            current
          );

          continue;
        }

        fieldResults[def.key] =
          await setExamFieldResilient(
            item.exam,
            def.gridColumn,
            def.expected,
            def.label,
            3
          );
      }
    }

    return {
      exam: item.exam,
      fields: fieldResults,
      allVerified:
        fieldResults.min.verified &&
        fieldResults.max.verified &&
        fieldResults.value.verified
    };
  }

  async function resetGridEditorForDateRetry(examName) {
    try {
      const row = getPreferredExamRow(examName);
      if (!row) return;

      const cells = examGridCells(row);
      const resetCell =
        cells[CONFIG.examNameColumn] ||
        cells[CONFIG.prescriptionDateColumn ?? 1];

      if (resetCell) {
        vaadinClick(resetCell);
        await sleep(220);
      }

      // Escape aiuta a chiudere eventuali editor GWT rimasti sospesi.
      const target = document.activeElement || document.body;
      dispatchVaadinKey(target, "keydown", "Escape", "Escape", 27);
      dispatchVaadinKey(target, "keyup", "Escape", "Escape", 27);
      await sleep(120);
    } catch {}
  }

  async function setExamDateResilient(
    examName,
    reportDate,
    attempts = 3
  ) {
    await ensureExamRowVisible(examName);

    const isoDate = normalizeDateValue(reportDate);
    if (!isoDate) return true;

    const already =
      readExamRow(examName)?.[CONFIG.resultDateColumn] || "";

    if (sameDateValue(already, isoDate)) return true;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) {
        await resetGridEditorForDateRetry(examName);
      }

      const ok = await setExamDate(examName, reportDate);
      if (ok) return true;

      // Prima di riprovare controlla comunque la Grid:
      // talvolta Vaadin aggiorna in ritardo dopo che setExamDate
      // ha già concluso il proprio timeout.
      for (let i = 0; i < 4; i++) {
        await sleep(120);

        const current =
          readExamRow(examName)?.[CONFIG.resultDateColumn] || "";

        if (sameDateValue(current, isoDate)) {
          log(
            "Data referto confermata in ritardo",
            examName,
            current
          );
          return true;
        }
      }
    }

    return false;
  }

  async function setExamRecords(items, onProgress = null) {
    const completed = [];
    const fieldStatus = [];
    const fieldWarnings = [];
    const dateVerified = [];
    const dateWarnings = [];

    // v0.14.4: la Data esito resta SEMPRE la prima modifica della riga.
    // Se Vaadin non rende subito visibile il commit, non generiamo però
    // immediatamente un warning: il successivo commit dell'editor numerico
    // può completare anche il DateField rimasto pendente. In quel caso la
    // data viene ricontrollata dopo Min/Max/Valore e, solo se ancora diversa,
    // viene eseguito un unico rescue mirato prima del warning finale.
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      await ensureExamRowVisible(item.exam,2,item.reportDate || "");
      const row=getPreferredExamRow(item.exam,item.reportDate || "");
      const available=row && examGridCells(row);
      const missing = available?.[CONFIG.examNameColumn]?.textContent.trim() !== item.exam
        ? "Accertamento" : !available[CONFIG.valueColumn] ? "Valore" :
          item.reportDate && !available[CONFIG.resultDateColumn] ? "Data esito" : "";
      if (missing) {
        fieldWarnings.push({exam:item.exam,field:missing,skipped:true});
        fieldStatus.push({exam:item.exam,skipped:true,fields:{},allVerified:false});
        continue;
      }
      const writable = {...item};
      const omitted = {};
      for (const [key,prop,column,label] of [["min","refMin",CONFIG.minColumn,"Min"],["max","refMax",CONFIG.maxColumn,"Max"]]) {
        const expected = String(item[prop] ?? "").trim();
        if (expected && !available[column]) {
          writable[prop] = "";
          omitted[key] = {label,expected,current:"",requested:true,verified:false,omitted:true};
        }
      }
      let dateWasImmediatelyVerified = !item.reportDate;

      if (item.reportDate) {
        onProgress?.(
          i + 1,
          items.length,
          item,
          "dates"
        );

        dateWasImmediatelyVerified =
          await setExamDateResilient(
            item.exam,
            item.reportDate,
            3
          );

        if (dateWasImmediatelyVerified) {
          dateVerified.push(item.exam);
        } else {
          console.info(
            `Segretario MMG: Data esito di "${item.exam}" non ancora confermata; ` +
            "verifica rinviata dopo il commit della riga."
          );
        }

        await sleep(20);
      }

      onProgress?.(
        i + 1,
        items.length,
        item,
        "values"
      );

      const status =
        await setExamRecord(writable);
      if (Object.keys(omitted).length) {
        Object.assign(status.fields,omitted);
        status.allVerified=false;
      }

      completed.push(item);
      fieldStatus.push(status);

      for (const key of ["min", "max", "value"]) {
        const field = status.fields[key];

        if (
          field?.requested &&
          !field.verified
        ) {
          fieldWarnings.push({
            exam: item.exam,
            field: field.label,
            omitted: !!field.omitted,
            expected: field.expected,
            current: field.current
          });
        }
      }

      // Seconda fase di verifica data: prima osserva se il commit numerico
      // ha reso visibile la data già inserita. Solo in caso contrario tenta
      // una singola correzione finale. Questo elimina i falsi warning senza
      // indebolire la verifica e senza rallentare le righe normali.
      if (item.reportDate && !dateWasImmediatelyVerified) {
        const isoDate = normalizeDateValue(item.reportDate);
        let gridValue = "";

        const becameVisible = await pollUntil(() => {
          gridValue =
            readExamRow(item.exam)?.[
              CONFIG.resultDateColumn
            ] || "";

          return sameDateValue(gridValue, isoDate)
            ? gridValue
            : null;
        }, 650, 35);

        let finalDateOk = !!becameVisible;

        if (!finalDateOk) {
          finalDateOk =
            await setExamDateResilient(
              item.exam,
              item.reportDate,
              1
            );
        }

        gridValue =
          readExamRow(item.exam)?.[
            CONFIG.resultDateColumn
          ] || gridValue || "";

        if (finalDateOk || sameDateValue(gridValue, isoDate)) {
          dateVerified.push(item.exam);
          log(
            "Data referto confermata dopo commit riga",
            item.exam,
            gridValue
          );
        } else {
          dateWarnings.push({
            exam: item.exam,
            expected:
              formatDateForGrid(
                item.reportDate
              ),
            current: gridValue
          });

          console.warn(
            `Segretario MMG: Data esito realmente non verificata per "${item.exam}". ` +
            `Grid="${gridValue}", atteso="${formatDateForGrid(item.reportDate)}".`
          );
        }
      }

      await sleep(30);
    }

    return {
      success: true,
      completed,
      fieldStatus,
      fieldWarnings,
      dateVerified,
      dateWarnings
    };
  }
