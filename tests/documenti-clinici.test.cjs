const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../segretario.js"), "utf8");
const start = source.indexOf("  let documentSession = null;");
const end = source.indexOf('  clinicalEl("modeVisit").onclick', start);
const ollamaSource = fs.readFileSync(path.join(__dirname, "../vendor/segretario-mmg/ollama-extraction.js"), "utf8");
const jsonStart = ollamaSource.indexOf("  function extractJSONObject(");
const jsonEnd = ollamaSource.indexOf("  function attachOriginalLongReportText(", jsonStart);
const context = vm.createContext({
  clinicalEl: () => ({}),
  SegretarioConsentData: require("../vendor/segretario-mmg/consent-form-data.js"),
  SegretarioConsentLayout: require("../vendor/segretario-mmg/consent-form-layout.js"),
  location: { href: "/synthetic" },
  document: { querySelectorAll: () => [] }
});
assert.ok(jsonStart >= 0 && jsonEnd > jsonStart && start >= 0 && end > start);
vm.runInContext(ollamaSource.slice(jsonStart, jsonEnd) + source.slice(start, end), context);

test("specialist preview keeps exact instructions and rejects unsupported quantities and diagnoses", () => {
  const quote = "Ripetere emocromo tra 3 mesi solo se indicato al controllo.";
  const diagnosis = "Diagnosi: ipertensione essenziale.";
  const result = context.readVisitItems({
    diario: [{ testo: "Controllo a 6 mesi", riga: 1 }],
    paziente: [{ riga: 1 }],
    medico: [{ riga: 3 }],
    problemi: [{ testo: "ipertensione essenziale", riga: 2 }, { testo: "diabete", riga: 2 }]
  }, [quote, diagnosis]);
  assert.equal(result.diario.length, 0);
  assert.equal(result.paziente[0].text, quote);
  assert.equal(result.medico.length, 0);
  assert.equal(result.problemi.length, 1);
});

test("one specialist analysis delivers diary, diagnosis and exam evidence together", async () => {
  let request;
  let calls = 0;
  context.ollamaChatOnce = async (messages, _progress, _budget, schema) => {
    calls += 1;
    request = { messages, schema };
    return JSON.stringify({
      diario: [{ riga: 1, fino: 2, testo: "Contattare il curante a 7 giorni se compaiono sintomi." }],
      paziente: [{ riga: 1, fino: 2 }], medico: [{ riga: 0 }, { riga: 2, fino: 1 }],
      problemi: [{ riga: 3, testo: "rinite" }],
      esami: [{ riga: 4, testo: "RX torace" }]
    });
  };
  context.inputText = "Contattare il curante a 7 giorni.\nSolo se compaiono sintomi.\nDiagnosi: rinite.\nRX torace per la visita di controllo tra 2 mesi.";
  vm.runInContext(`
    visitText.value = inputText;
    documentSession = {};
    loadVisitCatalog = async () => [];
    renderVisitResult = (_session, result) => { globalThis.visitResult = result; };
    renderVisitExamChoices = async (_session, _source, exams) => { globalThis.examResult = exams; };
  `, context);
  await vm.runInContext("analyzeVisit(documentSession)", context);
  assert.equal(calls, 1);
  assert.ok(request.schema.required.includes("esami"));
  assert.match(request.messages[1].content, /\[2\] Solo se compaiono sintomi/);
  assert.equal(context.visitResult.diario.length, 1);
  assert.equal(context.visitResult.paziente[0].text, "Contattare il curante a 7 giorni. Solo se compaiono sintomi.");
  assert.equal(context.visitResult.medico.length, 0);
  assert.equal(context.visitResult.problemi[0].text, "rinite");
  assert.equal(context.examResult[0].raw_label, "RX torace");
  assert.match(context.examResult[0].evidence, /2 mesi/);
});

test("specialist source joins OCR line breaks before assigning evidence references", () => {
  const lines = context.visitSourceRows("Per il curante: non ripetere\nl'emocromo.\nControllo tra 2 mesi.").map(row => row.quote);
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "Per il curante: non ripetere l'emocromo.");
});

test("orthopedic OCR yields the plan even when the model is offline or points at unrelated lines", async () => {
  const source = [
    "Cognome e nome: Persona Sintetica\tId paziente: ESEMPIO-TEST",
    "Visita ortopedica", "Quesito clinico", "Algie spalla SX dopo trauma",
    "Anamnesi: dolore in miglioramento.",
    "Esami strumentali - Laboratoristici", "Ecografia spalla sinistra: eseguita.",
    "RM spalla sinistra: alterazione del profilo osseo compatibile con frattura.",
    "Sintomi ed Esame Obiettivo", "Movimenti conservati.",
    "Conclusioni", "- esegua ciclo di magnetoterapia\t- esegua valutazione fisiatrica",
    "- Farmaco Esempio 1 cp/die per 12 giorni", "- controllo con RM spalla sinistra a 45 giorni.",
    "Solo se il dolore persiste.", "Il Medico", "Contattare il centralino per informazioni sul ticket."
  ].join("\n");
  context.inputText = source;
  for (const offline of [true, false]) {
    let prompt;
    context.ollamaChatOnce = async messages => {
      prompt = messages[1].content;
      if (offline) throw new Error("Modello non disponibile");
      return JSON.stringify({
        diario: [{ riga: 1, testo: "Dolore in miglioramento." }],
        paziente: [{ riga: 1 }], medico: [],
        problemi: [{ riga: 1, testo: "frattura" }], esami: [{ riga: 1, testo: "ecografia spalla sinistra" }]
      });
    };
    vm.runInContext(`
      visitText.value = inputText;
      documentSession = {};
      loadVisitCatalog = async () => [];
      renderVisitResult = (_session, result) => { globalThis.visitResult = result; };
      renderVisitExamChoices = async (_session, source, reviewed) => { globalThis.examResult = visitExamCandidates(source, reviewed); };
    `, context);
    await vm.runInContext("analyzeVisit(documentSession)", context);
    assert.doesNotMatch(prompt, /Persona Sintetica|ESEMPIO-TEST|centralino|in miglioramento|compatibile con frattura/);
    const { diario, paziente, medico, problemi } = context.visitResult;
    assert.equal(diario.length, 4);
    assert.match(diario[0].text, /Visita ortopedica.*magnetoterapia/);
    assert.doesNotMatch(diario.map(item => item.text).join("\n"), /frattura/);
    assert.equal(paziente.length, 4);
    assert.match(paziente[2].text, /1 cp\/die per 12 giorni/);
    assert.match(medico.map(item => item.text).join("\n"), /valutazione fisiatrica/);
    assert.match(medico.at(-1).text, /45 giorni\. Solo se il dolore persiste/);
    assert.equal(problemi.length, 1);
    assert.equal(problemi[0].question, true);
    assert.equal(context.examResult.map(exam => exam.raw_label).join("|"), "RM spalla sinistra");
    assert.match(context.examResult[0].evidence, /45 giorni\. Solo se il dolore persiste/);
  }
});

test("discharge plan excludes inpatient actions and separates home instructions from clinician work", async () => {
  context.inputText = [
    "=== PAGINA 1 - TESTO PDF ===", "Anamnesi patologica remota", "Storia clinica sintetica.",
    "Terapia: Farmaco Anteriore 10 mg una compressa.", "Decorso clinico:", "Accertamenti e procedure",
    "RX torace per la visita di controllo: già eseguito.", "Controllo: sintomi durante la degenza.",
    "Si raccomanda dosaggio di glicemia dopo 2 giorni.", "Conclusioni", "Prescrivere glicemia dopo 6 giorni.",
    "Diagnosi di dimissione: rinite; dislipidemia", "Terapia farmacologica alla dimissione:",
    "Farmaco Abituale 5 mg 1 cp al mattino", "Documento Numero: SYNTH pag. 1/2",
    "=== PAGINA 2 - TESTO PDF ===", "UOC Medicina Generale", "Direttore: Persona Sintetica",
    "Farmaco Temporaneo 1 bustina per altri 4 giorni poi STOP", "Istruzioni a domicilio e follow-up:",
    "- Si raccomanda regolare dosaggio di potassiemia, albuminemia,", "e di magnesemia ed eventuale ecografia tiroidea in elezione.",
    "- Controllo a 45 giorni.", "- Attivata assistenza domiciliare per le medicazioni.",
    "- È in corso il dosaggio di Esame Sintetico, l’esito verrà comunicato dall’ospedale.",
    "- Si consiglia uso di integratori: alimento A a colazione; alimento B nel pomeriggio.",
    "Cordiali saluti", "Contattare il centralino per informazioni."
  ].join("\n");
  let prompt;
  context.ollamaChatOnce = async messages => {
    prompt = messages[1].content;
    const number = word => Number(prompt.split("\n").find(line => line.includes(word))?.match(/^\[(\d+)\]/)?.[1]);
    return JSON.stringify({
      diario: [{ riga: number("dislipidemia"), testo: "La dislipidemia è una diagnosi." }],
      paziente: [{ riga: number("dislipidemia") }, { riga: number("potassiemia") }],
      medico: [{ riga: number("Farmaco Abituale") }, { riga: number("Attivata assistenza") }],
      problemi: [], esami: [{ riga: number("Esame Sintetico"), testo: "Esame Sintetico" }]
    });
  };
  vm.runInContext(`
    visitText.value = inputText;
    documentSession = {};
    loadVisitCatalog = async () => [];
    renderVisitResult = (_session, result) => { globalThis.visitResult = result; };
    renderVisitExamChoices = async (_session, source, reviewed) => { globalThis.examResult = visitExamCandidates(source, reviewed); };
  `, context);
  await vm.runInContext("analyzeVisit(documentSession)", context);
  const { diario, paziente, medico, problemi } = context.visitResult;
  const text = items => items.map(item => item.text).join("\n");
  assert.doesNotMatch(prompt, /Storia clinica|Farmaco Anteriore|RX torace|glicemia|centralino|Direttore/);
  assert.doesNotMatch(text(diario), /dislipidemia|Farmaco Abituale/);
  assert.match(text(diario), /4 giorni poi STOP[\s\S]*45 giorni[\s\S]*Attivata assistenza[\s\S]*verrà comunicato/);
  assert.match(text(paziente), /Farmaco Abituale 5 mg 1 cp[\s\S]*alimento A a colazione; alimento B nel pomeriggio/);
  assert.doesNotMatch(text(paziente), /dislipidemia|potassiemia|glicemia/);
  assert.match(text(medico), /magnesemia ed eventuale ecografia/);
  assert.doesNotMatch(text(medico), /Farmaco Abituale|Attivata assistenza|Esame Sintetico|alimento/);
  assert.equal(problemi.map(item => item.text).join("|"), "rinite|dislipidemia");
  assert.equal(context.examResult.map(exam => exam.raw_label).join("|"), "potassiemia|albuminemia|magnesemia|ecografia tiroidea");
  assert.match(context.examResult.at(-1).evidence, /eventuale ecografia tiroidea in elezione/);
});

test("narrative orders remain visible for reconciliation with a different final order, online and offline", async () => {
  const document = [
    "Decorso clinico", "Durante la degenza è stato sospeso Farmaco Alfa.",
    "Da mantenere sospeso fino alla visita.", "Solo se persiste il disturbo.",
    "Alla precedente dimissione era stato consigliato di ripetere la glicemia a domicilio.",
    "Concordato controllo ambulatoriale tra 4 mesi.", "Terapia domiciliare prescritta – Riprendere Farmaco Alfa 1 cp.",
    "Indicazioni per il rientro a casa: misurare la pressione per 7 giorni."
  ].join("\n");
  for (const offline of [false, true]) {
    let prompt;
    context.ollamaChatOnce = async messages => {
      prompt = messages[1].content;
      if (offline) throw Error("offline");
      return JSON.stringify({ diario: [], paziente: [], medico: [], problemi: [], esami: [] });
    };
    context.inputText = document;
    vm.runInContext(`
      visitText.value = inputText;
      documentSession = {};
      loadVisitCatalog = async () => [];
      renderVisitResult = (_session, result, _catalog, uncovered) => { globalThis.visitResult = result; globalThis.review = uncovered.outsidePlan; };
      renderVisitExamChoices = async (_session, source, extras) => { globalThis.examResult = visitExamCandidates(source, extras); };
    `, context);
    await vm.runInContext("analyzeVisit(documentSession)", context);
    assert.doesNotMatch(prompt, /mantenere sospeso|glicemia|4 mesi/);
    assert.equal(context.review.length, 2);
    assert.match(context.review[0], /Farmaco Alfa\. Da mantenere sospeso fino alla visita\. Solo se persiste il disturbo\./);
    assert.match(context.review[1], /4 mesi/);
    const patient = context.visitResult.paziente.map(item => item.text).join("\n");
    assert.match(patient, /Riprendere Farmaco Alfa 1 cp\.[\s\S]*7 giorni/);
    assert.doesNotMatch(patient, /sospeso|glicemia|4 mesi/);
    assert.equal(context.examResult.length, 0);
  }
});

test("home therapy depends on its heading and context across different layouts", () => {
  const drug = "Farmaco Beta 10 mg al mattino.";
  const layouts = [
    ["Decorso clinico\nTerapia a domicilio: " + drug, false, true],
    ["Anamnesi farmacologica\nTerapia domiciliare all’ingresso: " + drug, false, false],
    ["Indicazioni post-dimissione: contattare il curante.\nTerapia farmacologica domiciliare al ricovero: " + drug, false, false],
    ["Indicazioni post-dimissione: contattare il curante.\nTerapia a domicilio: " + drug, true, false],
    ["Diagnosi alla dimissione: rinite.\nTerapia a domicilio: " + drug, true, false],
    ["Diagnosi alla dimissione: rinite.\nAnamnesi\nTerapia a domicilio: " + drug, false, true],
    ["Terapia da seguire a casa — " + drug + "\nControlli post dimissione – Controllo a 45 giorni.", true, false],
    ["Al rientro a casa, assumere " + drug, true, false]
  ];
  for (const [source, active, review] of layouts) {
    const rows = context.visitSourceRows(source);
    const result = { diario: [], paziente: [], medico: [], problemi: [] };
    context.localVisitItems(rows, result, false);
    assert.equal(result.paziente.some(item => item.text.includes(drug)), active, source);
    assert.equal(context.visitOutsidePlan(rows, new Set(context.visitCurrentRows(rows))).some(text => text.includes(drug)), review, source);
  }
});

test("free text keeps a narrative exam with its condition apart from an explicit instruction on the same line", () => {
  const source = "Al rientro a casa, misurare la pressione. Il consulente propone di ripetere la creatinina a domicilio. Solo se permane il disturbo.";
  const rows = context.visitSourceRows(source);
  const current = context.visitCurrentRows(rows);
  assert.equal(current.length, 1);
  assert.equal(current[0].text, "Al rientro a casa, misurare la pressione.");
  assert.equal(context.visitOutsidePlan(rows, new Set(current)).join("|"), "Il consulente propone di ripetere la creatinina a domicilio. Solo se permane il disturbo.");
  assert.equal(context.visitExamCandidates(source).length, 0);
});

test("filtered citations cannot join two orders across discarded text or distinct plan sections", () => {
  for (const divider of ["Decorso clinico\nTesto del ricovero.\nConclusioni", "Conclusioni"]) {
    const rows = context.visitCurrentRows(context.visitSourceRows("Conclusioni\nPrescrivere glicemia.\n" + divider + "\nRichiedere creatinina."));
    const lines = rows.map(row => row.quote);
    const range = { riga: 1, fino: 2, testo: "creatinina" };
    const items = context.readVisitItems({ diario: [], paziente: [], medico: [range], problemi: [] }, lines, rows);
    assert.equal(items.medico.length, 0);
    assert.equal(context.readVisitExamItems([range], lines, rows).length, 0);
  }
});

test("an unfamiliar layout retains timed orders for review without making ward or past orders actionable", () => {
  const source = [
    "Anamnesi:", "Evoluzione e prossimi passi", "Ripetere emocromo tra quattro settimane.",
    "Controllo tra 2 giorni in reparto.", "Alla precedente visita era stato programmato controllo tra 3 mesi."
  ].join("\n");
  const rows = context.visitSourceRows(source);
  assert.equal(context.visitOutsidePlan(rows, new Set(context.visitCurrentRows(rows))).join("|"), "Ripetere emocromo tra quattro settimane.");
  const diagnosis = context.visitSourceRows("Diagnosi alla dimissione: rinite.")[0];
  assert.ok(context.visitProblemRow(diagnosis, false));
  assert.equal(context.visitExamCandidates(source).length, 0);
  const prose = "Alla precedente dimissione era stato consigliato di eseguire ecografia a domicilio. A casa, misurare la pressione.";
  assert.equal(context.visitCurrentRows(context.visitSourceRows(prose)).map(row => row.text).join("|"), "A casa, misurare la pressione.");
  const conditional = context.visitSourceRows("Alla precedente visita era stato prescritto Farmaco Alfa; da oggi, sospendere Farmaco Alfa.\nSolo se compare il disturbo.");
  const result = { diario: [], paziente: [], medico: [], problemi: [] };
  context.localVisitItems(conditional, result, false);
  assert.equal(result.paziente.map(item => item.text).join("|"), "da oggi, sospendere Farmaco Alfa. Solo se compare il disturbo.");
});

test("specialist instructions omit source lines that only state history or address the other recipient", () => {
  const lines = [
    "Visita internistica. Familiarità per diabete mellito. Nessun segno di scompenso cardiaco.",
    "Diagnosi della visita: ipertensione essenziale.",
    "Per il paziente: misurare la pressione per 7 giorni.",
    "Per il medico: richiedere potassiemia. Non ripetere l'emocromo."
  ];
  const result = context.readVisitItems({
    diario: [{ riga: 1, testo: "Nessun segno di scompenso cardiaco" }],
    paziente: [{ riga: 1, fino: 3 }, { riga: 4 }],
    medico: [{ riga: 2, fino: 4 }],
    problemi: [{ riga: 2, testo: "ipertensione essenziale" }]
  }, lines);
  assert.equal(result.diario.length, 0);
  assert.equal(result.paziente.length, 1);
  assert.equal(result.paziente[0].text, lines[2]);
  assert.equal(result.medico[0].text, lines[3]);
  assert.equal(result.problemi[0].text, "ipertensione essenziale");
});

test("specialist preview exposes omitted explicit instructions for manual review", () => {
  const kept = "Per il paziente: misurare la pressione per 7 giorni.";
  const afterHeading = "Cambiamenti concordati. Per il paziente: portare il diario.";
  const omitted = "Per il medico curante: non ripetere l'emocromo.";
  const source = [kept, afterHeading, omitted, "Familiarità per diabete."].join("\n");
  const uncovered = context.visitUncoveredInstructions(source, { paziente: [{ text: kept }], medico: [] });
  assert.equal(uncovered.paziente.length, 1);
  assert.equal(uncovered.paziente[0], afterHeading);
  assert.equal(uncovered.medico.length, 1);
  assert.equal(uncovered.medico[0], omitted);
});

test("ICD search uses catalogue entries and gives a code match priority", () => {
  const catalog = require("../vendor/icd9.json");
  const entries = Object.entries(catalog).flatMap(([code, labels]) =>
    labels.map(label => ({ code, label, parent: catalog[code.split(".")[0]]?.[0] })));
  assert.equal(context.findVisitCodes(entries, "401.9")[0].code, "401.9");
  assert.equal(context.findVisitCodes(entries, "ipertensione essenziale")[0].code, "401");
  assert.equal(context.findVisitCodes(entries, "ALGIE SPALLA SX DOPO TRAUMA")[0].code, "719.4");
  assert.equal(context.findVisitCodes(entries, "diagnosi sintetica inesistente").length, 0);
});

test("consent only transfers creatinine to a specified unit when it agrees", () => {
  const patient = { values: { fullNameNameFirst:"Persona Sintetica" }, observations:{ creatinine:{value:"0,82", unit:"mg/dL", date:"19/12/2026"}, weight:{value:"78", unit:"kg", date:"19/12/2026"} } };
  assert.equal(context.consentFieldValue({ name: "Modello.Creatinina_mg_dL" }, patient), "0,82");
  assert.equal(context.consentFieldValue({ name: "Peso_kg" }, patient), "78");
  assert.equal(context.consentFieldValue({ name: "Nome_e_cognome" }, patient), "Persona Sintetica");
  assert.equal(context.consentFieldValue({ name: "Creatinina_mg_dL" }, { values: {}, observations:{creatinine:{value:"90",unit:"µmol/L",date:"19/12/2026"}} }), "");
  assert.equal(context.consentFieldValue({ name: "Firma del paziente" }, patient), "");
});

test("doctor instructions omit independent historical exam sentences", () => {
  const original = "Al medico curante: prescrivere emocromo. Creatinina già eseguita.";
  assert.equal(context.visitDoctorInstruction(original), "Al medico curante: prescrivere emocromo.");
  assert.equal(context.visitDoctorInstruction("Creatinina già eseguita."), "");
  assert.equal(context.visitDoctorInstruction("Valutare se ripetere la creatinina già eseguita."), "Valutare se ripetere la creatinina già eseguita.");
});

test("exam handoff keeps the exact source and excludes a negated repeat and historical tests", () => {
  const source = [
    "Per il medico curante: richiedere potassiemia dopo 14 giorni solo se indicato. Non ripetere l’emocromo.",
    "Creatinina già eseguita.",
    "Per il medico: prescrivere glicemia e sodio sierico tra 2 mesi.",
    "Per il paziente: eseguire un controllo a domicilio."
  ].join("\n");
  const proposals = context.visitExamCandidates(source);
  assert.equal(proposals.map(proposal => proposal.raw_label).join("|"), "potassiemia|glicemia|sodio sierico");
  assert.match(proposals[0].evidence, /14 giorni solo se indicato/);
  assert.match(proposals[2].evidence, /tra 2 mesi/);
  const items = proposals.slice(0, 2).map(item => ({ item, match: { catalogCode: "1", exam: "Esame sintetico" } }));
  const merged = context.transferredVisitExams(items);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].requestedLabels.join("|"), "potassiemia|glicemia");
  assert.match(merged[0].evidence, /14 giorni.*2 mesi/);
});

test("radiology requested for a later visit stays visible even when the lab catalogue has no entry", () => {
  const future = "RX torace in due proiezioni per la visita di controllo tra 2 mesi.";
  const previous = "RX torace già eseguito. Richiedere emocromo.";
  assert.equal(context.visitExamCandidates(future)[0].raw_label, "RX torace");
  assert.match(context.visitExamCandidates(future)[0].evidence, /2 mesi/);
  assert.equal(context.visitExamCandidates(previous).some(item => /RX/i.test(item.raw_label)), false);
  const noRepeat = "Conclusioni\n- Non eseguire RM spalla sinistra.\n- Prescrivere emocromo.";
  assert.equal(context.visitExamCandidates(noRepeat).map(exam => exam.raw_label).join("|"), "emocromo");
  const reviewed = context.readVisitExamItems([{ riga: 1, testo: "RX torace" }, { riga: 1, testo: "ecografia" }], [future]);
  assert.equal(reviewed.length, 1);
  assert.equal(reviewed[0].evidence, future);
});

test("exam output merges an OCR follow-up and a model proposal without duplicating names", () => {
  const lines = [
    "Diagnosi: rinite.",
    "RX torace per la visita di controllo tra 2 mesi.",
    "Per il curante: prescrivere creatinina. Non ripetere l’emocromo."
  ];
  const reviewed = context.readVisitExamItems([
    { riga: 2, testo: "RX torace" }, { riga: 3, testo: "prescrivere creatinina" }, { riga: 3, testo: "emocromo" }
  ], lines);
  const complete = context.visitExamCandidates(lines.join("\n"), reviewed);
  assert.equal(complete.map(item => item.raw_label).join("|"), "RX torace|creatinina");
  assert.equal(complete[0].evidence, lines[1]);
});

test("explicit addressee lines survive a model omission without promoting historical instructions", () => {
  const result = { medico: [], paziente: [] };
  const source = "Anamnesi:\nPer il medico: richiedere emocromo.\nConclusioni:\nPer il medico: non ripetere l’emocromo.\nPer il paziente: portare il diario.";
  context.includeExplicitVisitInstructions(source, result);
  assert.equal(result.medico.length, 1);
  assert.match(result.medico[0].text, /non ripetere/);
  assert.equal(result.paziente.length, 1);
});

test("model and filter count a scheduled exam once and retain the deadline in the source", () => {
  const source = "Controlli post-dimissione:\n- Ripetere Esame Alfa tra circa 20 giorni.";
  const rows = context.visitCurrentRows(context.visitSourceRows(source));
  const reviewed = context.readVisitExamItems([{ riga: 1, testo: "Esame Alfa tra circa 20 giorni" }], rows.map(row => row.quote), rows);
  const exams = context.visitExamCandidates(source, reviewed);
  assert.equal(exams.length, 1);
  assert.equal(exams[0].raw_label, "Esame Alfa");
  assert.equal(exams[0].evidence, "- Ripetere Esame Alfa tra circa 20 giorni.");
  const optional = "Si raccomanda dosaggio di potassiemia ed eventuale ecografia tiroidea in elezione.";
  const optionalResults = context.visitExamCandidates(optional, [{ raw_label: "eventuale ecografia tiroidea in elezione", evidence: optional }]);
  assert.equal(optionalResults.map(item => item.raw_label).join("|"), "potassiemia|ecografia tiroidea");
  assert.equal(optionalResults[1].evidence, optional);
});

test("ICD candidates reject negative, suspected, and family-history mentions", () => {
  assert.equal(context.visitProblemIsAffirmed("asma", "Sospetto di asma da verificare."), false);
  assert.equal(context.visitProblemIsAffirmed("diabete", "Familiarità per diabete."), false);
  assert.equal(context.visitProblemIsAffirmed("asma", "Nessun segno di asma."), false);
  assert.equal(context.visitProblemIsAffirmed("rinite", "Familiarità per asma. Diagnosi: rinite."), true);
});

test("flat consent places text in PDF coordinates and rejects placements outside the page", () => {
  const viewport = { scale: 2, width: 900, height: 1000, convertToPdfPoint: (x, y) => [x / 2, (1000 - y) / 2] };
  const placed = context.consentPlacement(viewport, 100, 200, 200, "Persona sintetica");
  assert.equal(placed.rect.join("|"), "50|384|154|400");
  assert.equal(context.consentPlacement(viewport, 800, 200, 200, "Persona sintetica"), null);
});

test("future orders inside findings reach the diary and exam preview with the original conditions", () => {
  const request = "Ripetere ecografia addominale tra 3 mesi.";
  const condition = "Solo se persistono i sintomi.";
  for (const heading of ["Esame obiettivo", "Esami strumentali"]) {
    const source = [heading, "Ecografia già eseguita. " + request, condition].join("\n");
    const result = {diario:[], medico:[], paziente:[], problemi:[]};
    context.localVisitItems(context.visitSourceRows(source),result,false);
    const exams = context.visitExamCandidates(source);
    assert.equal(exams.length,1);
    assert.equal(exams[0].evidence,request + " " + condition);
    assert.ok(result.diario.some(item => item.text.includes(request + " " + condition)));
  }
  for (const source of [
    "Anamnesi\n" + request, "Esame obiettivo all'ingresso\n" + request,
    "Esame obiettivo\nAlla precedente visita era stato consigliato:\n" + request,
    "Esame obiettivo\nEcografia addominale già eseguita.",
    "Esame obiettivo\nSi raccomanda di evitare ecografia addominale.",
    "Esame obiettivo\nNon ripetere ecografia addominale tra 3 mesi."
  ]) assert.equal(context.visitExamCandidates(source).length,0);
});

test("specialist analysis recovers a conditional follow-up when the local model omits it or is offline", async () => {
  const request = "Ripetere ecografia addominale tra 3 mesi.";
  const qualifier = "Solo se persistono i sintomi.";
  context.inputText = ["Visita specialistica", "Esame obiettivo:", request, qualifier].join("\n");
  for (const offline of [false,true]) {
    context.ollamaChatOnce = async () => {
      if (offline) throw Error("offline");
      return JSON.stringify({diario:[],paziente:[],medico:[],problemi:[],esami:[]});
    };
    vm.runInContext(`
      visitText.value = inputText;
      documentSession = {};
      loadVisitCatalog = async () => [];
      renderVisitResult = (_session,result) => { globalThis.visitResult = result; };
      renderVisitExamChoices = async (_session,source,extras) => { globalThis.examResult = visitExamCandidates(source,extras); };
    `,context);
    await vm.runInContext("analyzeVisit(documentSession)",context);
    assert.ok(context.visitResult.diario.some(item => item.text.includes(request + " " + qualifier)));
    assert.equal(context.examResult.length,1);
    assert.equal(context.examResult[0].evidence,request + " " + qualifier);
  }
});

test("rotated consent placements keep the screen orientation and normalize the PDF rectangle", () => {
  const view = { rotation: 90, scale: 1, width: 500, height: 300, convertToPdfPoint: (x, y) => [y, x] };
  const note = context.consentPlacement(view, 100, 40, 60, "Test");
  assert.equal(note.rect.join("|"), "40|100|56|164");
  assert.equal(note.rotation, 90);
  assert.equal(context.consentPlacement(view, 480, 40, 60, "Test"), null);
});

test("consent checks the actual PDF.js permission set for each editing mode", () => {
  for (const flat of [true, false]) {
    assert.equal(context.consentModificationAllowed(null, flat), true);
    assert.equal(context.consentModificationAllowed(new Set(), flat), false);
    assert.equal(context.consentModificationAllowed(new Set([32]), flat), true);
    assert.equal(context.consentModificationAllowed(new Set([256]), flat), !flat);
  }
});

test("MMG signature occupies five printed centimetres independently of rotation, zoom and PDF UserUnit", () => {
  const image = { width: 500, height: 100 };
  for (const scale of [0.8, 1.4, 2]) {
    for (const userUnit of [1, 2]) {
      for (const rotation of [0, 90]) {
        const unit = scale * userUnit;
        const view = { scale, rotation, width: 1000, height: 1000,
          convertToPdfPoint: (x, y) => rotation ? [y / unit, x / unit] : [x / unit, -y / unit] };
        const position = context.consentSignaturePlacement(view, 100, 100, image);
        const [left, bottom, right, top] = position.rect;
        const widthCm = (rotation ? top - bottom : right - left) * userUnit * 2.54 / 72;
        assert.ok(Math.abs(widthCm - 5) < 1e-8);
        assert.equal(position.rotation, rotation);
        assert.ok(Math.abs(position.width / position.height - 5) < 1e-8);
        assert.equal(context.consentSignaturePlacement(view, 990, 990, image), null);
      }
    }
  }
});

test("consent recognizes only empty, editable and explicitly paired answers", () => {
  const box = (name, value = "Off") => [name, [{ name, type: "checkbox", value, exportValues: "Yes", editable: true, id: name }]];
  const radio = (name, labels) => [name, labels.map((exportValues, i) => ({
    name, exportValues, id: name + i, value: "Off", type: "radiobutton", editable: true
  }))];
  const data = new Map([
    radio("Radio", ["Sì", "No"]), box("Domanda_Si"), box("Domanda_No"),
    box("Compilata_Si", "Yes"), box("Compilata_No"), box("Singola_No"),
    radio("Tre", ["Yes", "No", "Forse"]), radio("Generico", ["1", "2"]),
    box("Multipla_Si"), box("Multipla_No"), box("Multipla_Altro"),
    box("Bloccata_Si"), box("Bloccata_No")
  ]);
  data.get("Bloccata_No")[0].editable = false;
  const questions = context.consentBinaryQuestions(data);
  assert.deepEqual(Array.from(questions, q => [q.name, q.no.id]), [["Radio", "Radio1"], ["Domanda", "Domanda_No"]]);
});

test("consent patient structured fields keep separate compound surname, name, and date", () => {
  const values = context.consentIdentity({
    innerText:"Data di nascita: 19/02/1988\nNome: Ada Lia\nCognome: De Esempio",
    querySelectorAll:()=>[]
  });
  assert.equal(values.birth,"19/02/1988");
  assert.equal(values.name,"Ada Lia");
  assert.equal(values.surname,"De Esempio");
  assert.equal(values.fullNameSurnameFirst,"De Esempio Ada Lia");
  assert.equal(values.fullNameNameFirst,"Ada Lia De Esempio");
  assert.equal(context.consentIdentity({innerText:"De Esempio Ada Lia",querySelectorAll:()=>[]}).surname,undefined);
  assert.equal(context.consentIdentity({innerText:"Cognome: A\nCognome: B",querySelectorAll:()=>[]}).surname,"");
});

test("consent weight and serum creatinine use measurement day, unit, and exact 120-day cutoff", () => {
  const rules = context.SegretarioConsentData;
  const today = new Date(2026, 11, 21);
  const rec = (measuredOn, raw, unit, rest={})=>({measuredOn,raw,unit,source:"fixture strutturata",...rest});
  assert.equal(rules.observation([rec("23/08/2026","73","kg")],"weight",120,today).value,"73");
  assert.match(rules.observation([rec("22/08/2026","73","kg")],"weight",999,today).reason,/120/);
  assert.equal(rules.observation([rec("21/11/2026","82 µmol/L")],"creatinine",30,today).value,"82");
  assert.match(rules.observation([rec("20/11/2026","82 µmol/L")],"creatinine",30,today).reason,/30/);
  assert.equal(rules.observation([rec("20/12/2026","80 µmol/L"),rec("16/12/2026","0,7 mg/dL")],"creatinine",120,today).unit,"µmol/L");
  for (const row of [rec("","73","kg"),rec("22/12/2026","73","kg"),rec("21/12/2026","73",""),rec("21/12/2026","73","kg",{estimated:true})]) {
    assert.equal(rules.observation([row],"weight",120,today).value,undefined);
  }
  assert.equal(rules.observation([rec("21/12/2026","0,8 mg/dL","µmol/L")],"creatinine",120,today).value,undefined);
  assert.equal(rules.observation([],"weight",120,today).value,undefined);
  assert.equal(rules.parseDay("30/02/2026"),null);
});

test("consent ignores urine, eGFR, clearance, and generic import dates", () => {
  context.clinicalGrid = headers => headers[1] === "Data prelievo" && headers[2] === "Valore" ? {rows:[
    {cells:{Accertamento:"eGFR", "Data prelievo":"20/12/2026", Valore:"40 mg/dL"}},
    {cells:{Accertamento:"Creatinina urinaria","Data prelievo":"20/12/2026", Valore:"10 mg/dL"}},
    {cells:{Accertamento:"Clearance della creatinina","Data prelievo":"20/12/2026", Valore:"90 mg/dL"}},
    {cells:{Accertamento:"Creatinina sierica", "Data":"22/12/2026", "Data prelievo":"19/12/2026", Valore:"1,01", "Unità":"mg/dL"}}
  ]} : null;
  let rows=context.consentMeasurementRows("creatinine");
  assert.equal(rows.length,1);
  assert.equal(rows[0].measuredOn,"19/12/2026");
  assert.equal(rows[0].unit,"mg/dL");
});

test("RM confirms each binary choice separately; unrecognized answers and abandoned selections do not export", () => {
  const append = (_parent, tag, text) => ({
    tag, textContent:text, children:[], ...(tag === "select" ? {value:"no"} : {}),
    ...(_parent?.children?.push ? {parents:_parent.children} : {})
  });
  context.appendDocumentElement = (parent,tag,text) => {const node=append(parent,tag,text);parent?.children?.push(node);return node;};
  const parent={children:[]};
  const items = [
    {name:"Presenza pacemaker", no:{id:"n1"},yes:{id:"y1"}},
    {name:"Allergie accertate", no:{id:"n2"},yes:{id:"y2"}},
    {name:"Domanda_1", no:{id:"unknown"},yes:{id:"unknown-yes"}}
  ];
  const answers=context.consentAnswerControls(parent,items);
  const exportIds=()=>Array.from(context.SegretarioConsentData.confirmedMarks(answers), a=>a.id);
  assert.equal(answers.length,2);
  assert.deepEqual(exportIds(),[]);
  const buttons=parent.children[0].children.filter(x=>x.tag==="div").map(row=>row.children.find(node=>node.tag==="button"));
  buttons[0].onclick();
  assert.deepEqual(exportIds(),["n1"]);
  answers[0].tentative.value="yes";
  answers[0].tentative.onchange();
  assert.deepEqual(exportIds(),[]);
  buttons[0].onclick();
  assert.deepEqual(exportIds(),["y1"]);
  assert.deepEqual(Array.from(context.SegretarioConsentData.confirmedMarks([])),[]);
});

test("RM save entry point skips a suggested No, verifies a confirmed response and blocks export after patient switch", async () => {
  const file={name:"rm-sintetico.pdf"}, patient={};
  let changed=false, launch=0, writes=[], flipOnReadback=false;
  const recognized = {question:{name:"Pacemaker",no:{id:"no",name:"Pacemaker",exportValues:"No"}},tentative:{value:"no"},confirmed:""};
  Object.assign(context,{
    Blob, sameVisitChart:()=>!changed, currentConsentPatient:()=>!changed, setDocumentBusy:(s,busy)=>s.busy=busy,
    showConsentDownload:()=>launch++, verifyConsentPlacements:async()=>{},
    withLocalPdf:async (opened,cb)=>{
      if(opened!==file && flipOnReadback) changed=true;
      return cb({annotationStorage:{setValue:(id,value)=>writes.push([id,value.value])},
        saveDocument:async()=>new Uint8Array([0]),
        getFieldObjects:async()=>({Pacemaker:[{id:"no",value:"No"}],Nome:[{id:"text",value:"Ada Lia"}]})});
    }
  });
  vm.runInContext("documentSession = {chart:{},busy:false};",context);
  const session=vm.runInContext("documentSession",context);
  vm.runInContext("documentFile.files = fileList;",Object.assign(context,{fileList:[file]}));
  session.consentFile=file; const save={};
  const text=[{widgets:[{id:"text",name:"Nome"}],field:{value:"Ada Lia"},existing:""}];
  await context.downloadConsent(session,patient,file,text,save,[],[recognized]);
  assert.deepEqual(writes,[["text","Ada Lia"]]);assert.equal(launch,1);
  recognized.confirmed="no"; writes=[];
  await context.downloadConsent(session,patient,file,text,save,[],[recognized]);
  assert.deepEqual(writes,[["text","Ada Lia"],["no",true]]);assert.equal(launch,2);
  flipOnReadback=true;
  const status=vm.runInContext("documentStatus",context);
  const output=vm.runInContext("documentResult",context);
  output.replaceChildren=()=>{};
  await context.downloadConsent(session,patient,file,text,save,[],[recognized]);
  assert.match(status.textContent,/cartella è cambiata/);
  assert.equal(launch,2);
});

test("consent report uses only availability flags and fixed reasons", () => {
  const patient = { values:{name:"PRIVATE",taxId:"PRIVATE",birth:""}, observations:{
    weight:{date:"PRIVATE",source:"PRIVATE",value:"PRIVATE"},
    creatinine:{reason:"Data mancante PRIVATE"}
  }};
  const result=context.consentSourceReport(patient).join("\n");
  assert.match(result,/name = disponibile/);
  assert.match(result,/surname = non trovato/);
  assert.match(result,/birth = incoerente/);
  assert.match(result,/creatinine = data non valida/);
  assert.doesNotMatch(result,/PRIVATE/);
  assert.equal(context.consentMissingReason({key:"weight"},patient),"unità incompatibile");
});

test("consent diagnostics download survives PDF errors and clears with the session", async () => {
  const elements = {};
  let blob, clicked;
  const sandbox=vm.createContext({
    clinicalEl:id=>elements[id]??={classList:{add(){},remove(){}},replaceChildren(){}},
    chrome:{runtime:{getManifest:()=>({version:"0.0.1"})}},
    document:{createElement:()=>({click(){clicked=this.download;}})},
    Blob, URL:{createObjectURL:b=>{blob=b;return "blob:test";}}, setTimeout(){},
    SegretarioConsentData:context.SegretarioConsentData
  });
  vm.runInContext(source.slice(start,end),sandbox);
  elements.documentFile.files=[{name:"PRIVATE.pdf"}];
  vm.runInContext(`
    documentSession={consent:true,chart:{}};
    sameVisitChart=()=>true;
    setDocumentBusy=()=>{};
    readConsentPatient=()=>({values:{},observations:{weight:{},creatinine:{}}});
    withLocalPdf=async()=>{throw Error("PRIVATE")};
  `,sandbox);
  await sandbox.runDocumentMode(true);
  elements.consentDiagnostics.onclick();
  assert.equal(clicked,"SegretarioMMG-diagnostica-modulo.txt");
  const report=await blob.text();
  assert.match(report,/Apertura PDF/);
  assert.match(report,/Lettura interrotta/);
  assert.doesNotMatch(report,/PRIVATE/);
  sandbox.resetDocumentInput();
  assert.equal(elements.consentDiagnostics.hidden,true);
  assert.equal(elements.consentDiagnostics.onclick,null);
});

test("consent uses visible definition lists and explicitly named controls, not hidden alternatives",()=>{
  const visible={getClientRects:()=>[{}]};
  const values=context.consentIdentity({innerText:"",querySelectorAll:selector=>
    selector==="dt, th" ? [{...visible,textContent:"Cognome",matches:s=>s==="dt",
      nextElementSibling:{...visible,innerText:"De Esempio",matches:s=>s==="dd"}}] :
    selector.startsWith("input") ? [{...visible,type:"text",getAttribute:()=>"Nome",value:"Ada Lia"},
      {getClientRects:()=>[],type:"text",getAttribute:()=>"Nome",value:"Altro"}] : []});
  assert.equal(values.fullNameSurnameFirst,"De Esempio Ada Lia");
});

test("consent VFG uses an explicit unit and the date of the paired creatinine",()=>{
  const rules=context.SegretarioConsentData;
  assert.equal(rules.readNumber("85","mL/min/1.73m²","vfg").value,"85");
  for (const raw of ["85",">90 mL/min","2 mg/dL"]) assert.equal(rules.readNumber(raw,"","vfg"),null);
  const patient={observations:{creatinine:{date:"01/01/2026",unit:"mg/dL"},
    vfg:{date:"01/01/2026",unit:"mL/min",value:"85"}}};
  const field={key:"vfg",paired:true};
  assert.equal(context.consentValue(field,patient),"85");
  patient.observations.creatinine.unit="µmol/L";
  assert.equal(context.consentValue(field,patient),"");
  patient.observations.creatinine.unit="mg/dL";
  patient.observations.vfg.date="02/01/2026";
  assert.equal(context.consentValue(field,patient),"");
  context.clinicalGrid=headers=>headers[1]==="Data prelievo" && headers[2]==="Valore" ? {rows:[
    {cells:{Accertamento:"eGFR CKD-EPI","Data prelievo":"01/01/2026",Valore:"85 mL/min"}},
    {cells:{Accertamento:"Clearance della creatinina","Data prelievo":"01/01/2026",Valore:"92 mL/min"}}
  ]} : null;
  assert.equal(context.consentMeasurementRows("vfg").length,1);
});

test("clicking printed boxes toggles only the selected page and never writes a locked answer",()=>{
  const view={scale:1,width:600,height:800,rotation:0,convertToViewportPoint:(x,y)=>[x,800-y],convertToPdfPoint:(x,y)=>[x,800-y]};
  const a={rect:[10,600,16,606],group:0}, b={rect:[30,600,36,606],group:0};
  const placements=[];
  const click=(box,page=1)=>context.consentToggleBox(placements,box,page,view);
  click({...a,locked:true});
  assert.equal(placements.length,0);
  click(a); click(b);
  assert.equal(placements.length,1);
  assert.equal(placements[0].printedBox,b);
  click(a,2);
  assert.equal(placements.length,2);
  click(b);
  assert.equal(placements.length,1);
  assert.equal(placements[0].page,2);
});

test("Eumed heading isolates the patient, checks surname and given name, restores the century",()=>{
  const read=context.SegretarioConsentData.patientHeading;
  const now=new Date(2026,6,6);
  const title="Dott. Medico Inventato - ESEMPIO ALESSANDRO (M) - età 21 (08/02/05) - SMPLSN05B08Z000X";
  const heading=read(title,now);
  assert.equal(heading.state,"matched");
  const values=context.consentIdentity({innerText:title,querySelectorAll:()=>[]},heading);
  assert.equal(values.surname,"ESEMPIO");
  assert.equal(values.name,"ALESSANDRO");
  assert.equal(values.birth,"08/02/2005");
  assert.equal(values.fullNameSurnameFirst,"ESEMPIO ALESSANDRO");
  const report=context.consentSourceReport({values,headingState:heading.state,observations:{}}).join(" ");
  assert.match(report,/nominativo verificato/);
  assert.doesNotMatch(report,/ESEMPIO|ALESSANDRO|SMPLSN|Inventato|2005/i);
  assert.equal(read(title.replace("21 (","45 ("),now).values.birth,undefined);
  assert.equal(read(title.replace("08/02","09/02"),now).state,"inconsistent");
  assert.equal(read(title.replace("SMPLSN","AAAAAA"),now).state,"inconsistent");
  assert.equal(read("Dott. Medico Inventato - ESEMPIO ALESSANDRO",now).state,"unrecognized");
});

test("compound patient names require a unique split and do not override conflicting fields",()=>{
  const read=context.SegretarioConsentData.patientHeading;
  const title="Dott.ssa Alfa Beta – DE ESEMPIO ADA (F) – età 45 (11/12/80) – DSMDAA80T51Z000X";
  const heading=read(title,new Date(2026,5,1));
  assert.equal(heading.values.surname,"DE ESEMPIO");
  assert.equal(heading.values.birth,"11/12/1980");
  assert.equal(heading.values.name,"ADA");
  const values=context.consentIdentity({innerText:"Nome: Altra",querySelectorAll:()=>[]},heading);
  assert.equal(heading.state,"conflict");
  assert.equal(values.name,"Altra");
  assert.equal(values.surname,undefined);
  const ambiguous=title.replace("DE ESEMPIO ADA","ESEMPIO IA ALESSANDRA").replace("DSMDAA","SMPLSN");
  assert.equal(read(ambiguous).state,"ambiguous");
});

test("actual consent reader maps a synthetic chart title into separate PDF suggestions",()=>{
  const title={innerText:"Dott. Uno Due - ESEMPIO ADA (F) - età 25 (08/02/2001) - SMPDAA01B48Z000X",
    closest:()=>title,querySelectorAll:()=>[]};
  title.textContent=title.innerText;
  const saved=context.currentVisitChart, grid=context.clinicalGrid;
  try {
    context.currentVisitChart=()=>({title,url:"synthetic"});
    context.clinicalGrid=()=>null;
    const patient=context.readConsentPatient();
    assert.equal(context.consentValue({key:"surname"},patient),"ESEMPIO");
    assert.equal(context.consentValue({key:"name"},patient),"ADA");
    assert.equal(context.consentValue({key:"weight"},patient),"");
    assert.equal(context.consentValue({key:"vfg"},patient),"");
  } finally { context.currentVisitChart=saved; context.clinicalGrid=grid; }
});

test("dashboard weight is read only from explicit measurements, not targets or urine",()=>{
  const rules=context.SegretarioConsentData;
  const rows=rules.weightPanel("Peso: 70,5 kg · misurato il 11/05/2026\nPeso ideale 65 kg\nPeso specifico: 1,021\nPeso (kg): 72\nPeso riferito: 85 kg");
  assert.equal(rows.length,2);
  assert.equal(rows[0].measuredOn,"11/05/2026");
  assert.equal(rows[0].raw,"70,5");
  assert.equal(rows[1].unit,"kg");
  assert.equal(rows[1].measuredOn,"");
  assert.equal(rules.reviewable(rows[1],"weight").value,"72");
});

test("serum catalog row keeps explicit eGFR separate and does not infer a result from the exam name",()=>{
  const rules=context.SegretarioConsentData;
  const exam={Accertamento:"CREATININA [S] con eventuale eGFR","Data prelievo":"01/04/2026"};
  const read=cells=>rules.resultRows({...exam,...cells},"Accertamento");
  assert.deepEqual(read({}),[]);
  const rows=read({Esito:"0,91 mg/dL eGFR: 88 mL/min/1,73m²"});
  assert.deepEqual(rows.map(r=>r.kind),["creatinine","vfg"]);
  assert.equal(rules.readNumber(rows[1].raw,rows[1].unit,"vfg").value,"88");
  assert.equal(read({Valore:"0,91",UM:"mg/dL"}).length,1);
  assert.equal(read({Valore:"0,91 mg/dL",Risultato:"eGFR >90 mL/min"}).length,1);
  for (const Accertamento of ["U-CREATININA","CREATININA [U] 24H","Clearance della creatinina","Albumina/creatinina"]) {
    assert.equal(read({Accertamento,Valore:"45 mg/dL"}).length,0);
  }
});

test("consent reads dashboard panel and reordered visible Eumed result columns together",()=>{
  const visible={getClientRects:()=>[1]};
  const body={...visible,innerText:"Peso 74 kg",matches:()=>false,querySelector:()=>null};
  const heading={...visible,textContent:"Dati fisiologici",childElementCount:0,nextElementSibling:body,closest:()=>null};
  const headers=["Data presc.","ESITO","Accertamento","Data"];
  const cells=arr=>arr.map(innerText=>({innerText,textContent:innerText}));
  const row={...visible,classList:{contains:()=>false},cells:cells(["10/10/2025","0,84 mg/dL; VFG 91 mL/min","CREATININA [S] con eventuale eGFR","11/10/2025"])};
  const table={...visible,tHead:{rows:[{cells:cells(headers)}],querySelectorAll:()=>[]},
    tBodies:[{rows:[row,{...row,getClientRects:()=>[]}]}]};
  const scope=vm.createContext({clinicalEl:()=>({}),SegretarioConsentData:context.SegretarioConsentData,
    document:{querySelectorAll:s=>s==="table"?[table]:s.startsWith("button.")?[]:[heading]}});
  vm.runInContext(source.slice(source.indexOf("  function clinicalGrid("),source.indexOf("  function readClinicalDashboard("))+source.slice(start,end),scope);
  const sources=scope.consentSources();
  const result=scope.consentReadings(sources,120);
  assert.equal(result.pending.weight[0].value,"74");
  assert.equal(result.pending.creatinine[0].value,"0,84");
  assert.equal(result.pending.vfg[0].value,"91");
  assert.equal(result.pending.vfg[0].displayDate,"11/10/2025");
  for (const kind of ["weight","creatinine","vfg"]) assert.equal(result.observations[kind].date,undefined);
  const report=scope.consentSourceReport({...result,counts:sources.counts,values:{}}).join(" ");
  assert.match(report,/Pannelli fisiologici=1/);
  assert.match(report,/righe accertamenti=1/);
  assert.doesNotMatch(report,/0,84|2025|74 kg|91 mL/);
});

test("confirmation belongs only to the same candidate and still respects the age limit",()=>{
  const today=new Date();
  const date=[today.getFullYear(),String(today.getMonth()+1).padStart(2,"0"),String(today.getDate()).padStart(2,"0")].join("-");
  const rows={weight:context.SegretarioConsentData.weightPanel("Peso 71 kg"),creatinine:[],vfg:[]};
  const candidate=context.consentReadings({rows},120).pending.weight[0];
  const choice={weight:{id:JSON.stringify(candidate),row:{measuredOn:date,raw:"71",unit:"kg",source:"synthetic"}}};
  assert.equal(context.consentReadings({rows},120,choice).observations.weight.value,"71");
  choice.weight.row.measuredOn="01/01/2000";
  assert.equal(context.consentReadings({rows},120,choice).observations.weight.value,undefined);
  choice.weight.row.measuredOn=date;
  rows.weight[0].raw="73";
  assert.equal(context.consentReadings({rows},120,choice).observations.weight.value,undefined);
});

test("only explicit weight confirmation can omit the measurement date",()=>{
  const rows={weight:context.SegretarioConsentData.weightPanel("Peso 71 kg"),creatinine:[],vfg:[]};
  const initial=context.consentReadings({rows},120);
  assert.equal(context.consentValue({key:"weight"},initial),"");
  const choice={weight:{id:JSON.stringify(initial.pending.weight[0]),row:{measuredOn:"",raw:"71",unit:"kg",source:"synthetic"}}};
  const patient=context.consentReadings({rows},120,choice);
  assert.equal(context.consentValue({key:"weight",unit:"kg"},patient),"71");
  assert.equal(context.consentValue({key:"weight"},patient),"71 kg");
  assert.equal(context.consentValue({key:"weightDate"},patient),"");
  for(const key of ["creatinine","vfg"]) {
    assert.equal(context.consentValue({key},{observations:{[key]:patient.observations.weight}}),"");
  }
  rows.weight[0].raw="73";
  assert.equal(context.consentValue({key:"weight"},context.consentReadings({rows},120,choice)),"");
});

test("Colpo d'occhio reads only the visible height and weight shortcut, pending confirmation",()=>{
  const visible={getClientRects:()=>[1]};
  const shortcut=(innerText,icon="\ue6b2")=>({...visible,querySelector:s=>
    s===".v-icon.Vaadin-Icons" ? {textContent:icon} : s===".v-nativebutton-caption" ? {...visible,innerText} : null});
  let buttons=[shortcut("168 x 64"),shortcut("122 / 80","\ue700")];
  const scope=vm.createContext({clinicalEl:()=>({}),clinicalGrid:()=>null,SegretarioConsentData:context.SegretarioConsentData,
    document:{querySelectorAll:s=>s==="button.colpoocchio.v-nativebutton"?buttons:[]}});
  vm.runInContext(source.slice(start,end),scope);
  const sources=scope.consentSources();
  assert.equal(sources.rows.weight.length,1);
  const result=scope.consentReadings(sources,120);
  assert.equal(scope.consentValue({key:"weight"},result),"");
  const row=result.pending.weight[0];
  assert.equal(row.value,"64");
  assert.equal(row.unit,"kg");
  const choice={weight:{id:JSON.stringify(row),row:{measuredOn:"",raw:row.value,unit:row.unit}}};
  const patient=scope.consentReadings(sources,120,choice);
  assert.equal(scope.consentValue({key:"weight",unit:"kg"},patient),"64");
  assert.equal(scope.consentValue({key:"weightDate"},patient),"");
  buttons=[shortcut("168 × 64,5")];
  assert.equal(scope.consentSources().rows.weight[0].raw,"64,5");
  assert.equal(scope.consentReadings(scope.consentSources(),120,choice).observations.weight.value,undefined);
  for(const list of [[shortcut("122 x 80","\ue700")],[shortcut("122 / 80")],[shortcut("--")],
      [shortcut("168 x 0")],[shortcut("168 x 64"),shortcut("175 x 83")],
      [{...shortcut("168 x 64"),getClientRects:()=>[]}]]) {
    buttons=list;
    assert.equal(scope.consentSources().rows.weight.length,0);
  }
});

test("switching signer removes the previous identity together with its mark",()=>{
  const view={scale:1,width:600,height:800,rotation:0,convertToViewportPoint:(x,y)=>[x,800-y],convertToPdfPoint:(x,y)=>[x,800-y]};
  const boxes=[650,580].map((y,i)=>({rect:[57,610-i*18,63,616-i*18],group:0,
    suggestions:[{page:8,key:"birth",rect:[120,y,180,y+12]}]}));
  const placements=[];
  for(const b of boxes){
    context.consentToggleBox(placements,b,8,view);
    assert.equal(placements.length,2);
    assert.equal(placements[1].roleBox,b);
  }
  context.removeConsentPlacement(placements,placements[0]);
  assert.equal(placements.length,0);
});

test("height follows only the confirmed dashboard pair, renal entries retain labels and units",()=>{
  const patient={observations:{weight:{height:"168",value:"64",unit:"kg",confirmedUndated:true},
    creatinine:{value:"0,85",unit:"mg/dL",date:"12/01/2026"},vfg:{value:"90",unit:"mL/min",date:"12/01/2026"}}};
  assert.equal(context.consentValue({key:"height"},patient),"168 cm");
  assert.equal(context.consentValue({key:"height"},{observations:{}}),"");
  assert.equal(context.consentValue({key:"creatinine",renalLabel:true},patient),"Cr 0,85 mg/dL");
  assert.equal(context.consentValue({key:"vfg",renalLabel:true},patient),"eGFR 90 mL/min");
});

test("multi-page consent export saves one page at a time and verifies the whole final copy",async()=>{
  const scope=vm.createContext({clinicalEl:()=>({}),Blob,SegretarioConsentData:context.SegretarioConsentData});
  vm.runInContext(source.slice(start,end),scope);
  const file=new Blob(["start"]),session={consentFile:file},written=[];
  const placements=[{page:5},{page:8},{page:5}];
  let verified=false,downloaded=false;
  Object.assign(scope,{session,file,sameVisitChart:()=>true,currentConsentPatient:()=>true,
    setDocumentBusy:()=>{},showConsentDownload:()=>{downloaded=verified;},
    writeConsentPlacements:async(pdf,batch)=>{written.push(batch.map(p=>p.page));},
    withLocalPdf:async(input,cb)=>{
      const data=await input.text();
      assert.equal(data,"start"+"!".repeat(written.length));
      return cb({saveDocument:async()=>data+"!",getFieldObjects:async()=>({})});
    },
    verifyConsentPlacements:async(pdf,all)=>{assert.equal(all,placements);verified=true;}
  });
  vm.runInContext("documentSession=session;documentFile.files=[file];",scope);
  await scope.downloadConsent(session,{},file,[],{},placements);
  assert.deepEqual(written,[[5,5],[8]]);
  assert.ok(downloaded);
});
