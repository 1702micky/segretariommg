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
  const font = (col, header) => header ? "bold 11px Arial" :
    col === 0 ? "bold 10px Arial" : col === 7 ? "10px Arial" : "bold 12px Arial";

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

  function create(rows, a4, patientName) {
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
    const pages = [[]];
    let remaining = bottom - top;
    for (const row of rows) {
      const cells = row.map((value, i) => {
        ctx.font = font(i);
        if (i > 0 && i < 7 && ctx.measureText(value).width > widths[i] - 4)
          throw new Error("Abbrevia la dose di " + row[0] + " alle " + headings[i] + " o usa le note.");
        return wrap(ctx, value, widths[i] - (i === 0 || i === 7 ? 10 : 4));
      });
      const size = Math.max(26, 13 * Math.max(...cells.map(lines => lines.length)) + 10);
      if (size > bottom - top) throw new Error("Riga troppo lunga per il foglio. Abbrevia le note.");
      if (size > remaining) {
        pages.push([]);
        remaining = bottom - top;
      }
      pages.at(-1).push({cells, size});
      remaining -= size;
    }

    function draw(cells, y, h, fill, header = false) {
      let x = 18;
      cells.forEach((lines, i) => {
        const w = widths[i], left = i === 0 || i === 7;
        ctx.fillStyle = fill;
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#73808a";
        ctx.lineWidth = 0.6;
        ctx.strokeRect(x, y, w, h);
        ctx.fillStyle = "#142638";
        ctx.font = font(i, header);
        ctx.textAlign = left ? "left" : "center";
        lines.forEach((line, n) => ctx.fillText(line, x + (left ? 5 : w / 2),
          y + h / 2 + (n - (lines.length - 1) / 2) * 13));
        x += w;
      });
    }

    const images = pages.map((page, index) => {
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width + 1, height + 1);
      ctx.fillStyle = "#142638";
      ctx.font = "bold 15px Arial";
      ctx.textAlign = "left";
      ctx.fillText("Prospetto farmaci", 18, 26);
      ctx.font = "10px Arial";
      ctx.textAlign = "right";
      ctx.fillText("Compresse per orario    ·    " + (index + 1) + " / " + pages.length, width - 18, 26);
      ctx.font = "bold 12px Arial";
      ctx.fillText("Data di stampa: " + printDate, width - 18, 45);
      ctx.textAlign = "left";
      patientLines.forEach((line, i) => ctx.fillText(line, 18, 45 + 15 * i));
      draw(headings.map(h => [h]), top - 24, 24, "#dce8ee", true);
      const extra = (bottom - top - page.reduce((sum, r) => sum + r.size, 0)) / page.length;
      let y = top;
      page.forEach(({cells, size}, n) => {
        draw(cells, y, size + extra, n % 2 ? "#f3f6f8" : "#ffffff");
        y += size + extra;
      });
      return Uint8Array.from(atob(canvas.toDataURL("image/jpeg", 0.96).split(",")[1]), c => c.charCodeAt(0));
    });
    return pdf(images, canvas.width, canvas.height, a4 ? pt(297) : height);
  }

  // One JPEG per page. PDF coordinates start at the bottom left.
  function pdf(images, pixelsX, pixelsY, paperHeight) {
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
    const kids = images.map((_, i) => (3 + 3*i) + " 0 R").join(" ");
    object(2, "/Type /Pages /Count " + images.length + " /Kids [" + kids + "]");
    images.forEach((image, i) => {
      const id = 3 + 3*i;
      object(id, "/Type /Page /Parent 2 0 R /MediaBox [0 0 " + width + " " + paperHeight +
        "] /Resources << /XObject << /Sheet " + (id+1) + " 0 R >> >> /Contents " + (id+2) + " 0 R");
      object(id+1, "/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Width " +
        pixelsX + " /Height " + pixelsY, image);
      object(id+2, "", "q " + width + " 0 0 " + height + " 0 " + (paperHeight-height) + " cm /Sheet Do Q");
    });
    const start = length;
    write("xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
    for (const offset of offsets.slice(1)) write(String(offset).padStart(10,"0") + " 00000 n \n");
    write("trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + start + "\n%%EOF");
    return new Blob(parts, {type:"application/pdf"});
  }
  return {hours, create};
})();
