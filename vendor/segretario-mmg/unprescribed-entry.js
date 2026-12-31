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
    const owner = caption.closest?.(".v-caption[for], label[for]");
    const slot = owner?.closest(".v-gridlayout-slot");
    if (slot) {
      const widget = document.getElementById(owner.getAttribute("for"));
      if (!widget || widget.closest(".v-gridlayout-slot") !== slot) return null;
      const labelledBy = widget.getAttribute("aria-labelledby");
      if (labelledBy && !labelledBy.split(/\s+/).includes(owner.id)) return null;
      const fields = widget.matches(selector) ? [widget] : [...widget.querySelectorAll(selector)];
      const editable = fields.filter(el => el.closest(".v-gridlayout-slot") === slot &&
        isVisibleElement(el) && !el.disabled && !el.readOnly);
      return editable.length === 1 ? editable[0] : null;
    }

    // Per le versioni senza associazione esplicita resta il controllo geometrico.
    const cr = caption.getBoundingClientRect();
    const cx = cr.left + cr.width / 2;
    const grid = caption.closest?.(".v-gridlayout");
    const controls = visibleElements(selector, grid || undefined).filter(el =>
      !el.disabled && !el.readOnly && (!grid || el.closest(".v-gridlayout") === grid));

    const aligned=[];

    for (const el of controls) {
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

  function nonPrescribedConfirmTextLooksSafe(button) {
    if (!button) return false;
    const text = normalizeExamName(
      button.textContent || button.getAttribute('title') || button.getAttribute('aria-label') || ''
    );
    if (/\bSALVA(?:TAGGIO|RE)?\b|\bSAVE\b/.test(text)) return false;
    if (text.includes('DETTAGLI') || text.includes('ALLEGATI')) return false;
    const cls = String(button.className || '');
    if (/filterselect|combobox|datefield|calendar|popup|menu|tab/i.test(cls)) return false;
    return true;
  }

  function visibleInsertOutcomeTooltip() {
    const needle = normalizeExamName("Inserisci l'esito");
    const nodes = [...document.querySelectorAll(
      '.v-tooltip, .v-tooltip-text, [role="tooltip"], [class*="tooltip"], [class*="Tooltip"]'
    )];
    return nodes.some(el => {
      if (!isVisibleElement(el)) return false;
      const text = normalizeExamName(el.textContent || el.getAttribute('title') || el.getAttribute('aria-label') || '');
      return text === needle || text.includes(needle);
    });
  }

  async function hoverForInsertOutcomeTooltip(button, timeoutMs = 700) {
    if (!button || !isVisibleElement(button)) return false;
    const r = button.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const target = document.elementFromPoint(x, y) || button;
    const base = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: x,
      clientY: y,
      button: 0,
      buttons: 0
    };

    try {
      eumedAction(target, "dispatchEvent", new MouseEvent('mouseover', base));
      eumedAction(target, "dispatchEvent", new MouseEvent('mouseenter', { ...base, bubbles: false }));
      eumedAction(target, "dispatchEvent", new MouseEvent('mousemove', base));
    } catch {}

    const loops = Math.max(1, Math.ceil(timeoutMs / 70));
    for (let i = 0; i < loops; i++) {
      if (visibleInsertOutcomeTooltip()) return true;
      await sleep(70);
    }
    return false;
  }

  let lastNonPrescribedConfirmDiagnostic = "";

  function describeConfirmCandidate(el) {
    if (!el) return "";
    const r = el.getBoundingClientRect();
    const text = String(el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 45);
    const title = String(
      el.getAttribute("title") ||
      el.getAttribute("aria-label") ||
      el.getAttribute("data-tooltip") ||
      el.getAttribute("data-original-title") ||
      ""
    ).replace(/\s+/g, " ").trim().slice(0, 60);
    const cls = String(el.className || "").replace(/\s+/g, ".").slice(0, 70);
    return `${el.tagName}.${cls} text="${text}" title="${title}" @${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`;
  }

  function nearestCommonAncestor(a, b) {
    if (!a || !b) return null;
    let node = a;
    while (node && node !== document.body) {
      if (node.contains(b)) return node;
      node = node.parentElement;
    }
    return null;
  }

  function findNonPrescribedActionColumnConfirm() {
    const clickableSelector = '.v-button, .v-nativebutton, button, [role="button"]';
    const buttons = visibleElements(clickableSelector)
      .filter(nonPrescribedConfirmTextLooksSafe);

    const details = buttons.find(el => normalizeExamName(el.textContent || "").includes("DETTAGLI"));
    const attachments = buttons.find(el => normalizeExamName(el.textContent || "").includes("ALLEGATI"));
    if (!details || !attachments) return null;

    // In Eumed il ✓ appartiene alla stessa colonna verticale di Dettagli e
    // Allegati. Cerchiamo prima il contenitore comune più piccolo; è molto più
    // stabile di colore/coordinate globali e non può raggiungere la sidebar.
    let column = nearestCommonAncestor(details, attachments);
    while (column && column !== document.body) {
      const r = column.getBoundingClientRect();
      if (r.width > 0 && r.width <= 360 && r.height > 0) break;
      column = column.parentElement;
    }
    if (!column || column === document.body) return null;

    const dr = details.getBoundingClientRect();
    const ar = attachments.getBoundingClientRect();
    const candidates = visibleElements(clickableSelector, column)
      .filter(el => el !== details && el !== attachments)
      .filter(nonPrescribedConfirmTextLooksSafe)
      .filter(el => {
        const r = el.getBoundingClientRect();
        const text = normalizeExamName(el.textContent || "");
        if (text.includes("DETTAGLI") || text.includes("ALLEGATI")) return false;
        if (r.width < 60 || r.width > 220 || r.height < 18 || r.height > 80) return false;
        // Stessa colonna orizzontale dei due pulsanti etichettati.
        const refLeft = (dr.left + ar.left) / 2;
        if (Math.abs(r.left - refLeft) > 55) return false;
        // Il ✓ è sotto Allegati (dopo la riga delle tre piccole icone).
        if (r.top < ar.bottom - 2) return false;
        return true;
      })
      .sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top);

    if (!candidates.length) return null;

    // Il pulsante di conferma è il controllo largo più in basso della colonna.
    // Le tre icone sopra sono strette e vengono già escluse dalla larghezza.
    return candidates[0];
  }


  function clickableAncestorFromHit(el) {
    if (!el) return null;
    const selector = '.v-button, .v-nativebutton, button, [role="button"]';
    if (el.matches?.(selector)) return el;
    return el.closest?.(selector) || null;
  }

  function findNonPrescribedConfirmByHitTest(report) {
    if (!report || !isVisibleElement(report) || typeof document.elementsFromPoint !== 'function') return null;
    const rr = report.getBoundingClientRect();

    // Il ✓ è fisicamente nella piccola colonna immediatamente a destra del Referto,
    // nella sua metà inferiore. Usiamo hit-test reale del browser invece di dedurre
    // il tipo di widget Vaadin da classi/role, che possono cambiare tra render.
    const xs = [rr.right + 18, rr.right + 45, rr.right + 75, rr.right + 105, rr.right + 140];
    const ys = [
      rr.top + rr.height * 0.58,
      rr.top + rr.height * 0.72,
      rr.top + rr.height * 0.86,
      rr.bottom - 8
    ];

    const score = new Map();
    const seenNodes = [];

    for (const x of xs) {
      for (const y of ys) {
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        const stack = document.elementsFromPoint(x, y) || [];
        for (const raw of stack) {
          if (seenNodes.length < 30) seenNodes.push(raw);
          const button = clickableAncestorFromHit(raw);
          if (!button || !isVisibleElement(button) || !nonPrescribedConfirmTextLooksSafe(button)) continue;
          const r = button.getBoundingClientRect();
          const cy = r.top + r.height / 2;
          // Guardia geometrica forte: deve essere a destra del Referto e
          // verticalmente allineato alla sua metà inferiore.
          if (r.right < rr.right - 8) continue;
          if (r.left > rr.right + 260) continue;
          if (cy < rr.top + rr.height * 0.45 || cy > rr.bottom + 22) continue;
          if (r.width < 28 || r.width > 260 || r.height < 14 || r.height > 100) continue;
          score.set(button, (score.get(button) || 0) + 1);
        }
      }
    }

    const ranked = [...score.entries()].sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      const ar = a[0].getBoundingClientRect();
      const br = b[0].getBoundingClientRect();
      const ax = Math.abs((ar.left + ar.width / 2) - (rr.right + 70));
      const bx = Math.abs((br.left + br.width / 2) - (rr.right + 70));
      const ay = Math.abs((ar.top + ar.height / 2) - (rr.bottom - 12));
      const by = Math.abs((br.top + br.height / 2) - (rr.bottom - 12));
      return (ax + 2 * ay) - (bx + 2 * by);
    });

    if (ranked.length === 1) return ranked[0][0];
    if (ranked.length > 1 && ranked[0][1] >= ranked[1][1] + 2) return ranked[0][0];

    // Memorizza una diagnostica utile senza cliccare nulla.
    const unique = [];
    for (const raw of seenNodes) {
      const btn = clickableAncestorFromHit(raw);
      if (btn && !unique.includes(btn)) unique.push(btn);
      if (unique.length >= 8) break;
    }
    if (unique.length) {
      lastNonPrescribedConfirmDiagnostic = `Hit-test: ${unique.map(describeConfirmCandidate).join(' | ')}`;
    }
    return null;
  }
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

    if (candidates.length === 1) return candidates[0];

    // Se in una futura build Eumed comparissero piu' primary/icon-only nello
    // stesso gridlayout, scegli solo quello nella colonna a destra del Referto
    // e sotto il textarea. In caso non univoco non cliccare nulla.
    const rr = report.getBoundingClientRect();
    const local = candidates.filter(button => {
      const r = button.getBoundingClientRect();
      return (
        r.left >= rr.right - 20 &&
        r.left <= rr.right + 260 &&
        r.top >= rr.top + rr.height * 0.45 &&
        r.top <= rr.bottom + 80
      );
    });
    return local.length === 1 ? local[0] : null;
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

    const rr = report.getBoundingClientRect();
    const grid = report.closest('.v-gridlayout');
    const localButtons = grid
      ? [...grid.querySelectorAll('.v-button, .v-nativebutton, button, [role="button"]')]
          .filter(isVisibleElement)
          .map(describeConfirmCandidate)
          .slice(0, 12)
      : [];

    lastNonPrescribedConfirmDiagnostic =
      `Referto @${Math.round(rr.left)},${Math.round(rr.top)} ${Math.round(rr.width)}x${Math.round(rr.height)}; ` +
      (localButtons.length ? `controlli form: ${localButtons.join(' | ')}` : 'nessun controllo nel gridlayout');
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

  function deepestVisiblePointTarget(el) {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const points = [
      [r.left + r.width / 2, r.top + r.height / 2],
      [r.left + Math.min(Math.max(r.width * 0.25, 6), Math.max(r.width - 6, 6)), r.top + r.height / 2],
      [r.right - Math.min(Math.max(r.width * 0.15, 6), Math.max(r.width - 6, 6)), r.top + r.height / 2]
    ];

    for (const [x, y] of points) {
      const hit = document.elementFromPoint(x, y);
      if (hit && (hit === el || el.contains(hit))) return hit;
    }

    return el.querySelector?.(".gwt-MenuItem, [role='menuitem'], [role='option'], td, div, span") || el;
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
      nearestControlFromCaption("Data", ".v-datefield input, input");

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
    const realTarget = deepestVisiblePointTarget(option) || option;

    try { eumedAction(input, "focus"); } catch {}
    try {
      eumedAction(realTarget, "dispatchEvent", new MouseEvent("mouseover", {
        bubbles: true, cancelable: true, composed: true, view: window
      }));
    } catch {}
    await sleep(35);

    dispatchVaadinMouseSequence(realTarget);

    // v0.15.9: dopo il click lasciamo a Vaadin almeno mezzo secondo per
    // registrare davvero la selezione prima di toccare Data/Valore/Min/Max.
    await sleep(550);

    // NON tentiamo qui di spostare il focus. Il click sulla proposta
    // esatta e' il commit; il passo successivo (setNonPrescribedDate) clicchera'
    // direttamente il vero campo Data, individuato ora per geometria. In questo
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
      nearestControlFromCaption("Accertamento", ".v-filterselect-input, input") || input;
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
      nearestControlFromCaption("Accertamento", ".v-filterselect-input, input") || refreshedInput;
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
        nearestControlFromCaption("Accertamento", ".v-filterselect-input, input") || input;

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
        nearestControlFromCaption("Accertamento", ".v-filterselect-input, input") || input;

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

    const fresh = nearestControlFromCaption("Risultato", ".v-filterselect-input, input");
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
