const SegretarioPanelPosition = (() => {
  "use strict";

  function attach({ host, header, launcher, showPanel }) {
    let dragging = false;
    let dragSource = null;
    let offsetX = 0;
    let offsetY = 0;
    let dragStartX = 0;
    let dragStartY = 0;
    let suppressLauncherClick = false;

    function clampHostPosition(left, top) {
      const rect = host.getBoundingClientRect();
      const maxLeft = Math.max(0, window.innerWidth - Math.max(40, rect.width));
      const maxTop = Math.max(0, window.innerHeight - Math.max(40, rect.height));

      return {
        left: Math.min(Math.max(0, left), maxLeft),
        top: Math.min(Math.max(0, top), maxTop)
      };
    }

    function applyHostPosition(left, top) {
      const p = clampHostPosition(left, top);
      host.style.right = "auto";
      host.style.left = `${p.left}px`;
      host.style.top = `${p.top}px`;
    }

    async function saveHostPosition() {
      const rect = host.getBoundingClientRect();
      try {
        await chrome.storage.local.set({
          segretarioMmgPosition: {
            left: Math.round(rect.left),
            top: Math.round(rect.top)
          }
        });
      } catch {}
    }

    async function restoreHostPosition() {
      try {
        const data = await chrome.storage.local.get("segretarioMmgPosition");
        const p = data?.segretarioMmgPosition;

        if (Number.isFinite(p?.left) && Number.isFinite(p?.top)) {
          applyHostPosition(p.left, p.top);
        }
      } catch {}
    }

    function beginDrag(event, source) {
      if (source === "header" && event.target.closest(".close")) return;
      if (event.button !== 0) return;

      dragging = true;
      dragSource = source;

      const rect = host.getBoundingClientRect();
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      dragStartX = event.clientX;
      dragStartY = event.clientY;

      event.preventDefault();
    }

    header.addEventListener("mousedown", event => beginDrag(event, "header"));
    launcher.addEventListener("mousedown", event => beginDrag(event, "launcher"));

    window.addEventListener("mousemove", event => {
      if (!dragging) return;

      applyHostPosition(
        event.clientX - offsetX,
        event.clientY - offsetY
      );

      if (
        dragSource === "launcher" &&
        Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY) > 4
      ) {
        suppressLauncherClick = true;
      }
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      dragSource = null;
      saveHostPosition();
    });

    // Sostituisce il click semplice precedente: un vero click apre,
    // un trascinamento sposta soltanto il pulsante.
    launcher.addEventListener("click", event => {
      if (suppressLauncherClick) {
        suppressLauncherClick = false;
        event.preventDefault();
        return;
      }

      showPanel();
    });

    window.addEventListener("resize", () => {
      const rect = host.getBoundingClientRect();
      applyHostPosition(rect.left, rect.top);
    });

    return Object.freeze({ restore: restoreHostPosition });
  }

  return Object.freeze({ attach });
})();
