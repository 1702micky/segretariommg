"use strict";

  // ------------------------------------------------------------
  // Writer della schermata "Inserimento senza prescrizioni"
  // ------------------------------------------------------------

  function visibleElements(selector, root = document) {
    return [...root.querySelectorAll(selector)].filter(isVisibleElement);
  }

  function findCaptionTextElement(label) {
    const target = normalizeExamName(label);
    // Le intestazioni della tabella degli esiti ripetono i nomi del modulo.
    const candidates = visibleElements(".v-captiontext, .v-caption, label, span")
      .filter(el => !el.closest('.v-grid, .v-table, [role="columnheader"], th'));
    const matches = candidates.filter(el =>
      normalizeExamName(el.textContent || "").replace(/\s*\*$/, "") === target);
    const leaves=matches.filter(el=>!matches.some(other=>other!==el && el.contains(other)));
    return leaves.length===1 ? leaves[0] : null;
  }

  function nearestControlFromCaption(label, selector) {
    const caption = findCaptionTextElement(label);
    if (!caption) return null;

    // In Vaadin "for" può puntare al componente che contiene menu e input.
    // Il menu sposta l'input oltre il centro della caption di Accertamento.
    const owner = caption.closest?.(".v-caption, label") || caption;
    const slot = owner.closest?.(".v-gridlayout-slot");
    const grid = caption.closest?.(".v-gridlayout");
    const targetId = owner.getAttribute?.("for");
    const widget = targetId ? document.getElementById(targetId) : null;
    if (targetId && (!widget || (slot && widget.closest(".v-gridlayout-slot") !== slot) ||
        widget.closest(".v-gridlayout") !== grid)) return null;
    const editable = el => !el.disabled && !el.readOnly && el.getAttribute?.("aria-disabled") !== "true" &&
      el.getAttribute?.("aria-readonly") !== "true" && (!grid || el.closest(".v-gridlayout") === grid) &&
      (!slot || el.closest(".v-gridlayout-slot") === slot);
    if (widget) {
      const labelledBy = widget.getAttribute("aria-labelledby");
      if (labelledBy && !labelledBy.split(/\s+/).includes(owner.id)) return null;
      const fields = widget.matches(selector) ? [widget] : [...widget.querySelectorAll(selector)];
      const candidates = fields.filter(el => isVisibleElement(el) && editable(el));
      return candidates.length === 1 ? candidates[0] : null;
    }

    const controls = visibleElements(selector, slot || grid || undefined).filter(editable);
    const ids = [owner.id, caption.id].filter(Boolean);
    const references = el => {
      const component = el.closest?.(".v-customcomponent[aria-labelledby], .v-filterselect[aria-labelledby], .v-datefield[aria-labelledby]");
      return [el, component].filter(Boolean).map(node => node.getAttribute?.("aria-labelledby"))
        .filter(Boolean).map(value => value.split(/\s+/));
    };
    const linked = controls.filter(el => {
      const refs = references(el);
      return refs.length ? refs.every(group => group.some(id => ids.includes(id))) : owner.contains?.(el);
    });
    if (linked.length) return linked.length === 1 ? linked[0] : null;
    const unbound = controls.filter(el => !references(el).length && !el.labels?.length);
    if (slot && unbound.length === 1 && slot.querySelectorAll(".v-caption, label").length === 1) return unbound[0];

    // Ripiego per controlli privi di associazioni, mai su un'altra etichetta.
    const cr = caption.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const aligned=[];

    for (const el of unbound) {
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) continue;

      const horizontalOverlap = Math.max(0, Math.min(cr.right, r.right) - Math.max(cr.left, r.left));

      // Caption sopra al controllo: distanza verticale dal bordo inferiore del
      // caption al bordo superiore del widget. Accettiamo anche piccoli overlap
      // dovuti alla struttura Vaadin.
      let dy;
      if (r.top >= cr.bottom - 8) dy = Math.max(0, r.top - cr.bottom);
      else if (r.bottom >= cr.top - 8) dy = 12; // stessa fascia verticale
      else dy = cr.top - r.bottom + 220;        // controllo sopra: forte penalita'

      // Evita di saltare ad altri campi della riga: la distanza orizzontale pesa
      // molto piu' della larghezza del controllo (Accertamento e Referto sono larghi).
      if (dy>70 || !horizontalOverlap) continue;
      if (cx<r.left || cx>r.right) continue;
      aligned.push(el);
    }
    return aligned.length===1 ? aligned[0] : null;
  }

  let lastNonPrescribedConfirmDiagnostic = "";

  function findExactNonPrescribedLocalSave(report) {
    if (!report || !isVisibleElement(report)) return null;

    // Struttura verificata sul DOM reale Eumed (Vaadin 8.13): il campo
    // Referto e il Salva della singola riga appartengono allo stesso
    // v-gridlayout della scheda "Inserimento senza prescrizioni". Il pulsante
    // locale ha classi primary + icon-only e caption "Salva". Il Salva
    // generale non appartiene a questo gridlayout e quindi non puo' essere
    // selezionato da questa funzione.
    const grid = report.closest('.v-gridlayout');
    if (!grid) return null;

    const captions = [...grid.querySelectorAll('.v-captiontext')]
      .map(el => normalizeExamName(el.textContent || ''));
    if (!captions.includes('ACCERTAMENTO') || !captions.includes('DATA') || !captions.includes('REFERTO')) {
      return null;
    }

    const candidates = [...grid.querySelectorAll(
      '.v-button.v-button-primary.v-button-icon-only, .v-button.primary.icon-only'
    )]
      .filter(isVisibleElement)
      .filter(button => {
        const caption = button.querySelector('.v-button-caption');
        const text = normalizeExamName(caption?.textContent || button.textContent || '');
        return text === 'SALVA';
      });

    if (candidates.length !== 1) return null;
    const button = candidates[0];
    return button.closest(".v-gridlayout") === grid && !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" && !button.classList.contains("v-disabled") ? button : null;
  }

  async function findNonPrescribedConfirmButton(reportTextarea = null) {
    lastNonPrescribedConfirmDiagnostic = "";
    const report = reportTextarea || nearestControlFromCaption('Referto', 'textarea.v-textarea, textarea');

    // v0.15.26: selettore deterministico basato sulla struttura DOM reale di
    // Eumed. Non cerchiamo piu' globalmente pulsanti blu/Salva e non facciamo
    // hit-test su controlli della sidebar.
    const localSave = findExactNonPrescribedLocalSave(report);
    if (localSave) return localSave;

    if (!report || !isVisibleElement(report)) {
      lastNonPrescribedConfirmDiagnostic = 'Referto non individuato';
      return null;
    }

    lastNonPrescribedConfirmDiagnostic = "Conferma locale assente, disabilitata o ambigua";
    return null;
  }

  function getNonPrescribedForm() {
    const accertamento = nearestControlFromCaption("Accertamento", ".v-filterselect-input");
    const date =
      nearestControlFromCaption("Data", ".v-datefield input") ||
      nearestControlFromCaption("Data", "input.v-datefield-textfield");
    const numeric=".numeric-field input, input.v-textfield:not(.v-filterselect-input):not(.v-datefield-textfield)";
    const value = nearestControlFromCaption("Valore", numeric);
    const min = nearestControlFromCaption("Minimo", numeric) ||
      nearestControlFromCaption("Min", numeric);
    const max = nearestControlFromCaption("Massimo", numeric) ||
      nearestControlFromCaption("Max", numeric);
    const result = nearestControlFromCaption("Risultato", ".v-filterselect-input");
    const report = nearestControlFromCaption("Referto", "textarea.v-textarea, textarea");

    const form={accertamento,date,value,min,max,result,report};
    const controls=Object.values(form).filter(Boolean);
    if (new Set(controls).size!==controls.length) throw new Error("Due etichette indicano lo stesso campo. Controlla il modulo Eumed.");
    return form;
  }

  function getNonPrescribedGrid() {
    const grids = visibleElements(".v-grid");

    for (const grid of grids) {
      const header = normalizeExamName(
        grid.querySelector(".v-grid-header")?.textContent || ""
      );

      if (
        header.includes("ACCERTAMENTO") &&
        header.includes("DATA ESITO") &&
        !header.includes("DATA PRESCRIZ")
      ) {
        return grid;
      }
    }

    return null;
  }

  function getNonPrescribedRows() {
    const grid = getNonPrescribedGrid();
    return grid
      ? [...grid.querySelectorAll(".v-grid-body tr.v-grid-row.v-grid-row-has-data")]
      : [];
  }

  async function replaceFormInput(input, value, numeric = false) {
    if (!input) return false;
    const target = String(value ?? "").trim();

    vaadinClick(input);
    await sleep(25);
    selectWholeVaadinInput(input);
    if (!input.isConnected || document.activeElement!==input) return false;

    try { eumedAction(document, "execCommand", "insertText", false, target); } catch {}
    await sleep(25);

    if (numeric ? sameNumericValue(input.value, target) : String(input.value || "").trim() === target) {
      eumedAction(input, "dispatchEvent", new Event("change", { bubbles: true }));
      return true;
    }

    selectWholeVaadinInput(input);
    setNativeInputValue(input, target);
    await sleep(35);

    const ok = numeric
      ? sameNumericValue(input.value, target)
      : String(input.value || "").trim() === target;

    if (ok) eumedAction(input, "dispatchEvent", new Event("change", { bubbles: true }));
    return ok;
  }

  async function clearFormInput(input) {
    if (!input) return true;
    if (!String(input.value || "").trim()) return true;
    return replaceFormInput(input, "", false);
  }

  function legacyFilterKeyFromText(text) {
    // Vaadin 8/GWT usa spesso keyCode/which nel KeyUpHandler del FilterSelect.
    // Scegliamo l'ultimo carattere alfanumerico del testo come evento-segnale:
    // il valore completo e' gia' nell'input, il keyup serve a far partire la query.
    const chars = [...String(text || "")];
    let ch = [...chars].reverse().find(c => /[A-Za-z0-9]/.test(c)) || "A";

    if (/^[0-9]$/.test(ch)) {
      return {
        key: ch,
        code: `Digit${ch}`,
        keyCode: 48 + Number(ch)
      };
    }

    ch = ch.toUpperCase();
    return {
      key: ch,
      code: `Key${ch}`,
      keyCode: ch.charCodeAt(0)
    };
  }

  async function triggerNonPrescribedCatalogFilter(input, targetText) {
    if (!input) return false;

    const target = String(targetText || "").trim();
    if (!target) return false;

    vaadinClick(input);
    try { eumedAction(input, "focus"); } catch {}
    await sleep(60);
    selectWholeVaadinInput(input);

    // Prima proviamo il percorso piu' simile ad un incolla reale: setter nativo
    // + InputEvent insertFromPaste. Il testo deve comparire senza pero' essere
    // scambiato per una selezione valida del ComboBox.
    setNativeInputValue(input, target);
    try {
      eumedAction(input, "dispatchEvent", new InputEvent("input", {
        bubbles: true,
        cancelable: false,
        inputType: "insertFromPaste",
        data: target
      }));
    } catch {
      eumedAction(input, "dispatchEvent", new Event("input", { bubbles: true }));
    }

    // Il passaggio decisivo per Vaadin 8/GWT: un vero keyup legacy con
    // keyCode/which valorizzati. La 0.15.0 mostrava il testo ma non scatenava
    // la richiesta delle proposte al server.
    const k = legacyFilterKeyFromText(target);
    dispatchLegacyKey(input, "keydown", k.key, k.code, k.keyCode);
    dispatchLegacyKey(input, "keypress", k.key, k.code, k.keyCode);
    dispatchLegacyKey(input, "keyup", k.key, k.code, k.keyCode);

    // v0.15.9: Eumed/Vaadin impiega un tempo percepibile per interrogare il
    // catalogo e costruire la tendina. Non consideriamo il solo testo digitato
    // una selezione valida: lasciamo almeno ~0,5 s al componente prima di
    // cercare la proposta reale.
    await sleep(550);
    return String(input.value || "").trim() === target;
  }

  function getFilterSelectPopup(option) {
    return option?.closest?.(
      ".v-filterselect-suggestpopup, .gwt-SuggestBoxPopup, .v-filterselect-suggestmenu"
    ) || null;
  }

  function dispatchVaadinMouseSequence(target) {
    if (!target) return;
    const r = target.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: Math.round(window.screenX + x),
      screenY: Math.round(window.screenY + y),
      button: 0
    };

    for (const [type, buttons] of [
      ["mouseover", 0],
      ["mousemove", 0],
      ["mousedown", 1],
      ["mouseup", 0],
      ["click", 0]
    ]) {
      try {
        eumedAction(target, "dispatchEvent", new MouseEvent(type, { ...base, buttons }));
      } catch {}
    }
  }

  function isActuallyVisibleInViewport(el) {
    if (!el || !document.documentElement.contains(el)) return false;

    let node = el;
    while (node && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        Number(style.opacity || 1) === 0
      ) {
        return false;
      }
      node = node.parentElement;
    }

    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;

    // Vaadin/GWT spesso NON rimuove il suggest popup dopo la selezione:
    // lo lascia montato ma lo sposta fuori viewport. In quel caso offsetWidth/
    // offsetHeight restano > 0 e la vecchia isVisibleElement() dava un falso
    // positivo. Per il commit ci interessa la visibilita' reale sullo schermo.
    return (
      r.bottom > 0 &&
      r.right > 0 &&
      r.top < window.innerHeight &&
      r.left < window.innerWidth
    );
  }

  async function waitFilterPopupClosed(popup, targetText, timeoutMs = 900) {
    const loops = Math.ceil(timeoutMs / 50);
    for (let i = 0; i < loops; i++) {
      if (!popup || !isActuallyVisibleInViewport(popup)) return true;
      await sleep(50);
    }
    return false;
  }

  async function focusNonPrescribedDateAfterAccertamento(input) {
    // Il gesto manuale dell'utente e' equivalente a: selezione proposta -> TAB.
    // Dopo che Vaadin ha ricevuto il click sulla proposta, usiamo il focus nativo
    // del browser sul vero campo Data. Questo genera realmente blur/focus nella
    // pagina e non dipende da KeyboardEvent sintetici (che GWT puo' ignorare).
    const form = getNonPrescribedForm();
    const dateInput =
      form?.date ||
      nearestControlFromCaption("Data", ".v-datefield input, input.v-datefield-textfield");

    if (!dateInput) {
      try { eumedAction(input, "blur"); } catch {}
      await sleep(80);
      return document.activeElement !== input;
    }

    try {
      eumedAction(dateInput, "focus", { preventScroll: true });
    } catch {
      try { eumedAction(dateInput, "focus"); } catch {}
    }
    await sleep(100);

    if (document.activeElement === dateInput) return true;

    // Secondo passaggio: forza esplicitamente l'uscita dal FilterSelect e poi
    // porta il focus sulla data. Non riscrive ne' riclicca l'Accertamento.
    try { eumedAction(input, "blur"); } catch {}
    await sleep(30);
    try { eumedAction(dateInput, "focus"); } catch {}
    await sleep(100);

    return document.activeElement === dateInput || document.activeElement !== input;
  }

  async function commitFilterSelectOptionWithTab(input, option, targetText) {
    if (!input || !option) return false;

    // v0.15.7: il primo click sulla proposta esatta viene considerato il commit.
    // Nei test reali Eumed la voce viene selezionata correttamente al primo click,
    // mentre popup/focus/DOM non espongono uno stato affidabile da verificare.
    // Non eseguiamo quindi piu' alcun secondo click, retry o controllo intermedio:
    // la verifica forte resta il pulsante blu + comparsa della nuova riga in Grid.

    try { eumedAction(input, "focus"); } catch {}
    try {
      eumedAction(option, "dispatchEvent", new MouseEvent("mouseover", {
        bubbles: true, cancelable: true, composed: true, view: window
      }));
    } catch {}
    await sleep(35);

    dispatchVaadinMouseSequence(option);

    // v0.15.9: dopo il click lasciamo a Vaadin almeno mezzo secondo per
    // registrare davvero la selezione prima di toccare Data/Valore/Min/Max.
    await sleep(550);

    // NON tentiamo qui di spostare il focus. Il click sulla proposta
    // esatta e' il commit; il passo successivo (setNonPrescribedDate) clicchera'
    // direttamente il vero campo Data, associato alla sua etichetta. In questo
    // modo evitiamo che una ricerca DOM ambigua rimetta il focus su Accertamento.
    return true;
  }

  async function chooseFilterSelectOptionFilteredFirst(input, targetText, options = {}) {
    const requireRealOption = Boolean(options?.requireRealOption);
    // v0.15.10: manteniamo le attese richieste da Eumed, ma NON torniamo alla
    // regressione della 0.15.9. Dopo almeno 550 ms il campo puo' essere gia'
    // stato acquisito da Vaadin e il popup puo' essere stato chiuso/rimontato.
    // In quel caso il nome catalogo esatto rimasto nel FilterSelect e' sufficiente
    // per proseguire: la validazione forte resta sempre il ✓ + nuova riga in Grid.
    if (!(await triggerNonPrescribedCatalogFilter(input, targetText))) {
      return { success: false, exactOptionFound: false };
    }

    const normalizedTarget = normalizeExamName(targetText);
    let option = await waitForFilterSelectOption(targetText, 1500);

    // Se la proposta reale e' ancora visibile, la clicchiamo e aspettiamo altri
    // 550 ms prima di toccare Data/Valore/Min/Max.
    if (option) {
      const committed = await commitFilterSelectOptionWithTab(input, option, targetText);
      return { success: committed, exactOptionFound: true, acceptedFromField: false };
    }

    // La proposta puo' essere stata gia' acquisita/chiusa da Vaadin mentre
    // aspettavamo. A differenza della 0.15.8, questo controllo avviene SOLO dopo
    // l'attesa minima di caricamento. Se il testo e' ancora esattamente quello
    // del catalogo, aspettiamo anche il mezzo secondo di stabilizzazione e poi
    // passiamo alla Data senza riscrivere o tentare alias.
    let refreshedInput =
      nearestControlFromCaption("Accertamento", ".v-filterselect-input") || input;
    if (!requireRealOption && normalizeExamName(refreshedInput.value || "") === normalizedTarget) {
      await sleep(550);
      return { success: true, exactOptionFound: true, acceptedFromField: true };
    }

    // Alcune build non rendono il popup finche' non si clicca la freccia.
    const wrapper = refreshedInput.closest(".v-filterselect");
    const dropButton = wrapper?.querySelector(".v-filterselect-button");
    if (dropButton) {
      vaadinClick(dropButton);
      await sleep(550);
      option = await waitForFilterSelectOption(targetText, 1000);
      if (option) {
        const committed = await commitFilterSelectOptionWithTab(refreshedInput, option, targetText);
        return { success: committed, exactOptionFound: true, acceptedFromField: false };
      }
    }

    refreshedInput =
      nearestControlFromCaption("Accertamento", ".v-filterselect-input") || refreshedInput;
    if (!requireRealOption && normalizeExamName(refreshedInput.value || "") === normalizedTarget) {
      await sleep(550);
      return { success: true, exactOptionFound: true, acceptedFromField: true };
    }

    return { success: false, exactOptionFound: false };
  }

  async function chooseNonPrescribedAccertamento(input, item) {
    if (!input || !item?.catalogEntry) return false;

    const code = String(item.catalogEntry.code || "").trim();
    const name = String(item.catalogEntry.name || "").trim();
    const aliases = Array.isArray(item.catalogEntry.aliases)
      ? item.catalogEntry.aliases.filter(Boolean)
      : [];
    let queryIndex = 0;
    const attemptTarget = async (field, target) => {
      const started = Date.now();
      const result = await chooseFilterSelectOptionFilteredFirst(
        field, target, { requireRealOption: true }
      );
      if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("catalogo_non_prescritto", {
        rowIndex: item._diagnosticRow || 0,
        queryIndex: ++queryIndex,
        targetIsCode: target === code,
        step: result.success ? 3 : result.exactOptionFound ? 2 : 1,
        matchingOptions: result.exactOptionFound ? 1 : 0,
        success: result.success,
        pageHidden: typeof document !== "undefined" && Boolean(document.hidden),
        durationMs: Date.now() - started
      });
      return result;
    };

    // v0.15.32: il codice CVP/Eumed è il filtro più stabile e discriminante.
    // Prima di usare denominazioni lunghe/alias proviamo SEMPRE il codice puro
    // (es. 90.38.4_0 per il protidogramma) e richiediamo che compaia una vera
    // proposta Vaadin da cliccare. Il semplice testo digitato non basta.
    if (code) {
      const currentInput =
        nearestControlFromCaption("Accertamento", ".v-filterselect-input") || input;

      const codeAttempt = await attemptTarget(currentInput, code);

      if (codeAttempt.success) return true;

      // Se il codice ha prodotto una proposta reale ma il commit non è riuscito,
      // non cambiamo esame tentando nomi/alias: il mapping catalogo è già certo.
      if (codeAttempt.exactOptionFound) return false;
    }

    // Anche i fallback per nome/alias richiedono una vera proposta Vaadin.
    const strictSelectionTargets = {
      "90.28.1_0": [
        "90.28.1_0 -- Hb - EMOGLOBINA GLICATA",
        "Hb - EMOGLOBINA GLICATA"
      ],
      "90.56.3_2": [
        "90.56.3_2 -- ANTIGENE CARCINOEMBRIONARIO (CEA)",
        "ANTIGENE CARCINO EMBRIONARIO (CEA)",
        "ANTIGENE CARCINOEMBRIONARIO (CEA)"
      ]
    };
    const targets = [
      ...(strictSelectionTargets[code] || []),
      name,
      ...aliases
    ].filter(Boolean);

    for (const target of [...new Set(targets)].slice(0, 6)) {
      const currentInput =
        nearestControlFromCaption("Accertamento", ".v-filterselect-input") || input;

      const attempt = await attemptTarget(currentInput, target);

      if (attempt.success) return true;
      if (attempt.exactOptionFound) return false;
    }

    return false;
  }

  async function chooseNonPrescribedResult(input, targetText) {
    if (!input) return false;
    await chooseFilterSelectOption(input, targetText);
    await sleep(160);

    const fresh = nearestControlFromCaption("Risultato", ".v-filterselect-input");
    const value = normalizeExamName(fresh?.value || input.value || "");
    return value === normalizeExamName(targetText);
  }

  function getNonPrescribedTotalRowCount() {
    const grid = getNonPrescribedGrid();
    if (!grid) return 0;

    // Vaadin Grid virtualizza le righe: il numero di <tr> nel DOM rappresenta
    // solo la finestra renderizzata, non il totale. aria-rowcount invece resta
    // legato al dataset completo (include la riga header, quindi -1).
    const table = grid.querySelector('table[role="grid"][aria-rowcount]');
    const ariaCount = Number.parseInt(table?.getAttribute("aria-rowcount") || "", 10);
    if (Number.isFinite(ariaCount) && ariaCount >= 1) {
      return Math.max(0, ariaCount - 1);
    }

    // Fallback per eventuali versioni/theme che non espongono aria-rowcount.
    return getNonPrescribedRows().length;
  }

  function nonPrescribedRowMatchesItem(row, item) {
    if (!row) return false;
    const text = normalizeExamName(row.textContent || "");
    const target = normalizeExamName(item.exam || "");
    const tokens = significantTokens(target);
    const examOk = text.includes(target) ||
      (tokens.length >= 2 && tokens.slice(0, 4).every(token => text.includes(token)));
    if (!examOk) return false;

    // Quando disponibili, data e valore rendono il match ancora piu' specifico.
    const dateText = item.reportDate ? normalizeExamName(formatDateForGrid(item.reportDate)) : "";
    if (dateText && !text.includes(dateText)) return false;

    if (!item.complexKind && String(item.value || "").trim()) {
      const valueText = normalizeExamName(String(item.value || "").replace(",", "."));
      const rowTextDot = normalizeExamName(String(row.textContent || "").replace(/,/g, "."));
      if (valueText && !rowTextDot.includes(valueText)) return false;
    }

    return true;
  }

  function findNonPrescribedMatchingRowAfter(beforeTotalCount, item) {
    const totalNow = getNonPrescribedTotalRowCount();

    // Il segnale primario e' l'aumento del totale dati, non il numero di righe
    // DOM visibili. Questo evita falsi negativi quando Vaadin ricicla le righe
    // fuori viewport e impedisce retry che creerebbero duplicati.
    if (totalNow <= beforeTotalCount) return null;

    const rows = getNonPrescribedRows();
    const visibleMatch = rows.find(row => nonPrescribedRowMatchesItem(row, item));
    if (visibleMatch) return visibleMatch;

    // Se la riga appena aggiunta e' gia' fuori dalla finestra virtualizzata,
    // l'aumento di aria-rowcount e' comunque prova che il Salva locale ha creato
    // una nuova riga. In questa pipeline non avvengono altre scritture concorrenti.
    return {
      confirmedByTotalCount: true,
      beforeTotalCount,
      totalNow
    };
  }

  async function waitForNonPrescribedRowAdded(beforeTotalCount, item, timeoutMs = 4200) {
    return await pollUntil(
      () => findNonPrescribedMatchingRowAfter(beforeTotalCount, item),
      timeoutMs,
      70
    );
  }

  async function setNonPrescribedDate(input, reportDate) {
    if (!reportDate) return false;
    const target = formatDateForGrid(reportDate);
    const ok = await replaceVaadinDateInputFast(input, target, reportDate);
    if (!ok) return false;
    eumedAction(input, "dispatchEvent", new Event("change", { bubbles: true }));
    eumedAction(input, "dispatchEvent", new FocusEvent("focusout", { bubbles: true, relatedTarget: document.body }));
    eumedAction(input, "blur");
    await sleep(50);
    return sameDateValue(input.value, reportDate);
  }

  async function writeNonPrescribedItemAttempt(item, beforeCount, attemptIndex = 0) {
    let form = getNonPrescribedForm();

    for (let retry = 0; retry < 10 && (!form.accertamento || !form.date); retry++) {
      await sleep(150);
      form = getNonPrescribedForm();
    }
    if (!form.accertamento || !form.date) {
      const missing = [!form.accertamento && "Accertamento", !form.date && "Data"].filter(Boolean);
      throw new Error(
        "Schermata 'Inserimento senza prescrizioni' non riconosciuta. " +
        `Campi mancanti o ambigui (${missing.join(", ")}). ` +
        "Verifica che Registrazione esiti → Inserimento senza prescrizioni sia aperta e pronta."
      );
    }

    if (form.accertamento === form.date) {
      return { success: false, item, field: "Data: campo non distinto da Accertamento" };
    }

    const catalogSelectionStarted = Date.now();
    const catalogSelected = await chooseNonPrescribedAccertamento(form.accertamento, item);
    item._catalogSelectionMs = (item._catalogSelectionMs || 0) + Date.now() - catalogSelectionStarted;
    if (!catalogSelected) {
      return { success: false, item, field: "Accertamento" };
    }

    // v0.15.27: replica il gesto manuale che su Eumed risulta piu' affidabile:
    // scelta reale dalla tendina -> uscita dal FilterSelect verso Data (equivale
    // al TAB manuale). Nei retry concediamo progressivamente piu' tempo a Vaadin
    // per registrare il valore server-side prima di compilare gli altri campi.
    await focusNonPrescribedDateAfterAccertamento(form.accertamento);
    await sleep([180, 450, 750, 1100][Math.min(attemptIndex, 3)]);

    form = getNonPrescribedForm();
    const warnings = [];
    if (!form.date || (item.complexKind ? !form.result : !form.value)) {
      return {success:false,item,field:"Campo richiesto mancante o ambiguo"};
    }
    if (!(await setNonPrescribedDate(form.date, item.reportDate))) {
      return { success: false, item, field: "Data" };
    }

    form = getNonPrescribedForm();

    if (item.complexKind) {
      await clearFormInput(form.value);
      await clearFormInput(form.min);
      await clearFormInput(form.max);

      if (!(await chooseNonPrescribedResult(form.result, "Vedi referto"))) {
        return { success: false, item, field: "Risultato=Vedi referto" };
      }

      form = getNonPrescribedForm();
      if (!form.report || !(await replaceFormInput(form.report, item.text || "", false))) {
        return { success: false, item, field: "Referto" };
      }
    } else {
      if (!(await replaceFormInput(form.value, item.value, true))) {
        return { success: false, item, field: "Valore" };
      }

      for (const [key,value,label] of [["min",item.refMin,"Minimo"],["max",item.refMax,"Massimo"]]) {
        form = getNonPrescribedForm();
        const expected = String(value ?? "").trim();
        if (!expected) {
          if (form[key]) await clearFormInput(form[key]);
        } else if (!form[key]) {
          warnings.push({exam:item.exam,field:label+" non inserito ("+expected+"), campo assente o ambiguo"});
        } else if (!(await replaceFormInput(form[key], expected, true))) {
          return { success:false,item,field:label };
        }
      }

      form = getNonPrescribedForm();
      if (form.report) await clearFormInput(form.report);
    }

    form = getNonPrescribedForm();
    const confirmButton = await findNonPrescribedConfirmButton(form.report);
    if (!confirmButton) {
      const live = getNonPrescribedForm();
      const expected = `attesi Valore=${item.value || ""}, Min=${item.refMin || "∅"}, Max=${item.refMax || "∅"}`;
      const actual = `campi Valore=${live.value?.value || "∅"}, Min=${live.min?.value || "∅"}, Max=${live.max?.value || "∅"}`;
      const detail = lastNonPrescribedConfirmDiagnostic
        ? `Conferma parziale — ${lastNonPrescribedConfirmDiagnostic}; ${expected}; ${actual}`
        : `Conferma parziale — ${expected}; ${actual}`;
      return { success: false, item, field: detail };
    }

    vaadinClick(confirmButton);

    // Un retry successivo non deve partire troppo presto: il timeout cresce
    // leggermente ad ogni tentativo per tollerare risposte Vaadin piu' lente.
    const row = await waitForNonPrescribedRowAdded(
      beforeCount,
      item,
      [4600, 5200, 6000, 6800][Math.min(attemptIndex, 3)]
    );
    if (!row) {
      return { success: false, item, warnings, field: "Riga non comparsa nella tabella" };
    }

    await sleep(80);
    return { success: true, item, row, warnings };
  }

  async function writeNonPrescribedItem(item) {
    const beforeCount = getNonPrescribedTotalRowCount();
    const maxAttempts = 4; // primo tentativo + 3 retry
    let lastResult = null;

    for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex++) {
      // Prima di ogni retry controlliamo se la conferma precedente e' arrivata
      // in ritardo. In tal caso la consideriamo riuscita e NON ricreiamo la riga.
      if (attemptIndex > 0) {
        await sleep([0, 650, 900, 1200][attemptIndex]);
        const lateRow = findNonPrescribedMatchingRowAfter(beforeCount, item);
        if (lateRow) {
          return { success: true, item, warnings:lastResult?.warnings, row: lateRow, retries: attemptIndex };
        }
      }

      lastResult = await writeNonPrescribedItemAttempt(item, beforeCount, attemptIndex);
      if (lastResult.success) {
        return { ...lastResult, retries: attemptIndex };
      }

      // I retry automatici servono solo per il caso intermittente osservato:
      // Accertamento apparentemente scritto ma non realmente acquisito da Vaadin,
      // per cui il Salva locale non produce alcuna riga. Per qualsiasi altro
      // errore ci fermiamo subito senza rischiare interazioni aggiuntive.
      if (lastResult.field !== "Riga non comparsa nella tabella") {
        return lastResult;
      }
    }

    return {
      ...(lastResult || { success: false, item }),
      success: false,
      item,
      field: `Riga non comparsa nella tabella dopo ${maxAttempts} tentativi`
    };
  }

  async function writeNonPrescribedItems(items, progressCallback = null) {
    const completed = [];
    const warnings = [];
    const stats = { retries: 0, retriedRows: 0, catalogSelectionMs: 0 };

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      item._diagnosticRow = i + 1;
      item._catalogSelectionMs = 0;
      progressCallback?.(i + 1, items.length, item);
      const result = await writeNonPrescribedItem(item);
      stats.retries += Number(result.retries || 0);
      if (result.retries) stats.retriedRows++;
      stats.catalogSelectionMs += item._catalogSelectionMs || 0;

      if (!result.success) {
        warnings.push({
          exam: item.exam,
          field: result.field || "controllare"
        });

        // Stop duro: se una riga non è stata confermata non proseguire,
        // altrimenti rischieremmo di scrivere il dato successivo sul form
        // rimasto nello stato precedente.
        return { success: false, completed, warnings, failed: item, stats };
      }

      warnings.push(...(result.warnings || []));
      completed.push(item);
    }

    return { success: true, completed, warnings, stats };
  }
