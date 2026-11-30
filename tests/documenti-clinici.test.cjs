const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../segretario.js"), "utf8");
const start = source.indexOf("  let documentSession = null;");
const end = source.indexOf('  clinicalEl("modeVisit").onclick', start);
const context = vm.createContext({
  clinicalEl: () => ({}),
  location: { href: "/synthetic" },
  document: { querySelectorAll: () => [] }
});
vm.runInContext(source.slice(start, end), context);

test("specialist preview keeps exact instructions and rejects unsupported quantities and diagnoses", () => {
  const quote = "Ripetere emocromo tra 3 mesi solo se indicato al controllo.";
  const diagnosis = "Diagnosi: ipertensione essenziale.";
  const result = context.readVisitItems({
    diario: [{ testo: "Controllo a 6 mesi", fonte: quote }],
    paziente: [{ testo: "Ripetere emocromo a 3 mesi", fonte: quote }],
    medico: [{ testo: "Prescrivere altro", fonte: "Passaggio inventato" }],
    problemi: [{ testo: "ipertensione essenziale", fonte: diagnosis },
      { testo: "diabete", fonte: diagnosis }]
  }, quote + "\n" + diagnosis);
  assert.equal(result.diario.length, 0);
  assert.equal(result.paziente[0].text, quote);
  assert.equal(result.medico.length, 0);
  assert.equal(result.problemi.length, 1);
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
