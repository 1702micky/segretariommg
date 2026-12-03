const SegretarioUpdatePanel = (() => {
  "use strict";
  const markup = `<div style="margin-bottom:12px;padding:10px;background:#edf4fa;border-radius:6px">
        <b id="extensionVersion"></b>
        <div id="extensionUpdateStatus" class="small" role="status" aria-live="polite">Verifica aggiornamenti GitHub...</div>
        <button id="extensionUpdateCheck" type="button" style="margin-top:6px">Verifica aggiornamenti</button>
        <div id="extensionUpdateHelp" class="small" hidden>Salva i lavori in Chrome. Apri Aggiorna-Segretario, chiudi completamente Chrome e premi Invio nella finestra dell’updater. Se il collegamento non si apre, usa Aggiorna-Segretario sul desktop.</div>
        <a id="extensionUpdateLaunch" style="display:none;margin:8px 0;font-weight:bold">Apri Aggiorna-Segretario</a>
        <a id="extensionUpdateDownload" target="_blank" rel="noopener noreferrer" class="small" style="display:none;margin:8px 0">Scarica il setup completo</a>
      </div>`;

  function attach(shadow, { version, isBusy, requestUpdate }) {
    const extensionVersion = shadow.getElementById("extensionVersion");
    const extensionUpdateStatus = shadow.getElementById("extensionUpdateStatus");
    const extensionUpdateCheck = shadow.getElementById("extensionUpdateCheck");
    const extensionUpdateLaunch = shadow.getElementById("extensionUpdateLaunch");
    const extensionUpdateDownload = shadow.getElementById("extensionUpdateDownload");
    const extensionUpdateHelp = shadow.getElementById("extensionUpdateHelp");
    let extensionUpdateChecking = false;
    extensionVersion.textContent = `Segretario MMG - versione ${version}`;

    async function refreshExtensionUpdate(force = false) {
      if (isBusy() || extensionUpdateChecking) return;
      extensionUpdateChecking = true;
      extensionUpdateCheck.disabled = true;
      for (const link of [extensionUpdateLaunch, extensionUpdateDownload]) {
        link.style.display = "none";
        link.removeAttribute("href");
      }
      extensionUpdateHelp.hidden = true;
      extensionUpdateStatus.textContent = "Verifica aggiornamenti GitHub...";
      try {
        const response = await requestUpdate({ type: "SEGRETARIO_CHECK_UPDATE", force });
        const info = response.update;
        const messages = {
          current: "Sei aggiornato all'ultima versione disponibile su GitHub.",
          available: `Disponibile la versione ${info.latest}.`,
          pending: `Versione ${info.latest} in pubblicazione: i pacchetti sono in preparazione.`,
          ahead: "La versione installata e piu recente della release GitHub rilevata."
        };
        extensionUpdateStatus.textContent = (messages[info.state] || "Stato aggiornamento non disponibile.") +
          ` Ultima verifica: ${new Date(info.checkedAt).toLocaleString("it-IT")}.`;
        if (info.state === "available") {
          if (info.updaterAvailable) {
            extensionUpdateLaunch.href = "segretariommg-update://open";
            extensionUpdateLaunch.style.display = "block";
            extensionUpdateHelp.hidden = false;
          }
          if (info.downloadUrl) {
            extensionUpdateDownload.href = info.downloadUrl;
            extensionUpdateDownload.style.display = "block";
          }
        }
      } catch {
        extensionUpdateStatus.textContent = "Impossibile verificare gli aggiornamenti su GitHub. Controlla la connessione e riprova.";
      } finally {
        extensionUpdateChecking = false;
        extensionUpdateCheck.disabled = isBusy();
      }
    }
    extensionUpdateCheck.addEventListener("click", () => refreshExtensionUpdate(true));
    for (const link of [extensionUpdateLaunch, extensionUpdateDownload]) {
      link.addEventListener("click", event => {
        if (isBusy() || extensionUpdateChecking) event.preventDefault();
      });
    }
    return {
      refresh: refreshExtensionUpdate,
      syncBusy() { extensionUpdateCheck.disabled = isBusy() || extensionUpdateChecking; }
    };
  }
  return { markup, attach };
})();

if (typeof module !== "undefined") module.exports = SegretarioUpdatePanel;
