const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../segretario.js"), "utf8");
const start = source.indexOf("  let documentSession = null;");
const end = source.indexOf('  clinicalEl("modeVisit").onclick', start);
const jsonStart = source.indexOf("  function extractJSONObject(");
const jsonEnd = source.indexOf("  function attachOriginalLongReportText(", jsonStart);
const context = vm.createContext({
  clinicalEl: () => ({}),
  location: { href: "/synthetic" },
  document: { querySelectorAll: () => [] }
});
vm.runInContext(source.slice(jsonStart, jsonEnd) + source.slice(start, end), context);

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

test("ICD candidates reject negative, suspected, and family-history mentions", () => {
  assert.equal(context.visitProblemIsAffirmed("asma", "Sospetto di asma da verificare."), false);
  assert.equal(context.visitProblemIsAffirmed("diabete", "Familiarità per diabete."), false);
  assert.equal(context.visitProblemIsAffirmed("asma", "Nessun segno di asma."), false);
  assert.equal(context.visitProblemIsAffirmed("rinite", "Familiarità per asma. Diagnosi: rinite."), true);
});

test("evidence lookup serves fixed source links without adding search terms to the URL", () => {
  const sources = context.searchClinicalSources("clopidogrel");
  assert.equal(sources.length, 1);
  assert.match(sources[0].url, /^https:\/\/www.ema.europa.eu\//);
  assert.equal(context.searchClinicalSources("termine sintetico assente").length, 0);
});

test("flat consent places text in PDF coordinates and rejects placements outside the page", () => {
  const viewport = { scale: 2, width: 900, height: 1000, convertToPdfPoint: (x, y) => [x / 2, (1000 - y) / 2] };
  const placed = context.consentPlacement(viewport, 100, 200, 200, "Persona sintetica");
  assert.equal(placed.rect.join("|"), "50|384|154|400");
  assert.equal(context.consentPlacement(viewport, 800, 200, 200, "Persona sintetica"), null);
});
