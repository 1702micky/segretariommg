"use strict";

  function eumedAction(target, method, ...args) {
    if (typeof checkEumedWriteTarget === "function") checkEumedWriteTarget(target);
    return target?.[method](...args);
  }

  function vaadinClick(el) {
    if (!el) throw new Error("Elemento da cliccare assente.");

    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;

    const base = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      button: 0
    };

    eumedAction(el, "dispatchEvent", new MouseEvent("mouseover", { ...base, buttons: 0 }));
    eumedAction(el, "dispatchEvent", new MouseEvent("mousemove", { ...base, buttons: 0 }));
    eumedAction(el, "dispatchEvent", new MouseEvent("mousedown", { ...base, buttons: 1 }));
    eumedAction(el, "dispatchEvent", new MouseEvent("mouseup", { ...base, buttons: 0 }));
    eumedAction(el, "dispatchEvent", new MouseEvent("click", { ...base, buttons: 0 }));
  }


  // The snapshots use CONFIG's logical slots. Resolve the physical columns
  // from the same Vaadin grid on each read, including recycled rows.
  function examGridCells(row) {
    const cells=Array.from(row.querySelectorAll("td.v-grid-cell"));
    const grid=row.closest(".v-grid");
    const head=grid?.querySelector(".v-grid-header") || row.closest("table")?.tHead;
    if (!head) return [];
    const key=s=>s.trim().toUpperCase().replace(/[.\s]+/g," ").trim();
    const names=Array.from(head.querySelectorAll("th, td.v-grid-cell, [role='columnheader']"));
    if (!names.length) return [];
    const indices=names.map(h=>h.getAttribute("aria-colindex"));
    const cellIndices=cells.map(c=>c.getAttribute("aria-colindex"));
    const byAria=indices.some(Boolean) || cellIndices.some(Boolean);
    if (!byAria && [...names,...cells].some(c=>c.colSpan>1 || c.rowSpan>1)) return [];
    if (byAria && [indices,cellIndices].some(list=>!list.every(Boolean) || new Set(list).size!==list.length)) return [];
    if (!byAria && names.length!==cells.length) return [];
    const logical=[];
    const fields=[
      [CONFIG.examNameColumn,/^(?:ACCERTAMENT[OI]|ESAME|PRESTAZIONE|DESCRIZIONE ACCERTAMENTO|PRESTAZIONE \/ ACCERTAMENTO)$/],
      [CONFIG.prescriptionDateColumn,/^DATA (?:DI )?PRESC(?:RIZ(?:IONE)?)?$/],
      [CONFIG.resultDateColumn,/^DATA (?:ESITO|REFERTO)$/],
      [CONFIG.valueColumn,/^VALORE$/],
      [CONFIG.resultColumn,/^(?:RISULTATO|ESITO)$/],
      [CONFIG.minColumn,/^(?:(?:VAL|VALORE) )?MIN(?:IMO)?$/],
      [CONFIG.maxColumn,/^(?:(?:VAL|VALORE) )?(?:MAX|MASSIMO)$/]
    ];
    const labels=names.map(h=>key(h.textContent || ""));
    for (const [slot,pattern] of fields) {
      const index=labels.findIndex(l=>pattern.test(l));
      if (index<0 || labels.some((l,i)=>i!==index && pattern.test(l))) continue;
      const matches=byAria ? cells.filter((c,i)=>cellIndices[i]===indices[index]) : [cells[index]];
      const cell=matches[0];
      if (matches.length===1 && !cell.hidden && !names[index].hidden &&
          cell.getClientRects().length && names[index].getClientRects().length) logical[slot]=cell;
    }
    return logical;
  }

  function getGridRows() {
    return [
      ...document.querySelectorAll(
        ".v-grid-body tr.v-grid-row.v-grid-row-has-data"
      )
    ];
  }

  // Vaadin 8 usa una Grid virtualizzata: il DOM contiene soltanto le righe
  // visibili e un piccolo buffer. Manteniamo quindi un indice locale di
  // tutte le prestazioni incontrate durante una scansione verticale.
  const eumedGridIndex = new Map();

  // v0.13.3:
  // Vaadin virtualizza la Grid e la stessa prestazione può essere presente
  // più volte con differenti "Data prescriz.". eumedGridIndex resta l'indice
  // dei nomi unici; qui conserviamo invece TUTTE le varianti datate viste
  // durante la scansione.
  const eumedGridSnapshots = new Map();

  // Data referto da usare per scegliere, tra righe duplicate, la prescrizione
  // valida più recente con Data prescriz. <= Data referto.
  const preferredReportDateByExam = new Map();

  let eumedGridScrollContainer = null;

  function findEumedGridScrollContainer() {
    if (eumedGridScrollContainer && eumedGridScrollContainer.isConnected) return eumedGridScrollContainer;
    const body = document.querySelector(".v-grid-body");
    if (!body) return null;
    const grid = body.closest(".v-grid") || body.parentElement?.closest(".v-grid");
    const direct = grid?.querySelector(".v-grid-scroller-vertical") || document.querySelector(".v-grid-scroller-vertical");
    if (direct) {
      eumedGridScrollContainer = direct;
      return direct;
    }
    let current = body;
    while (current) {
      if (Number(current.scrollHeight||0) > Number(current.clientHeight||0) + 4) {
        eumedGridScrollContainer = current;
        return current;
      }
      current = current.parentElement;
    }
    return null;
  }

  function scoreEumedSnapshot(cells) {
    const columns = [
      CONFIG.resultDateColumn,
      CONFIG.valueColumn,
      CONFIG.resultColumn,
      CONFIG.minColumn,
      CONFIG.maxColumn
    ].filter(Number.isInteger);

    let empty = 0;

    for (const index of columns) {
      if (!String(cells[index] || "").trim()) {
        empty += 1;
      }
    }

    return empty;
  }

  function snapshotPrescriptionDate(snapshot) {
    return normalizeDateValue(
      snapshot?.cells?.[
        CONFIG.prescriptionDateColumn
      ] || ""
    );
  }

  function rowPrescriptionDate(row) {
    if (!row) return "";

    const cells = examGridCells(row);

    return normalizeDateValue(
      cells[
        CONFIG.prescriptionDateColumn
      ]?.textContent?.trim() || ""
    );
  }

  function dateToDayNumber(value) {
    const iso = normalizeDateValue(value);
    if (!iso) return null;

    const [y, m, d] = iso
      .split("-")
      .map(Number);

    return Math.floor(
      Date.UTC(y, m - 1, d) / 86400000
    );
  }

  function setPreferredReportDateForExam(
    examName,
    reportDate
  ) {
    const iso =
      normalizeDateValue(reportDate);

    if (!examName || !iso) return;

    const previous =
      preferredReportDateByExam.get(examName);

    if (previous !== iso) {
      preferredReportDateByExam.set(
        examName,
        iso
      );

      // La cache riga deve essere rivalutata quando cambia il referto.
      examRowSelectionCache.delete(examName);
    }
  }

  function rememberEumedSnapshot(snapshot) {
    const name = snapshot?.name;
    if (!name) return;

    if (!eumedGridSnapshots.has(name)) {
      eumedGridSnapshots.set(name, []);
    }

    const list = eumedGridSnapshots.get(name);

    const prescriptionRaw =
      String(
        snapshot.cells[
          CONFIG.prescriptionDateColumn
        ] || ""
      ).trim();

    const prescriptionIso =
      normalizeDateValue(
        prescriptionRaw
      );

    // La data di prescrizione è il discriminante principale. Se due righe
    // hanno la stessa data, per la scrittura sono equivalenti: conserva
    // quella più vuota / meglio utilizzabile.
    const existingIndex =
      list.findIndex(item =>
        (
          snapshotPrescriptionDate(item) &&
          snapshotPrescriptionDate(item) === prescriptionIso
        ) ||
        (
          !prescriptionIso &&
          String(
            item.cells[
              CONFIG.prescriptionDateColumn
            ] || ""
          ).trim() === prescriptionRaw
        )
      );

    if (existingIndex < 0) {
      list.push(snapshot);
      return;
    }

    if (
      snapshot.score >
      Number(list[existingIndex]?.score || 0)
    ) {
      list[existingIndex] = snapshot;
    }
  }

  function chooseSnapshotForReportDate(
    examName,
    reportDate = ""
  ) {
    const list =
      eumedGridSnapshots.get(examName) ||
      [];

    if (!list.length) {
      return eumedGridIndex.get(examName) || null;
    }

    const reportIso =
      normalizeDateValue(
        reportDate ||
        preferredReportDateByExam.get(examName) ||
        ""
      );

    // Se non abbiamo ancora una data referto (fase di lettura/analisi),
    // manteniamo il comportamento storico: riga più vuota.
    if (!reportIso) {
      return [...list]
        .sort((a, b) =>
          Number(b.score || 0) -
          Number(a.score || 0)
        )[0] || null;
    }

    const reportDay =
      dateToDayNumber(reportIso);

    const dated = list
      .map(snapshot => ({
        snapshot,
        prescriptionIso:
          snapshotPrescriptionDate(snapshot),
        day:
          dateToDayNumber(
            snapshotPrescriptionDate(snapshot)
          )
      }))
      .filter(item =>
        item.prescriptionIso &&
        Number.isFinite(item.day)
      );

    const validPrior = dated
      .filter(item =>
        item.day <= reportDay
      )
      .sort((a, b) =>
        // Più vicina al referto = data prescrizione più recente.
        b.day - a.day ||
        Number(b.snapshot.score || 0) -
        Number(a.snapshot.score || 0)
      );

    if (validPrior.length) {
      return validPrior[0].snapshot;
    }

    // Se c'è una sola riga, non cambiamo il comportamento storico.
    // Il vincolo forte viene applicato alle duplicazioni reali.
    if (list.length === 1) {
      return list[0];
    }

    // Più righe ma nessuna prescrizione precedente/uguale al referto:
    // NON scegliere automaticamente una prescrizione futura.
    return null;
  }

  function getDuplicateExamCount(examName) {
    return (
      eumedGridSnapshots.get(examName)?.length ||
      0
    );
  }

  function captureVisibleEumedRows() {
    const container =
      findEumedGridScrollContainer();

    const scrollTop =
      Number(container?.scrollTop || 0);

    for (const row of getGridRows()) {
      const cells = examGridCells(row).map(cell => cell.textContent.trim());

      const name =
        cells[CONFIG.examNameColumn]?.trim();

      if (!name) continue;

      const snapshot = {
        name,
        cells,
        scrollTop,
        score: scoreEumedSnapshot(cells)
      };

      rememberEumedSnapshot(snapshot);

      const previous =
        eumedGridIndex.get(name);

      // L'indice principale continua a rappresentare una riga generica
      // utilizzabile per discovery/target. Le duplicazioni reali vengono
      // gestite da eumedGridSnapshots al momento della scrittura.
      if (
        !previous ||
        snapshot.score > previous.score
      ) {
        eumedGridIndex.set(name, snapshot);
      }
    }
  }

  async function scanAllEumedRows(
    onProgress = null,
    { clear = true } = {}
  ) {
    if (clear) {
      eumedGridIndex.clear();
      eumedGridSnapshots.clear();
      examRowSelectionCache.clear();
    }

    captureVisibleEumedRows();

    const container =
      findEumedGridScrollContainer();

    if (!container) {
      return {
        count: eumedGridIndex.size,
        virtualized: false
      };
    }

    const originalTop =
      Number(container.scrollTop || 0);

    const maxScroll = Math.max(
      0,
      container.scrollHeight -
        container.clientHeight
    );

    const step = Math.max(
      140,
      Math.floor(
        Number(container.clientHeight || 300) * 0.72
      )
    );

    const positions = [0];

    for (
      let pos = step;
      pos < maxScroll;
      pos += step
    ) {
      positions.push(pos);
    }

    if (
      maxScroll > 0 &&
      positions[positions.length - 1] !== maxScroll
    ) {
      positions.push(maxScroll);
    }

    for (let i = 0; i < positions.length; i++) {
      container.scrollTop = positions[i];
      eumedAction(container, "dispatchEvent",
        new Event("scroll", { bubbles: true })
      );

      await sleep(260);
      captureVisibleEumedRows();

      onProgress?.({
        current: i + 1,
        total: positions.length,
        count: eumedGridIndex.size
      });
    }

    container.scrollTop =
      Math.min(
        originalTop,
        Math.max(
          0,
          container.scrollHeight -
            container.clientHeight
        )
      );

    eumedAction(container, "dispatchEvent",
      new Event("scroll", { bubbles: true })
    );

    await sleep(180);
    captureVisibleEumedRows();

    return {
      count: eumedGridIndex.size,
      virtualized: positions.length > 1
    };
  }

  async function ensureExamRowVisible(
    examName,
    attempts = 2,
    reportDate = ""
  ) {
    const reportIso =
      normalizeDateValue(
        reportDate ||
        preferredReportDateByExam.get(examName) ||
        ""
      );

    let row =
      getPreferredExamRow(
        examName,
        reportIso
      );

    if (row) return row;

    const container =
      findEumedGridScrollContainer();

    if (!container) return null;

    const snapshot =
      chooseSnapshotForReportDate(
        examName,
        reportIso
      );

    // Se è un duplicato e non esiste alcuna prescrizione valida precedente
    // al referto, non cercare/forzare una riga futura.
    if (
      reportIso &&
      getDuplicateExamCount(examName) > 1 &&
      !snapshot
    ) {
      return null;
    }

    if (snapshot) {
      container.scrollTop =
        Number(snapshot.scrollTop || 0);

      eumedAction(container, "dispatchEvent",
        new Event("scroll", { bubbles: true })
      );

      row = await pollUntil(() => {
        captureVisibleEumedRows();
        return getPreferredExamRow(
          examName,
          reportIso
        );
      }, 220, 25);

      if (row) return row;
    }

    // Fallback mirato: riscorri la Grid finché compare la riga corretta
    // (nome + Data prescriz. quando il referto la rende discriminante).
    for (
      let attempt = 0;
      attempt < attempts;
      attempt++
    ) {
      const maxScroll = Math.max(
        0,
        container.scrollHeight -
          container.clientHeight
      );

      const step = Math.max(
        140,
        Math.floor(
          Number(container.clientHeight || 300) *
          0.72
        )
      );

      for (
        let pos = 0;
        pos <= maxScroll;
        pos += step
      ) {
        container.scrollTop =
          Math.min(pos, maxScroll);

        eumedAction(container, "dispatchEvent",
          new Event("scroll", { bubbles: true })
        );

        row = await pollUntil(() => {
          captureVisibleEumedRows();
          return getPreferredExamRow(
            examName,
            reportIso
          );
        }, 150, 25);

        if (row) return row;
      }

      if (maxScroll > 0) {
        container.scrollTop = maxScroll;

        eumedAction(container, "dispatchEvent",
          new Event("scroll", { bubbles: true })
        );

        row = await pollUntil(() => {
          captureVisibleEumedRows();
          return getPreferredExamRow(
            examName,
            reportIso
          );
        }, 170, 25);

        if (row) return row;
      }
    }

    return null;
  }

  function getAvailableExams() {
    captureVisibleEumedRows();

    return [
      ...eumedGridIndex.keys()
    ];
  }

  function getCachedExamCells(examName) {
    const visible =
      findExamRows(examName)[0] || null;

    if (visible) {
      return examGridCells(visible).map(cell => cell.textContent.trim());
    }

    return (
      eumedGridIndex.get(examName)?.cells ||
      null
    );
  }

  function isEumedExamEmpty(examName) {
    const cells =
      getCachedExamCells(examName);

    if (!cells) return false;

    const value =
      cells[CONFIG.valueColumn]?.trim() || "";

    const result =
      cells[CONFIG.resultColumn]?.trim() || "";

    if (getLongReportKind(examName)) {
      if (cells[CONFIG.resultColumn]===undefined) return false;
      return (
        normalizeExamName(result) !== "VEDI REFERTO"
      );
    }

    return cells[CONFIG.valueColumn]!==undefined && !value && !result;
  }

  function getEmptyEumedExams() {
    return getAvailableExams()
      .filter(isEumedExamEmpty);
  }

  function findExamRows(examName) {
    return getGridRows().filter(row => {
      const cells = examGridCells(row);

      return cells[CONFIG.examNameColumn]?.textContent.trim() === examName;
    });
  }

  // Se la stessa prestazione compare più volte nella Grid:
  // - scegli una Data prescriz. <= Data referto;
  // - se sono più di una, usa la più vicina al referto;
  // - a parità di data, preferisci la riga più vuota.
  const examRowSelectionCache = new Map();

  function scoreExamRowForSelection(row) {
    const cells = examGridCells(row);

    const interestingColumns = [
      CONFIG.resultDateColumn,
      CONFIG.valueColumn,
      CONFIG.resultColumn,
      CONFIG.minColumn,
      CONFIG.maxColumn
    ].filter(index => Number.isInteger(index));

    let emptyCount = 0;

    for (const index of interestingColumns) {
      const value = cells[index]?.textContent?.trim() || "";
      if (!value) emptyCount += 1;
    }

    let score = emptyCount * 10;

    try {
      if (isVisibleElement(row)) score += 3;
    } catch {}

    return score;
  }

  function getPreferredExamRow(
    examName,
    reportDate = ""
  ) {
    captureVisibleEumedRows();

    const rows = findExamRows(examName);
    if (!rows.length) return null;

    const reportIso =
      normalizeDateValue(
        reportDate ||
        preferredReportDateByExam.get(examName) ||
        ""
      );

    const targetSnapshot =
      chooseSnapshotForReportDate(
        examName,
        reportIso
      );

    const desiredPrescriptionDate =
      snapshotPrescriptionDate(
        targetSnapshot
      );

    const selectionKey =
      `${reportIso}|${desiredPrescriptionDate}`;

    const cached =
      examRowSelectionCache.get(examName);

    if (
      cached?.row &&
      cached.row.isConnected &&
      rows.includes(cached.row) &&
      cached.selectionKey === selectionKey
    ) {
      return cached.row;
    }

    let candidates = [...rows];

    if (
      desiredPrescriptionDate
    ) {
      const exact = candidates.filter(
        row =>
          rowPrescriptionDate(row) ===
          desiredPrescriptionDate
      );

      if (exact.length) {
        candidates = exact;
      } else if (
        getDuplicateExamCount(examName) > 1
      ) {
        // La riga giusta non è nel viewport corrente.
        return null;
      }
    } else if (
      reportIso &&
      getDuplicateExamCount(examName) > 1
    ) {
      console.warn(
        `Segretario MMG: "${examName}" presente in più righe, ` +
        `ma nessuna Data prescriz. è <= Data referto ${formatDateForGrid(reportIso)}. ` +
        "Inserimento automatico non eseguito su una prescrizione futura."
      );
      return null;
    }

    const selected =
      candidates
        .map((row, index) => ({
          row,
          index,
          score:
            scoreExamRowForSelection(row)
        }))
        .sort((a, b) =>
          b.score - a.score ||
          a.index - b.index
        )[0]?.row || null;

    if (!selected) return null;

    if (
      getDuplicateExamCount(examName) > 1
    ) {
      const chosenPrescription =
        rowPrescriptionDate(selected);

      log(
        `Prestazione duplicata in Eumed: "${examName}" ` +
        `(${getDuplicateExamCount(examName)} date). ` +
        `Referto ${formatDateForGrid(reportIso)} -> ` +
        `prescrizione ${formatDateForGrid(chosenPrescription)}.`
      );
    }

    examRowSelectionCache.set(
      examName,
      {
        row: selected,
        selectionKey
      }
    );

    return selected;
  }

  function readExamRow(examName) {
    const row = getPreferredExamRow(examName);
    if (!row) return null;

    return examGridCells(row)
      .map(cell => cell.textContent.trim());
  }

  const EXAM_ALIASES = {
    "PCR": "PROTEINA C REATTIVA",
    "GGT": "GAMMA GLUTAMIL",
    "GAMMA GT": "GAMMA GLUTAMIL",
    "GAMMAGT": "GAMMA GLUTAMIL",
    "ALT": "ALANINA AMINOTRANSFERASI",
    "GPT": "ALANINA AMINOTRANSFERASI",
    "AST": "ASPARTATO AMINOTRANSFERASI",
    "GOT": "ASPARTATO AMINOTRANSFERASI",
    "TSH": "TIREOTROPINA",
    "FT4": "TIROXINA LIBERA",
    "T4 LIBERO": "TIROXINA LIBERA",
    "T4 LIBERA": "TIROXINA LIBERA",
    "TIROXINA LIBERA FT4": "TIROXINA LIBERA",
    "FT3": "TRIIODOTIRONINA LIBERA",
    "T3 LIBERO": "TRIIODOTIRONINA LIBERA",
    "T3 LIBERA": "TRIIODOTIRONINA LIBERA",
    "CREAT": "CREATININA",
    "CREATININA": "CREATININA",
    "HBA1C": "EMOGLOBINA GLICATA",
    "GLICATA": "EMOGLOBINA GLICATA",
    "CALCIO": "CALCIO",
    "SIDEREMIA": "FERRO",
    "VITAMINA B12": "COBALAMINA",
    "B12": "COBALAMINA",
    "NT PROBNP": "PEPTIDE NATRIURETICO",
    "NTPROBNP": "PEPTIDE NATRIURETICO",
    "BNP": "PEPTIDE NATRIURETICO",
    "MICROALBUMINURIA": "ALBUMINURIA",
    "CEA": "ANTIGENE CARCINOEMBRIONARIO",
    "CA 15 3": "ANTIGENE CARBOIDRATICO 15.3",
    "PSA": "ANTIGENE PROSTATICO SPECIFICO"
  };
