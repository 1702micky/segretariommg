"use strict";

// Render locally at 4 pixels per PDF point, including fractions and Unicode notes.
globalThis.SegretarioMedicineSheet = (() => {
  const hours = [6, 8, 12, 16, 19, 22].map(h => "h " + h);
  const headings = ["Farmaco", ...hours, "Note"];
  const widths = [163, 40, 40, 40, 40, 40, 40, 156];
  const pt = mm => mm * 72 / 25.4;
  const scale = 4;
  const width = pt(210), height = pt(148);
  const bottom = height - 18;
  const font = (col, size) => (col === 7 ? "" : "bold ") +
    (col === 0 || col === 7 ? size : size * 1.2) + "px Arial";

  function wrap(ctx, text, max) {
    const lines = [];
    for (const paragraph of text.split(/\r?\n/)) {
      let line = "";
      for (const word of paragraph.trim().split(/\s+/)) {
        if (line && ctx.measureText(line + " " + word).width > max) {
          lines.push(line);
          line = "";
        }
        if (line) line += " ";
        for (const ch of word) {
          if (ctx.measureText(line + ch).width > max) {
            lines.push(line);
            line = "";
          }
          line += ch;
        }
      }
      lines.push(line);
    }
    return lines;
  }

  function create(rows, format, patientName) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    ctx.textBaseline = "middle";
    const printDate = new Date().toLocaleDateString("it-IT", {day:"2-digit", month:"2-digit", year:"numeric"});
    ctx.font = "bold 12px Arial";
    const patientLines = wrap(ctx, "Paziente: " + (patientName || "____________________________"), width - 190);
    const top = 65 + 15 * patientLines.length;
    const available = bottom - top;

    // Measure wrapped names and notes at each candidate size. Doses stay on one line.
    function layout(size) {
      const leading = size * 1.3;
      let used = 0;
      const lines = [];
      for (const row of rows) {
        const cells = row.map((value, i) => {
          if (i > 0 && i < 7) return [value];
          ctx.font = font(i, size);
          return wrap(ctx, value, widths[i] - 10);
        });
        const minHeight = leading * Math.max(cells[0].length, cells[7].length) + size * 0.2;
        used += minHeight;
        if (used > available) return null;
        lines.push({cells, minHeight});
      }
      return {lines, leading, size, extra:(available - used) / rows.length};
    }

    // Keep the original type size whenever tightening the vertical padding suffices.
    let fit = layout(10);
    if (!fit) {
      let low = 0, high = 10;
      for (let step = 0; step < 14; step++) {
        const mid = (low + high) / 2;
        const candidate = layout(mid);
        if (candidate) {
          fit = candidate;
          low = mid;
        } else high = mid;
      }
    }
    if (!fit) throw new Error("Troppo testo per una facciata. Abbrevia le note.");
    let smallText = fit.size < 8;

    function draw(cells, y, h, fill, header = false) {
      let x = 18;
      cells.forEach((lines, i) => {
        const w = widths[i], left = i === 0 || i === 7;
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#73808a";
        ctx.lineWidth = Math.min(0.6, fit.size * 0.09);
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = "#142638";
        ctx.font = header ? "bold 11px Arial" : font(i, fit.size);
        if (!header && !left && ctx.measureText(lines[0]).width > w - 4) {
          const adjusted = fit.size * (w - 4) / ctx.measureText(lines[0]).width;
          ctx.font = font(i, adjusted);
          if (adjusted * 1.2 < 8) smallText = true;
        }
        ctx.textAlign = left ? "left" : "center";
        lines.forEach((line, n) => ctx.fillText(line, x + (left ? 5 : w / 2),
          y + h / 2 + (n - (lines.length - 1) / 2) * fit.leading));
        x += w;
      });
    }

    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width + 1, height + 1);
    ctx.fillStyle = "#142638";
    ctx.font = "bold 15px Arial";
    ctx.textAlign = "left";
    ctx.fillText("Prospetto farmaci", 18, 26);
    ctx.font = "10px Arial";
    ctx.textAlign = "right";
    ctx.fillText("Compresse per orario", width - 18, 26);
    ctx.font = "bold 12px Arial";
    ctx.fillText("Data di stampa: " + printDate, width - 18, 45);
    ctx.textAlign = "left";
    patientLines.forEach((line, i) => ctx.fillText(line, 18, 45 + 15 * i));
    draw(headings.map(h => [h]), top - 24, 24, "#dce8ee", true);
    let y = top;
    fit.lines.forEach(({cells, minHeight}, n) => {
      const h = minHeight + fit.extra;
      draw(cells, y, h, n % 2 ? "#f3f6f8" : "#ffffff");
      y += h;
    });
    const image = Uint8Array.from(atob(canvas.toDataURL("image/jpeg", 0.96).split(",")[1]), c => c.charCodeAt(0));
    return {blob:pdf(image, canvas.width, canvas.height, format), smallText};
  }

  // One JPEG per page. PDF coordinates start at the bottom left.
  function pdf(image, pixelsX, pixelsY, format) {
    const paperHeight = format === "A5" ? height : pt(297);
    // Rotate clockwise around the image origin, then anchor it at the top centre.
    // The rotated footprint is 148 x 210 mm, with 31 mm on each side of the A4.
    const transform = format === "A4-A5-verticale"
      ? [0, -width, height, 0, (width - height) / 2, paperHeight]
      : [width, 0, 0, height, 0, paperHeight - height];
    const parts = [], offsets = [0];
    let length = 0;
    function write(part) {
      parts.push(part);
      length += part.length; // ASCII strings or raw JPEG bytes
    }
    function object(id, dict, stream) {
      offsets[id] = length;
      write(id + " 0 obj\n<< " + dict);
      if (stream) {
        write(" /Length " + stream.length + " >>\nstream\n");
        write(stream);
        write("\nendstream");
      } else write(" >>");
      write("\nendobj\n");
    }
    write("%PDF-1.4\n");
    object(1, "/Type /Catalog /Pages 2 0 R");
    object(2, "/Type /Pages /Count 1 /Kids [3 0 R]");
    object(3, "/Type /Page /Parent 2 0 R /MediaBox [0 0 " + width + " " + paperHeight +
      "] /Resources << /XObject << /Sheet 4 0 R >> >> /Contents 5 0 R");
    object(4, "/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Width " +
      pixelsX + " /Height " + pixelsY, image);
    object(5, "", "q " + transform.join(" ") + " cm /Sheet Do Q");
    const start = length;
    write("xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
    for (const offset of offsets.slice(1)) write(String(offset).padStart(10,"0") + " 00000 n \n");
    write("trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF");
    return new Blob(parts, {type:"application/pdf"});
  }
  return {hours, create};
})();
