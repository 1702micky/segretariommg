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
  const patient = { values: { creatinine: "0,82 mg/dL", weight: "78 kg", fullName: "Persona Sintetica" } };
  assert.equal(context.consentFieldValue({ name: "Modello.Creatinina_mg_dL" }, patient), "0,82");
  assert.equal(context.consentFieldValue({ name: "Peso_kg" }, patient), "78");
  assert.equal(context.consentFieldValue({ name: "Nome_e_cognome" }, patient), "Persona Sintetica");
  assert.equal(context.consentFieldValue({ name: "Creatinina_mg_dL" }, { values: { creatinine: "90 µmol/L" } }), "");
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

test("consent bulk No only offers empty, editable and explicitly paired answers", () => {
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
