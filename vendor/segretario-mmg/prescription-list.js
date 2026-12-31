"use strict";

  // ============================================================
  // v0.15.35 - PRESCRIZIONE ESAMI DA LISTA
  // Terza pipeline indipendente dagli esiti.
  // - testo incollato: Qwen estrae gli esami richiesti;
  // - PDF/JPEG/PNG: Qwen Vision lavora direttamente sull'immagine e riconosce
  //   le X/spunte, senza passare da PaddleOCR o dal text layer del PDF;
  // - il catalogo locale resta il vincolo finale;
  // - la scrittura usa solo il form Accertamenti e non preme mai Ricette.
  // ============================================================

  const PRESCRIPTION_LIST_SCHEMA = {
    type: "object",
    properties: {
      i: {
        type: "array",
        items: {
          type: "array",
          prefixItems: [
            { type: "string" },
            { type: "string" }
          ],
          minItems: 2,
          maxItems: 2
        }
      },
      u: {
        type: "array",
        items: {
          type: "array",
          prefixItems: [
            { type: "string" },
            { type: "string" }
          ],
          minItems: 2,
          maxItems: 2
        }
      }
    },
    required: ["i", "u"]
  };

  function expandPrescriptionListPayload(parsed) {
    const p = parsed && typeof parsed === "object" ? parsed : {};
    return {
      items: Array.isArray(p.i)
        ? p.i.map(row => ({
            raw_label: String(row?.[0] || "").trim(),
            evidence: String(row?.[1] || "").trim()
          })).filter(x => x.raw_label)
        : [],
      uncertain: Array.isArray(p.u)
        ? p.u.map(row => ({
            text: String(row?.[0] || "").trim(),
            reason: String(row?.[1] || "").trim()
          })).filter(x => x.text || x.reason)
        : []
    };
  }

  function mergePrescriptionListPayloads(payloads) {
    const items = [];
    const uncertain = [];
    const seen = new Set();

    for (const payload of payloads || []) {
      for (const item of payload?.items || []) {
        const key = normalizeExamName(item?.raw_label || "");
        if (!key || seen.has(key)) continue;
        seen.add(key);
        items.push({ ...item });
      }
      uncertain.push(...(payload?.uncertain || []));
    }

    return { items, uncertain };
  }

  function prescriptionSelectionSupported(label, sourceText, selective) {
    const wanted = normalizeExamName(label);
    if (!wanted) return false;
    const segments = String(sourceText || '').split(/\r?\n|;|\t+/).flatMap(line => line.split(/(?=\[[ xX]\]|[☐☑☒□✓✔])/));
    return segments.some(segment => {
      const marked = /^\s*(?:\[[xX]\]|[☑☒✓✔]|[xX]\s)/.test(segment);
      if (selective && !marked) return false;
      const normalized = normalizeExamName(segment.replace(/^\s*(?:\[[ xX]\]|[☐☑☒□✓✔]|[xX]\s)/, ''));
      return (` ${normalized} `).includes(` ${wanted} `);
    });
  }

  function prescriptionLabelSupportedByText(label, sourceText) {
    const source = normalizeExamName(sourceText || "");
    const wanted = normalizeExamName(label || "");
    if (!source || !wanted) return false;
    if (source.includes(wanted)) return true;

    const tokens = significantTokens(wanted).filter(t => t.length >= 2);
    if (!tokens.length) return false;
    const matched = tokens.filter(t => source.includes(t)).length;
    return matched >= Math.min(2, tokens.length) && matched / tokens.length >= 0.6;
  }

  function splitPrescriptionAnalysisText(sourceText, maxChars = 900) {
    const text=String(sourceText || '').trim(), parts=[];
    let current='', depth=0;
    for(let index=0;index<text.length;index++) {
      const char=text[index];
      if('(['.includes(char)) depth++;
      if(')]'.includes(char)) depth=Math.max(0,depth-1);
      if(!depth && /[\n;,]/.test(char) && !(char===',' && /\d/.test(text[index-1]||'') && /\d/.test(text[index+1]||''))) {if(current.trim()) parts.push(current.trim());current='';}
      else current+=char;
    }
    if(current.trim()) parts.push(current.trim());
    const chunks=[];current='';let count=0;
    for(const part of parts) {
      if(current && (current.length+part.length+1>maxChars || count>=24)) {chunks.push(current);current='';count=0;}
      current+=(current?'\n':'')+part;count++;
    }
    if(current) chunks.push(current);
    return chunks;
  }

  async function extractPrescriptionListWithQwenText(sourceText, progressCallback = null) {
    const text=String(sourceText || '').trim();
    if(!text) return {items:[],uncertain:[]};
    const selective=/[\u2610\u2611\u2612\u25a1\u2713\u2714\u2717\u2718]|\[[ xX]\]|^\s*[xX]\s+/m.test(text);
    const resolvesOne = line => {
      const match = resolvePrescriptionListItems([{raw_label:line}]);
      return match.resolved.length === 1 && match.uncertain.length === 0;
    };
    const plainLines = !selective && splitPrescriptionAnalysisText(text)
      .flatMap(chunk => chunk.split('\n'))
      .map(part => part.replace(/^(?:[-–—•]\s+)+/u, '').trim())
      .filter(Boolean)
      .flatMap(part => {
        if (preferredPrescriptionCatalogEntry(part)) return [part];
        // Prefer visible separators, then try compact ones such as PSA-ALT.
        // Keep D-Dimero and catalog names with an internal slash intact.
        const spaced = part.split(/\s+[-–—/+&|]\s+|\s+ed?\s+/iu).map(side => side.trim()).filter(Boolean);
        const sides = spaced.flatMap(group => {
          const compact = group.split(/[-–—]/u).map(side => side.trim()).filter(Boolean);
          return compact.length > 1 && compact.every(resolvesOne) ? compact : [group];
        });
        return sides.length > 1 && sides.every(resolvesOne) ? sides : [part];
      });
    if (plainLines && ((plainLines.length > 1 && plainLines.every(resolvesOne)) ||
        (plainLines.length === 1 && /^(?:s )?(?:bilirubina|bilirubinemia|bili|bil)\b/i.test(plainLines[0]) &&
          preferredPrescriptionCatalogEntry(plainLines[0])?.code==="90.10.5_3") ||
        (plainLines.length === 1 && prescriptionUrineCulture(plainLines[0]) !== null && !/[,;+]/.test(plainLines[0])))) {
      progressCallback?.({phase:'prescription_qwen_done',count:plainLines.length});
      return {items:plainLines.map(raw_label=>({raw_label,evidence:raw_label})),uncertain:[]};
    }
    const items=[], uncertain=[];
    // Una riga già identificata resta intera anche se altre richiedono l'IA.
    const chunks=splitPrescriptionAnalysisText(text).map(chunk=>{
      if (selective) return chunk;
      return chunk.split('\n').filter(line=>{
        if (!/^(?:s )?(?:bilirubina|bilirubinemia|bili|bil)\b/i.test(line) ||
            preferredPrescriptionCatalogEntry(line)?.code!=="90.10.5_3") return true;
        items.push({raw_label:line,evidence:line});
        return false;
      }).join('\n');
    }).filter(Boolean);
    let activeBatch=0;
    const read=async(chunk,depth=0)=>{
      try {
        return await extractPrescriptionListTextBatch(chunk,info=>progressCallback?.({...info,current:activeBatch+1,total:chunks.length}),selective);
      } catch(error) {
        if(depth>=3 || !/JSON|tronc|incomplet/i.test(String(error?.message || error))) throw error;
        const smaller=splitPrescriptionAnalysisText(chunk,Math.max(1,Math.floor(chunk.length/2)));
        if(smaller.length<2) throw error;
        const combined={items:[],uncertain:[]};
        for(const part of smaller){const result=await read(part,depth+1);combined.items.push(...result.items);combined.uncertain.push(...result.uncertain);}
        return combined;
      }
    };
    for(let i=0;i<chunks.length;i++) {
      activeBatch=i;
      progressCallback?.({phase:'prescription_qwen_start',source:'text',current:i+1,total:chunks.length});
      let result;
      try {result=await read(chunks[i]);}
      catch(error){throw new Error(`Analisi lista interrotta al blocco ${i+1}/${chunks.length}: ${error?.message || error}. La lista non e stata completata: nessun inserimento avviato.`);}
      items.push(...result.items);uncertain.push(...result.uncertain);
    }
    progressCallback?.({phase:'prescription_qwen_done',count:items.length});
    return {items,uncertain};
  }

  async function extractPrescriptionListTextBatch(sourceText, progressCallback = null, selective = false) {
    const text = String(sourceText || "").trim();
    if (!text) return { items: [], uncertain: [] };

    const system = `
Sei un assistente locale che deve leggere una LISTA DI ESAMI da prescrivere.
NON fare diagnosi e NON aggiungere esami non presenti.

REGOLE:
- restituisci una voce per ogni esame realmente richiesto;
- raw_label deve essere il nome/abbreviazione COME compare nel testo, non una tua traduzione;
- se il testo e' una semplice lista senza caselle/spunte, considera richieste tutte le voci della lista;
- se invece compaiono checkbox, X, croci, spunte o indicatori selettivi, includi SOLO le voci chiaramente selezionate;
- separa esami diversi anche se sono sulla stessa riga;
- NON espandere profili o pannelli in esami che non sono esplicitamente scritti;
- non trasformare CMV, HIV, HBV, HCV, Toxoplasma ecc. in nomi diversi: conserva la dicitura originale;
- titoli, note cliniche, date, firme e istruzioni non sono esami;
- se non sei certo che una voce sia richiesta, mettila in u e NON in i.

Output compatto:
- i = [[raw_label,evidence], ...]
- u = [[testo,motivo], ...]
`;

    progressCallback?.({ phase: "prescription_qwen_start", source: "text" });
    const content = await ollamaChat(
      [
        { role: "system", content: system + (selective ? "\nLa lista completa contiene marcature selettive: anche in questo frammento includi SOLO voci esplicitamente selezionate." : "") },
        { role: "user", content: text }
      ],
      info => progressCallback?.({ phase: "prescription_qwen_stream", chars: info?.chars || 0 }),
      1800,
      PRESCRIPTION_LIST_SCHEMA
    );

    const payload = expandPrescriptionListPayload(extractJSONObject(content));
    const filtered = [];
    const uncertain = [...payload.uncertain];

    for (const item of payload.items) {
      if (prescriptionSelectionSupported(item.raw_label, text, selective || /\[[ xX]\]|[☐☑☒□✓✔]/.test(text))) {
        filtered.push(item);
      } else {
        uncertain.push({
          text: item.raw_label,
          reason: "Nome o marcatura di selezione non confermati sulla stessa voce del testo"
        });
      }
    }

    progressCallback?.({ phase: "prescription_qwen_done", count: filtered.length });
    return { items: filtered, uncertain };
  }

  async function extractPrescriptionListWithQwenVision(imageBase64, label, progressCallback = null) {
    const prompt = `
Analizza VISIVAMENTE questa pagina che contiene una lista/richiesta di esami medici.
Devi identificare SOLO gli esami effettivamente richiesti.

REGOLA FONDAMENTALE PER LE LISTE CON CASELLE:
- osserva anche segni grafici/manoscritti: X, croci, spunte, cerchi, barrature o marcature vicino alla voce;
- se la pagina contiene molte voci e solo alcune sono marcate, restituisci SOLO quelle chiaramente marcate;
- una casella vuota o una voce non marcata NON deve essere inclusa;
- se un segno e' ambiguo, metti la voce in u, non in i.

SE INVECE la pagina e' una semplice richiesta breve senza checkbox/segni selettivi, considera richieste le voci esplicitamente elencate.

ALTRE REGOLE:
- raw_label deve riprodurre il nome/abbreviazione visibile della voce, senza reinterpretarlo;
- NON inventare esami e NON espandere profili in componenti non visibili;
- ignora intestazioni, dati anagrafici, note, firme, codici amministrativi non associati a un esame;
- separa esami distinti;
- evidence deve descrivere brevemente perche' la voce e' stata considerata selezionata (es. "X a sinistra della riga").

Output JSON compatto:
- i = [[raw_label,evidence], ...]
- u = [[testo,motivo], ...]
`;

    progressCallback?.({ phase: "prescription_vision_start", label });
    const content = await ollamaChat(
      [{ role: "user", content: prompt, images: [imageBase64] }],
      info => progressCallback?.({
        phase: "prescription_vision_stream",
        label,
        chars: info?.chars || 0
      }),
      1800,
      PRESCRIPTION_LIST_SCHEMA
    );

    const payload = expandPrescriptionListPayload(extractJSONObject(content));
    // Independent visual verification of each proposed row; unknown/empty never passes.
    if (payload.items.length) {
      const schema = {type:'object',properties:{rows:{type:'array',items:{type:'object',properties:{index:{type:'integer',enum:payload.items.map((_,index)=>index)},label:{type:'string'},marker:{type:'string',enum:['checked','plain','empty','uncertain']}},required:['index','label','marker'],additionalProperties:false}}},required:['rows'],additionalProperties:false};
      const verification = extractJSONObject(await ollamaChat([{role:'user',images:[imageBase64],content:
        'Verifica sulla immagine originale ogni voce candidata. Non fidarti della prima lettura. Restituisci una riga per ogni candidato, con index UGUALE all indice del candidato fornito (non la posizione nella pagina), label originale e marker. Se ci sono caselle: marker="checked" SOLO con spunta o X sulla stessa voce. Casella vuota: marker="empty". Segno ambiguo o voce assente: marker="uncertain". Solo se tutta la pagina e una lista senza caselle usa marker="plain". Candidati:\n' + payload.items.map((item,index)=>`${index}: ${item.raw_label}`).join('\n')}],null,1800,schema));
      payload.items = payload.items.filter((item,index) => {
        const matches = (verification.rows || []).filter(row=>row.index === index);
        const row = matches.length === 1 ? matches[0] : null;
        const accepted = row && ['checked','plain'].includes(row.marker) && normalizeExamName(row.label) === normalizeExamName(item.raw_label);
        if (!accepted) payload.uncertain.push({text:item.raw_label,reason:'Selezione visiva non confermata nella seconda verifica della riga.'});
        return accepted;
      });
    }
    progressCallback?.({ phase: "prescription_vision_done", label, count: payload.items.length });
    return payload;
  }

  async function extractPrescriptionListFromFile(file, progressCallback = null) {
    if (!file) throw new Error("Carica prima un PDF/JPEG/PNG.");
    const lower = String(file.name || "").toLowerCase();
    const isPdf = file.type === "application/pdf" || lower.endsWith(".pdf");
    const isImage = /image\/(jpeg|png)/.test(file.type) || /\.(jpe?g|png)$/.test(lower);
    if (!isPdf && !isImage) throw new Error("Formato non supportato. Usa PDF, JPEG o PNG.");

    if (isImage) {
      const base64 = await imageFileToBase64(file);
      return await extractPrescriptionListWithQwenVision(
        base64,
        file.name || "immagine",
        progressCallback
      );
    }

    return withLocalPdf(file, async pdf => {
      if (pdf.numPages > CONFIG.pdfVisionMaxPages) {
        throw new Error(`PDF di ${pdf.numPages} pagine; limite IA Vision ${CONFIG.pdfVisionMaxPages}.`);
      }

      const payloads = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        progressCallback?.({ phase: "prescription_pdf_page", current: pageNumber, total: pdf.numPages });
        const page = await pdf.getPage(pageNumber);
        const imageBase64 = await renderPdfPageToBase64(page);
        payloads.push(
          await extractPrescriptionListWithQwenVision(
            imageBase64,
            `pagina ${pageNumber}/${pdf.numPages}`,
            progressCallback
          )
        );
      }

      return mergePrescriptionListPayloads(payloads);
    });
  }

  function buildPrescriptionDecisionContext(rawItems) {
    const labels = (rawItems || []).map(x => sanitizeCreationCatalogAlias(x?.raw_label || "")).filter(Boolean);
    const joined = labels.join("\n");
    const n = normalizeExamName(joined);

    const hasHbsAg = labels.some(label => {
      const marker = normalizeExamName(label);
      return !/ANTI\s*HBS|HBSAB|ANTICORPI\s+HBS/.test(marker) &&
        (/\bHBSAG\b/.test(marker) || /(?:^|\s)HBS(?:\s|$)/.test(marker) || marker.includes("ANTIGENE HBS"));
    });
    const hasAntiHbs = /ANTI\s*HBS|HBSAB|ANTICORPI\s+HBS/.test(n);
    const hasAntiHbc = /ANTI\s*HBC|HBC\s*AB|ANTICORPI\s+HBC/.test(n) ||
      (/ANTI CORE/.test(n) && /\bHBV\b|EPAT(?:ITE)? B/.test(n));
    const markerCount = [hasHbsAg, hasAntiHbs, hasAntiHbc].filter(Boolean).length;
    const hbvProfile =
      /HBV.*(?:REFLEX|PROFIL|COMPLET)|EPATITE B.*(?:REFLEX|PROFIL|COMPLET)/.test(n) ||
      markerCount >= 2 || hasAntiHbc;

    return {
      ...buildUnprescribedDecisionContext(joined, []),
      hbvProfile,
      hbv: { hasHbsAg, hasAntiHbs, hasAntiHbc }
    };
  }

  function directCatalogCodeFromPrescriptionLabel(label) {
    const raw = String(label || "").toUpperCase();
    if (!raw) return null;

    // Se l'utente incolla direttamente un codice del catalogo, usalo.
    const candidates = labCatalog
      .filter(entry => {
        const code = String(entry?.code || "").toUpperCase().trim();
        if (!code || code.length < 4) return false;
        const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`(^|[^A-Z0-9_.-])${escaped}([^A-Z0-9_.-]|$)`, "i").test(raw);
      });

    return candidates.length === 1 ? candidates[0] : null;
  }

  function prescriptionUrineCulture(label) {
    const text=normalizeExamName(String(label || "").replace(/['’‘ʼ]/g," "));
    const short=/^(?:(?:TEST|ESAME) )?(?:URINO|URO) ?C[OU]LTURA\b/;
    const full=/^(?:ESAME COLTURALE|(?:ESAME DI )?COLTURA) (?:(?:DELLA|DELLE|DELL|DI) )?URIN[AE]\b/;
    const base=short.exec(text) || full.exec(text);
    if (!base) return null;
    // Conserva tutte le specifiche dopo il nome, anche se non sono nel catalogo.
    return text.slice(base[0].length).trim().replace(/^(?:URINOCOLTURA|UROCOLTURA)\b/,"").trim()
      .replace(/^DA /,"");
  }

  function preferredPrescriptionCatalogEntry(label, context = {}) {
    const raw = sanitizeCreationCatalogAlias(label);
    const n = normalizeExamName(raw);
    if (!n) return null;

    if (/^(?:ELETTROFORESI (?:DELLE PROTEINE(?: SIEROPROTEINE)?|PROTEICA)(?: S)?|PROTIDOGRAMMA)$/.test(n)) {
      return findCatalogEntryByCode("90.38.4_0");
    }
    if (/^(?:ACTH|CORTICOTROPINA(?: ACTH)?)(?: MATTINO| P)?$/.test(n)) {
      return findCatalogEntryByCode("90.15.2_2");
    }
    if (n === "PCR" || n === "PROTEINA C REATTIVA") {
      return findCatalogEntryByCode("90.72.3_2");
    }
    if (/^CATECOLAMINE (?:PLASMATICHE|PLASMA|P)$/.test(n)) {
      return findCatalogEntryByCode("CATEPLA");
    }
    if (/^CATECOLAMINE (?:URINARIE|URINE|U)$/.test(n)) {
      return findCatalogEntryByCode("CATE");
    }
    if (/^(?:S )?(?:BILIRUBINA|BILIRUBINEMIA|BILI|BIL)(?: TOT(?:ALE|ALI)?)?(?: (?:E )?(?:FRAZ(?:IONATA|IONI)?(?: DIRETTA ED? INDIRETTA)?|DIRETTA(?: ED? INDIRETTA)?))?(?: REFLEX)?(?: S| SIERICA| EMATICA| SANGUE| PLASMATICA)?$/.test(n)
        && !/^(?:BIL|BILI)$/.test(n) && (!/\bDIRETTA\b/.test(n) || /\bTOT(?:ALE)?\b/.test(n))) return findCatalogEntryByCode("90.10.5_3");
    if (/^(?:PROTEINURIA|PROTEINE URINE)(?: DELLE)? 24 ?(?:H|ORE)$/.test(n)) return findCatalogEntryByCode("90.38.5_4");
    if (/^CORTISOLO (?:URINARIO|URINE|U)(?: DELLE)? 24 ?(?:H|ORE)$/.test(n)) return findCatalogEntryByCode("90.15.3_4");
    if (/^(?:ESAME COLTURALE ESSUDATO|TAMPONE) AURICOLARE (DX|DESTRO|SX|SINISTRO)$/.test(n))
      return findCatalogEntryByCode(/ (DX|DESTRO)$/.test(n) ? "90.93.8_2" : "90.93.8_3");
    const direct = directCatalogCodeFromPrescriptionLabel(raw);
    if (direct) return direct;
    // La descrizione comune del catalogo non distingue le modalità di raccolta.
    const culture = prescriptionUrineCulture(label);
    if (culture !== null) {
      const codes = new Map([
        ["","90.94.2_5"], ["MITTO INTERMEDIO","90.94.2_5"],
        ["NEFROSTOMIA DESTRA","90.94.2_2"], ["NEFROSTOMIA DX","90.94.2_2"],
        ["NEFROSTOMIA SINISTRA","90.94.2_6"], ["NEFROSTOMIA SX","90.94.2_6"],
        ["CATETERE A PERMANENZA","90.94.2_3"], ["CATETERISMO SINGOLO","90.94.2_4"],
        ["PEDIATRICA","90.94.2_8"]
      ]);
      const code=codes.get(culture);
      return code ? findCatalogEntryByCode(code) : null;
    }
    const immunoglobulin = n.match(/^IMMUNOGLOBULINE IG([AGM])(?: ([SU]))?$/);
    if (immunoglobulin) {
      const codes = {
        "A U":"90.69.4_2", "G U":"90.69.4_3", "M U":"90.69.4_4",
        "M S":"90.69.4_5", "G S":"90.69.4_6", "A S":"90.69.4_7"
      };
      return findCatalogEntryByCode(codes[`${immunoglobulin[1]} ${immunoglobulin[2] || "S"}`]);
    }
    const subclass = n.match(/^IGG SOTTOCLASSI SOTTOCLASSE IGG ?([1-4])(?: S)?$/);
    if (subclass) return findCatalogEntryByCode(`90.68.4_${Number(subclass[1])+1}`);
    if (/^IMMUNOFENOTIPIZZAZIONE LEUCO LINFOCITARIA(?: FINO A 8 ANTIGENI)?$/.test(n)) {
      return findCatalogEntryByCode("91.47.C_2");
    }
    const reviewedAliases = {
  "Colesterolo LDL": "90.13.C_0",
  "PSA totale": "90.56.9_0",
  "PSA libero": "90.56.9_0",
  "Bilirubina totale": "90.10.5_3",
  "Bilirubina reflex": "90.10.5_3",
  "Elettroforesi dell'emoglobina": "90.66.7_2",
  "Emoglobina A2 (HbA2)": "90.66.7_2",
  "Emoglobina fetale (HbF)": "90.66.7_2",
  "HbA2": "90.66.7_2",
  "HbF": "90.66.7_2",
  "Folati (acido folico)": "90.23.2_2",
  "Folati": "90.23.2_2",
  "Anticorpi anti-tireoperossidasi (anti-TPO)": "90.51.4_0",
  "Anti-TPO": "90.51.4_0",
  "Troponina cardiaca": "90.82.3_0",
  "Immunoglobuline IgA totali": "90.69.4_7",
  "Anticorpi antinucleo (ANA)": "90.52.4_0",
  "Anticorpi anti-EBV VCA IgM": "91.21.6_0",
  "Anticorpi anti-EBV VCA IgG": "91.21.6_0",
  "Anticorpi anti-EBNA IgG": "91.21.6_0",
  "Pepsinogeno I": "90.38.M_0",
  "Pepsinogeno II": "90.38.N_0",
  "Vitamina E (alfa-tocoferolo)": "90.45.2_3",
  "Osmolalità sierica": "90.34.7_2",
  "Bicarbonati sierici": "90.10.2_2",
  "IgG4 sieriche": "90.68.4_5",
  "G6PD": "90.27.2_0",
  "G6PD (glucosio-6-fosfato deidrogenasi)": "90.27.2_0",
  "Anticorpi anticardiolipina IgG": "90.47.5_2",
  "Anticorpi anticardiolipina IgM": "90.47.5_3",
  "Anticorpi anti-mitocondrio (AMA)": "90.52.1_0",
  "Anticorpi anti-LKM1": "90.51.5_0",
  "Anticorpi anti-SLA/LP": "90.52.5_13",
  "Anticorpi anti-GBM": "90.48.9_0",
  "Anticorpi anticentromero": "90.47.F_0",
  "Anticorpi anti-Jo-1": "90.47.7_0",
  "Anticorpi anti-Mi-2": "90.52.5_40",
  "DHEA-S": "90.17.2_0",
  "Androstenedione": "90.17.3_0",
  "17-OH progesterone": "90.01.2_0",
  "Tireoglobulina": "90.41.5_0",
  "Anticorpi anti-recettore dell'acetilcolina": "90.53.9_0",
  "Anticorpi anti-GAD65": "90.49.7_0",
  "Anticorpi anti-IA2": "90.52.5_12",
  "NSE (enolasi neurone-specifica)": "90.18.4_0",
  "HBV-DNA quantitativo": "91.16.B_0",
  "HCV-RNA quantitativo": "91.19.4_0"
};
    const reviewed=Object.entries(reviewedAliases).find(([alias])=>normalizeExamName(alias)===n);
    if(reviewed) return findCatalogEntryByCode(reviewed[1]);
    if (["EMOGRUPPO", "GRUPPO SANGUIGNO", "GRUPPO ABO", "GRUPPO AB0", "GRUPPO ABO E RH", "GRUPPO AB0 E RH", "EMOGRUPPO E RH"].includes(n)) return findCatalogEntryByCode("90.65.3_2");

    // Sinonimi operativi della sola lista di prescrizione: non reinterpretare
    // "albumina glicata" come HbA1c e non alterare i parser dei referti.
    if (/^(?:GLICEMIA|GLUCOSIO)(?: BASALE| A DIGIUNO)?$/.test(n)) {
      return findCatalogEntryByCode("90.27.1_2");
    }
    if (n === "GLICATA") return findCatalogEntryByCode("90.28.1_0");
    const routineSynonyms = {
      "ESTRADIOLO":"90.19.2_2", "ESTRADIOLO SIERICO":"90.19.2_2",
      "SODIO":"90.40.4_2", "POTASSIO":"90.37.4_2", "CLORO":"90.13.3_2",
      "MAGNESIO":"90.32.5_2", "MAGNESIO TOTALE":"90.32.5_2", "CALCIO":"90.11.4_2",
      "CALCIO TOTALE":"90.11.4_2", "CLORURO":"90.13.3_2", "UREA":"90.44.1_6",
      "RAME":"90.39.4_2", "ZINCO":"90.45.4_2", "ALBUMINA":"90.05.1_2",
      "ALBUMINA SIERICA":"90.05.1_2", "TELOPEPTIDE C TERMINALE DEL COLLAGENE TIPO 1 CTX SIERICO":"90.41.6_2",
      "EMOCROMO":"90.62.2_2", "EMOCROMO COMPLETO CON FORMULA":"90.62.2_2",
      "EMOCROMO COMPLETO":"90.62.2_2", "EMOCROMO CON FORMULA":"90.62.2_2",
      "TRANSFERRINA":"90.42.5_2", "LIPASI":"90.30.2_2", "PROLATTINA":"90.38.2_2",
      "MICROALBUMINURIA":"90.33.4_2", "PROTEINE TOTALI":"90.38.5_2",
      "PTH":"90.35.5_2", "PARATORMONE":"90.35.5_2", "FSH":"90.23.3_2",
      "LH":"90.32.3_2", "CPK":"90.15.4_2", "CK":"90.15.4_2",
      "CALCITONINA":"90.11.5_2", "TRIPTASI":"90.42.B_2", "GASTRINA":"90.26.1_2",
      "EMOCOLTURA":"90.94.1_2", "TOXO":"TOXOPAB",
      "CLEARANCE CREATININA":"90.16.4_0", "CLEARANCE DELLA CREATININA":"90.16.4_0",
      "CREATININA CLEARANCE":"90.16.4_0", "PROTEINURIA":"90.38.5_3",
      "PROTEINURIA SPOT":"90.38.5_3", "PROTEINE URINE":"90.38.5_3",
      "CORTISOLO SALIVARE MATTINO":"90.15.3_6", "CORTISOLO SALIVARE SERA":"90.15.3_7",
      "RENINA IN CLINOSTATISMO":"90.40.2_2", "RENINA IN ORTOSTATISMO":"90.40.2_3",
      "ALDOSTERONE IN CLINOSTATISMO":"90.05.3_2", "ALDOSTERONE IN ORTOSTATISMO":"90.05.3_3",
      "PTT": "90.76.1_0",
      "APTT": "90.76.1_0",
      "GOT": "90.09.2_0",
      "GPT": "90.04.5_0",
      "COLINESTERASI": "90.14.4_0",
      "CALCEMIA": "90.11.4_2",
      "FOSFOREMIA": "90.24.3_2",
      "FOSFATEMIA": "90.24.3_2",
      "MAGNESEMIA": "90.32.5_2",
      "KALIEMIA": "90.37.4_2",
      "KALEMIA": "90.37.4_2",
      "POTASSIEMIA": "90.37.4_2",
      "SODIEMIA": "90.40.4_2",
      "NATREMIA": "90.40.4_2",
      "NATRIEMIA": "90.40.4_2",
      "CLOREMIA": "90.13.3_2",
      "AZOTEMIA": "90.44.1_6",
      "URICEMIA": "90.43.5_2",
      "SIDEREMIA": "90.22.5_2",
      "ALP": "90.23.5_0",
      "ALP TOTALE": "90.23.5_0",
      "ALP OSSEA": "90.24.1_0",
      "FOSFATASI ALCALINA OSSEA": "90.24.1_0",
      "FOSFATASI ALCALINA TOTALE": "90.23.5_0"
    };
    if (routineSynonyms[n]) return findCatalogEntryByCode(routineSynonyms[n]);
    // La raccolta temporizzata deve essere esplicita. Non confondere urine
    // estemporanee, rapporti con creatinina e campioni delle 24 ore.
    const urinarySynonyms = {
      SODIURIA: ["90.40.4_3", "90.40.4_4"],
      NATRIURIA: ["90.40.4_3", "90.40.4_4"],
      KALIURIA: ["90.37.4_4", "90.37.4_3"],
      POTASSIURIA: ["90.37.4_4", "90.37.4_3"],
      FOSFATURIA: ["90.24.3_3", "90.24.3_4"],
      MAGNESIURIA: ["90.32.5_4", "90.32.5_5"],
      CLORURIA: ["90.13.3_3", "90.13.3_4"],
      URICOSURIA: ["90.43.5_3", "90.43.5_4"],
      CALCIURIA: [null, "90.11.4_3"]
    };
    const urinary = n.match(/^(\w+)(?: (24 ?H|24 ORE|DELLE 24 ?H|DELLE 24 ORE|SPOT|ESTEMPORANEA|SEMPLICE|NORMALE))?$/);
    if (urinary && urinarySynonyms[urinary[1]]) {
      const timed = /24/.test(urinary[2] || "");
      const code = urinarySynonyms[urinary[1]][timed ? 1 : 0];
      if (code) return findCatalogEntryByCode(code);
    }
    if (/^(?:ALANINA|ALANINO) AMINO\s*TRANSFERASI$/.test(n)) {
      return findCatalogEntryByCode("90.04.5_0");
    }
    if (/^(?:ASPARTATO|ASPARTICO) AMINO\s*TRANSFERASI$/.test(n)) {
      return findCatalogEntryByCode("90.09.2_0");
    }

    const molecular = isMolecularMicrobiologyText(raw) || /CARICA VIRALE|VIREMIA/.test(n);

    // Accorpamenti usati nella prescrizione: diversi dalle singole righe che
    // possono comparire nei referti di laboratorio.
    if (!molecular && (/\bCMV\b/.test(n) || n.includes("CITOMEGALOVIRUS"))) {
      return findCatalogEntryByCode("CMVAB");
    }
    if (!molecular && n.includes("TOXOPLAS")) {
      return findCatalogEntryByCode("TOXOPAB");
    }
    if (!molecular && (n.includes("PARVOVIRUS") || /\bB19\b/.test(n))) {
      return findCatalogEntryByCode("PARVOINF");
    }
    if (!molecular && (n.includes("TREPONEMA") || n.includes("SIFIL") || /\bTPHA\b|\bTPPA\b|\bVDRL\b|\bRPR\b/.test(n))) {
      return findCatalogEntryByCode(n.includes("LIQUOR") ? "91.10.B_3" : "91.10.B_2");
    }
    if (!molecular && (/\bHIV(?:\s*1\s*2)?\b/.test(n) || n.includes("IMMUNODEFIC"))) {
      return findCatalogEntryByCode("91.23.F_0");
    }
    if (!molecular && (/\bHCV\b/.test(n) || n.includes("EPATITE C")) && !n.includes("ANTIGENE")) {
      return findCatalogEntryByCode("91.19.5_0");
    }

    // HBV: se la lista contiene un profilo/multipli marcatori usa il reflex
    // unico. HBs/HBsAg isolato usa invece HBsAg, come da uso operativo.
    const isHbv = /\bHBV\b|EPAT(?:ITE)? B/.test(n) || /HBS|HBC|HBE/.test(n);
    if (!molecular && isHbv) {
      if (context?.hbvProfile) return findCatalogEntryByCode("91.18.6_0");
      if (/ANTI\s*HBS|HBSAB|ANTICORPI\s+HBS/.test(n)) return findCatalogEntryByCode("91.18.3_0");
      if (/ANTI\s*HBE|HBEAB|ANTICORPI\s+HBE/.test(n)) return findCatalogEntryByCode("91.18.2_0");
      if (/\bHBEAG\b|ANTIGENE\s+HBE/.test(n)) return findCatalogEntryByCode("91.18.4_0");
      if (/\bHBSAG\b|ANTIGENE\s+HBS|(?:^|\s)HBS(?:\s|$)/.test(n)) return findCatalogEntryByCode("91.18.5_0");
    }

    return null;
  }

  function resolvePrescriptionListItems(rawItems) {
    const context = buildPrescriptionDecisionContext(rawItems);
    const resolved = [];
    const uncertain = [];
    const seenCodes = new Set();

    for (const rawItem of rawItems || []) {
      const label = String(rawItem?.raw_label || "").trim();
      if (!label) continue;

      const n = normalizeExamName(label);
      if (/^(?:ESAMI|ANALISI|LABORATORIO|BIOCHIMICA|SIEROLOGIA|EMATOLOGIA)$/.test(n)) continue;
      if (/^(?:RX|RADIOGRAFIA)(?: DEL)? TORACE$/.test(n)) {
        uncertain.push({text:label,reason:"Radiografia del torace non presente nel catalogo locale: selezionare la voce radiologica in Eumed"});
        continue;
      }

      if (/^CALCIURIA(?: (?:SPOT|ESTEMPORANEA|SEMPLICE|NORMALE))?$/.test(n)) {
        uncertain.push({ text: label, reason: "Nel catalogo manca una voce generica CALCIO [U]: specificare I/II minzione oppure rapporto calcio/creatinina. Nessuna conversione automatica in raccolta 24 ore." });
        continue;
      }

      const preferred = preferredPrescriptionCatalogEntry(label, context);
      if (!preferred && /BILIRUBINA/.test(n) && /\bDIRETTA\b|\bINDIRETTA\b/.test(n) && !/REFLEX/.test(n)) {
        uncertain.push({text:label,reason:"Saltata: bilirubina diretta/indiretta non prescritta autonomamente. La voce prevista e BILIRUBINA reflex 90.10.5_3."});
        continue;
      }
      if (!preferred && (/^(?:S )?(?:BILIRUBINA|BILIRUBINEMIA|BILI|BIL|FRAZIONATA|FRAZIONI)\b/.test(n) ||
          /^(?:PROTROMBINA|NEUTROFILI|EOSINOFILI|EMOGLOBINA|HB|HCG|CREATINA|EMOGASANALISI|METANEFRINE|ALDOSTERONE|RENINA|RICERCA MICETI|SANGUE OCCULTO FECI|FECI SANGUE OCCULTO)$/.test(n) ||
          /^CORTISOLO (?:URINARIO|URINE|U|SALIVARE)\b/.test(n) ||
          /^(?:ESAME COLTURALE ESSUDATO|TAMPONE) AURICOLARE\b/.test(n))) {
        uncertain.push({text:label,reason:"Specificare la prestazione, il campione o la modalità di raccolta"});
        continue;
      }
      if (!preferred && prescriptionUrineCulture(label) !== null) {
        uncertain.push({text:label,reason:"Verificare la modalità di raccolta e il codice dell’urinocoltura"});
        continue;
      }
      let match = preferred
        ? { entry: preferred, score: 4000, preferred: true }
        : matchCatalogForCreation(label, context);

      // Un pareggio non identifica la variante, anche se il codice padre coincide.
      if (!preferred && match?.entry && match.candidates?.some(x=>
          x.entry.code!==match.entry.code && x.score===match.score)) {
        uncertain.push({text:label,reason:"Più varianti equivalenti in catalogo. Specificare la voce desiderata."});
        continue;
      }

      // Nella prescrizione una prestazione urinaria deve essere richiesta
      // esplicitamente; senza matrice preferiamo la variante sierica.
      if (!preferred && match?.entry && !detectSpecimen(label) &&
          catalogEntrySpecimen(match.entry) === "URINE") {
        const serum = labCatalog
          .filter(entry => entry.parent_code === match.entry.parent_code &&
            catalogEntrySpecimen(entry) === "SERUM" &&
            creationCatalogScore(label, entry) >= 650)
          .sort((a, b) => creationCatalogScore(label, b) - creationCatalogScore(label, a));
        match = serum.length === 1 ||
          (serum.length > 1 && creationCatalogScore(label, serum[0]) - creationCatalogScore(label, serum[1]) >= 55)
          ? {entry:serum[0],score:creationCatalogScore(label,serum[0])}
          : {blocked:true,reason:"Matrice urinaria non specificata nella richiesta: verificare la prestazione sierica corretta"};
      }

      if (!preferred && match?.entry) {
        const qualifiers=normalizeExamName(match.entry.name).match(/\b(?:DX|SX|DESTR[OA]|SINISTR[OA]|CLINOSTATISMO|ORTOSTATISMO|CATETERE|PEDIATRIC[AO]|NEFROSTOMIA|MUCO NASALE|MATTINO|POMERIGGIO|SERA|POST PRANDIALE|BENCE JONES|DOPO STIMOLO|24 ?H)\b/g);
        if (qualifiers?.some(q=>!(' '+n.replace(/24 ?(?:ORE|H)/g,'24H')+' ').includes(' '+q.replace('24 H','24H')+' '))) {
          uncertain.push({text:label,reason:"Variante specifica non indicata nella richiesta. Verificare il catalogo."});
          continue;
        }
      }
      if (match?.blocked) {
        uncertain.push({ text: label, reason: match.reason || "Voce catalogo non univoca" });
        continue;
      }

      if (!match?.entry) {
        uncertain.push({
          text: label,
          reason: match?.ambiguous
            ? `Più voci del catalogo risultano equivalenti${match.candidates?.length ? `: ${match.candidates.slice(0, 3).map(x => `${x.entry?.code || ""} ${x.entry?.name || ""}`.trim()).join(" · ")}` : ""}`
            : "Nessuna voce certa nel catalogo prescrivibile"
        });
        continue;
      }

      const code = String(match.entry.code || "").trim();
      if (!code) continue;
      if (seenCodes.has(code)) {
        const existing=resolved.find(item=>item.catalogCode===code);
        if (existing && !existing.requestedLabels.includes(label)) existing.requestedLabels.push(label);
        if (existing && code==="91.18.6_0" && /IGM/.test(n)) existing.mappingNote="Voce unica HBV reflex: il catalogo include anti-HBc IgM se HBsAg e anti-HBc sono positivi. Non e un dosaggio IgM autonomo.";
        continue;
      }
      seenCodes.add(code);

      resolved.push({
        raw_label: label,
        requestedLabels: [label],
        mappingNote: code==="90.56.9_0" ? "PSA totale e libero confluiscono nella stessa voce PSA reflex." : code==="90.66.7_2" ? "Frazioni HbA2, HbF e varianti confluiscono nel dosaggio delle frazioni emoglobiniche." : code==="91.21.6_0" ? "Marcatori EBV accorpati: EBNA, VCA IgG e VCA IgM." : code==="91.18.6_0" ? (/IGM/.test(n)
          ? "Voce unica HBV reflex: il catalogo include anti-HBc IgM se HBsAg e anti-HBc sono positivi. Non e un dosaggio IgM autonomo."
          : "I marcatori HBV richiesti confluiscono nella stessa voce reflex del catalogo.") : "",
        evidence: String(rawItem?.evidence || "").trim(),
        exam: String(match.entry.name || label),
        catalogCode: code,
        catalogEntry: match.entry,
        source: match.preferred || preferred ? "mapping-deterministico" : "catalogo"
      });
    }

    return { resolved, uncertain };
  }

  function getPrescriptionListForm() {
    const unique = items => items.length===1 ? items[0] : null;
    const exemptionSlot = unique([...document.querySelectorAll(".v-slot-esenzione-prescrizione")].filter(isVisibleElement));
    const row = exemptionSlot?.closest(".v-horizontallayout.v-layout.v-horizontal");
    if (!row || !isVisibleElement(row)) return null;

    const fields = [...row.querySelectorAll("input.v-filterselect-input")].filter(isVisibleElement);
    const label = input => [
      input.placeholder, input.getAttribute("aria-label"), input.title,
      ...Array.from(input.labels || [], el=>el.textContent),
      ...(input.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
        .map(id=>document.getElementById(id)?.textContent)
    ].filter(Boolean).join(" ");
    const exemption = unique(fields.filter(input => exemptionSlot.contains(input)));
    const priorities = fields.filter(input => /priorit/i.test(label(input)));
    if (priorities.length>1) return null;
    const priority = unique(priorities);
    const candidates = fields.filter(input => input!==priority && !exemptionSlot.contains(input) &&
      !input.disabled && !input.readOnly && !input.classList.contains("v-filterselect-input-readonly"));
    const named = candidates.filter(input => /accertamento|prestazione|esame/i.test(label(input)));
    const accertamento = unique(named.length ? named : candidates);
    const confirm = unique([...row.querySelectorAll(".v-slot-friendly [role='button'].v-button-friendly")]
      .filter(button=>isVisibleElement(button) && !button.disabled &&
        !/\b(?:salva|save)\b/i.test([button.textContent,button.title,button.getAttribute("aria-label")].join(" "))));
    return { row, accertamento, exemption, priority, confirm };
  }

  function getPrescriptionListGrid() {
    const grids=[...document.querySelectorAll(".v-treegrid.prescrizione")].filter(isVisibleElement);
    return grids.length===1 ? grids[0] : null;
  }

  async function waitForPrescriptionListForm(fields, timeoutMs = 2200) {
    for (let elapsed = 0; elapsed <= timeoutMs; elapsed += 80) {
      const form = getPrescriptionListForm();
      if (form && fields.every(field => form[field])) return form;
      if (elapsed < timeoutMs) await sleep(80);
    }
    return null;
  }

  function prescriptionPageIsReady() {
    const form = getPrescriptionListForm();
    return Boolean(
      form?.accertamento &&
      form?.exemption &&
      form?.priority &&
      form?.confirm &&
      getPrescriptionListGrid()
    );
  }

  function getPrescriptionListRowCount() {
    const grid = getPrescriptionListGrid();
    const table = grid?.querySelector("table[role='treegrid'][aria-rowcount]");
    const count = Number.parseInt(table?.getAttribute("aria-rowcount") || "", 10);
    // Non usare le righe DOM come totale: la TreeGrid e' virtualizzata.
    return Number.isFinite(count) && count >= 0 ? count : null;
  }

  function prescriptionRowText(row) {
    const cells = row?.querySelectorAll?.("td[role='gridcell'], td.v-treegrid-cell, [role='gridcell']");
    // textContent della riga concatena celle adiacenti senza separatori.
    return cells?.length ? [...cells].map(cell => cell.textContent || "").join(" ") : row?.textContent || "";
  }

  function normalizePrescriptionRowText(text) {
    return normalizeExamName(text).replace(/[°ºª]/g, "").replace(/\s+/g, " ").trim();
  }

  function prescriptionRowMatchesItem(row, item) {
    const text = normalizePrescriptionRowText(sanitizeCreationCatalogAlias(prescriptionRowText(row)));
    if (!text) return false;

    // L'accorpamento delle catecolamine puo creare righe figlie, non una riga
    // che porta il nome dell'accorpamento scelto nella tendina.
    if (item?.catalogCode === "CATEPLA" && /(?:^|[^A-Z0-9])90 03 6 (?:4|5)(?:[^A-Z0-9]|$)/.test(text)) return true;
    if (item?.catalogCode === "CATE" && /(?:^|[^A-Z0-9])90 03 6 (?:6|7)(?:[^A-Z0-9]|$)/.test(text)) return true;

    const code = normalizePrescriptionRowText(item?.catalogCode || "");
    const containsWhole = value => {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(^|[^A-Z0-9])${escaped}([^A-Z0-9]|$)`).test(text);
    };
    if (item?.catalogCode==="90.10.5_3" || item?.catalogEntry?.code==="90.10.5_3") {
      const full=normalizePrescriptionRowText(prescriptionRowText(row));
      if (/\bALB\b|\b90 10 5 2\b/.test(full)) return false;
      return /\b90 10 5 3\b/.test(full) || (/\bBILIRUBINA\b/.test(full) && /\bREFLEX\b/.test(full) && /\bS\b/.test(full));
    }
    const cultureCode = item?.catalogCode || item?.catalogEntry?.code;
    if (/^90\.94\.2_\d+$/.test(cultureCode)) {
      const full = normalizePrescriptionRowText(prescriptionRowText(row));
      const variants = [...prescriptionRowText(row).matchAll(/\b90\.94\.2_(\d+)\b/g)];
      const suffix = cultureCode.split("_")[1];
      if (variants.some(m=>m[1]!==suffix)) return false;
      const specific = {"2":/\bNEFROSTOMIA (?:DX|DESTRA)\b/,"3":/\bCATETERE A PERMANENZA\b/,
        "4":/\bCATETERISMO SINGOLO\b/,"5":/\bMITTO INTERMEDIO\b/,
        "6":/\bNEFROSTOMIA (?:SX|SINISTRA)\b/,"8":/\bPEDIATRICA\b/};
      if (Object.entries(specific).some(([id,re])=>id!==suffix && re.test(full))) return false;
      if (suffix==="5" && /\b(?:NEFROSTOMIA|CATETERE|CATETERISMO|PEDIATRICA)\b/.test(full)) return false;
      return variants.length>0 || (/\bURINOCOLTURA\b/.test(full) && !!specific[suffix]?.test(full));
    }
    if (code && containsWhole(code)) return true;
    const names = [item?.catalogEntry?.name, item?.exam, ...(item?.catalogEntry?.aliases || [])]
      .filter(Boolean).map(sanitizeCreationCatalogAlias).map(normalizePrescriptionRowText);
    return names.some(name => name.length >= 4 && containsWhole(name));
  }

  function findPrescriptionMatchingRow(item) {
    const grid = getPrescriptionListGrid();
    if (!grid) return null;
    return [...grid.querySelectorAll("tbody.v-treegrid-body > tr, [role='rowgroup'] > [role='row']")]
      .find(row => prescriptionRowMatchesItem(row, item)) || null;
  }

  function getPrescriptionRowEvidence(item) {
    const grid = getPrescriptionListGrid();
    const rows = grid ? [...grid.querySelectorAll("tbody.v-treegrid-body > tr, [role='rowgroup'] > [role='row']")] : [];
    return rows.filter(row => prescriptionRowMatchesItem(row, item)).map(row => ({
      row,
      prescriptionDate: prescriptionListRowDate(row, grid),
      key: `${row.getAttribute("aria-rowindex") || ""}|${normalizePrescriptionRowText(prescriptionRowText(row))}`
    }));
  }

  function getPrescriptionWriteSnapshot(item) {
    const evidence = getPrescriptionRowEvidence(item);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    return {
      total: getPrescriptionListRowCount(),
      matches: evidence.map(entry => entry.key),
      todayMatches: evidence.filter(entry => entry.prescriptionDate === today).length,
      unknownDateMatches: evidence.filter(entry => !entry.prescriptionDate).length,
      today
    };
  }

  function prescriptionListRowDate(row, grid) {
    const headers = [...grid.querySelectorAll("thead th, [role='columnheader']")];
    const dateHeaders = headers.filter(header => /^DATA PRESC(?:RIZ(?:IONE)?)?$/.test(normalizeExamName(header.textContent || "")));
    if (dateHeaders.length !== 1) return "";
    const header = dateHeaders[0];
    const ariaIndex = Number.parseInt(header.getAttribute("aria-colindex") || "", 10);
    const cells = [...row.querySelectorAll("td[role='gridcell'], td.v-treegrid-cell, [role='gridcell']")];
    let cell = Number.isFinite(ariaIndex)
      ? cells.find(candidate => Number.parseInt(candidate.getAttribute("aria-colindex") || "", 10) === ariaIndex)
      : cells[Number.isInteger(header.cellIndex) ? header.cellIndex : headers.indexOf(header)];
    if (!cell && !cells.some(candidate => candidate.getAttribute("aria-colindex"))) {
      cell = cells[Number.isInteger(header.cellIndex) ? header.cellIndex : ariaIndex - 1];
    }
    // Never infer the prescription date from another date elsewhere in the row.
    return normalizeDateValue(cell?.textContent || "");
  }

  function findNewPrescriptionRow(before, item) {
    const total = getPrescriptionListRowCount();
    if (!Number.isFinite(before?.total) || !Number.isFinite(total) || total <= before.total) return null;
    // Servono entrambi: crescita del totale e una nuova riga corrispondente.
    // Confrontiamo evidenze, non nodi DOM: Vaadin puo' riciclare gli stessi nodi.
    const remaining = [...before.matches];
    for (const evidence of getPrescriptionRowEvidence(item)) {
      if (evidence.prescriptionDate !== before.today) continue;
      const index = remaining.indexOf(evidence.key);
      if (index < 0) return evidence.row;
      remaining.splice(index, 1);
    }
    return null;
  }

  async function waitPrescriptionExemption(item) {
    const current=item._currentChart || (()=>true);
    if (!current()) throw new Error("Cartella del paziente cambiata");
    if (typeof document==="undefined" || !document.querySelectorAll) return;
    const windows=()=>[...document.querySelectorAll(".v-window[role='dialog']")].filter(isActuallyVisibleInViewport);
    const dialogs=windows();
    if (!dialogs.length) return;
    const dialog=dialogs[0];
    const buttons=[...dialog.querySelectorAll(".v-button")].filter(b=>/^(Concedi|Non concedere)$/i.test(b.textContent.trim()));
    if (dialogs.length!==1 || !/selezionare un.esenzione/i.test(dialog.textContent) ||
        new Set(buttons.map(b=>b.textContent.trim())).size!==2)
      throw new Error("Finestra Eumed non riconosciuta. Verificare la riga.");
    let chosen=false;
    const choice=event=>{
      if (event.isTrusted && buttons.some(b=>b.contains(event.target))) chosen=true;
    };
    dialog.addEventListener("click",choice,true);
    try {
      for (let i=0;i<1800;i++) {
        await sleep(200);
        if (!current()) throw new Error("Cartella del paziente cambiata");
        const visible=windows();
        if (!visible.length) {
          if (!chosen) throw new Error("Finestra esenzione chiusa senza scelta verificata. Controllare la riga.");
          await sleep(250);
          item._exemptionHandled=true;
          if (!current() || windows().length) throw new Error("Controllare la cartella e la finestra Eumed");
          return;
        }
        if (visible.length!==1 || visible[0]!==dialog) break;
      }
      throw new Error("Scelta dell’esenzione non verificata. Controllare la riga.");
    } finally {
      dialog.removeEventListener("click",choice,true);
    }
  }

  async function waitForPrescriptionRowAdded(before, item, timeoutMs = 5000) {
    const loops = Math.ceil(timeoutMs / 100);
    for (let i = 0; i < loops; i++) {
      await waitPrescriptionExemption(item);
      const row = findNewPrescriptionRow(before, item);
      if (row) return row;
      await sleep(100);
    }
    return null;
  }

  async function choosePrescriptionCatalogEntry(input, item) {
    if (!input || !item?.catalogEntry) return false;
    const code = String(item.catalogEntry.code || "").trim();
    const name = String(item.catalogEntry.name || "").trim();
    const aliases = Array.isArray(item.catalogEntry.aliases)
      ? item.catalogEntry.aliases.filter(Boolean)
      : [];

    // Gli accorpamenti con codice alfabetico vengono cercati per il nome
    // visibile: Eumed puo non indicizzare il codice tecnico nella tendina.
    const targets = (/^[A-Z]+$/.test(code) ? [name, code, ...aliases] : [code, name, ...aliases]).filter(Boolean);
    for (const target of [...new Set(targets)].slice(0, 7)) {
      const currentInput = getPrescriptionListForm()?.accertamento || input;
      const attempt = await choosePrescriptionCatalogTarget(currentInput, target, item);
      if (attempt.success) return true;
      if (attempt.exactOptionFound) return false;
    }
    return false;
  }

  function getPrescriptionCatalogOptions() {
    // Non usare i popup montati ma fuori schermo, ne' i figli grafici della
    // proposta: il destinatario degli eventi Vaadin e' la vera voce di menu.
    return [...new Set([...document.querySelectorAll(
      ".v-filterselect-suggestpopup .gwt-MenuItem, .gwt-SuggestBoxPopup .gwt-MenuItem, " +
      ".v-filterselect-suggestmenu .gwt-MenuItem, [role='option']"
    )].map(node => node.closest?.(".gwt-MenuItem") || node))].filter(isActuallyVisibleInViewport);
  }

  function prescriptionCatalogOptionEvidence(option, item) {
    const originalText = String(option?.textContent || "").trim();
    const text = sanitizeCreationCatalogAlias(originalText);
    const codes = text.toUpperCase().match(/\b(?:\d{2}\.\d{2}\.[A-Z0-9]+|G\d\.\d+)(?:_[A-Z0-9]+)?\b/g) || [];
    const codeExact = codes.includes(String(item.catalogCode || item.catalogEntry?.code || "").toUpperCase());
    const culture = /^90\.94\.2_\d+$/.test(item.catalogCode || item.catalogEntry?.code);
    const bilirubin = (item.catalogCode || item.catalogEntry?.code)==="90.10.5_3";
    const codeConflict = (codes.length > 0 && !codeExact) ||
      ((culture || bilirubin) && !prescriptionRowMatchesItem(option,item));
    const caption = normalizePrescriptionRowText(text.replace(/\b(?:\d{2}\.\d{2}\.[A-Z0-9]+|G\d\.\d+)(?:_[A-Z0-9]+)?\b/gi, ""));
    const names = [item.catalogEntry?.name, item.exam, ...(item.catalogEntry?.aliases || [])]
      .filter(Boolean).map(sanitizeCreationCatalogAlias).filter(Boolean);
    const exactCaption = names.some(name => normalizePrescriptionRowText(name) === caption);
    const captionMatched = exactCaption || prescriptionRowMatchesItem(option, { ...item, catalogCode: "" });
    const nameScore = captionMatched ? Math.max(0, ...names.map(name => filterSelectCandidateScore(text, name))) : 0;
    const score = codeConflict ? 0 : codeExact ? 12000 : exactCaption ? 11000 : nameScore;
    const referenceCodes = originalText.slice(text.length).toUpperCase().match(/\b(?:\d{2}\.\d{2}\.[A-Z0-9]+|G\d\.\d+)(?:_[A-Z0-9]+)?\b/g) || [];
    return { score, codeExact, codeConflict, codeAbsent: codes.length === 0, captionMatched, exactCaption, ignoredReferenceCodesCount: referenceCodes.length };
  }

  function readPrescriptionCatalogSelection(item, popup) {
    const field = getPrescriptionListForm()?.accertamento;
    const value = String(field?.value || "").trim();
    const fieldIsCode = !!value && value.toUpperCase() === String(item?.catalogCode || "").toUpperCase();
    const fieldMatched = Boolean(value && !fieldIsCode && (
      prescriptionRowMatchesItem({ textContent: value }, item) ||
      (item._prescriptionSelectedCaption && normalizePrescriptionRowText(value) === item._prescriptionSelectedCaption)
    ));
    const popupVisible = !!popup && isActuallyVisibleInViewport(popup);
    return { fieldPresent: !!field, fieldIsCode, fieldMatched, popupVisible,
      success: fieldMatched && !popupVisible };
  }

  async function waitPrescriptionCatalogSelection(item, popup, timeoutMs = 1400) {
    let stable = 0;
    for (let elapsed = 0; elapsed <= timeoutMs; elapsed += 80) {
      await waitPrescriptionExemption(item);
      const state = readPrescriptionCatalogSelection(item, popup);
      stable = state.success ? stable + 1 : 0;
      if (stable >= 2) return state;
      await sleep(80);
    }
    return { ...readPrescriptionCatalogSelection(item, popup), success: false };
  }

  async function choosePrescriptionCatalogTarget(input, target, item) {
    await waitPrescriptionExemption(item);
    delete item._prescriptionSelectedCaption;
    const started = Date.now();
    const queryIndex = item._diagnosticQuery = (item._diagnosticQuery || 0) + 1;
    const trace = (step, state = {}) => {
      if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("catalogo_selezione", {
        rowIndex: item?._diagnosticRow || 0, attempt: item?._diagnosticAttempt || 1,
        queryIndex, targetIsCode: String(target).toUpperCase() === String(item.catalogCode).toUpperCase(),
        pageHidden: typeof document !== "undefined" && Boolean(document.hidden),
        step, durationMs: Date.now() - started, ...state
      });
    };
    if (!(await triggerNonPrescribedCatalogFilter(input, target))) {
      trace(1, { success: false });
      return { success: false, exactOptionFound: false };
    }
    const findOption = () => {
      const visible = getPrescriptionCatalogOptions();
      const evidence = visible.map(candidate => ({ candidate, ...prescriptionCatalogOptionEvidence(candidate, item) }));
      const bestScore = Math.max(0, ...evidence.map(entry => entry.score));
      const ranked = bestScore >= 7000 ? evidence.filter(entry => entry.score === bestScore).map(entry => entry.candidate) : [];
      return { visible, ranked, bestScore,
        codeMatchesCount: evidence.filter(entry => entry.codeExact).length,
        captionMatchesCount: evidence.filter(entry => entry.captionMatched).length,
        ignoredReferenceCodesCount: evidence.reduce((sum,entry)=>sum+entry.ignoredReferenceCodesCount,0),
        codeAbsentCount: evidence.filter(entry => entry.codeAbsent).length,
        codeConflictCount: evidence.filter(entry => entry.codeConflict).length };
    };
    let found = { visible: [], ranked: [] };
    for (let elapsed = 0; elapsed < 2000; elapsed += 80) {
      found = findOption();
      if (found.ranked.length) {
        // Use the fresh menu item after Vaadin has had time to finish rendering.
        await sleep(100);
        found = findOption();
        if (found.ranked.length) break;
      }
      await sleep(80);
    }
    trace(2, { optionsCount: found.visible.length, matchingOptions: found.ranked.length,
      bestScore: found.bestScore, codeMatchesCount: found.codeMatchesCount,
      captionMatchesCount: found.captionMatchesCount, codeAbsentCount: found.codeAbsentCount,
      ignoredReferenceCodesCount: found.ignoredReferenceCodesCount,
      codeConflictCount: found.codeConflictCount });
    if (found.ranked.length !== 1) return { success: false, exactOptionFound: found.ranked.length > 0 };
    let option = found.ranked[0];
    item._prescriptionSelectedCaption = normalizePrescriptionRowText(String(option.textContent || "")
      .replace(/\b(?:\d{2}\.\d{2}\.[A-Z0-9]+|G\d\.\d+)(?:_[A-Z0-9]+)?\b/gi, ""));
    let popup = getFilterSelectPopup(option);
    // Click before blur: a synthetic Tab alone can dismiss the menu without
    // committing its highlighted item, leaving no visible item for a fallback.
    await waitPrescriptionExemption(item);
    dispatchVaadinMouseSequence(option);
    let selected = await waitPrescriptionCatalogSelection(item, popup);
    trace(3, selected);
    if (selected.success) return { success: true, exactOptionFound: true };

    // Same search, no rewriting: send Tab only after the exact-item click.
    const form = getPrescriptionListForm();
    const current = form?.accertamento;
    if (!current) return { success: false, exactOptionFound: true };
    await waitPrescriptionExemption(item);
    dispatchLegacyKey(current, "keydown", "Tab", "Tab", 9);
    dispatchLegacyKey(current, "keyup", "Tab", "Tab", 9);
    await waitPrescriptionExemption(item);
    try { eumedAction(form.exemption, "focus", { preventScroll: true }); } catch {}
    selected = await waitPrescriptionCatalogSelection(item, popup, 1800);
    trace(4, selected);
    if (selected.success) return { success: true, exactOptionFound: true };

    // A menu rebuilt during the click needs its new node, not a new query.
    found = findOption();
    if (found.ranked.length === 1 && found.ranked[0] !== option) {
      option = found.ranked[0]; popup = getFilterSelectPopup(option);
      await waitPrescriptionExemption(item);
      dispatchVaadinMouseSequence(option);
      selected = await waitPrescriptionCatalogSelection(item, popup);
      trace(5, selected);
    }
    return { success: selected.success, exactOptionFound: true };
  }

  async function prescriptionTabTo(from, to, waitMs = 180, item) {
    if (!from || !to) return false;
    try { eumedAction(from, "focus", { preventScroll: true }); } catch { try { eumedAction(from, "focus"); } catch {} }
    dispatchLegacyKey(from, "keydown", "Tab", "Tab", 9);
    dispatchLegacyKey(from, "keyup", "Tab", "Tab", 9);
    await waitPrescriptionExemption(item);
    try { eumedAction(from, "blur"); } catch {}
    await sleep(35);
    await waitPrescriptionExemption(item);
    try { eumedAction(to, "focus", { preventScroll: true }); } catch { try { eumedAction(to, "focus"); } catch {} }
    await sleep(waitMs);
    return document.activeElement === to || document.activeElement !== from;
  }

  async function writePrescriptionListItemAttempt(item, before, attemptIndex = 0, isCurrent = () => true) {
    item._diagnosticAttempt = attemptIndex + 1;
    item._diagnosticQuery = 0;
    if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("prescrizione_tentativo", { rowIndex: item._diagnosticRow || 0, attempt: attemptIndex + 1, pageHidden: Boolean(document.hidden) });
    let form = await waitForPrescriptionListForm(["accertamento", "confirm"]);
    if (!isCurrent()) return { success: false, item, field: "Cartella del paziente cambiata" };
    if (!form?.accertamento || !form?.confirm) {
      return { success: false, item, field: "Pagina Accertamenti non riconosciuta" };
    }

    await waitPrescriptionExemption(item);
    if (!(await choosePrescriptionCatalogEntry(form.accertamento, item))) {
      return { success: false, item, field: "Accertamento non selezionato dalla tendina" };
    }

    // Dopo la selezione riproduciamo il flusso manuale Eumed:
    // TAB -> esenzione automatica, TAB -> priorita' (lasciata vuota),
    // TAB -> pulsante di conferma. Il click finale e' esplicito e locale.
    await sleep([550, 700, 900, 1100][Math.min(attemptIndex, 3)]);

    await waitPrescriptionExemption(item);
    form = await waitForPrescriptionListForm(["accertamento", "exemption", "priority", "confirm"]);
    if (!form?.exemption || !form?.priority || !form?.confirm) {
      return { success: false, item, field: "Campi esenzione/priorità non disponibili" };
    }

    await waitPrescriptionExemption(item);
    await prescriptionTabTo(form.accertamento, form.exemption, 300, item);
    await waitPrescriptionExemption(item);

    form = await waitForPrescriptionListForm(["exemption", "priority"]);
    if (!form) return { success: false, item, field: "Campi esenzione/priorità non disponibili dopo aggiornamento Eumed" };
    await waitPrescriptionExemption(item);
    await prescriptionTabTo(form.exemption, form.priority, 180, item);
    await waitPrescriptionExemption(item);

    form = await waitForPrescriptionListForm(["priority", "confirm"]);
    if (!isCurrent()) return { success: false, item, field: "Cartella del paziente cambiata" };
    if (!form) return { success: false, item, field: "Priorità/conferma locale non disponibili dopo aggiornamento Eumed" };
    await waitPrescriptionExemption(item);
    // Nessuna priorita': non selezioniamo alcuna voce.
    if (String(form.priority?.value || "").trim()) {
      try {
        eumedAction(form.priority, "focus");
        form.priority.select?.();
        eumedAction(document, "execCommand", "delete", false);
        eumedAction(form.priority, "dispatchEvent", new Event("input", { bubbles: true }));
        eumedAction(form.priority, "dispatchEvent", new Event("change", { bubbles: true }));
      } catch {}
    }

    await waitPrescriptionExemption(item);
    await prescriptionTabTo(form.priority, form.confirm, 160, item);
    await waitPrescriptionExemption(item);
    form = await waitForPrescriptionListForm(["confirm"]);
    if (!isCurrent()) return { success: false, item, field: "Cartella del paziente cambiata" };
    if (!form?.confirm) return { success: false, item, field: "Conferma locale non trovata" };

    await waitPrescriptionExemption(item);
    if (item._exemptionHandled) {
      const existing=findNewPrescriptionRow(before,item);
      if (existing) return {success:true,item,row:existing};
      form=getPrescriptionListForm();
      if (!form?.confirm || !readPrescriptionCatalogSelection(item,null).success)
        return {success:false,item,field:"Accertamento non verificato dopo l’esenzione. Controllare la riga."};
    }
    item.prescriptionPendingSnapshot = before;
    vaadinClick(form.confirm);
    if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("prescrizione_conferma", { rowIndex: item._diagnosticRow || 0, attempt: attemptIndex + 1, confirmationSent: true });

    const row = await waitForPrescriptionRowAdded(
      before,
      item,
      [4600, 5400, 6200, 7000][Math.min(attemptIndex, 3)]
    );
    if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("prescrizione_riga", { rowIndex: item._diagnosticRow || 0, attempt: attemptIndex + 1, success: Boolean(row) });
    if (!row) return {
      success: false, item,
      field: `Conferma inviata, ma nuova riga non verificata (totale TreeGrid: ${before.total} → ${getPrescriptionListRowCount() ?? "non disponibile"}; righe corrispondenti visibili: ${getPrescriptionRowEvidence(item).length}). Controlla la tabella Eumed prima di riprovare: nessun reinvio automatico.`,
      confirmationSent: true
    };

    await sleep(120);
    delete item.prescriptionPendingSnapshot;
    return { success: true, item, row };
  }

  async function writePrescriptionListItem(item, isCurrent = () => true) {
    if (item.prescriptionPendingSnapshot) {
      const row = findNewPrescriptionRow(item.prescriptionPendingSnapshot, item);
      if (row) {
        delete item.prescriptionPendingSnapshot;
        return { success: true, item, row };
      }
      return { success: false, item, field: "Conferma precedente ancora da verificare: nessun reinvio. Controlla la tabella Eumed.", confirmationSent: true };
    }
    const before = getPrescriptionWriteSnapshot(item);
    if (typeof recordDiagnosticEvent === "function") recordDiagnosticEvent("prescrizione_duplicati", {
      rowIndex: item._diagnosticRow || 0, matchingRows: before.matches.length,
      todayMatches: before.todayMatches, unknownDateMatches: before.unknownDateMatches
    });
    if (!Number.isFinite(before.total)) {
      return { success: false, item, field: "Totale TreeGrid non disponibile: inserimento sospeso per evitare duplicati" };
    }
    if (before.todayMatches) {
      return { success: false, item, field: "Esame gia visibile nella tabella con Data presc. odierna: verifica la riga esistente prima di inserire nuovamente" };
    }
    if (before.unknownDateMatches) {
      return { success: false, item, field: "Data presc. non leggibile per una riga corrispondente: verifica la colonna prima di procedere. La riga non e stata considerata una prescrizione odierna." };
    }
    const maxAttempts = 4;
    let last = null;

    for (let attemptIndex = 0; attemptIndex < maxAttempts; attemptIndex++) {
      if (attemptIndex > 0) {
        await sleep([0, 650, 900, 1200][attemptIndex]);
      }

      item._currentChart=isCurrent;
      try {
        last = await writePrescriptionListItemAttempt(item, before, attemptIndex, isCurrent);
      } catch (error) {
        return {success:false,item,field:error.message,confirmationSent:!!item.prescriptionPendingSnapshot};
      } finally {
        delete item._currentChart;
        delete item._exemptionHandled;
      }
      if (last.success) return { ...last, retries: attemptIndex };
      if (last.confirmationSent || last.field !== "Accertamento non selezionato dalla tendina") {
        return last;
      }
    }

    return {
      ...(last || { success: false, item }),
      success: false,
      item,
      field: `${last?.field || "Inserimento non riuscito"} dopo ${maxAttempts} tentativi`
    };
  }

  async function writePrescriptionListItems(items, completedCodes, progressCallback = null, isCurrent = () => true) {
    const completed = [];
    const pending = (items || []).filter(item => !completedCodes.has(item.catalogCode));

    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      if (!isCurrent()) return { success: false, completed, failed: item, field: "Cartella del paziente cambiata" };
      progressCallback?.(i + 1, pending.length, item);
      item._diagnosticRow = i + 1;
      const result = await writePrescriptionListItem(item, isCurrent);
      if (!result.success) {
        return { success: false, completed, failed: item, field: result.field || "controllare" };
      }
      completedCodes.add(item.catalogCode);
      completed.push(item);
    }

    return { success: true, completed };
  }
