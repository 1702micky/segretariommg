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

test("specialist analysis parses real JSON once and retains a condition on the following line", async () => {
  let request;
  context.ollamaChatOnce = async (messages, _progress, _budget, schema) => {
    request = { messages, schema };
    return JSON.stringify({
      diario: [{ riga: 1, fino: 2, testo: "Contattare il curante a 7 giorni se compaiono sintomi." }],
      paziente: [{ riga: 1, fino: 2 }], medico: [{ riga: 0 }, { riga: 2, fino: 1 }], problemi: []
    });
  };
  context.inputText = "Contattare il curante a 7 giorni.\nSolo se compaiono sintomi.";
  vm.runInContext(`
    visitText.value = inputText;
    documentSession = {};
    loadVisitCatalog = async () => [];
    renderVisitResult = (_session, result) => { globalThis.visitResult = result; };
  `, context);
  await vm.runInContext("analyzeVisit(documentSession)", context);
  assert.match(request.messages[1].content, /\[2\] Solo se compaiono sintomi/);
  assert.equal(context.visitResult.diario.length, 1);
  assert.equal(context.visitResult.paziente[0].text, "Contattare il curante a 7 giorni. Solo se compaiono sintomi.");
  assert.equal(context.visitResult.medico.length, 0);
});

test("specialist source joins OCR line breaks before assigning evidence references", () => {
  const lines = context.visitSourceLines("Per il curante: non ripetere\nl'emocromo.\nControllo tra 2 mesi.");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "Per il curante: non ripetere l'emocromo.");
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
