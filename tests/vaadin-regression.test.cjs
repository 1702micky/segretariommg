const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Exercise production functions directly, without loading Eumed or patient data.
const scripts = require('../manifest.json').content_scripts[0].js;
const source = scripts.map(file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')).join('\n');
const labMatching = require('../vendor/segretario-mmg/lab-matching.js');
function load(names, globals = {}, existingContext = null) {
  const context = existingContext || vm.createContext({ SegretarioLab: labMatching, sleep: async () => {}, eumedAction: (target, method, ...args) => target?.[method](...args), ...globals });
  for (const name of names) {
    if (Object.hasOwn(labMatching, name)) {
      context[name] = labMatching[name];
      continue;
    }
    const match = new RegExp(`^  (?:async )?function ${name}\\(`, 'm').exec(source);
    assert.ok(match, `Production function ${name} exists`);
    const tail = source.slice(match.index + match[0].length);
    const next = /\n  (?:async )?function \w+\(/.exec(tail);
    const end = next ? match.index + match[0].length + next.index : source.length;
    vm.runInContext(source.slice(match.index, end), context);
  }
  return context;
}
const item = () => ({ catalogCode: '90.56.3_2', exam: 'ANTIGENE CARCINOEMBRIONARIO CEA' });
test('approfondimento Bactrim usa una scheda pertinente e lascia condizionali le interazioni', () => {
  const c=load(['clinicalNsaidReview','clinicalEvidence','readClinicalExplanation']);
  const drug={name:'BACTRIM*16CPR 160MG+800MG',latest:'2025-02-12',marked:false,sources:[{product:'BACTRIM*16CPR 160MG+800MG'}]};
  const facts=c.clinicalEvidence(drug,[drug],'2025-01-15');
  assert.ok(facts.some(f=>f.url && f.text.includes('potassiemia')));
  assert.ok(facts.some(f=>f.text.includes('successiva')));
  const parse=(risposta,fonti)=>c.readClinicalExplanation(JSON.stringify({risposta,fonti}),facts,'Cosa verificare?');
  assert.throws(()=>parse('Cosa verificare?',['F1']));
  assert.throws(()=>parse('Risposta dichiarativa.',['inventata']));
  assert.equal(parse('Prescrizione successiva alla sospensione riferita.',['F1','F2']).fonti.length,2);
  const other={...drug,sources:[{product:'Prodotto sintetico'}],name:'Prodotto sintetico'};
  assert.ok(c.clinicalEvidence(other,[other],'').every(f=>!f.url));
});
test('quesito FANS valuta le altre terapie e distingue una prescrizione storica', () => {
  const c=load(['clinicalNsaidReview','clinicalEvidence']);
  const med=(name,marked)=>({name,marked,latest:'',sources:[{product:name}]});
  const chosen=med('Prodotto sintetico',true);
  const mtx=med('REUMAFLEX*15MG 0,30ML SC 4SIR',true);
  const old=med('OKI*OS GRAT 30BUST BIPAR 80MG',false);
  const all=[chosen,mtx,old];
  const question='Posso associare un FANS per pochi giorni?';
  const facts=c.clinicalEvidence(chosen,all,'',question);
  assert.ok(facts.some(f=>f.url && f.text.includes('eliminazione renale')));
  assert.ok(facts.some(f=>f.text.includes('altre prescrizioni') && f.text.includes('al bisogno')));
  assert.equal(c.clinicalNsaidReview('Data della prescrizione?',all).length,0);
  assert.equal(c.clinicalNsaidReview(question,[chosen,{...mtx,marked:false},old]).length,0);
  assert.equal(c.clinicalNsaidReview('Posso associare ibuprofene?',all).length,3);
});
test('clinical review retains marked medicines, source rows and latest visible date', () => {
  const c = load(['clinicalDate','clinicalProduct','clinicalMedicines']);
  const row = (product, date, marked) => ({marked,cells:{'Farmaco / presidio sanitario':product,'Data presc.':date}});
  const drugs=c.clinicalMedicines([
    row('CLOPIDOGREL DOC*28CPR RIV 75MG','01/01/2025',true),
    row('CLOPIDOGREL ZEN*28CPR RIV 75MG','12/02/2025',false),
    row('CARDIOASPIRIN*30CPR GAST 100MG','31/02/2025',true),
    row('PRODOTTO FITTIZIO','01/12/2025',false)]);
  assert.equal(drugs.length,3);
  const clop=drugs.find(d=>d.name==='Clopidogrel 75 mg');
  assert.equal(clop.marked,true);
  assert.equal(clop.latest,'2025-02-12');
  assert.equal(clop.sources.length,2);
  assert.equal(drugs.find(d=>d.name.startsWith('Acido')).latest,'');
  assert.equal(drugs.at(-1).marked,false);
});
test('clinical review compares the current reported stop with the visible prescription date', () => {
  const c = load(['clinicalNsaidReview', 'clinicalEvidence', 'clinicalChronologyOnly']);
  const drug = { name: 'Prodotto sintetico', marked: true, latest: '2026-10-12', sources: [] };
  const laterPrescription = c.clinicalEvidence(drug, [drug], '2026-10-04')[1].text;
  assert.match(laterPrescription, /04\/10\/2026.*12\/10\/2026.*successiva/);
  const earlierPrescription = c.clinicalEvidence(drug, [drug], '2026-10-17')[1].text;
  assert.match(earlierPrescription, /17\/10\/2026.*12\/10\/2026.*precede/);
  assert.doesNotMatch(earlierPrescription, /04\/10\/2026/);
  assert.match(c.clinicalEvidence(drug, [drug], '2026-10-12')[1].text, /coincide/);
  assert.equal(c.clinicalChronologyOnly('Cosa cambia nel confronto delle date?'), true);
  assert.equal(c.clinicalChronologyOnly('Dopo la sospensione riferita, cosa verifico e perché?'), true);
  assert.equal(c.clinicalChronologyOnly('Dopo la sospensione riferita posso riprendere la terapia?'), false);
  assert.equal(c.clinicalChronologyOnly('Prima del rinnovo quali verifiche hanno priorità?'), false);
});
test('clinical review rejects a prescription status restated as proven use', () => {
  const c = load(['readClinicalExplanation']);
  const facts = [{ id: 'F1', text: 'Prescrizione sintetica registrata come continuativa' }];
  const pack = risposta => JSON.stringify({ risposta, fonti: ['F1'] });
  assert.throws(() => c.readClinicalExplanation(pack('L’assunzione di Esempio risulta continuativa.'), facts, 'Che cosa verificare?'));
  assert.equal(c.readClinicalExplanation(pack('L’assunzione non risulta documentata.'), facts, 'Che cosa verificare?').fonti[0], 'F1');
});
test('clinical review discards a pending answer after a chart switch', () => {
  const session={key:'A',node:{},table:{}};
  const status={};
  let cleared=false;
  const c=load(['clinicalCurrent'],{clinicalSession:session,readClinicalDashboard:()=>({...session,key:'B'}),
    closeClinicalReview:()=>{cleared=true;},clinicalEl:()=>status});
  assert.equal(c.clinicalCurrent(session),false);
  assert.equal(cleared,true);
  assert.match(status.textContent,/Rileggi/);
});
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
const headers = [{textContent:'Accertamento',cellIndex:0,getAttribute:()=>null}, {textContent:'Data presc.',cellIndex:1,getAttribute:()=>null}, {textContent:'Data esito',cellIndex:2,getAttribute:()=>null}];
const row = (text, index = '1', prescriptionDate = today(), resultDate = '') => ({ textContent: text, getAttribute: () => index,
  querySelectorAll: () => [text, prescriptionDate, resultDate].map(textContent => ({textContent,getAttribute:()=>null})) });
function gridContext() {
  const state = { total: '10', rows: [] };
  const grid = {
    querySelector: () => ({ getAttribute: () => state.total }),
    querySelectorAll: selector => selector.includes('thead') ? headers : state.rows,
  };
  const context = load(['normalizeExamName', 'prescriptionRowText', 'normalizePrescriptionRowText', 'getPrescriptionListRowCount',
    'sanitizeCreationCatalogAlias','prescriptionRowMatchesItem', 'isValidCalendarDateParts', 'normalizeDateValue', 'prescriptionListRowDate', 'getPrescriptionRowEvidence',
    'getPrescriptionWriteSnapshot', 'findNewPrescriptionRow', 'waitPrescriptionExemption','waitForPrescriptionRowAdded',
    'writePrescriptionListItem'], { getPrescriptionListGrid: () => grid });
  return { state, context };
}

test('typed text without a real option is rejected for both code and aliases', async () => {
  const input = { value: 'ANTIGENE', closest: () => null };
  const diagnostics=[];
  const context = load(['normalizeExamName', 'chooseFilterSelectOptionFilteredFirst',
    'chooseNonPrescribedAccertamento'], {
    triggerNonPrescribedCatalogFilter: async (field, text) => { field.value = text; return true; },
    waitForFilterSelectOption: async () => null,
    nearestControlFromCaption: () => input,
    recordDiagnosticEvent: (kind,data) => diagnostics.push({kind,...data}),
  });
  const result = await context.chooseNonPrescribedAccertamento(input, {
    catalogEntry: { code: 'OTHER', name: 'ANTIGENE', aliases: ['ALIAS'] },
  });
  assert.equal(result, false);
  assert.ok(diagnostics.some(event=>event.kind==='catalogo_non_prescritto' && event.targetIsCode && event.step===1));
  assert.ok(diagnostics.every(event=>!Object.hasOwn(event,'target') && !Object.hasOwn(event,'exam')));
});

test('a real clicked option is accepted', async () => {
  let clicks = 0;
  const context = load(['normalizeExamName', 'chooseFilterSelectOptionFilteredFirst'], {
    triggerNonPrescribedCatalogFilter: async () => true,
    waitForFilterSelectOption: async () => ({}),
    commitFilterSelectOptionWithTab: async () => { clicks++; return true; },
  });
  assert.equal((await context.chooseFilterSelectOptionFilteredFirst({}, 'TEST', { requireRealOption: true })).success, true);
  assert.equal(clicks, 1);
});

test('an existing row with unchanged total is never a new insertion', async () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA')];
  const before = context.getPrescriptionWriteSnapshot(item());
  assert.equal(await context.waitForPrescriptionRowAdded(before, item(), 100), null);
});

test('total growth without a matching row is insufficient', () => {
  const { state, context } = gridContext();
  const before = context.getPrescriptionWriteSnapshot(item());
  state.total = '11'; state.rows = [row('90.56.3_3 GLYPICAN')];
  assert.equal(context.findNewPrescriptionRow(before, item()), null);
});

test('new matching evidence plus increased total confirms insertion', () => {
  const { state, context } = gridContext();
  const before = context.getPrescriptionWriteSnapshot(item());
  state.total = '11'; const added = row('90.56.3_2 CEA'); state.rows = [added];
  assert.equal(context.findNewPrescriptionRow(before, item()), added);
});

test('a stale matching row plus unrelated growth is rejected', () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA')];
  const before = context.getPrescriptionWriteSnapshot(item());
  state.total = '11'; state.rows.push(row('CREATININA', '2'));
  assert.equal(context.findNewPrescriptionRow(before, item()), null);
});

test('virtualized DOM size never substitutes for missing aria-rowcount', async () => {
  const { state, context } = gridContext(); state.total = null;
  state.rows = [row('CREATININA')];
  assert.equal(context.getPrescriptionListRowCount(), null);
  const result = await context.writePrescriptionListItem(item());
  assert.equal(result.success, false);
});

test('a previously visible exam blocks automatic insertion', async () => {
  const { state, context } = gridContext(); state.rows = [row('90.56.3_2 CEA')];
  const result = await context.writePrescriptionListItem(item());
  assert.equal(result.success, false);
  assert.match(result.field, /gia visibile.*odierna/);
});

test('old prescriptions do not block today even when their result date is today', async () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA', '1', '01/01/2001', today())];
  let attempts = 0;
  context.writePrescriptionListItemAttempt = async () => { attempts++; return {success:true}; };
  assert.equal((await context.writePrescriptionListItem(item())).success, true);
  assert.equal(attempts, 1);
  const snapshot = context.getPrescriptionWriteSnapshot(item());
  assert.equal(snapshot.todayMatches, 0); assert.equal(snapshot.unknownDateMatches, 0);
});

test('today prescriptions block even when their result date is old', async () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA', '1', today(), '01/01/2001')];
  assert.match((await context.writePrescriptionListItem(item())).field, /odierna/);
});

test('unknown prescription date is reported as unreadable rather than as a duplicate today', async () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA', '1', '', today())];
  const result = await context.writePrescriptionListItem(item());
  assert.equal(result.success, false); assert.match(result.field, /Data presc. non leggibile/);
});

test('old matching rows cannot confirm an unrelated new row when their virtual index changes', () => {
  const { state, context } = gridContext();
  state.rows = [row('90.56.3_2 CEA', '1', '01/01/2001')];
  const before = context.getPrescriptionWriteSnapshot(item());
  state.total = '11';state.rows = [row('90.56.3_2 CEA', '2', '01/01/2001')];
  assert.equal(context.findNewPrescriptionRow(before, item()), null);
  state.rows.push(row('90.56.3_2 CEA', '1', today()));
  assert.ok(context.findNewPrescriptionRow(before, item()));
});

test('prescription date follows the named header and aria column, never another date', () => {
  const {context} = gridContext();
  const grid = {querySelectorAll:()=>[
    {textContent:'Data esito',getAttribute:()=> '1'},
    {textContent:'Data presc.',getAttribute:()=> '3'},
  ]};
  const testRow={querySelectorAll:()=>[
    {textContent:today(),getAttribute:()=> '1'},
    {textContent:'01/02/2001',getAttribute:()=> '3'},
  ]};
  assert.equal(context.prescriptionListRowDate(testRow,grid),'2001-02-01');
  const unknownGrid={querySelectorAll:()=>[{textContent:'Data esito',getAttribute:()=> '1'}]};
  assert.equal(context.prescriptionListRowDate(testRow,unknownGrid),'');
});

test('calendar-invalid dates are never interpreted as an old prescription', () => {
  const {context} = gridContext();
  assert.equal(context.prescriptionListRowDate(row('CEA','1','31/02/2001'),{querySelectorAll:()=>headers}),'');
});

test('pending confirmation blocks manual retry until the actual new row is verified', async () => {
  const { state, context } = gridContext(); const target = item();
  target.prescriptionPendingSnapshot = context.getPrescriptionWriteSnapshot(target);
  const pending = await context.writePrescriptionListItem(target);
  assert.equal(pending.success, false); assert.equal(pending.confirmationSent, true);
  state.total = '11'; state.rows = [row('90.56.3_2 CEA')];
  assert.equal((await context.writePrescriptionListItem(target)).success, true);
  assert.equal(target.prescriptionPendingSnapshot, undefined);
});

test('a submitted but unverified confirmation is not retried automatically', async () => {
  const { context } = gridContext(); let attempts = 0;
  context.writePrescriptionListItemAttempt = async () => {
    attempts++; return { success: false, confirmationSent: true, field: 'unverified' };
  };
  assert.equal((await context.writePrescriptionListItem(item())).success, false);
  assert.equal(attempts, 1);
});

test('catalog codes match whole identifiers, not a longer code prefix', () => {
  const { context } = gridContext();
  assert.equal(context.prescriptionRowMatchesItem(row('90.56.3_20 OTHER'), item()), false);
  assert.equal(context.prescriptionRowMatchesItem(row('90.56.3_2 CEA'), item()), true);
});

test('real writer retains pending state after a click and never clicks again on retry', async () => {
  let clicks = 0;
  const state = { total: '10', rows: [] };
  const form = { accertamento: {}, exemption: {}, priority: { value: '' }, confirm: {} };
  const context = load(['normalizeExamName', 'prescriptionRowText', 'normalizePrescriptionRowText', 'getPrescriptionListRowCount',
    'sanitizeCreationCatalogAlias','prescriptionRowMatchesItem', 'isValidCalendarDateParts', 'normalizeDateValue', 'prescriptionListRowDate', 'getPrescriptionRowEvidence', 'getPrescriptionWriteSnapshot',
    'findNewPrescriptionRow', 'waitPrescriptionExemption','waitForPrescriptionRowAdded',
    'waitForPrescriptionListForm', 'writePrescriptionListItemAttempt', 'writePrescriptionListItem'], {
    getPrescriptionListGrid: () => ({
      querySelector: () => ({ getAttribute: () => state.total }),
      querySelectorAll: selector => selector.includes('thead') ? headers : state.rows,
    }),
    getPrescriptionListForm: () => form,
    choosePrescriptionCatalogEntry: async () => true,
    prescriptionTabTo: async () => true,
    vaadinClick: () => { clicks++; },
  });
  const target = item();
  assert.equal((await context.writePrescriptionListItem(target)).confirmationSent, true);
  assert.ok(target.prescriptionPendingSnapshot);
  assert.equal((await context.writePrescriptionListItem(target)).success, false);
  assert.equal(clicks, 1);
  state.total = '11'; state.rows = [row('90.56.3_2 CEA')];
  assert.equal((await context.writePrescriptionListItem(target)).success, true);
  assert.equal(clicks, 1);
});

test('TSH is recognized by the real catalog alias when the grid omits code and canonical name', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../lab_catalog.json'), 'utf8')).entries;
  const entry = catalog.find(entry => entry.code === '90.41.8_0');
  const target = { catalogCode: entry.code, exam: entry.name, catalogEntry: entry };
  const { context, state } = gridContext();
  const before = context.getPrescriptionWriteSnapshot(target);
  state.total = '11';
  state.rows = [row('TIREOTROPINA (TSH 3° GENERAZIONE) RIFLESSO')];
  assert.equal(context.findNewPrescriptionRow(before, target), state.rows[0]);
  assert.equal(context.prescriptionRowMatchesItem(row('TIREOTROPINA (TSH) SENZA REFLEX'), target), false);
});

test('cell boundaries are preserved when row textContent joins the exam to a number', () => {
  const { context } = gridContext();
  const joined = row('90.56.3_2 CEA1');
  joined.querySelectorAll = () => [{ textContent: '90.56.3_2 CEA' }, { textContent: '1' }];
  assert.equal(context.prescriptionRowMatchesItem(joined, item()), true);
});

test('prescription synonyms select real catalog entries without confusing glycated albumin', () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../lab_catalog.json'), 'utf8')).entries;
  const context = load(['normalizeExamName', 'sanitizeCreationCatalogAlias', 'prescriptionUrineCulture', 'preferredPrescriptionCatalogEntry'], {
    directCatalogCodeFromPrescriptionLabel: () => null,
    findCatalogEntryByCode: code => catalog.find(entry => entry.code === code),
    isMolecularMicrobiologyText: () => false,
  });
  assert.equal(context.preferredPrescriptionCatalogEntry('glicata').code, '90.28.1_0');
  assert.equal(context.preferredPrescriptionCatalogEntry('alanina amino transferasi').code, '90.04.5_0');
  assert.equal(context.preferredPrescriptionCatalogEntry('alanina aminotransferasi').code, '90.04.5_0');
  assert.equal(context.preferredPrescriptionCatalogEntry('aspartato amino transferasi').code, '90.09.2_0');
  assert.equal(context.preferredPrescriptionCatalogEntry('albumina glicata'), null);
});

function resolverContext() {
  const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../lab_catalog.json'), 'utf8')).entries;
  const context = load(['normalizeExamName', 'getExamConcept', 'detectSpecimen', 'significantTokens',
    'specimenCompatible', 'stripSpecimenPrefix', 'catalogScore', 'findCatalogEntryByCode', 'catalogEntrySpecimen',
    'sanitizeCreationCatalogAlias', 'serologyFamilyState', 'preferredCreationCatalogDecision',
    'creationCatalogScore', 'matchCatalogForCreation', 'buildUnprescribedDecisionContext',
    'buildPrescriptionDecisionContext', 'isMolecularMicrobiologyText',
    'directCatalogCodeFromPrescriptionLabel', 'prescriptionUrineCulture', 'preferredPrescriptionCatalogEntry', 'resolvePrescriptionListItems'],
    { labCatalog: catalog });
  return context;
}

test('dated result lists retain row dates and units before values', () => {
  const c = load(['normalizeExamName','detectSpecimen','getExamConcept',
    'isValidCalendarDateParts','normalizeDateValue','extractDatedResultList','detectKnownLabLayout'],
    {reportContainsLongReportCluster:()=>false});
  const source = [
    '17/10/2026 Emoglob.Glicata HbA1c mmol/mol 54',
    '17/10/2026 Emoglob.Glicata HbA1c % 7,1',
    '28/10/2026 Glicemia a digiuno mg/dl 142',
    '17/10/2026 SGOT UI/L 26',
    '17/10/2026 Ac. Urico mmol/l 0,3'
  ].join('\n');
  const rows = c.extractDatedResultList(source);
  assert.equal(c.detectKnownLabLayout(source),'DATED_RESULT_LIST');
  assert.deepEqual(Array.from(rows, x=>x.value),['54','7,1','142','26','0,3']);
  assert.equal(rows[2].reportDate,'2026-10-28');
  assert.equal(rows[0].reportDate,'2026-10-17');
  assert.deepEqual(Array.from(rows, x=>c.getExamConcept(x.exam)),
    ['HBA1C','HBA1C','GLUCOSE','AST','URIC_ACID']);
  assert.equal(c.extractDatedResultList('31/02/2026 Glicemia mg/dl 130\n17/10/2026 SGOT UI/L 26\n17/10/2026 Urea mmol/l 6').length,2);
});

test('Synlab specific IgE long report keeps measured allergens and flags missing values', () => {
  const c=load(['normalizeExamName','getLongReportKind','reportReallyContainsLongReportKind',
    'buildSynlabSpecificIgeReport']);
  const target='IgE SPECIFICHE ALLERGOLOGICHE QUANTITATIVO PER INALANTI E ALIMENTI. Fino a 12 allergeni';
  const source=['DOSAGGIO IgE SPECIFICHE ALLERGOLOGICHE',
    's - F47 - Aglio <0,10 kU/L','Concentrazione','Classe 0',
    's - G1 - Graminacea','Concentrazione <0,20 kU/L','Classe 0',
    's - F1 - Albume','Concentrazione','Classe'].join('\n');
  assert.equal(c.getLongReportKind(target),'IGE_SPECIFICHE');
  assert.equal(c.reportReallyContainsLongReportKind(source,'IGE_SPECIFICHE'),true);
  const report=c.buildSynlabSpecificIgeReport(source);
  assert.match(report,/F47 - Aglio: <0,10 kU\/L/);
  assert.match(report,/G1 - Graminacea: <0,20 kU\/L/);
  assert.match(report,/F1 - Albume: risultato non indicato nel testo/);
});

test('ULSS6 allergen panel spans pages without using the IgE total result', () => {
  const c=load(['normalizeExamName','getLongReportKind','reportReallyContainsLongReportKind',
    'cleanReportLines','buildUlss6SpecificIgeReport']);
  const source=['P-IgE TOTALI\t75\tkU/L\t0 - 160',
    'DIAG. ALLERGOLOGICA (IgE specifiche)\t-\tkUa/L\t< 0.1 kUa/L',
    'g205 rPhl p 1, Phleum pratense\t<0.10\tkUa/L',
    '=== PAGINA 2 - TESTO PDF ===',
    'd209 rDer p 23, D. Pteronyssinus\t2.53\tkUa/L'].join('\n');
  assert.equal(c.reportReallyContainsLongReportKind(source,'IGE_SPECIFICHE'),true);
  const text=c.buildUlss6SpecificIgeReport(source);
  assert.match(text,/g205 rPhl p 1, Phleum pratense: <0.10 kUa\/L/);
  assert.match(text,/d209 rDer p 23, D\. Pteronyssinus: 2.53 kUa\/L/);
  assert.doesNotMatch(text,/P-IgE TOTALI|\b75\b/);
});

test('ULSS6 fecal calprotectin and anti-tTG IgA resolve separately from serum IgA', () => {
  const c=reportContext();
  load(['extractUlss6DirectResults','normalizedUnitLoose','unitCompatibleWithConcept',
    'resolveExamName','chooseResolutionForModelResult','estimateResolvedGridTargets'],{},c);
  load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange',
    'isUrineComponentLabel','extractPaddleTabularResults'],{},c);
  const targets=['CALPROTECTINA [FECI]','ANTICORPI ANTI TRANSGLUTAMINASI (tTG) (IgA)','IMMUNOGLOBULINE - IgA [S]'];
  c.getAvailableExams=()=>targets;
  c.getLongReportKind=()=>'';
  const fecal=c.extractUlss6DirectResults('CALPROTECTINA FECALE\t20\tug/g feci\t< 50');
  assert.deepEqual(Array.from(fecal,x=>[x.value,x.unit]),[['20','ug/g']]);
  assert.equal(c.estimateResolvedGridTargets(fecal).has(targets[0]),true);
  assert.equal(c.getExamConcept('S-Ac Anti-TRANSGLUTAMINASI IgA'),'TTG_IGA');
  assert.equal(c.getExamConcept(targets[1]),'TTG_IGA');
  assert.equal(c.getExamConcept(targets[2]),'IGA');
  assert.equal(c.chooseResolutionForModelResult('S-Ac Anti-TRANSGLUTAMINASI IgA',
    'S-Ac Anti-TRANSGLUTAMINASI IgA','U/mL').resolution.exam,targets[1]);
  const ttg=c.extractPaddleTabularResults('S-Ac Anti-TRANSGLUTAMINASI IgA\t<0.1\tU/mL\t< 7 ASSENTI');
  assert.equal(ttg.length,1);
  assert.equal(c.estimateResolvedGridTargets(ttg).has(targets[1]),true);
  assert.equal(c.unitCompatibleWithConcept('TTG_IGA','mg/dL'),false);
});

test('AOU microbiology separates measured Parvovirus IgG from qualitative serology', () => {
  const c = reportContext();
  load(['detectKnownLabLayout', 'getKnownLayoutDisplayName', 'extractAouSerologyManualResults',
    'normalizedUnitLoose', 'unitCompatibleWithConcept', 'normalizeOcrDisplayUnit',
    'isLikelyLabUnitToken', 'detectUrineClusterRange', 'isUrineComponentLabel',
    'extractPaddleTabularResults', 'resolveExamName',
    'chooseResolutionForModelResult', 'estimateResolvedGridTargets'], {}, c);
  const targets = [
    'VIRUS EPATITE B [HBV] ANTIGENE HBsAg. Non associabile a 91.18.6 VIRUS HBV [HBV] REFLEX',
    'VIRUS EPATITE C [HCV] ANTICORPI',
    'VIRUS IMMUNODEFICENZA ACQUISITA [HIV 1-2] TEST COMBINATO ANTICORPI E ANTIGENE P24',
    'TREPONEMA PALLIDUM ANTICORPI - SIERO/PLASMA',
    'VIRUS PARVOVIRUS B19 IgM (sospetta infezione/gravidanza)',
    'VIRUS PARVOVIRUS B19 IgG (sospetta infezione/gravidanza)',
    'TOXOPLASMA ANTICORPI IgG e IgM',
    'TIREOTROPINA [TSH] TEST REFLEX.',
    'FERRO [S]'
  ];
  c.getAvailableExams = () => targets;
  c.getLongReportKind = () => '';
  c.matchCatalogForCreation = () => null;
  c.reportContainsLongReportCluster = () => false;
  const source = [
    'AZIENDA OSPEDALE - UNIVERSITÀ PADOVA', 'U.O.C. Microbiologia e Virologia',
    'Esame\tRisultato\tU. di misura\tV. di riferimento', 'INDAGINE SIEROIMMUNOLOGICA',
    'Marcatori HBV', 'HBs Ag\tNegativo', 'Marcatori HCV',
    'Ac. anti-HCV (epatite C)\tNegativo', 'Ac anti - HIV 1-2\tNegativo',
    'Commento: negativo per Agp24 HIV1 e per Ab anti HIV1-2.',
    'Ac. anti-Parvovirus B19 IgM\tNegativo',
    'Ac. anti-Parvovirus B19 IgG\t116\tUI/mL\tNegativo: <2.00',
    'Ac anti-Treponema pallidum (IgM+IgG)\tNegativo',
    'Ac anti-Toxoplasma gondii IgM\tNegativo',
    '=== PAGINA 3 - TESTO PDF ===',
    'Ac anti-Toxoplasma gondii IgG\t<3\tUI/mL\tNegativo: <7.19'
  ].join('\n');
  assert.equal(c.detectKnownLabLayout(source), 'AOU_PADOVA_SEROLOGY');
  const numeric = c.extractPaddleTabularResults(source);
  assert.deepEqual(Array.from(numeric, x => [x.exam, x.value, x.unit]),
    [['Ac. anti-Parvovirus B19 IgG', '116', 'UI/mL']]);
  assert.equal(c.getExamConcept(numeric[0].exam), c.getExamConcept(targets[5]));
  assert.equal(c.estimateResolvedGridTargets(numeric).has(targets[5]), true);
  const manual = c.extractAouSerologyManualResults(source, targets);
  assert.equal(manual.length, 6);
  assert.ok(manual.some(x => x.text === targets[6] && /IgM Negativo; IgG <3 UI\/mL/.test(x.reason)));
  assert.ok(manual.every(x => ![targets[5], targets[7], targets[8]].includes(x.text)));
  assert.equal(c.extractAouSerologyManualResults(source.replace('Ac anti - HIV 1-2\tNegativo',
    'Ac anti - HIV 1-2\tNegativo\nAc anti - HIV 1-2\tPositivo'), targets)
    .some(x => x.text === targets[2]), false);
});

test('known AOU serology does not send manual or absent targets to AI', async () => {
  const manualTarget = 'VIRUS EPATITE C [HCV] ANTICORPI';
  const absentTarget = 'FERRO [S]';
  const c = load(['normalizeExamName', 'getExamConcept', 'significantTokens',
    'targetConceptTerms', 'residualTargetHasTextAnchor',
    'shouldSendResidualTargetToQwen', 'prepareResidualQwenPlan'], {
    extractFromReport: async () => ({labLayout: 'AOU_PADOVA_SEROLOGY', results: [], longReports: [],
      uncertain: [{text: manualTarget, _manualQualitativeTarget: manualTarget,
        reason: 'Nel referto: anti-HCV Negativo. Esito da riportare manualmente.'}]}),
    collectStrongResolvedTargets: () => new Set(),
    detectKnownLabLayout: () => 'AOU_PADOVA_SEROLOGY',
    getUnclaimedAiEvidence: () => ({count: 3}),
    matchCatalog: () => null,
    getLongReportKind: () => ''
  });
  const plan = await c.prepareResidualQwenPlan('Ac. anti-HCV (epatite C)\tNegativo',
    [manualTarget, absentTarget]);
  assert.deepEqual(Array.from(plan.residualTargets), []);
  assert.deepEqual(Array.from(plan.skippedNoEvidenceTargets), [manualTarget, absentTarget]);
});

test('AOU qualitative finding is shown for manual entry, not as absent', () => {
  const c = load(['normalizeExamName', 'detectSpecimen', 'getExamConcept',
    'getLongReportKind', 'dedupeRecognizedNotInGrid', 'cloneResultWithSource',
    'enrichEquivalentResult', 'extractionHasAmbiguityForExam',
    'isUnmatchedAiRangeWarning', 'mergeIndependentReadings']);
  const target = 'VIRUS EPATITE C [HCV] ANTICORPI';
  const absent = 'FERRO [S]';
  const parser = {results: [], longReports: [], recognizedNotInGrid: [], rejected: [],
    uncertain: [{text: target, reason: 'Nel referto: anti-HCV Negativo. Esito da riportare manualmente.',
      _manualQualitativeTarget: target}]};
  const merged = c.mergeIndependentReadings(parser, {results: [], longReports: [],
    recognizedNotInGrid: [], uncertain: [], rejected: []}, [target, absent]);
  assert.equal(merged.uncertain.length, 1);
  Object.assign(c, {isLongReportComponent: () => false,
    buildPrescribedTransferText: () => '', targetConceptTerms: () => []});
  load(['auditItemName', 'buildEumedAudit'], {}, c);
  const audit = c.buildEumedAudit(merged, 'Ac. anti-HCV (epatite C) Negativo');
  assert.deepEqual(Array.from(audit.qualitativeItems, x => x.name), [target]);
  assert.deepEqual(Array.from(audit.eumedNotFound), [absent]);
  assert.equal(audit.ambiguousItems.length, 0);
});

test('LH and ACTH source names share their Eumed concepts', () => {
  const c=load(['normalizeExamName','detectSpecimen','getExamConcept']);
  assert.equal(c.getExamConcept('s - ORMONE LUTEINIZZANTE (LH)'),c.getExamConcept('LUTEOTROPINA (LH) [S]'));
  assert.equal(c.getExamConcept('p - ORMONE ADRENOCORTICOTROPO (ACTH)'),c.getExamConcept('CORTICOTROPINA (ACTH) MATTINO [P]'));
});

test('tabular chemistry keeps serum phosphate and timed urine assays distinct', () => {
  const c = resolverContext();
  load(['detectKnownLabLayout'], {reportContainsLongReportCluster:()=>false}, c);
  assert.equal(c.detectKnownLabLayout('Cerba HealthCare Veneto\nEsame Risultato U.M. Valori di Riferimento\nCHIMICA CLINICA'), 'CERBA_HEALTHCARE');
  c.getLongReportKind = () => '';
  load(['normalizeUnit', 'normalizedUnitLoose', 'unitCompatibleWithConcept',
    'normalizeOcrDisplayUnit', 'isLikelyLabUnitToken', 'detectUrineClusterRange',
    'isUrineComponentLabel', 'parseBilateralRangeFromTail', 'shouldSuppressAutomaticRange',
    'extractPaddleTabularResults'], {}, c);
  const source = [
    'Fosforo\t2,8\tmg/dl\t2,5 - 4,5',
    'Vitamina D (25 OH)\t30,2\tμg/l\tInsufficiente: 4 - 30',
    'Acido Urico Urinario 24h\t689\tmg/24h\t250 - 750',
    'Fosfato Inorganico Urinario 24h\t1,0\tg/24h\t0,4 - 1,3',
    'Calcio Urinario 24h\t↑\t330\tmg/24h\t100 - 300',
    'Acido Citrico Urinario 24h\t↓\t1,1\tmmol/24h\t2,0 - 4,0',
    'Acido Ossalico Urinario\t36\tmg/l\tPopolazione Generale: < 50.0'
  ].join('\n');
  const rows = c.extractPaddleTabularResults(source);
  assert.equal(rows.length, 7);
  assert.deepEqual(Array.from(rows, row => row.value), ['2,8','30,2','689','1,0','330','1,1','36']);
  assert.equal(rows[1].ref_min, '');
  assert.equal(rows[6].ref_max, '');
  assert.deepEqual(Array.from(rows, row => c.matchCatalogForCreation(row.raw_label)?.entry?.code),
    ['90.24.3_2','90.44.6_2','90.43.5_4','90.24.3_4','90.11.4_3','90.02.2_3','90.35.3_0']);
  for (const [label, target] of [
    ['Acido Urico Urinario 24h','URATO (ACIDO URICO) [U] 24H'],
    ['Fosfato Inorganico Urinario 24h','FOSFATO INORGANICO [U] 24H'],
    ['Calcio Urinario 24h','CALCIO TOTALE [U] 24H'],
    ['Acido Citrico Urinario 24h','ACIDO CITRICO [U] 24H']
  ]) assert.equal(c.getExamConcept(label), c.getExamConcept(target), label);
});

test('timed urine measurements retain their source units and numeric ranges', () => {
  const c = reportContext();
  for (const [raw_label, value, unit, code] of [
    ['Acido Urico Urinario 24h','689','mg/24h','90.43.5_4'],
    ['Fosfato Inorganico Urinario 24h','1,0','g/24h','90.24.3_4'],
    ['Calcio Urinario 24h','330','mg/24h','90.11.4_3'],
    ['Acido Citrico Urinario 24h','1,1','mmol/24h','90.02.2_3'],
    ['Acido Ossalico Urinario','36','mg/l','90.35.3_0']
  ]) {
    const result = c.prepareUnprescribedNumericCandidate({raw_label,value,unit,ref_min:'',ref_max:'',ref_unit:''},'');
    assert.equal(result.success,true,JSON.stringify(result));
    assert.equal(result.item.catalogCode,code);
    assert.equal(result.item.unit,unit);
  }
});

test('ULSS6 serum amylase and TSH mU/L remain source-bound', () => {
  const c = resolverContext();
  c.getLongReportKind = () => '';
  c.specimenCompatible = labMatching.specimenCompatible;
  load(['normalizeUnit','normalizedUnitLoose','unitCompatibleWithConcept','normalizeOcrDisplayUnit',
    'isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel',
    'parseBilateralRangeFromTail','shouldSuppressAutomaticRange','extractPaddleTabularResults',
    'resolveExamName'], {}, c);
  const rows = c.extractPaddleTabularResults([
    'P-AMILASI TOTALE\t58\tU/L\t28 - 100',
    'S-TSH\t2.47\tmU/L\t0.35 - 4.50',
    'S-TSH REFLEX\t2.69\tmU/L\t0.35 - 4.50'
  ].join('\n'));
  assert.equal(rows.length, 3);
  assert.equal(c.matchCatalogForCreation(rows[0].raw_label).entry.code, '90.06.4_2');
  assert.equal(c.unitCompatibleWithConcept('TSH','mU/L'),true);
  assert.equal(c.unitCompatibleWithConcept('TSH','ng/L'),false);
  c.getAvailableExams = () => ['TIREOTROPINA (TSH'];
  assert.equal(c.resolveExamName('S-TSH').exam,'TIREOTROPINA (TSH');
  c.getAvailableExams = () => ['TIREOTROPINA [TSH] TEST REFLEX'];
  assert.equal(c.resolveExamName('S-TSH REFLEX').exam,'TIREOTROPINA [TSH] TEST REFLEX');
  c.getAvailableExams = () => ['TIREOTROPINA (TSH'];
  assert.equal(c.resolveExamName('P-AMILASI TOTALE').reason,'known_not_in_grid');
  const prepared=reportContext().prepareUnprescribedNumericCandidate({raw_label:'P-AMILASI TOTALE',value:'58',unit:'U/L',ref_min:'28',ref_max:'100',ref_unit:'U/L'},'');
  assert.equal(prepared.success,true,JSON.stringify(prepared));
  assert.equal(prepared.item.catalogCode,'90.06.4_2');
});

test('Padova pancreatic amylase stays distinct and P-ALP selects total alkaline phosphatase', () => {
  const c = reportContext();
  assert.equal(c.matchCatalogForCreation('P-AMILASI PANCREATICA')?.entry?.code,'90.06.5_0');
  assert.equal(c.matchCatalogForCreation('P-AMILASI TOTALE')?.entry?.code,'90.06.4_2');
  const pancreatic=c.prepareUnprescribedNumericCandidate({raw_label:'P-AMILASI PANCREATICA',value:'535',unit:'U/L',ref_min:'13',ref_max:'53',ref_unit:'U/L'},'');
  assert.equal(pancreatic.success,true,JSON.stringify(pancreatic));
  assert.equal(pancreatic.item.catalogCode,'90.06.5_0');
  assert.equal(c.matchCatalogForCreation('P-ALP')?.entry?.code,'90.23.5_0');
  const prepared=c.prepareUnprescribedNumericCandidate({raw_label:'P-ALP',value:'99',unit:'U/L',ref_min:'43',ref_max:'115',ref_unit:'U/L'},'');
  assert.equal(prepared.success,true,JSON.stringify(prepared));
  assert.equal(prepared.item.catalogCode,'90.23.5_0');
  assert.equal(prepared.item.value,'99');
  assert.equal(c.matchCatalogForCreation('FOSFATASI ALCALINA ISOENZIMA OSSEO')?.entry?.code,'90.24.1_0');
});

test('serum cupremia and plasma zinc resolve to the matching Eumed targets', () => {
  const c=reportContext();
  load(['getLongReportKind','parseInlineSpecimenMeasurement','parseAnchoredMeasurementLine',
    'parsePureBilateralRangeLine','parseNearbyBilateralRange','extractSpecimenAnchoredResults',
    'normalizedUnitLoose','unitCompatibleWithConcept','resolveExamName'],{},c);
  c.specimenCompatible = labMatching.specimenCompatible;
  c.getAvailableExams=()=>['RAME [S]','ZINCO [S]',
    'IgE SPECIFICHE ALLERGOLOGICHE QUANTITATIVO PER INALANTI E ALIMENTI. Fino a 12 allergeni'];
  const rows=c.extractSpecimenAnchoredResults([
    's - CUPREMIA 83,7 µg/dL 80,0 - 155,0',
    's - ZINCO Plasmatico 987 µg/L',
    'Popolazione generale :',
    '800 - 1600'
  ].join('\n'));
  assert.equal(rows.length,2,JSON.stringify(rows));
  assert.deepEqual(Array.from(rows,x=>x.value),['83,7','987']);
  assert.deepEqual(Array.from(rows,x=>x.unit),['µg/dL','µg/L']);
  assert.deepEqual(Array.from(rows,x=>c.resolveExamName(x.raw_label).exam),['RAME [S]','ZINCO [S]']);
  assert.equal(c.unitCompatibleWithConcept('COPPER',rows[0].unit),true);
  assert.equal(c.unitCompatibleWithConcept('ZINC',rows[1].unit),true);
  assert.equal(c.unitCompatibleWithConcept('ZINC','UI/mL'),false);
  assert.equal(c.convertMeasurement('COPPER',rows[0].value,rows[0].unit).value,'83,7');
  assert.equal(c.convertMeasurement('ZINC',rows[1].value,rows[1].unit).value,'987');
  assert.equal(c.getExamConcept('ANTICORPI ANTI TRASPORTATORE DELLO ZINCO (ZnT8)'),null);
});

test('ULSS6 urine report keeps ACR only when no separate ratio target exists', () => {
  const c = load(['normalizeExamName','getExamConcept','detectSpecimen','cleanReportLines',
    'sliceKnownSection','cleanupKnownLongReportLines','buildUlss6LongReport',
    'cleanModelLabLabel','cleanRejectedItems','cleanUncertainItems']);
  c.getLongReportKind = () => '';
  c.isLongReportComponent = () => false;
  c.significantTokens = text => String(text).split(/\s+/);
  const source='U_ESAME CHIMICO FISICO URINE\npH\t5.0\nRapporto Alb/Cre (RAC)\t<30\tmg/g Creat.\tFisiologico: 0 - 30\nGlucosio\t0\tmg/dL\nIMPORTANTE: nota';
  c.getAvailableExams=()=>['ESAME URINE COMPLETO'];
  const urine=c.buildUlss6LongReport(source,'URINE');
  assert.match(urine,/Rapporto Alb\/Cre \(RAC\).*<30/);
  const extraction={results:[],uncertain:[],longReports:[{kind:'URINE',text:urine}]};
  assert.equal(c.cleanRejectedItems([{exam:'RAPPORTO ALBUMINA-CREATININA (ACR) URINE',raw_label:'Rapporto Alb/Cre (RAC)',value:'<30',reason:'Esame non presente in Eumed'}],source,extraction).length,0);
  assert.equal(c.cleanUncertainItems([{text:'Rapporto Alb/Cre (RAC)',reason:'Esame non presente in Eumed'}],extraction).length,0);
  c.getAvailableExams=()=>['ESAME URINE COMPLETO','RAPPORTO ALBUMINA-CREATININA (ACR) URINE'];
  assert.doesNotMatch(c.buildUlss6LongReport(source,'URINE'),/Rapporto Alb\/Cre/);
});

test('merged prescribed reading does not revive ACR warnings already in urine report', () => {
  const c = load(['normalizeExamName','detectSpecimen','getExamConcept',
    'getLongReportKind','dedupeRecognizedNotInGrid','cloneResultWithSource',
    'enrichEquivalentResult','extractionHasAmbiguityForExam','isUnmatchedAiRangeWarning','mergeIndependentReadings']);
  const urineExam = 'ESAME URINE COMPLETO';
  const urine = {exam:urineExam,kind:'URINE',text:'U_ESAME CHIMICO FISICO URINE\nRapporto Alb/Cre (RAC) <30 mg/g Creat.'};
  const parser = {results:[],longReports:[urine],recognizedNotInGrid:[],uncertain:[],rejected:[]};
  const hybrid = {results:[],longReports:[],
    recognizedNotInGrid:[{raw_label:'Rapporto Alb/Cre (RAC)',value:'<30'}],
    uncertain:[{text:'Rapporto Alb/Cre (RAC)',reason:'Esame non presente in Eumed'}],
    rejected:[{exam:'RAPPORTO ALBUMINA-CREATININA (ACR) URINE',raw_label:'Rapporto Alb/Cre (RAC)',reason:'Esame non presente in Eumed'}]};
  const merged = c.mergeIndependentReadings(parser,hybrid,[urineExam]);
  assert.equal(merged.recognizedNotInGrid.length,0);
  assert.equal(merged.uncertain.length,0);
  assert.equal(merged.rejected.length,0);
  const separate = c.mergeIndependentReadings(parser,hybrid,[urineExam,'RAPPORTO ALBUMINA-CREATININA (ACR) URINE']);
  assert.equal(separate.uncertain.length,1);
  assert.equal(separate.rejected.length,1);
});

test('rejected pancreatic amylase cannot leave a range warning on serum total amylase', () => {
  const c = load(['normalizeExamName','detectSpecimen','getExamConcept',
    'getLongReportKind','dedupeRecognizedNotInGrid','cloneResultWithSource',
    'enrichEquivalentResult','extractionHasAmbiguityForExam','isUnmatchedAiRangeWarning','mergeIndependentReadings']);
  const target='ALFA AMILASI [S]';
  const warning={text:target,reason:'Intervallo normale IA non confermato sulla riga sorgente: limiti lasciati vuoti.'};
  const parser={results:[],longReports:[],recognizedNotInGrid:[{raw_label:'AMILASI PANCREATICA',value:'65',unit:'U/L'}],uncertain:[],rejected:[]};
  const hybrid={results:[],longReports:[],recognizedNotInGrid:[],uncertain:[warning],rejected:[]};
  const merged=c.mergeIndependentReadings(parser,hybrid,[target]);
  assert.equal(merged.results.length,0);
  assert.equal(merged.uncertain.length,0);
  assert.equal(merged.recognizedNotInGrid[0].raw_label,'AMILASI PANCREATICA');
  assert.equal(c.isUnmatchedAiRangeWarning(warning,[{exam:target}]),false);
  Object.assign(c,{isLongReportComponent:()=>false,buildPrescribedTransferText:()=>'',targetConceptTerms:()=>[]});
  load(['auditItemName','buildEumedAudit'],{},c);
  const audit=c.buildEumedAudit(merged,'P-AMILASI PANCREATICA 65 U/L');
  assert.equal(audit.presentInReportAbsentEumed[0].name,'AMILASI PANCREATICA');
  assert.deepEqual(Array.from(audit.eumedNotFound),[target]);
});

test('the complete reported list resolves through the real resolver and real catalog', () => {
  const context = resolverContext();
  const labels = ['tsh', 'emocromo', 'glicemia', 'glicata', 'ast', 'alanina amino transferasi', 'vitamina D'];
  const result = context.resolvePrescriptionListItems(labels.map(raw_label => ({ raw_label })));
  assert.equal(result.uncertain.length, 0);
  assert.deepEqual(Array.from(result.resolved, entry => entry.catalogCode),
    ['90.41.8_0', '90.62.2_2', '90.27.1_2', '90.28.1_0', '90.09.2_0', '90.04.5_0', '90.44.6_2']);
});

test('plain immunology prescription list retains serum matrix and every requested row', async () => {
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  const labels=[
    'EMOCROMO COMPLETO CON FORMULA',
    'ELETTROFORESI DELLE PROTEINE (Sieroproteine) [S]',
    'IMMUNOGLOBULINE - IgG [S]',
    'IMMUNOGLOBULINE - IgA [S]',
    'IMMUNOGLOBULINE - IgM [S]',
    'IgE TOTALI [S]',
    'COMPLEMENTO: C3 [S]',
    'COMPLEMENTO: C4 [S]',
    'IgG SOTTOCLASSI - Sottoclasse IgG1 [S]',
    'IgG SOTTOCLASSI - Sottoclasse IgG2 [S]',
    'IgG SOTTOCLASSI - Sottoclasse IgG3 [S]',
    'IgG SOTTOCLASSI - Sottoclasse IgG4 [S]',
    'IMMUNOFENOTIPIZZAZIONE LEUCO/LINFOCITARIA',
    'BETA 2 MICROGLOBULINA [S]'
  ];
  const payload=await c.extractPrescriptionListWithQwenText(labels.join('\n'));
  assert.deepEqual(Array.from(payload.items,x=>x.raw_label),labels);
  assert.equal(payload.uncertain.length,0);
  const result=c.resolvePrescriptionListItems(payload.items);
  assert.equal(result.uncertain.length,0,JSON.stringify(result.uncertain));
  assert.deepEqual(Array.from(result.resolved,x=>x.catalogCode),[
    '90.62.2_2','90.38.4_0','90.69.4_6','90.69.4_7','90.69.4_5',
    '90.68.3_0','90.60.2_3','90.60.2_5','90.68.4_2','90.68.4_3',
    '90.68.4_4','90.68.4_5','91.47.C_2','90.10.1_2'
  ]);
  assert.equal(c.preferredPrescriptionCatalogEntry('IMMUNOGLOBULINE - IgA [U]')?.code,'90.69.4_2');
  assert.equal(c.preferredPrescriptionCatalogEntry('IMMUNOGLOBULINE - IgA [S]')?.code,'90.69.4_7');
  assert.equal(c.preferredPrescriptionCatalogEntry('IMMUNOGLOBULINE - IgA')?.code,'90.69.4_7');
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'IMMUNOGLOBULINE - IgA'}]).resolved[0]?.catalogCode,'90.69.4_7');
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'IMMUNOGLOBULINE - IgA [U]'}]).resolved[0]?.catalogCode,'90.69.4_2');
  assert.equal(c.preferredPrescriptionCatalogEntry('IgG SOTTOCLASSI - Sottoclasse IgG1')?.code,'90.68.4_2');
  assert.equal(c.preferredPrescriptionCatalogEntry('ELETTROFORESI DELLE PROTEINE (Sieroproteine)')?.code,'90.38.4_0');
  assert.equal(c.preferredPrescriptionCatalogEntry('IMMUNOFENOTIPIZZAZIONE DI BASE T/TBNK')?.code ?? null,null);
});

test('plain chemistry and coagulation list expands only independently resolved exams', async () => {
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  const source=['PTT','Glicemia','Azotemia','sodio, potassio, cloro',
    'GOT e GPT','CPK','Colinesterasi','Creatinina'].join('\n\n');
  const payload=await c.extractPrescriptionListWithQwenText(source);
  assert.deepEqual(Array.from(payload.items,x=>x.raw_label),[
    'PTT','Glicemia','Azotemia','sodio','potassio','cloro',
    'GOT','GPT','CPK','Colinesterasi','Creatinina'
  ]);
  assert.equal(payload.uncertain.length,0);
  const resolved=c.resolvePrescriptionListItems(payload.items);
  assert.equal(resolved.uncertain.length,0,JSON.stringify(resolved.uncertain));
  assert.deepEqual(Array.from(resolved.resolved,x=>x.catalogCode),[
    '90.76.1_0','90.27.1_2','90.44.1_6','90.40.4_2','90.37.4_2',
    '90.13.3_2','90.09.2_0','90.04.5_0','90.15.4_2','90.14.4_0','90.16.3_2'
  ]);
  assert.equal(c.preferredPrescriptionCatalogEntry('LIQUIDO AMNIOTICO ENZIMI - ACETIL-COLINESTERASI')?.code ?? null,null);
});

test('HIV1/2 in a plain infectious screening list selects the combined test', async () => {
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  const labels=['HBV Reflex','HCV','HIV1/2','Ab Anti Treponema Pallidum'];
  const payload=await c.extractPrescriptionListWithQwenText(labels.join('\n'));
  assert.deepEqual(Array.from(payload.items,x=>x.raw_label),labels);
  const result=c.resolvePrescriptionListItems(payload.items);
  assert.equal(result.uncertain.length,0,JSON.stringify(result.uncertain));
  assert.deepEqual(Array.from(result.resolved,x=>x.catalogCode),[
    '91.18.6_0','91.19.5_0','91.23.F_0','91.10.B_2'
  ]);
  assert.equal(c.preferredPrescriptionCatalogEntry('HIV1/2-DNA'),null);
});

test('the seven infectious-screening labels resolve to five distinct catalog entries with visible HBV grouping',()=>{
  const c=resolverContext();
  const labels=['Antigene di superficie epat B (HBsAg)','Ac anti Core epat. B (HBcAb tot.)',
    'Ac anti Core epat. B (HBcAb IgM)','Ac anti HIV','Ac anti epat. C (HCV)','Ac. anti Treponema pall.','Emogruppo'];
  const result=c.resolvePrescriptionListItems(labels.map(raw_label=>({raw_label})));
  assert.equal(result.uncertain.length,0,JSON.stringify(result.uncertain));
  assert.deepEqual(Array.from(result.resolved,x=>x.catalogCode),['91.18.6_0','91.23.F_0','91.19.5_0','91.10.B_2','90.65.3_2']);
  assert.equal(result.resolved[0].requestedLabels.length,3);assert.match(result.resolved[0].mappingNote,/IgM.*positivi/);
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'HBsAg'}]).resolved[0].catalogCode,'91.18.5_0');
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'anti-HBs'}]).resolved[0].catalogCode,'91.18.3_0');
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'Ac anti Treponema pallidum liquor'}]).resolved[0].catalogCode,'91.10.B_3');
  for(const raw_label of ['HBcAb IgM','anti-HBc totali','Ac anti Core epat. B','HBc-Ab']){
    const single=c.resolvePrescriptionListItems([{raw_label}]);
    assert.equal(single.resolved[0]?.catalogCode,'91.18.6_0',raw_label);
  }
  assert.ok(!result.resolved.some(x=>x.catalogCode==='90.65.3_3'));
});

test('creation scoring cannot confuse glicemia with ipoglicemia', () => {
  const context = resolverContext();
  assert.equal(context.catalogScore('glicemia', 'ANAL.GEN. IPOGLICEMIA', { wholeWords: true }), 0);
  assert.equal(context.creationCatalogScore('glicemia', context.labCatalog.find(e => e.code === 'G1.3190_55')), 0);
  assert.equal(context.preferredPrescriptionCatalogEntry('glicemia a digiuno').code, '90.27.1_2');
  assert.equal(context.preferredPrescriptionCatalogEntry('glucosio basale').code, '90.27.1_2');
  assert.equal(context.preferredPrescriptionCatalogEntry('glucosio urine'), null);
  assert.equal(context.preferredPrescriptionCatalogEntry('glucosio dopo carico'), null);
  assert.equal(context.preferredPrescriptionCatalogEntry('ipoglicemia'), null);
});

test('writer waits for the scoped form to return after a transient Vaadin rebuild', async () => {
  let calls = 0;
  const confirm = {};
  const context = load(['waitForPrescriptionListForm'], {
    getPrescriptionListForm: () => ++calls < 3 ? null : { confirm },
  });
  assert.equal((await context.waitForPrescriptionListForm(['confirm'], 240)).confirm, confirm);
  assert.equal(calls, 3);
});

test('writer stops if the local confirmation remains missing', async () => {
  const context = load(['waitForPrescriptionListForm'], { getPrescriptionListForm: () => ({}) });
  assert.equal(await context.waitForPrescriptionListForm(['confirm'], 160), null);
});

function selectionContext({ multiple = false, tabCommits = true, optionsVisible = true, clickCommits = true, commitDelay = 0 } = {}) {
  const state = { tabs: 0, clicks: 0, queries: 0, events: [], remaining: commitDelay, popupVisible: optionsVisible };
  const target = { catalogCode: '90.27.1_2', exam: 'GLUCOSIO [S]', catalogEntry: { name: 'GLUCOSIO [S]', aliases: [] } };
  const input = { value: '90.27.1_2', focus() {} };
  const popup = {};
  const option = { textContent: '90.27.1_2 -- GLUCOSIO [S]' };
  const form = { accertamento: input, exemption: { focus() {} } };
  const context = load(['normalizeExamName', 'significantTokens', 'filterSelectCandidateScore',
    'prescriptionRowText', 'normalizePrescriptionRowText', 'sanitizeCreationCatalogAlias','prescriptionRowMatchesItem',
    'sanitizeCreationCatalogAlias', 'prescriptionCatalogOptionEvidence', 'readPrescriptionCatalogSelection', 'waitPrescriptionExemption','waitPrescriptionCatalogSelection', 'choosePrescriptionCatalogTarget'], {
    triggerNonPrescribedCatalogFilter: async () => { state.queries++; return true; },
    getPrescriptionCatalogOptions: () => state.popupVisible ? (multiple ? [
      { textContent: '90.27.1_3 -- GLUCOSIO [U] 24H' }, option,
    ] : [option]) : [],
    getFilterSelectPopup: () => popup,
    recordDiagnosticEvent: (kind, data) => state.events.push({kind, ...data}),
    getPrescriptionListForm: () => {
      if (state.clicks && clickCommits && state.remaining > 0 && --state.remaining === 0) {input.value = "GLUCOSIO [S]"; state.popupVisible = false;}
      return form;
    },
    dispatchLegacyKey: (field, type, key) => {
      assert.equal(key, 'Tab'); assert.equal(field, input);
      if (type === 'keydown') {
        state.tabs++;
        if (tabCommits) { input.value = 'GLUCOSIO [S]'; state.popupVisible = false; }
      }
    },
    waitFilterPopupClosed: async () => !state.popupVisible,
    isActuallyVisibleInViewport: () => state.popupVisible,
    dispatchVaadinMouseSequence: selected => {
      assert.equal(selected, option);
      state.clicks++;
      if (clickCommits && !commitDelay) {input.value = 'GLUCOSIO [S]'; state.popupVisible = false;}
    },
  });
  return { context, state, input, target, option, form };
}

test('bone metabolism prescription list resolves all twenty entries with the actual catalog', () => {
  const context = resolverContext();
  const labels = ['vitamina D', 'PTH', 'calcemia', 'fosforemia', 'magnesemia', 'calciuria 24/h',
    'fosfaturia 24/h', 'albumina', 'telopeptide C terminale del collagene tipo 1 (CTX sierico)',
    'ALP totale', 'vitamina B6', 'creatinina sierica', 'profilo proteico', 'emocromo',
    'colesterolo totale', 'colesterolo hdl', 'trigliceridi', 'AST', 'ALT', 'TSH reflex'];
  const result = context.resolvePrescriptionListItems(labels.map(raw_label => ({ raw_label })));
  assert.equal(result.uncertain.length, 0, JSON.stringify(result.uncertain));
  assert.deepEqual(Array.from(result.resolved, entry => entry.catalogCode), [
    '90.44.6_2', '90.35.5_2', '90.11.4_2', '90.24.3_2', '90.32.5_2', '90.11.4_3',
    '90.24.3_4', '90.05.1_2', '90.41.6_2', '90.23.5_0', '90.45.1_5', '90.16.3_2',
    '90.38.4_0', '90.62.2_2', '90.14.3_0', '90.14.1_0', '90.43.2_0', '90.09.2_0',
    '90.04.5_0', '90.41.8_0',
  ]);
});

test('routine synonyms preserve timed urine, ionized calcium and bone ALP distinctions', () => {
  const context = resolverContext();
  for (const label of ['calciuria 24/h', 'calciuria 24h', 'calciuria 24 ore']) {
    assert.equal(context.preferredPrescriptionCatalogEntry(label).code, '90.11.4_3');
  }
  for (const label of ['fosfaturia 24/h', 'fosfaturia 24h', 'fosfaturia 24 ore']) {
    assert.equal(context.preferredPrescriptionCatalogEntry(label).code, '90.24.3_4');
  }
  for (const label of ['calciuria', 'calciuria estemporanea', 'calcemia ionizzata']) {
    assert.equal(context.preferredPrescriptionCatalogEntry(label), null);
  }
});

test('routine serum and urine synonyms select the exact matrix and collection code', () => {
  const context = resolverContext();
  const expected = {
    kaliemia: '90.37.4_2', kalemia: '90.37.4_2', potassiemia: '90.37.4_2',
    sodiemia: '90.40.4_2', natremia: '90.40.4_2', natriemia: '90.40.4_2',
    sodiuria: '90.40.4_3', 'sodiuria semplice': '90.40.4_3', 'sodiuria 24h': '90.40.4_4',
    'natriuria delle 24 ore': '90.40.4_4',
    fosfaturia: '90.24.3_3', 'fosfaturia normale': '90.24.3_3',
    'fosfaturia 24/h': '90.24.3_4', 'fosfaturia delle 24h': '90.24.3_4',
    kaliuria: '90.37.4_4', 'potassiuria 24 ore': '90.37.4_3',
    magnesiuria: '90.32.5_4', 'magnesiuria 24h': '90.32.5_5',
    cloremia: '90.13.3_2', cloruria: '90.13.3_3', 'cloruria 24h': '90.13.3_4',
    uricemia: '90.43.5_2', uricosuria: '90.43.5_3', 'uricosuria 24 ore': '90.43.5_4',
    azotemia: '90.44.1_6', sideremia: '90.22.5_2', fosfatemia: '90.24.3_2',
    ALP: '90.23.5_0', 'ALP totale': '90.23.5_0', 'ALP ossea': '90.24.1_0',
    'fosfatasi alcalina ossea': '90.24.1_0',
  };
  for (const [label, code] of Object.entries(expected)) {
    const result = context.resolvePrescriptionListItems([{ raw_label: label }]);
    assert.equal(result.uncertain.length, 0, label);
    assert.equal(result.resolved[0]?.catalogCode, code, label);
  }
});

test('generic calciuria is uncertain rather than guessed as a timed collection or creatinine ratio', () => {
  const context = resolverContext();
  for (const raw_label of ['calciuria', 'calciuria normale', 'calciuria semplice', 'calciuria estemporanea']) {
    const result = context.resolvePrescriptionListItems([{ raw_label }]);
    assert.equal(result.resolved.length, 0, raw_label);
    assert.equal(result.uncertain.length, 1, raw_label);
    assert.match(result.uncertain[0].reason, /I\/II minzione/);
  }
  assert.equal(context.resolvePrescriptionListItems([{ raw_label: 'calciuria 24h' }]).resolved[0].catalogCode, '90.11.4_3');
});

test('plain transaminase lines resolve directly with values and no invented ranges', async () => {
  const context = reportContext();
  load(['extractSimpleNumericReport'], {}, context);
  const raw = context.extractSimpleNumericReport('AST 17 U/L\nALT 19 U/L');
  const prepared = Array.from(raw, row => context.prepareUnprescribedNumericCandidate(row, ''));
  assert.equal(prepared.every(x => x.success), true, JSON.stringify(prepared));
  assert.deepEqual(prepared.map(x => x.item.catalogCode), ['90.09.2_0', '90.04.5_0']);
  assert.deepEqual(prepared.map(x => Number(x.item.value)), [17, 19]);
  assert.equal(raw.every(x => x.ref_min === '' && x.ref_max === ''), true);
  assert.equal(context.extractSimpleNumericReport('got 17,5 UI/L\ngpt 19 U/L').length, 2);
  for (const text of ['', 'AST 17', 'ALT 19 mg/dL', 'AST 17 U/L\naltro esame 12', 'AST 17 U/L precedente 15', 'AST 10 - 40 U/L']) {
    assert.equal(context.extractSimpleNumericReport(text), null);
  }
  Object.assign(context, {
    ensureLabCatalog: async () => {}, detectKnownLabLayout: () => null,
    parseExplicitReportDateText: () => null,
    extractUnprescribedWithQwen: () => { throw new Error('AI must not run for fully parsed plain lines'); },
    buildUnprescribedFixedComplexItems: () => [], buildRawSerologyComplexItems: () => [],
    detectSerologyComplexItems: () => ({ items: [], unmatched: [] }),
    rawResultCoveredByUnprescribedComplex: () => false,
  });
  load(['extractUnprescribedDeterministicRaw', 'extractFecalOccultSamples', 'isFecalOccultSampleWarning', 'isVerifiedUnprescribedWarning', 'extractUnprescribedFromReport'], {}, context);
  const result = await context.extractUnprescribedFromReport('AST 17 U/L\nALT 19 U/L');
  assert.equal(result.numeric.length, 2);
  assert.equal(result.stats.qwenUsed, false);
  assert.equal(result.uncertain.length, 1); // Missing report date remains visible.
  assert.equal(result.uncertain[0].text, 'Data del referto');
  const expanded = await context.extractUnprescribedFromReport('glicemia 91 mg/dL\nFT4 15 pmol/L\ncalcemia 9,3 mg/dL');
  assert.equal(expanded.numeric.length, 3);
  assert.equal(expanded.stats.qwenUsed, false);
});

test('simple numeric catalog reports cover chemistry, electrolytes, lipids and hormones', () => {
  const context = reportContext();
  load(['extractSimpleNumericReport'], {}, context);
  const lines = ['glicemia 91 mg/dL', 'creatinina sierica 0,82 mg/dL', 'urea 31 mg/dL',
    'colesterolo totale 178 mg/dL', 'colesterolo HDL 56 mg/dL', 'trigliceridi 108 mg/dL',
    'sodio 139 mmol/L', 'potassio 4,1 mmol/L', 'calcemia 9,3 mg/dL',
    'fosforemia 3,2 mg/dL', 'magnesemia 2 mg/dL', 'TSH 2,1 mUI/L',
    'FT3 4,7 pmol/L', 'FT4 15 pmol/L', 'PTH 42 pg/mL', 'vitamina D 28 ng/mL',
    'GGT 24 U/L', 'ALP 72 U/L'];
  for (const line of lines) {
    const parts = line.match(/^(.+?)\s+([\d,]+)\s+(\S+)$/);
    const debug = parts && context.prepareUnprescribedNumericCandidate({raw_label:parts[1], value:parts[2], unit:parts[3]}, '', context.buildUnprescribedDecisionContext(line));
    assert.ok(context.extractSimpleNumericReport(line), line + ': ' + JSON.stringify(debug));
  }
  const parsed = context.extractSimpleNumericReport(lines.join('\n'));
  assert.equal(parsed.length, lines.length);
  for (const raw of parsed) {
    const prepared = context.prepareUnprescribedNumericCandidate(raw, '', context.buildUnprescribedDecisionContext(lines.join('\n')));
    assert.equal(prepared.success, true, JSON.stringify(prepared));
    assert.equal(prepared.item.rangeAvailable, false);
  }
  for (const line of ['creatinina 90 mg/g', 'glicemia 91 U/L', 'sodio 139 mg/dL',
    'calciuria 24h 180 mg/24h', 'sodiuria 60 mmol/L', 'U-glucosio 10 mg/dL',
    'emocromo 12 g/dL', 'PSA 2 ng/mL', 'PCR 2 mg/L', 'LDL 115 mg/dL', 'glicemia precedente 91 mg/dL',
    'creatinina 0,8 mg/dL eGFR 90', 'glicemia 91 mg/dL\nnota non interpretata']) {
    assert.equal(context.extractSimpleNumericReport(line), null, line);
  }
});

function reportContext() {
  const context = resolverContext();
  load(['cleanModelLabLabel', 'isSerologyCatalogEntry', 'looksLikeSerologyText',
    'normalizeValueString', 'parseItalianNumber', 'formatNumber', 'normalizeUnit', 'convertMeasurement',
    'parseBilateralRangeText', 'prepareRangeInput', 'shouldSuppressAutomaticRange', 'convertRange', 'unitsCompatible', 'sanitizeUnprescribedRange',
    'isKnownResidualNonExamLabel','dedupeUnprescribedWarnings', 'prepareUnprescribedNumericCandidate', 'sameNumericValue', 'valuesClinicallyEquivalent', 'dedupeUnprescribedNumeric', 'parsePrescribedTransferText',
    'cleanReportLines', 'printedLabMeasurement', 'normalizeAouNumericToken', 'isNumericOrComparatorToken', 'isAouUnitToken',
    'isAouMajorLabel', 'parseAouBilateralRange', 'parseBilateralRangeFromTail',
    'parseInlineKnownMeasurement', 'parseAouContinuationMeasurement', 'extractAouPadovaResults',
    'extractAcrResult'], {}, context);
  vm.runInContext(source.match(/  const PREFERRED_UNITS = \{[\s\S]*?\n  \};/)[0], context);
  return context;
}

const inlineLabFixture = `EMATOLOGIA
ES. EMOCROMOCITOMETRICO
Leucociti 6,10 x10^3/mmc [4,50 - 11,00]
Eritrociti 4,90 x10^6/mmc [4,50 - 6,10]
Emoglobina 14,8 g/dL [14,0 - 18,0]
148,0 g/L [140,0 - 180,0]
Ematocrito 44,2 % [40,0 - 50,0]
Volume cellulare medio 90,2 fL [80,0 - 99,0]
Contenuto medio di Hb 29,4 pg [27,0 - 33,0]
Concentr. media di Hb 33,1 g/dL [31,5 - 36,0]
Indice di anisocitosi 13,1 % [11,5 - 16,5]
Piastrine 241 x10^3/mmc [130 - 400]
Neutrofili 52,5 %
3,20 x10^3/mmc [1,90 - 8,00]
Linfociti 35,0 %
2,13 x10^3/mmc [1,0 - 4,0]
CHIMICA CLINICA
P-GLUCOSIO 94 mg/dL [74 - 106]
P-CREATININA * 1,22 mg/dL [0,72 - 1,18]
Metodo: enzimatico
eGFR (Velocita' di filtrazione glomerulare) 72,0 ml/min [> 60,00]
Il calcolo dell'eGFR (formula CKD-EPI) non e' applicabile nelle donne in gravidanza e nei soggetti di eta' superiore a 75 anni.
P-TRIGLICERIDI 52 mg/dL [30,0 - 150,0]
P-COLESTEROLO 172 mg/dL [80 - 200]
P-COLESTEROLO FRAZIONATO
P-HDL-COLESTEROLO 62 mg/dL [45 - 130]
P-COLESTEROLO NON-HDL 110 mg/dl [desiderabile < 130]
Validazione assistita da sistema esperto`;

function inlineLabContext() {
  const context = reportContext();
  load(['countReportTerms', 'reportContainsLongReportCluster', 'detectKnownLabLayout', 'extractExplicitCbcSection',
    'parseInlineSpecimenMeasurement', 'parseAnchoredMeasurementLine', 'parsePureBilateralRangeLine',
    'parseNearbyBilateralRange', 'extractSpecimenAnchoredResults', 'extractPtInrResult', 'getLongReportKind',
    'reportReallyContainsLongReportKind', 'extractPsaReflexData', 'expandUnprescribedPayload', 'validateUnprescribedAiSource','sourceLabelForAiRow','validateAiMeasurementEvidence','validatedAiReportDate','normalizeDateValue','isValidCalendarDateParts','parseExplicitReportDateText'], {}, context);
  load(['knownLongReportKinds', 'getFixedComplexCatalogEntry', 'genericLongReportSlice', 'extractKnownLongReportText',
    'normalizeLongReportText', 'buildUnprescribedFixedComplexItems', 'aiLineHasMeasurement', 'aiLineIsClinicalContext',
    'isKnownAiChromeLine', 'stripKnownPageChrome', 'collectConsumedAiLineKeys', 'removeConsumedAiLines',
    'getUnclaimedAiEvidence', 'buildKnownUnprescribedResidualEvidence', 'extractFecalOccultSamples',
    'isFecalOccultSampleWarning', 'isVerifiedUnprescribedWarning'], {}, context);
  vm.runInContext(source.match(/  const UNPRESCRIBED_FIXED_COMPLEX_CODES = \{[\s\S]*?\n  \};/)[0],context);
  context.getAvailableExams=()=>[];
  return context;
}

test('third-party inline chemistry and Italian CBC preserve all numeric tests and the complete CBC', () => {
  const c=inlineLabContext();
  assert.equal(c.detectKnownLabLayout(inlineLabFixture),'INLINE_CBC_CHEMISTRY');
  const cbc=c.extractExplicitCbcSection(inlineLabFixture);
  assert.match(cbc,/Leucociti 6,10/);assert.match(cbc,/Emoglobina 14,8/);
  assert.match(cbc,/148,0 g\/L/);assert.match(cbc,/2,13 x10/);
  assert.doesNotMatch(cbc,/CHIMICA|P-GLUCOSIO|eGFR/);
  const raw=c.extractSpecimenAnchoredResults(inlineLabFixture);
  assert.equal(raw.length,6);
  const prepared=Array.from(raw,x=>c.prepareUnprescribedNumericCandidate(x,'',c.buildUnprescribedDecisionContext(inlineLabFixture,raw)));
  assert.equal(prepared.filter(x=>x.success).length,5,JSON.stringify(prepared));
  assert.ok(prepared.some(x=>x.success&&x.item.catalogCode==='90.14.3_0'&&x.item.value==='172'));
  assert.ok(prepared.some(x=>!x.success&&/dato derivato/.test(x.uncertain.reason)));
  assert.equal(c.reportReallyContainsLongReportKind(inlineLabFixture,'URINE'),false);
  const fixed=c.buildUnprescribedFixedComplexItems(inlineLabFixture,'INLINE_CBC_CHEMISTRY',raw,'');
  assert.equal(fixed.length,1);assert.equal(fixed[0].complexKind,'EMOCROMO');
  const residual=c.buildKnownUnprescribedResidualEvidence(inlineLabFixture,'INLINE_CBC_CHEMISTRY',raw,fixed);
  assert.equal(residual.count,0,JSON.stringify(residual));
});

test('AOU stool occult blood samples retain ordinal and qualitative result without using cutoff as a value', () => {
  const c=load(['extractFecalOccultSamples','isFecalOccultSampleWarning','isVerifiedUnprescribedWarning','normalizeExamName','isKnownResidualNonExamLabel']);
  const report=['P-TRIGLICERIDI 0,82 mmol/L','F-SANGUE OCCULTO NELLE FECI',
    '-PRIMO CAMPIONE Negativo Cut-off: 100 ng/ml',
    '-SECONDO CAMPIONE Negativo Cut-off: 100 ng/ml',
    '-TERZO CAMPIONE Positivo Cut-off: 100 ng/ml','P-TSH 1,48 mIU/L'].join('\n');
  assert.deepEqual(Array.from(c.extractFecalOccultSamples(report),x=>[x.code,x.result]),[
    ['90.21.4_2','NEGATIVO'],['90.21.4_3','NEGATIVO'],['90.21.4_4','POSITIVO']]);
  assert.equal(c.extractFecalOccultSamples('P-TSH 1,48 mIU/L').length,0);
  assert.equal(c.isFecalOccultSampleWarning('-TERZO CAMPIONE Positivo Cut-off: 100 ng/ml'),true);
  assert.equal(c.isKnownResidualNonExamLabel('alterata a digiuno: 5,7 - 6,9'),true);
  assert.equal(c.isKnownResidualNonExamLabel('gravidanza: 3,7 - 5,1'),true);
  assert.equal(c.isKnownResidualNonExamLabel('P-ALT * 5 U/L 7 - 35'),false);
  const numeric=[{source:'parser',raw_label:'P-ALT',originalValue:'5',value:'5'}];
  assert.equal(c.isVerifiedUnprescribedWarning({text:'P-ALT * 5 U/L 7 - 35'},numeric),true);
  assert.equal(c.isVerifiedUnprescribedWarning({text:'P-ALT * 8 U/L 7 - 35'},numeric),false);
});

test('a prepared PSA long report from the residual pass is queued even when its text was assembled without an AI tag', () => {
  const c=load(['filterPostQwenWriteSet']);
  const urine={exam:'URINE ESAME COMPLETO',kind:'URINE',text:'Esame urine',workflowSource:'parser'};
  const psa={exam:'ANTIGENE PROSTATICO SPECIFICO PSA REFLEX',kind:'PSA_REFLEX',text:'PSA totale: 4,338 ug/L\nPSA libero: 0,388 ug/L',workflowSource:'parser'};
  const result=c.filterPostQwenWriteSet({results:[],longReports:[urine,psa]},new Set([urine.exam]));
  assert.deepEqual(Array.from(result.longReports,x=>x.exam),[psa.exam]);
  assert.equal(c.filterPostQwenWriteSet({results:[],longReports:[urine]},new Set([urine.exam])).longReports.length,0);
});

test('unprescribed preview lists all three qualitative stool outcomes for manual entry', async () => {
  const c=inlineLabContext();
  load(['extractSimpleNumericReport','extractUnprescribedDeterministicRaw','extractPaddleTabularResults',
    'removeUnsupportedDuplicateAssignments','sourceSupportScoreForResult','isHbA1cLabel','parseExplicitReportDateText',
    'rawResultCoveredByUnprescribedComplex','isLongReportComponent','getKnownLayoutDisplayName',
    'validateKnownLayoutQwenResidualResults','extractUnprescribedFromReport'],{},c);
  c.ensureLabCatalog=async()=>{};
  c.extractUnprescribedWithQwen=async()=>({results:[],complex:[],uncertain:[]});
  c.buildRawSerologyComplexItems=()=>[];
  c.detectSerologyComplexItems=()=>({items:[],unmatched:[]});
  const sampleText=['F-SANGUE OCCULTO NELLE FECI','-PRIMO CAMPIONE Negativo Cut-off: 100 ng/ml',
    '-SECONDO CAMPIONE Negativo Cut-off: 100 ng/ml','-TERZO CAMPIONE Positivo Cut-off: 100 ng/ml'].join('\n');
  const result=await c.extractUnprescribedFromReport(`${inlineLabFixture}\n${sampleText}`);
  const warnings=result.uncertain.filter(x=>/SANGUE OCCULTO/.test(x.text));
  assert.deepEqual(Array.from(warnings,x=>[x.text.match(/(PRIMO|SECONDO|TERZO)/)[1],x.reason.match(/(negativo|positivo)/)[1]]),[
    ['PRIMO','negativo'],['SECONDO','negativo'],['TERZO','positivo']]);
  assert.equal(result.numeric.some(x=>x.value==='100'),false);
});

test('the full unprescribed flow processes the new layout without AI rescue or invented panels', async () => {
  const c=inlineLabContext();
  load(['extractSimpleNumericReport','extractUnprescribedDeterministicRaw','extractPaddleTabularResults',
    'removeUnsupportedDuplicateAssignments','sourceSupportScoreForResult','isHbA1cLabel','parseExplicitReportDateText',
    'rawResultCoveredByUnprescribedComplex','isLongReportComponent','extractUnprescribedFromReport'],{},c);
  c.ensureLabCatalog=async()=>{};
  c.extractUnprescribedWithQwen=()=>{throw Error('No AI call expected for fully explained report');};
  c.buildRawSerologyComplexItems=()=>[];
  c.detectSerologyComplexItems=()=>({items:[],unmatched:[]});
  const result=await c.extractUnprescribedFromReport(inlineLabFixture);
  assert.equal(result.numeric.length,5);assert.equal(result.complex.length,1);
  assert.equal(result.complex[0].complexKind,'EMOCROMO');assert.equal(result.stats.qwenUsed,false);
  assert.equal(result.uncertain.filter(x=>x.text!=='Data del referto').length,1);
  assert.ok(result.uncertain.some(x=>/dato derivato/.test(x.reason)));
});

test('long unfamiliar reports reach local AI in smaller complete blocks while known residuals keep their limit', async () => {
  const calls = [];
  const validated = [];
  const c = load(['splitReportText', 'extractUnprescribedWithQwen'], {
    reviewUnprescribedAiScope: async () => null,
    auditUnprescribedAiRows: async () => {},
    UNPRESCRIBED_SCHEMA: {},
    buildReferenceIntervalPrompt: () => '',
    ollamaChat: async (messages, progress, limit, schema, options) => {
      assert.deepEqual({...options},{seed:42,num_ctx:8192});
      calls.push(messages.at(-1).content);
      return JSON.stringify({ d:'', de:'', r:[], c:[], u:[] });
    },
    extractJSONObject: JSON.parse,
    expandUnprescribedPayload: () => ({ results:[], complex:[], uncertain:[] }),
    validateUnprescribedAiSource: (payload, sourceText) => {
      validated.push(sourceText);
      return payload;
    }
  });
  const lines = Array.from({length: 130}, (_, i) =>
    `ESAME_SINTETICO_${String(i).padStart(3, '0')}\t${i + 1}\tmg/L\tintervallo sintetico 1 - 150`);
  const report = lines.join('\n');
  assert.ok(report.length > 6000);
  await c.extractUnprescribedWithQwen(report);
  assert.ok(calls.length >= 3);
  assert.equal(validated.length, calls.length);
  assert.ok(validated.every(block => block.length <= 3000));
  for (const line of lines) assert.ok(validated.some(block => block.includes(line)), line);
  calls.length = 0;
  validated.length = 0;
  await c.extractUnprescribedWithQwen(report, null, {residualOnly:true});
  assert.ok(validated.some(block => block.length > 3000));
  assert.ok(validated.every(block => block.length <= 6000));
  assert.equal(validated.length, calls.length);
});

function transferContext(available = []) {
  const c=inlineLabContext();
  load(['extractSimpleNumericReport','extractUnprescribedDeterministicRaw','extractPaddleTabularResults',
    'removeUnsupportedDuplicateAssignments','sourceSupportScoreForResult','isHbA1cLabel','parseExplicitReportDateText',
    'normalizeDateValue','isValidCalendarDateParts','formatDateForGrid',
    'transferNumericSourceSupported','transferComplexSourceSupported','buildPrescribedTransferText','parsePrescribedTransferText',
    'renderPrescribedTransferBlock','copyPrescribedTransferBlock','buildSynlabLongReport','sliceKnownSection','cleanupKnownLongReportLines',
    'normalizedUnitLoose','unitCompatibleWithConcept','normalizePsaDisplayUnit','psaMeasurementNear','buildPsaReflexLongReportFromRawResults','buildPsaReflexLongReport',
    'buildBilirubinComplexText','formatRawComplexResult'],{},c);
  c.resolveExamName=name=>({success:available.includes(name),reason:available.includes(name)?'matched':'known_not_in_grid'});
  c.escapeHtml=text=>String(text).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  return c;
}

test('copy transfer excludes existing exams and derived/unmatched data and preserves raw units, ranges and date',()=>{
  const c=transferContext();
  const existing=[c.findCatalogEntryByCode('90.16.3_2').name,c.getFixedComplexCatalogEntry('EMOCROMO').name];
  c.resolveExamName=name=>({success:existing.includes(name),reason:'known_not_in_grid'});
  const text=c.buildPrescribedTransferText({reportDate:'2026-02-01',recognizedNotInGrid:[]},inlineLabFixture);
  const payload=JSON.parse(text);
  assert.equal(payload.data_referto,'2026-02-01');assert.equal(payload.numerici.length,4);assert.equal(payload.complessi.length,0);
  assert.ok(!payload.numerici.some(x=>x.codice==='90.16.3_2'));
  const glucose=payload.numerici.find(x=>x.codice==='90.27.1_2');
  assert.equal(glucose.valore,'94');assert.equal(glucose.unita,'mg/dL');assert.equal(glucose.min,'74');assert.equal(glucose.max,'106');
  const restored=c.parsePrescribedTransferText(text);
  assert.equal(restored.numeric.length,4);assert.equal(restored.reportDate,'2026-02-01');assert.equal(restored.stats.qwenUsed,false);
});

test('serum amylase absent from the prescribed grid enters the transfer once',()=>{
  const c=transferContext();
  load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel'],{},c);
  const source='P-AMILASI TOTALE\t58\tU/L\t28 - 100';
  const payload=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-10-30',recognizedNotInGrid:[]},source));
  assert.equal(payload.numerici.length,1);
  assert.equal(payload.numerici[0].codice,'90.06.4_2');
  assert.equal(payload.numerici[0].valore,'58');
  assert.equal(payload.numerici[0].unita,'U/L');
});

test('Synlab amylasemia and plasma cortisol resolve only compatible prescribed targets',()=>{
  const c=reportContext();
  load(['getLongReportKind','parseInlineSpecimenMeasurement','parseAnchoredMeasurementLine',
    'parsePureBilateralRangeLine','parseNearbyBilateralRange','extractSpecimenAnchoredResults',
    'normalizedUnitLoose','unitCompatibleWithConcept','resolveExamName',
    'chooseResolutionForModelResult','estimateResolvedGridTargets'],{},c);
  const amylase='ALFA AMILASI [S]';
  const cortisol='CORTISOLO [S] MATTINO';
  c.getAvailableExams=()=>[amylase,cortisol];
  const raw=c.extractSpecimenAnchoredResults([
    's - AMILASEMIA\t65\tU/L\t28 - 100',
    's - CORTISOLO Plasmatico\t11,9\tμg/dL\tMattino: 3,7 - 19,4'
  ].join('\n'));
  assert.equal(raw.length,2);
  assert.equal(c.getExamConcept(raw[0].raw_label),'AMYLASE');
  assert.equal(c.getExamConcept(raw[1].raw_label),'CORTISOL');
  assert.equal(raw[1].ref_min,'');
  assert.equal(raw[1].ref_max,'');
  const resolved=c.estimateResolvedGridTargets(raw);
  assert.ok(resolved.has(amylase));
  assert.ok(resolved.has(cortisol));
  assert.equal(c.prepareUnprescribedNumericCandidate(raw[0],'2026-12-05').item.catalogCode,'90.06.4_2');
  const cortisolCreation=c.prepareUnprescribedNumericCandidate(raw[1],'2026-12-05');
  assert.equal(cortisolCreation.success,false,JSON.stringify(cortisolCreation));
  assert.match(cortisolCreation.uncertain.reason,/orario del prelievo/);
  assert.equal(c.prepareUnprescribedNumericCandidate({...raw[1],raw_label:'s - CORTISOLO MATTINO'},'2026-12-05').item.catalogCode,'90.15.3_2');
  c.getAvailableExams=()=>[amylase,cortisol,'CORTISOLO [S] POMERIGGIO'];
  assert.equal(c.resolveExamName(raw[1].raw_label).success,false);
  assert.notEqual(c.getExamConcept('ACTH TEST PER CORTISOLO'),'CORTISOL');
  assert.notEqual(c.getExamConcept('CORTISOLO [U] 24H'),'CORTISOL');
});

test('PT INR is taken only from the matching plasma PT section',()=>{
  const c=reportContext();
  load(['extractPtInrResult','getLongReportKind','normalizedUnitLoose',
    'unitCompatibleWithConcept','resolveExamName','chooseResolutionForModelResult',
    'estimateResolvedGridTargets'],{},c);
  const target='TEMPO DI PROTROMBINA (PT)';
  c.getAvailableExams=()=>[target];
  const source=[
    'p - P.T. (TEMPO DI PROTROMBINA)',
    'Metodo: COAGULATIVO',
    'INR (International Normalised Ratio)\t1,13\tINR\t1,02\t23/09/26',
    'Ratio\t1,12\tRatio\t0,80 - 1,20'
  ].join('\n');
  const result=c.extractPtInrResult(source);
  assert.equal(result.value,'1,13');
  assert.equal(result.unit,'INR');
  assert.ok(c.estimateResolvedGridTargets([result]).has(target));
  assert.equal(c.prepareUnprescribedNumericCandidate(result,'2026-12-05').item.catalogCode,'90.75.4_0');
  assert.equal(c.extractPtInrResult(source.replace('p - P.T. (TEMPO DI PROTROMBINA)','p - TEMPO DI TROMBINA')),null);
  assert.equal(c.extractPtInrResult('p - P.T. (TEMPO DI PROTROMBINA)\np - ALT\t1\tU/L\nINR\t1,13\tINR'),null);
});

test('IL-6 source does not become an IL-1B result or residual AI context',()=>{
  const c=reportContext();
  load(['getLongReportKind','targetConceptTerms','buildTargetedReportContext',
    'normalizedUnitLoose','unitCompatibleWithConcept','chooseBoundQwenTargetResolution'],{},c);
  const target='INTERLEUCHINA 1B';
  c.getAvailableExams=()=>[target];
  assert.equal(c.getExamConcept(target),'INTERLEUKIN_1B');
  assert.equal(c.getExamConcept('s - INTERLEUCHINA 6 (IL6)'),'INTERLEUKIN_6');
  assert.equal(c.buildTargetedReportContext('s - INTERLEUCHINA 6 (IL6)\t2,9\tng/L',[target]),'');
  assert.equal(c.chooseBoundQwenTargetResolution({exam:target,raw_label:'s - INTERLEUCHINA 6 (IL6)',unit:'ng/L'}).resolution.success,false);
});

test('known-layout rescue sends only unparsed analytes and silences reference prose',()=>{
  const c=inlineLabContext();
  load(['getUnclaimedAiEvidence','buildKnownUnprescribedResidualEvidence',
    'validateUnprescribedAiSource'],{},c);
  const source=[
    'Metodo: IFCC',
    'Limiti decisionali/target terapeutici:',
    'Per soggetti a rischio alto < 70',
    'Valori di D-dimero <500 μg/L hanno valore predittivo',
    's - ANALITA NUOVO\t7\tmg/dL\t2 - 9',
    'Metodo: ENZIMATICO',
    '75 – 125 Valore ottimale'
  ].join('\n');
  const residual=c.buildKnownUnprescribedResidualEvidence(source,'SYNLAB_DATA_MEDICA',[],[]);
  assert.equal(residual.count,1);
  assert.equal(residual.text,'s - ANALITA NUOVO\t7\tmg/dL\t2 - 9');
  c.validateAiMeasurementEvidence=()=>null;
  const proposed=['Metodo: IFCC','Per soggetti a rischio alto','s - ANALITA NUOVO']
    .map(raw_label=>({raw_label,exam:raw_label,value:'7',unit:'mg/dL'}));
  const checked=c.validateUnprescribedAiSource({results:proposed,complex:[],uncertain:[]},source);
  assert.deepEqual(Array.from(checked.uncertain,x=>x.text),['s - ANALITA NUOVO']);
  assert.equal(c.isKnownResidualNonExamLabel('p - P.T. (TEMPO DI PROTROMBINA)'),false);
});

test('transfer keeps complete complex reports and is accepted directly by unprescribed analysis',async()=>{
  const c=transferContext();
  const text=c.buildPrescribedTransferText({reportDate:'2026-02-01'},inlineLabFixture);
  const data=JSON.parse(text);assert.equal(data.complessi.length,1);
  assert.match(data.complessi[0].testo,/148,0 g\/L/);assert.match(data.complessi[0].testo,/2,13 x10/);
  load(['extractUnprescribedFromReport'],{},c);
  c.ensureLabCatalog=async()=>{};
  c.extractUnprescribedWithQwen=()=>{throw Error('A copied transfer must never call AI');};
  const result=await c.extractUnprescribedFromReport(text);
  assert.equal(result.numeric.length,5);assert.equal(result.complex.length,1);assert.equal(result.uncertain.length,0);
});

test('edited transfer codes, incompatible units and malformed JSON are rejected before any writing',()=>{
  const c=transferContext();const data=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-02-01'},inlineLabFixture));
  data.numerici[0].codice='INVALID';assert.throws(()=>c.parsePrescribedTransferText(JSON.stringify(data)),/Associazione/);
  assert.throws(()=>c.parsePrescribedTransferText('{"formato":"SEGRETARIO_MMG_REFERTO_V1",'),/incompleto/);
  const valid=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-02-01'},inlineLabFixture));
  valid.numerici.find(x=>x.codice==='90.27.1_2').unita='U/L';
  assert.throws(()=>c.parsePrescribedTransferText(JSON.stringify(valid)),/non validabili/);
  assert.equal(c.parsePrescribedTransferText('AST 17 U/L'),null);
});

test('unsupported AI values and genuine catalog ambiguities never enter the transfer',()=>{
  const c=transferContext();c.resolveExamName=()=>({success:false,reason:'ambiguous'});
  assert.equal(c.buildPrescribedTransferText({reportDate:'2026-02-01'},inlineLabFixture),'');
  c.resolveExamName=()=>({success:false,reason:'known_not_in_grid'});
  const block=c.buildPrescribedTransferText({reportDate:'2026-02-01',recognizedNotInGrid:[
    {raw_label:'P-GLUCOSIO',value:'999',unit:'mg/dL',catalogCode:'90.27.1_2'}]},inlineLabFixture);
  assert.equal(JSON.parse(block).numerici.find(x=>x.codice==='90.27.1_2').valore,'94');
});

test('copy action writes only after explicit invocation and rendered clinical text is escaped',async()=>{
  const c=transferContext();let copied='';c.navigator={clipboard:{writeText:async text=>{copied=text;}}};
  assert.equal(copied,'');assert.equal(await c.copyPrescribedTransferBlock({value:'synthetic transfer'}),true);assert.equal(copied,'synthetic transfer');
  const html=c.renderPrescribedTransferBlock('</textarea><script>synthetic</script>');
  assert.doesNotMatch(html,/<script>/);assert.match(html,/&lt;script&gt;/);
});

test('a reported PSA total alone is copied without invented free PSA or ratio',()=>{
  const c=transferContext();
  const text='s - ANTIGENE PROSTATICO SPECIFICO (PSA)\nMetodo: chemiluminescenza\n1,320 ng/mL';
  const payload=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-02-01'},text));
  assert.equal(payload.complessi.length,1);assert.equal(payload.complessi[0].tipo,'PSA_REFLEX');
  assert.match(payload.complessi[0].testo,/1,320 ng\/mL/);assert.doesNotMatch(payload.complessi[0].testo,/libero|rapporto/i);
  assert.equal(c.parsePrescribedTransferText(JSON.stringify(payload)).complex.length,1);
});

test('Italian CBC ends before a following SI-prefixed VES test',()=>{
  const c=transferContext();
  const source=inlineLabFixture.replace('CHIMICA CLINICA','si - V.E.S. (VELOCITA DI ERITROSEDIMENTAZIONE)\nMetodo: FOTOMETRIA\n7 mm/h\nCHIMICA CLINICA');
  assert.doesNotMatch(c.extractExplicitCbcSection(source),/V\.E\.S\./);
  const synlab=source.replace('ES. EMOCROMOCITOMETRICO','si - ESAME EMOCROMOCITOMETRICO');
  assert.doesNotMatch(c.buildSynlabLongReport(synlab,'EMOCROMO'),/V\.E\.S\./);
  const block=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-02-01'},source));
  assert.ok(block.numerici.some(x=>x.codice==='90.82.5_0'&&x.valore==='7'));
});

test('the production Eumed resolver keeps existing matrix-specific and complex rows out of transfer',()=>{
  const c=transferContext();
  c.specimenCompatible = labMatching.specimenCompatible;
  load(['matchCatalog','gridMatchesCatalogEntry','resolveExamName'],{},c);
  vm.runInContext(source.match(/  const EXAM_ALIASES = \{[\s\S]*?\n  \};/)[0],c);
  c.getAvailableExams=()=>['CREATININA [S] con eventuale eGFR','ESAME EMOCROMOCITOMETRICO','CALCIO TOTALE [S]','VITAMINA D (25 OH)',
    'TIREOTROPINA (TSH). Non associabile a TSH Reflex','TIROXINA LIBERA (FT4). Non associabile a 90.41.8'];
  const data=JSON.parse(c.buildPrescribedTransferText({reportDate:'2026-02-01'},inlineLabFixture));
  assert.equal(data.numerici.length,4);assert.equal(data.complessi.length,0);
  assert.ok(!data.numerici.some(x=>x.codice==='90.16.3_2'));
  load(['targetConceptTerms','residualTargetHasTextAnchor'],{},c);
  for(const target of c.getAvailableExams().slice(2))assert.equal(c.residualTargetHasTextAnchor(inlineLabFixture,target),false,target);
});

test('no empty Eumed rows runs read-only analysis and offers transfer without invoking any writer',async()=>{
  const c=transferContext();let reads=0,writes=0;
  Object.assign(c,{isBusy:false,textarea:{value:inlineLabFixture},resultsBox:{innerHTML:''},
    invalidate(){},setBusy(value){c.isBusy=value;},examRowSelectionCache:new Map(),ensureLabCatalog:async()=>{},
    scanAllEumedRows:async()=>({count:0}),getEmptyEumedExams:()=>[],
    requireWorkflowSource:()=>({}),beginWorkflowWrite:()=>({}),endWorkflowWrite(){},assertWorkflowChart(){},
    extractUnprescribedFromReport:async()=>{reads++;return {reportDate:'2026-02-01',numeric:[]};},
    setExamRecords:async()=>{writes++;throw Error('Unexpected writer');},
    writeNonPrescribedItems:async()=>{writes++;throw Error('Unexpected writer');}});
  load(['runAutoWorkflow'],{},c);
  await c.runAutoWorkflow();
  assert.equal(reads,1);assert.equal(writes,0);assert.equal(c.isBusy,false);
  assert.match(c.resultsBox.innerHTML,/data-transfer-copy/);assert.doesNotMatch(c.resultsBox.innerHTML,/Errore nel workflow/);
});

test('AI object rows remain source-bound and invented urine, chemistry panels and generic notes are rejected', () => {
  const c=inlineLabContext();
  const lines=inlineLabFixture.split('\n');
  const p=c.expandUnprescribedPayload({d:'',de:'',r:[
    {exam:'glucosio',value:'94',unit:'mg/dl',ref_min:'74',ref_max:'106',ref_unit:'mg/dL',raw_label:'P-GLUCOSIO'},
    {exam:'creatinina',value:'52',unit:'mg/dL',raw_label:'P-CREATININA'},
    {exam:'urine',value:'ESAME COMPLETO E SEDIMENTO',unit:'',raw_label:'URINE'}],
    c:[{kind:'EMOCROMO',label:'Emocromo e formula',line_start:2,line_end:16},
      {kind:'CHIMICA CLINICA - GLUCOSI',label:'CHIMICA CLINICA - GLUCOSI',line_start:17,line_end:18},
      {kind:'URINE',label:'URINE',line_start:1,line_end:16}],
    u:[{text:'eGFR calcolo non applicabile',reason:'nota generale'},
      {text:'P-COLESTEROLO NON-HDL unita di misura ambigua',reason:'mg/dl invece di mg/dL'}]},lines);
  const filtered=c.validateUnprescribedAiSource(p,inlineLabFixture);
  assert.equal(filtered.results.length,1);assert.equal(filtered.results[0].value,'94');
  assert.equal(filtered.complex.length,1);assert.equal(filtered.complex[0].kind,'EMOCROMO');
  assert.equal(filtered.uncertain.length,1);
  assert.equal(filtered.uncertain[0].text,'P-CREATININA');
  assert.match(filtered.uncertain[0].reason,/non confermati/);
  const legacy=c.expandUnprescribedPayload({r:[['glucosio','94','mg/dl','74','106','mg/dL','P-GLUCOSIO']],c:[],u:[]},lines);
  assert.equal(c.validateUnprescribedAiSource(legacy,inlineLabFixture).results.length,1);
  const schema=source.match(/  const UNPRESCRIBED_SCHEMA = \{[\s\S]*?\n  \};/)[0];
  vm.runInContext(schema+'\nthis.aiSchema=UNPRESCRIBED_SCHEMA;',c);
  assert.equal(c.aiSchema.properties.r.items.type,'object');
  assert.equal(c.aiSchema.properties.c.items.type,'object');
  assert.ok(c.aiSchema.properties.c.items.properties.kind.enum.includes('EMOCROMO'));
  assert.ok(!c.aiSchema.properties.c.items.properties.kind.enum.includes('CHIMICA CLINICA'));
  for (const [kind,text] of [['BILIRUBINA','BILIRUBINA TOTALE 0,8 mg/dL'],['PSA_REFLEX','PSA TOTALE 1,3 ng/mL']]) {
    const valid=c.validateUnprescribedAiSource({results:[],complex:[{kind,label:kind,text}],uncertain:[]},text);
    assert.equal(valid.complex.length,1,kind);
  }
});

test('non-prescribed FT3 maps the report spelling to the misspelled CVP name and preserves value/range', () => {
  const context = reportContext();
  const result = context.prepareUnprescribedNumericCandidate({ raw_label: 'P-FT3(Triiodotironina Lib.)',
    value: '4,60', unit: 'pmol/L', ref_min: '3,90', ref_max: '6,80', ref_unit: 'pmol/L' }, '01/01/2026');
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.item.catalogCode, '90.43.3_0');
  assert.equal(Number(result.item.value.replace(',', '.')), 4.6);
  assert.equal(Number(result.item.refMin.replace(',', '.')), 3.9);
  assert.equal(Number(result.item.refMax.replace(',', '.')), 6.8);
});

test('unit-only and numeric continuation fragments never become catalog tests', () => {
  const context = reportContext();
  for (const raw_label of ['mg/dL 66 - 100', '10.91 * mmol/L 2.50 - 7.50',
    '65.5 * mg/dL 15.0 - 45.0', 'mg/g Creat. Fisiologico: 0.00 - 30.00']) {
    const result = context.prepareUnprescribedNumericCandidate({ raw_label }, '01/01/2026');
    assert.equal(result.ignoredNonExam, true, raw_label);
  }
  assert.equal(context.isKnownResidualNonExamLabel('P-UREA'), false);
});

test('urinary creatinine uses the ACR assay only with nearby explicit ratio evidence', () => {
  const context = reportContext();
  const text = 'U-CREATININA\nU-CREATININA g/L 1.92 g/L\nRAPPORTO U-ALBUMINA/U-CREATININA 10.83 mg/g Creat.';
  const decision = context.buildUnprescribedDecisionContext(text);
  assert.equal(decision.urineCreatinineForAcr, true);
  const raw = { raw_label: 'u - CREATININA g/L', value: '1.92', unit: 'g/L' };
  const result = context.prepareUnprescribedNumericCandidate(raw, '01/01/2026', decision);
  assert.equal(result.success, true, JSON.stringify(result));
  assert.equal(result.item.catalogCode, '90.16.3_7');
  assert.equal(result.item.value, '1,92'); assert.equal(result.item.unit, 'g/L');
  assert.equal(context.prepareUnprescribedNumericCandidate(raw, '01/01/2026', {}).success, false);
  const distant = 'U-CREATININA\n' + 'altro esame\n'.repeat(8) + 'RAPPORTO U-ALBUMINA/U-CREATININA';
  assert.equal(context.buildUnprescribedDecisionContext(distant).urineCreatinineForAcr, false);
  const ratio = context.prepareUnprescribedNumericCandidate({ raw_label: 'RAPPORTO U-ALBUMINA/U-CREATININA', value: '10.83', unit: 'mg/g' }, '01/01/2026', decision);
  assert.equal(ratio.success, false); assert.match(ratio.uncertain.reason, /Rapporto albumina\/creatinina/);
  const extractedRatio = context.extractAcrResult(text, 'GENERIC');
  assert.equal(extractedRatio.value, '10.83'); assert.equal(extractedRatio.unit, 'mg/g');
});

test('numeric headers retain glucose and urea while their continuation warnings are suppressed', () => {
  const context = reportContext();
  load(['parseInlineSpecimenMeasurement', 'parseAnchoredMeasurementLine', 'parsePureBilateralRangeLine',
    'parseNearbyBilateralRange', 'extractSpecimenAnchoredResults'], {}, context);
  context.getLongReportKind = () => null; // This synthetic fixture contains numeric tests only.
  const text = 'P-GLUCOSIO\n4.95 mmol/L 3.70 - 5.60\n89 mg/dL 66 - 100\nP-UREA\n10.91 * mmol/L 2.50 - 7.50\n65.5 * mg/dL 15.0 - 45.0\nP-CREATININA\n116.03 * umol/L 64.00 - 104.00\n1.31 * mg/dL 0.72 - 1.18';
  const raw = context.extractSpecimenAnchoredResults(text);
  assert.equal(raw.length, 3);
  const prepared = raw.map(item => context.prepareUnprescribedNumericCandidate(item, '01/01/2026'));
  assert.ok(prepared.every(item => item.success), JSON.stringify(prepared));
  assert.deepEqual(Array.from(prepared, result => result.item.catalogCode), ['90.27.1_2', '90.44.1_6', '90.16.3_2']);
  const urea = prepared[1].item;
  assert.ok(Math.abs(Number(urea.value.replace(',', '.')) - 65.5) < 0.1);
  assert.equal(urea.unit, 'mg/dL'); assert.ok(urea.refMin && urea.refMax);
});

test('non-prescribed writer reports retry and catalog selection totals', async () => {
  const context = load(['writeNonPrescribedItems'], {
    writeNonPrescribedItem: async item => {
      item._catalogSelectionMs = 1200;
      return { success: true, retries: item.retryCount };
    },
  });
  const result = await context.writeNonPrescribedItems([{ retryCount: 0 }, { retryCount: 2 }]);
  assert.equal(result.stats.retries, 2); assert.equal(result.stats.retriedRows, 1);
  assert.equal(result.stats.catalogSelectionMs, 2400); assert.equal(result.completed.length, 2);
});

test('ACR is not converted into either serum creatinine or the urine creatinine assay', () => {
  const context = reportContext();
  for (const raw_label of ['Rapp. ALBUMINA-CREATININA', 'RAPPORTO ALBUMINA-CREATININA (ACR) URINE']) {
    const result = context.prepareUnprescribedNumericCandidate({ raw_label, value: '<30', unit: 'mg/g' }, '01/01/2026');
    assert.equal(result.success, false);
    assert.match(result.uncertain.reason, /Rapporto albumina\/creatinina/);
    assert.doesNotMatch(result.uncertain.reason, /Unità creatinina/);
  }
});

test('eGFR is reported as ancillary data, not an unknown catalog test', () => {
  const context = reportContext();
  const result = context.prepareUnprescribedNumericCandidate({ raw_label: 'eGFR (CKD-EPI)',
    value: '109', unit: "ml/m'/1.73mq" }, '01/01/2026');
  assert.equal(result.success, false);
  assert.match(result.uncertain.reason, /dato accessorio/);
});

test('AOU synthetic excerpt separates serum creatinine, eGFR, FT3 and urinary ACR', () => {
  const context = reportContext();
  // Synthetic clinical fixture only: no identifiers or full patient report.
  const text = `P-CREATININA 60 umol/L 45 - 84
eGFR (CKD-EPI) (velocita' di filtrazione glomerulare stimata)
P-CREATININA 60 umol/L 45 - 84
0,68 mg/dL
eGFR (CKD-EPI) 109 ml/m'/1.73mq > 90
Rapp. ALBUMINA-CREATININA <30 mg/g < 30
P-FT3(Triiodotironina Lib.) 4,60 pmol/L 3,90 - 6,80`;
  const raw = context.extractAouPadovaResults(text);
  const creatinine = raw.filter(item => /CREATININA/.test(item.exam));
  assert.ok(creatinine.length >= 2);
  assert.ok(creatinine.every(item => item.unit !== 'mg/g'));
  const prepared = creatinine.map(item => context.prepareUnprescribedNumericCandidate(item, '01/01/2026'));
  assert.ok(prepared.every(item => item.success), JSON.stringify(prepared));
  const result = context.dedupeUnprescribedNumeric(prepared.map(item => item.item), []);
  assert.equal(result.length, 1);
  assert.equal(result[0].value, '0,68');
  assert.equal(context.extractAcrResult(text, 'AOU_PADOVA').unit, 'mg/g');
});

test('AOU fecal calprotectin and serum antibodies resolve from their own rows', () => {
  const context = reportContext();
  const targets = ['CALPROTECTINA [FECI]', 'HELICOBACTER PYLORI ANTICORPI',
    'ANTICORPI ANTI CELLULE PARIETALI GASTRICHE (APCA)'];
  context.getAvailableExams = () => targets;
  context.getLongReportKind = () => '';
  load(['resolveExamName', 'chooseResolutionForModelResult',
    'normalizedUnitLoose', 'unitCompatibleWithConcept', 'estimateResolvedGridTargets'], {}, context);

  const raw = context.extractAouPadovaResults([
    'S-Ab Anti H.Pylori-IgG\t* 120,4\tEIU\t< 22',
    'S-Anticorpi Anti PARETE GASTRICA (ELISA)\t6,8\tKU/L\t< 11 KU/L',
    'CALPROTECTINA FECALE\t< 18,2\tug/g\tfino a 55,0'
  ].join('\n'));
  assert.deepEqual(Array.from(raw, item => [item.raw_label, item.value, item.unit]), [
    ['S-Ab Anti H.Pylori-IgG', '120,4', 'EIU'],
    ['S-Anticorpi Anti PARETE GASTRICA (ELISA)', '6,8', 'KU/L'],
    ['CALPROTECTINA FECALE', '<18,2', 'ug/g']
  ]);
  const resolve = (item, unit = item.unit) =>
    context.chooseResolutionForModelResult(item.exam, item.raw_label, unit).resolution;
  assert.deepEqual(Array.from(raw, item => resolve(item).exam), [targets[1], targets[2], targets[0]]);
  assert.deepEqual([...context.estimateResolvedGridTargets(raw)].sort(), [...targets].sort());
  assert.equal(resolve(raw[1], 'ng/L').reason, 'unit_mismatch');
  assert.equal(resolve(raw[2], 'mg/dL').reason, 'unit_mismatch');

  const fecalWithSpecimen = context.extractAouPadovaResults(
    'CALPROTECTINA FECALE\t20\tug/g feci\t< 50'
  );
  assert.deepEqual(Array.from(fecalWithSpecimen, item => [item.value,item.unit]), [['20','ug/g']]);
  assert.equal(context.estimateResolvedGridTargets(fecalWithSpecimen).has(targets[0]),true);

  targets[1] = 'HELICOBACTER PYLORI ANTIGENE NELLE FECI RICERCA DIRETTA';
  const absent = resolve(raw[0]);
  assert.equal(absent.reason, 'known_not_in_grid');
  assert.equal(absent.catalogEntry.code, '90.84.8_4');
  assert.equal(context.getExamConcept('Ab Anti H.Pylori-IgM'), null);
});

test('a single real proposal is clicked before blur on the first filter', async () => {
  const { context, state, input, target } = selectionContext();
  assert.equal((await context.choosePrescriptionCatalogTarget(input, '90.27.1_2', target)).success, true);
  assert.equal(state.tabs, 0); assert.equal(state.clicks, 1); assert.equal(state.queries, 1);
});

test('multiple proposals require clicking the exact code, with no unnecessary Tab', async () => {
  const { context, state, input, target } = selectionContext({ multiple: true });
  assert.equal((await context.choosePrescriptionCatalogTarget(input, '90.27.1_2', target)).success, true);
  assert.equal(state.clicks, 1); assert.equal(state.tabs, 0);
});

test('if the clicked proposal requires Tab, commit it without rewriting the filter', async () => {
  const { context, state, input, target } = selectionContext({ clickCommits: false });
  assert.equal((await context.choosePrescriptionCatalogTarget(input, '90.27.1_2', target)).success, true);
  assert.equal(state.clicks, 1); assert.equal(state.tabs, 1); assert.equal(state.queries, 1);
});

test('typed code without any real visible proposal never commits', async () => {
  const { context, state, input, target } = selectionContext({ optionsVisible: false });
  assert.equal((await context.choosePrescriptionCatalogTarget(input, '90.27.1_2', target)).success, false);
  assert.equal(state.tabs, 0); assert.equal(state.clicks, 0);
});

test('delayed field acquisition is awaited without rewriting or clicking again', async () => {
  const { context, state, input, target } = selectionContext({ commitDelay: 8, tabCommits: false });
  assert.equal((await context.choosePrescriptionCatalogTarget(input, target.catalogCode, target)).success, true);
  assert.equal(state.queries, 1); assert.equal(state.clicks, 1); assert.equal(state.tabs, 0);
  assert.ok(state.events.some(e => e.step === 3 && e.fieldMatched && !e.fieldIsCode));
});

test('closing a popup with Tab while leaving the typed code is never a selection', async () => {
  const { context, state, input, target, form } = selectionContext({ clickCommits: false, tabCommits: false });
  form.exemption.focus = () => { state.popupVisible = false; };
  const result = await context.choosePrescriptionCatalogTarget(input, target.catalogCode, target);
  assert.equal(result.success, false);
  assert.equal(state.queries, 1);
  assert.ok(state.events.some(e => e.step === 4 && e.fieldIsCode && !e.success));
});

test('a remounted option is reacquired in the same search', async () => {
  const { context, state, input, target, option } = selectionContext({ clickCommits: false, tabCommits: false });
  const fresh = { textContent: option.textContent };
  context.getPrescriptionCatalogOptions = () => state.popupVisible ? [state.clicks ? fresh : option] : [];
  context.dispatchVaadinMouseSequence = selected => {
    state.clicks++;
    if (selected === fresh) { input.value = 'GLUCOSIO [S]'; state.popupVisible = false; }
  };
  assert.equal((await context.choosePrescriptionCatalogTarget(input, target.catalogCode, target)).success, true);
  assert.equal(state.queries, 1); assert.equal(state.clicks, 2);
  assert.ok(state.events.some(e => e.step === 5 && e.success));
});

test('duplicate exact proposals do not pick an arbitrary menu item', async () => {
  const { context, state, input, target, option } = selectionContext();
  context.getPrescriptionCatalogOptions = () => [option, {textContent: option.textContent}];
  assert.equal((await context.choosePrescriptionCatalogTarget(input, target.catalogCode, target)).success, false);
  assert.equal(state.clicks, 0); assert.equal(state.tabs, 0);
});

test('a code-filtered caption without a displayed code is selected on the first query', async () => {
  const {context,state,input,target,option} = selectionContext();
  option.textContent = 'GLUCOSIO [S]';
  assert.equal((await context.choosePrescriptionCatalogTarget(input,target.catalogCode,target)).success,true);
  assert.equal(state.queries,1);assert.equal(state.clicks,1);
  assert.ok(state.events.some(e=>e.step===2 && e.codeAbsentCount===1));
});

test('the exact caption wins over a partial name without selecting another displayed code', async () => {
  const {context,state,input,target,option} = selectionContext();
  option.textContent = 'GLUCOSIO [S]';
  const partial={textContent:'GLUCOSIO [S] dopo stimolo'};
  const conflict={textContent:'90.27.1_3 -- GLUCOSIO [S]'};
  context.getPrescriptionCatalogOptions=()=>state.popupVisible?[partial,option,conflict]:[];
  assert.equal((await context.choosePrescriptionCatalogTarget(input,target.catalogCode,target)).success,true);
  assert.equal(state.clicks,1);
  assert.ok(state.events.some(e=>e.step===2 && e.codeConflictCount===1 && e.matchingOptions===1));
});

test('a conflicting displayed code is rejected even if the caption matches', async () => {
  const {context,state,input,target,option} = selectionContext();
  option.textContent='90.27.1_3 -- GLUCOSIO [S]';
  assert.equal((await context.choosePrescriptionCatalogTarget(input,target.catalogCode,target)).success,false);
  assert.equal(state.clicks,0);
});

test('administrative reference codes do not block the actual suggestion or masquerade as its identifier',async()=>{
  const {context,state,input,target,option}=selectionContext();
  option.textContent='GLUCOSIO [S]. Non associabile a 90.27.1_3';
  assert.equal((await context.choosePrescriptionCatalogTarget(input,target.catalogCode,target)).success,true);
  assert.equal(state.queries,1);assert.equal(state.clicks,1);
  assert.ok(state.events.some(e=>e.step===2&&e.codeConflictCount===0&&e.ignoredReferenceCodesCount===1));
  const wrong=context.prescriptionCatalogOptionEvidence({textContent:'90.27.1_3 -- GLUCOSIO [S]. Non associabile a 90.27.1_2'},target);
  assert.equal(wrong.codeExact,false);assert.equal(wrong.codeConflict,true);assert.equal(wrong.score,0);
  assert.equal(context.prescriptionRowMatchesItem(row('90.27.1_3 OTHER. Non associabile a 90.27.1_2'),target),false);
});

test('non-prescribed protein code ignores an included-test reference in electrophoresis', () => {
  const wrong={textContent:'ELETTROFORESI delle PROTEINE SIERICHE (PROTIDOGRAMMA) Incluso: Dosaggio delle proteine totali 90.38.5_2'};
  const right={textContent:'90.38.5_2 -- PROTEINE [S]'};
  for(const option of [wrong,right]) option.closest=()=>null;
  const c=load(['normalizeExamName','significantTokens','sanitizeCreationCatalogAlias',
    'filterSelectCandidateScore','findVisibleFilterSelectOption'],{
    document:{querySelectorAll:()=>[wrong,right]},
    isActuallyVisibleInViewport:()=>true,
    isVisibleElement:()=>true
  });
  assert.equal(c.filterSelectCandidateScore(wrong.textContent,'90.38.5_2'),0);
  assert.equal(c.filterSelectCandidateScore(right.textContent,'90.38.5_2'),12000);
  assert.equal(c.findVisibleFilterSelectOption('90.38.5_2'),right);
  assert.ok(c.filterSelectCandidateScore('PROTEINE [S]','PROTEINE [S]')>0);
  const prepared=reportContext().prepareUnprescribedNumericCandidate({
    raw_label:'P-PROTEINE TOTALI',value:'70',unit:'g/L',ref_min:'64',ref_max:'83',ref_unit:'g/L'
  },'');
  assert.equal(prepared.success,true,JSON.stringify(prepared));
  assert.equal(prepared.item.catalogCode,'90.38.5_2');
});

test('the real HIV combined-test caption ignores its Immunoblotting exclusion code',()=>{
  const c=resolverContext();
  load(['normalizePrescriptionRowText','prescriptionRowText','sanitizeCreationCatalogAlias','prescriptionRowMatchesItem',
    'filterSelectCandidateScore','prescriptionCatalogOptionEvidence'],{},c);
  const entry=c.findCatalogEntryByCode('91.23.F_0');
  const full=entry.aliases.find(alias=>/Non associabile/.test(alias));
  const e=c.prescriptionCatalogOptionEvidence({textContent:full},{catalogCode:entry.code,exam:entry.name,catalogEntry:entry});
  assert.ok(e.score>=7000);assert.equal(e.codeConflict,false);assert.ok(e.ignoredReferenceCodesCount>=1);
});

test('a caption shortened by Eumed is recognized after clicking the verified exact code', async () => {
  const {context,state,input,target,option} = selectionContext();
  option.textContent='90.27.1_2 -- GLUCOSIO';
  context.dispatchVaadinMouseSequence=()=>{state.clicks++;input.value='GLUCOSIO';state.popupVisible=false;};
  assert.equal((await context.choosePrescriptionCatalogTarget(input,target.catalogCode,target)).success,true);
  assert.equal(state.queries,1);
});

test('prescription options ignore mounted offscreen popup entries', () => {
  const hidden = {}, visible = {};
  const context = load(['getPrescriptionCatalogOptions'], {
    document: { querySelectorAll: () => [hidden, visible, visible] },
    isActuallyVisibleInViewport: option => option === visible,
  });
  const options = context.getPrescriptionCatalogOptions();
  assert.equal(options.length, 1); assert.equal(options[0], visible);
});

test('PDF geometry reconstructs unordered columns without joining adjacent rows', () => {
  const c=load(['textContentToLines']);
  const item=(str,x,y,width=40)=>({str,width,transform:[1,0,0,10,x,y]});
  const result=c.textContentToLines({items:[item('mg/dl',250,100),item('HDL',10,100),item('AST',10,80),item('52',180,100),item('21',180,80),item('U/l',250,80)]});
  assert.equal(result,'HDL\t52\tmg/dl\nAST\t21\tU/l');
});

test('AI context preserves specimen following a tabular measurement without adjacent results', () => {
 const c=load(['normalizeExamName','buildTargetedReportContext'],{targetConceptTerms:()=>['CK'],getLongReportKind:()=>''});
 const result=c.buildTargetedReportContext('CK\t123\tU/l\nMetodo: enzimatico\nMateriale: SIERO\nCreatinina urinaria\t2\tg/l',['CK']);
 assert.match(result,/Materiale: SIERO/);assert.doesNotMatch(result,/Creatinina/);
});

test('bracketed specimens distinguish urinary creatinine used for ACR from the ratio', () => {
 const c=load(['normalizeExamName','detectSpecimen','specimenCompatible','getExamConcept']);
 assert.equal(c.detectSpecimen('CREATININA [U] per calcolo ACR'),'URINE');
 assert.equal(c.detectSpecimen('CREATININA [S] con eventuale eGFR'),'SERUM');
 assert.equal(c.getExamConcept('CREATININA [U] per calcolo ACR'),'CREATININE_URINE');
 assert.equal(c.getExamConcept('Creatinina Urinaria'),'CREATININE_URINE');
 assert.equal(c.getExamConcept('Rapporto albumina creatinina ACR'),'ACR');
 assert.equal(c.specimenCompatible('Creatinina Urinaria','CREATININA [U] per calcolo ACR'),true);
 assert.equal(c.specimenCompatible('Creatinina Urinaria','CREATININA [S]'),false);
 assert.equal(c.detectSpecimen('Creatinchinasi 123 U/l'),'');
});

test('signature timestamp before signature label is a report date, not birth or acceptance',()=>{
 const c=load(['isValidCalendarDateParts','normalizeDateValue','parseExplicitReportDateText']);
 assert.equal(c.parseExplicitReportDateText('Data nascita: 01/01/1960\nData Acc.: 10/11/2026\n12-11-2026 17.25\tSN=123 Referto firmato da: ESEMPIO').date,'2026-11-12');
 assert.equal(c.parseExplicitReportDateText('Data nascita: 01/01/1960\nData Acc.: 10/11/2026').date,'');
});
test('single explicit reference limits preserve the missing bound and reject multiple bands',()=>{
 const c=load(['parseBilateralRangeFromTail','shouldSuppressAutomaticRange','convertRange'],{PREFERRED_UNITS:{},unitsCompatible:()=>true,convertMeasurement:(_c,v,u)=>({ok:true,value:v,unit:u})});
 assert.equal(c.parseBilateralRangeFromTail('< 40').max,'40');
 assert.equal(c.parseBilateralRangeFromTail('< 40').min,'');
 assert.equal(c.parseBilateralRangeFromTail('< 200 desiderabile').max,'200');
 assert.equal(c.parseBilateralRangeFromTail('≥ 50').min,'50');
 assert.equal(c.parseBilateralRangeFromTail('< 150 Rischio basso'),null);
 assert.equal(c.parseBilateralRangeFromTail('> 55 Nessun rischio 35 - 55 Rischio moderato'),null);
 assert.equal(c.convertRange('AST','','40','U/L','U/L').max,'40');
 assert.equal(c.convertRange('AST','','40','U/L','U/L').min,'');
 assert.equal(c.convertRange('AST','','','U/L','U/L').available,false);
});

test('Synlab protein electrophoresis section includes fractions and stops before the next assay',()=>{
 const c=transferContext();
 const source=[
   'SYNLAB DATA MEDICA',
   's - ELETTROFORESI PROTEICA',
   'Metodo: ELETTROFORESI CAPILLARE',
   'Proteine totali 6,6 g/dL 6,4 - 8,3',
   'Albumina 65,9 % 55,8 - 66,1',
   'Alfa 1 3,7 % 2,9 - 4,9',
   'Gamma globuline 12,8 % 11,1 - 18,8',
   'Commento TRACCIATO SENZA ANOMALIE QUALITATIVE',
   's - TIREOTROPINA 2,1 mU/L 0,4 - 4,0'
 ].join('\n');
 const text=c.buildSynlabLongReport(source,'PROTIDOGRAMMA');
 assert.match(text,/ELETTROFORESI PROTEICA/);
 assert.match(text,/Gamma globuline 12,8/);
 assert.match(text,/TRACCIATO SENZA ANOMALIE/);
 assert.doesNotMatch(text,/TIREOTROPINA/);
});

test('Synlab tabular cholesterol keeps only explicit one-sided reference limits',()=>{
 const c=resolverContext();
 c.getLongReportKind=()=>'';
 load(['normalizeUnit','normalizedUnitLoose','unitCompatibleWithConcept','normalizeOcrDisplayUnit',
   'isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel',
   'parseBilateralRangeFromTail','shouldSuppressAutomaticRange','extractPaddleTabularResults'],{},c);
 const rows=c.extractPaddleTabularResults([
   's - COLESTEROLO TOTALE\t209\tmg/dL\t< 200 desiderabile',
   's - COLESTEROLO HDL\t72\tmg/dL\t≥ 50',
   's - TRIGLICERIDI\t39\tmg/dL\t< 150 Rischio basso'
 ].join('\n'));
 const total=rows.find(row=>/TOTALE/.test(row.raw_label));
 const hdl=rows.find(row=>/HDL/.test(row.raw_label));
 const triglycerides=rows.find(row=>/TRIGLICERIDI/.test(row.raw_label));
 assert.equal(total?.ref_min,'');
 assert.equal(total?.ref_max,'200');
 assert.equal(hdl?.ref_min,'50');
 assert.equal(hdl?.ref_max,'');
 assert.equal(triglycerides?.ref_min,'');
 assert.equal(triglycerides?.ref_max,'');
});

test('scanned CBC components cannot create neutrophil or platelet antibody reports',()=>{
 const c=reportContext();
 load(['looksLikeSerologyText','isLongReportComponent','rawResultCoveredByUnprescribedComplex',
   'buildRawSerologyComplexItems'],{},c);
 const raw=[
   {raw_label:'NEUTROFILI',value:'45,4',unit:'%'},
   {raw_label:'PIASTRINE',value:'299',unit:'Mila/mcL'},
   {raw_label:'VOLUME GLOBULARE MEDIO',value:'96,5',unit:'fL'}
 ];
 assert.equal(c.buildRawSerologyComplexItems(raw,raw.map(x=>x.raw_label).join('\n'),'2026-01-01').length,0);
 assert.ok(raw.every(row=>c.rawResultCoveredByUnprescribedComplex(row,[{complexKind:'EMOCROMO'}])));
 assert.equal(c.isLongReportComponent('ANTICORPI ANTI PIASTRINE',new Set(['EMOCROMO'])),false);
});

test('standalone INR result maps to prothrombin time without a separate catalog row',()=>{
 const c=reportContext();
 const result=c.prepareUnprescribedNumericCandidate({raw_label:'I.N.R.',value:'1,0',unit:'INR',
   ref_min:'0,8',ref_max:'1,2',ref_unit:'INR'},'2026-01-01');
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(result.item.catalogCode,'90.75.4_0');
 assert.equal(result.item.value,'1,0');
 assert.equal(result.item.refMin,'0,8');
 assert.equal(result.item.refMax,'1,2');
});

test('Butterfly Lab OCR uses the known layout and keeps serum gamma-GT distinct from urine',()=>{
 const c=reportContext();
 load(['detectKnownLabLayout','getKnownLayoutDisplayName'],{},c);
 const header='Butterfly Lab\nAnalisi\tRisultati\tU. M.\tValori di riferimento';
 assert.equal(c.detectKnownLabLayout(header),'BUTTERFLY_LAB');
 assert.equal(c.getKnownLayoutDisplayName('BUTTERFLY_LAB'),'Butterfly Lab');
 assert.equal(c.getExamConcept('plasma - gamma-GLUTAMMILTRANSFERASI'),'GGT');
 const serum=c.prepareUnprescribedNumericCandidate({raw_label:'plasma - gamma-GLUTAMMILTRANSFERASI',
   value:'15',unit:'U/L',ref_min:'7',ref_max:'55',ref_unit:'U/L'},'2026-01-01');
 assert.equal(serum.success,true,JSON.stringify(serum));
 assert.equal(serum.item.catalogCode,'90.25.5_2');
 assert.equal(serum.item.refMin,'7');
 assert.equal(serum.item.refMax,'55');
 assert.equal(c.prepareUnprescribedNumericCandidate({raw_label:'gamma-GLUTAMMILTRANSFERASI [U]',
   value:'15',unit:'U/L'},'').item.catalogCode,'90.25.5_3');
 load(['normalizedUnitLoose','unitCompatibleWithConcept','normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange',
   'isUrineComponentLabel','extractPaddleTabularResults'],{},c);
 c.getLongReportKind=()=>'';
 const rows=c.extractPaddleTabularResults([
   header,
   'plasma - gamma-GLUTAMMILTRANSFERASI\t15\tU/L\t7 - 55',
   'plasma - FOSFATASI ALCALINA\t59\tU/L\t40 - 130'
 ].join('\n'));
 assert.deepEqual(Array.from(rows,row=>row.value),['15','59']);
 assert.deepEqual(Array.from(rows,row=>c.prepareUnprescribedNumericCandidate(row,'').item.catalogCode),
   ['90.25.5_2','90.23.5_0']);
 const known=transferContext();
 load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange',
   'isUrineComponentLabel','getUnclaimedAiEvidence'],{},known);
 const source=[header,
   'plasma - gamma-GLUTAMMILTRANSFERASI\t15\tU/L\t7 - 55',
   'plasma - FOSFATASI ALCALINA\t59\tU/L\t40 - 130',
   'plasma - ANALITA NUOVO\t17\tU/L\t5 - 20'].join('\n');
 const parsed=known.extractUnprescribedDeterministicRaw(source,'BUTTERFLY_LAB');
 const residual=known.buildKnownUnprescribedResidualEvidence(source,'BUTTERFLY_LAB',parsed,[]);
 assert.doesNotMatch(residual.text,/FOSFATASI ALCALINA|GLUTAMMILTRANSFERASI/);
 assert.match(residual.text,/ANALITA NUOVO/);
});


test('residual AI schema requests report date and exact date evidence',()=>{
 const c=load(['buildResidualResolverSchema']);const schema=c.buildResidualResolverSchema(['T1']);
 assert.equal(schema.properties.d.type,'string');assert.equal(schema.properties.de.type,'string');
 assert.ok(schema.required.includes('d'));assert.ok(schema.required.includes('de'));
});

test('ACR unit abbreviation crea is normalized without accepting serum creatinine ratios',()=>{
 const c=load(['normalizeUnit','normalizedUnitLoose','unitCompatibleWithConcept']);
 assert.equal(c.normalizeUnit('mg/g crea'),'mg/g');
 assert.equal(c.unitCompatibleWithConcept('ACR','mg/g crea'),true);
 assert.equal(c.unitCompatibleWithConcept('CREATININE','mg/g crea'),false);
});

test('recommendation lines are reference metadata, while real tests with thresholds remain candidates',()=>{
 const c=reportContext();
 for(const label of ['Raccomandato: < 190','Raccomandato: > 66','Raccomandato: Fino a 150']) assert.equal(c.isKnownResidualNonExamLabel(label),true);
 assert.equal(c.isKnownResidualNonExamLabel('P-COLESTEROLO TOTALE'),false);
 assert.equal(c.parseBilateralRangeFromTail('Raccomandato: < 190').max,'190');
 assert.equal(c.parseBilateralRangeFromTail('Raccomandato: > 66').min,'66');
 assert.equal(c.parseBilateralRangeFromTail('Raccomandato: Fino a 150').max,'150');
});
test('duplicate ACR warnings are reported once without mapping the ratio to creatinine',()=>{
 const c=reportContext();load(['dedupeUnprescribedWarnings'],{},c);
 const warnings=c.dedupeUnprescribedWarnings([{text:'Rapporto Alb/Cre (RAC) <25 mg/g Creat.',reason:'Catalogo non univoco'},{text:'Rapporto Alb/Cre (RAC)',reason:'Catalogo non univoco'},{text:'Raccomandato: < 180',reason:'Nessuna voce'}]);
 assert.equal(warnings.length,1);assert.match(warnings[0].text,/RAC/);
 assert.equal(c.preferredCreationCatalogDecision('Rapporto Alb/Cre (RAC)').blocked,true);
});
test('flagged IFCC glycated hemoglobin is parsed without requiring AI rescue',()=>{
 const c=reportContext();load(['isHbA1cLabel','isHbA1cAuxiliaryLine','extractHbA1cFallback'],{},c);
 const result=c.extractHbA1cFallback('EMOGLOBINA GLICATA\nB-HbA1C (IFCC)\t44 * mmol/mol\t20 - 42');
 assert.equal(result.value,'44');assert.equal(result.unit,'mmol/mol');
});

test('tabular glycated hemoglobin resolves the prescribed Eumed row',()=>{
 const c=reportContext();
 load(['normalizedUnitLoose','unitCompatibleWithConcept','isHbA1cLabel','extractHbA1cFallback','getLongReportKind',
   'resolveExamName','chooseResolutionForModelResult','estimateResolvedGridTargets'],{},c);
 const target='Hb - EMOGLOBINA GLICATA';
 c.getAvailableExams=()=>[target];
 const row='si - EMOGLOBINA GLICATA (HbA1c)\t5,8\t% Hb Totale\t≤ 6,5\t5,4\t08/10/25';
 const fallback=c.extractHbA1cFallback(row+'\nMetodo: HPLC\nEMOGLOBINA GLICATA (HbA1c - IFCC)\t40\tmmoli/mol\t≤ 48\t35\t08/10/25');
 assert.equal(fallback.value,'5,8');
 assert.equal(fallback.raw_label,'si - EMOGLOBINA GLICATA (HbA1c)');
 assert.ok(c.estimateResolvedGridTargets([fallback]).has(target));
});

test('prescribed deterministic pass retains a tabular HbA1c value',async()=>{
 const c=transferContext();
 load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel',
   'isHbA1cAuxiliaryLine','extractHbA1cFallback','resolveExamName',
   'chooseResolutionForModelResult','estimateResolvedGridTargets','extractDatedResultList','resolveReportDateCandidates',
   'dedupeRecognizedNotInGrid','cleanUncertainItems','cleanRejectedItems','getKnownLayoutDisplayName',
   'chooseBestEquivalentItem',
   'extractFromReport'],{},c);
 const target='Hb - EMOGLOBINA GLICATA';
 c.getAvailableExams=()=>[target];
 c.ensureLabCatalog=async()=>{};
 const source='Data referto: 21/11/2026\nsi - EMOGLOBINA GLICATA (HbA1c)\t5,8\t% Hb Totale\t≤ 6,5\t5,4\t08/10/25\nMetodo: HPLC\nEMOGLOBINA GLICATA (HbA1c - IFCC)\t40\tmmoli/mol\t≤ 48\t35\t08/10/25';
 const result=await c.extractFromReport(source,null,{deterministicOnly:true});
 assert.ok(result.results.some(row=>row.exam===target && row.value==='40'),JSON.stringify(result));
});

test('tabular report keeps CBC together and resolves chemistry from the printed rows', async () => {
  const creatinine = 'CREATININA [S] con eventuale eGFR';
  const targets = [
    'SODIO [S]', 'POTASSIO [S]', 'GAMMA GLUTAMIL TRANSPEPTIDASI - GGT [S]',
    'TIREOTROPINA [TSH] TEST REFLEX', 'COLESTEROLO HDL', 'EMOCROMO COMPLETO CON FORMULA', creatinine
  ];
  const c = transferContext(targets);
  load(['normalizeOcrDisplayUnit', 'isLikelyLabUnitToken', 'detectUrineClusterRange',
    'isUrineComponentLabel', 'isHbA1cAuxiliaryLine', 'extractHbA1cFallback', 'resolveExamName',
    'chooseResolutionForModelResult', 'estimateResolvedGridTargets', 'extractDatedResultList',
    'resolveReportDateCandidates', 'dedupeRecognizedNotInGrid', 'cleanUncertainItems',
    'cleanRejectedItems', 'getKnownLayoutDisplayName', 'chooseBestEquivalentItem',
    'resolveLongReportEntry', 'genericLongReportSlice', 'extractExplicitCbcSection',
    'normalizeLongReportSourceChunks', 'mergeLongReportTexts', 'longReportKindLabel',
    'uncertaintyMatchesKnownItem', 'looksLikeSerologyText', 'isLongReportComponent',
    'chooseBoundQwenTargetResolution', 'extractFromReport'], {}, c);
  c.getAvailableExams = () => targets;
  c.ensureLabCatalog = async () => {};
  const report = [
    'Check-in: 10/03/2026 10:11', 'Rilasciato: 11/03/2026 17:42',
    'Esame\tEsito\tU.M.\tVal. riferimento', 'EMATOLOGIA', 'EMOCROMO',
    'LEUCOCITI\t5,8\tx 1000/uL\t4,0 - 11,0',
    'ERITROCITI\t5,14\tx milione/uL\t4,0 - 6,1',
    'EMOGLOBINA\t15,8\tg/dL\t13,0 - 18,5',
    'VOLUME MEDIO GLOBULARE\t86,5\tmicron cubici\t80,0 - 99,0',
    'PIASTRINE\t201\tx 1000/uL\t150 - 400',
    'Granulociti immaturi\t0,3\t%\tassenti',
    'Eritroblasti\t0,1\t/100 WBC\t0,0',
    'Eritroblasti\t0,01\tx 1000/uL',
    'BIOCHIMICA CLINICA',
    'SODIEMIA\t140,2\tmEq/L\t136,0 - 146,0',
    'POTASSIEMIA\t4,10\tmEq/L\t3,60 - 5,00',
    'G-GLUTIL-TRASPEPTIDASI (YGT)\t67\tU/L\tH\tfino a 52',
    'TSH-Reflex(H.Tireostimolante)\t2,151\tmcrU/mL\t0,410 - 4,600',
    'COLESTEROLO HDL\t54\tmg/dL\tValore auspicabile >= 45',
    'COLESTEROLO NON-HDL\t109\tmg/dL\tValore auspicabile <= 130',
    'CREATININA\t0,91\tmg/dL\t0,55 - 1,10',
    'eGFR Veloc.filtr.glomerulare\t92\tmL/min/1.73\tCl.1 normale/aumentata > 90'
  ].join('\n');
  const result = await c.extractFromReport(report, null, {deterministicOnly:true});
  const rows = new Map(Array.from(result.results, row => [row.exam, row]));
  assert.equal(rows.size, 6);
  assert.equal(rows.get(targets[0]).value, '140,2');
  assert.equal(rows.get(targets[1]).value, '4,10');
  assert.equal(rows.get(targets[2]).refMax, '52');
  assert.equal(rows.get(targets[3]).unit, 'mcrU/mL');
  assert.equal(rows.get(targets[4]).refMin, '45');
  assert.equal(result.reportDate, '2026-03-11');
  const cbc = result.longReports.find(row => row.kind === 'EMOCROMO');
  assert.match(cbc.text, /Granulociti immaturi\s+0,3/);
  assert.equal(cbc.text.match(/Eritroblasti/g).length, 2);
  assert.doesNotMatch(cbc.text, /SODIEMIA|Rilasciato/);
  assert.equal(c.cleanUncertainItems([
    {text:'VOLUME MEDIO GLOBULARE'}, {text:'Eritroblasti'}, {text:'Granulociti immaturi'}
  ], result).length, 0);
  assert.equal(c.parseExplicitReportDateText('Check-in: 10/03/2026 10:11').date, '');
  assert.equal(c.parseExplicitReportDateText(report + '\nRilasciato: 12/03/2026 07:15').date, '');

  const genetic = 'STATO MUTAZIONALE EGFR';
  const tsh = 'TIREOTROPINA [TSH]';
  c.getAvailableExams = () => [...targets.slice(4), genetic, tsh];
  const partial = await c.extractFromReport(report, null, {deterministicOnly:true});
  assert.deepEqual(Array.from(partial.recognizedNotInGrid, row => row.catalogCode).sort(),
    ['90.25.5_2', '90.37.4_2', '90.40.4_2', '90.41.8_0']);
  assert.equal(partial.results.find(row => row.exam === creatinine)?.value, '0,91');
  assert.ok(partial.uncertain.some(row => /eGFR/.test(row.text) && /92 mL\/min\/1\.73/.test(row.reason)));
  assert.ok(partial.uncertain.some(row => /NON-HDL/.test(row.text) && /109 mg\/dL/.test(row.reason)));
  assert.equal(c.chooseBoundQwenTargetResolution({exam:tsh, raw_label:'TSH Reflex', unit:'mcrU/mL'}).resolution.success, false);
  assert.equal(c.chooseBoundQwenTargetResolution({exam:genetic, raw_label:'eGFR', unit:'mL/min/1.73'}).resolution.success, false);

  c.getAvailableExams = () => [...targets, genetic, 'eGFR', 'COLESTEROLO NON-HDL'];
  const dedicated = await c.extractFromReport(report, null, {deterministicOnly:true});
  const egfr = dedicated.results.find(row => row.exam === 'eGFR');
  assert.equal(egfr?.value, '92');
  assert.equal(egfr?.refMin, '');
  assert.equal(egfr?.refMax, '');
  assert.equal(dedicated.results.find(row => row.exam === 'COLESTEROLO NON-HDL')?.value, '109');
});

test('administrative headers and already parsed HbA1c do not trigger residual AI, unknown analytes still do',()=>{
 const c=inlineLabContext();load(['isHbA1cLabel','isHbA1cAuxiliaryLine'],{},c);
 const parsed={labLayout:'ULSS6_SCHIAVONIA',results:[{exam:'EMOGLOBINA GLICATA (HbA1c)',value:'44',unit:'mmol/mol'}],longReports:[]};
 const noise='Azienda ULSS n. 6 Euganea\nB-HbA1C (IFCC) 44 * mmol/mol\nRaccomandato: < 180\nIMPORTANTE: al fine di una corretta interpretazione consultare il Medico';
 assert.equal(c.getUnclaimedAiEvidence(noise,parsed).count,0);
 assert.equal(c.getUnclaimedAiEvidence(noise+'\nANALITA SCONOSCIUTO 12 mg/dL',parsed).count,1);
});

test('residual resolver uses named fields and one independent output contract',()=>{
 const c=load(['buildResidualResolverSchema','buildReferenceIntervalPrompt','buildResidualResolverSystemPrompt']);const schema=c.buildResidualResolverSchema(['T1']);
 assert.equal(schema.properties.r.items.type,'object');assert.equal(schema.properties.l.items.type,'object');
 assert.ok(schema.properties.r.items.required.includes('raw_label'));assert.ok(schema.properties.r.items.required.includes('value'));
 assert.equal(schema.properties.r.items.additionalProperties,false);assert.ok(c.buildResidualResolverSystemPrompt().length<3000);
});

test('phosphates, urinary daily excretion and bone ALP remain distinct',()=>{
 const c=reportContext();load(['getLongReportKind','parseInlineSpecimenMeasurement','parseAnchoredMeasurementLine','parsePureBilateralRangeLine','parseNearbyBilateralRange','extractSpecimenAnchoredResults'],{},c);
 const raw=c.extractSpecimenAnchoredResults('s - FOSFATI\nMetodo: test\n3,5 mg/dL 2,3 - 5,1\nu - CALCIO\n48 mg/24h 100 - 300\nu - FOSFATO\n0,50 g/24h 0,40 - 1,30\ns - FOSFATASI ALCALINA OSSEA SPECIFICA\n10 ug/L 4 - 26 Premenopausa\n5 - 24 Postmenopausa');
 assert.equal(raw.length,4);assert.equal(c.getExamConcept(raw[0].exam),'PHOSPHATE');assert.equal(c.getExamConcept(raw[1].exam),'CALCIUM_URINE');assert.equal(c.getExamConcept(raw[2].exam),'PHOSPHATE_URINE');assert.equal(c.getExamConcept(raw[3].exam),'ALP_BONE');
 assert.equal(raw[3].ref_min,'');assert.equal(c.getExamConcept('CALCIO TOTALE [U] 24H'),'CALCIUM_URINE');assert.equal(c.getExamConcept('FOSFATO INORGANICO [U] 24H'),'PHOSPHATE_URINE');assert.equal(c.getExamConcept('FOSFATASI ALCALINA ISOENZIMA OSSEO'),'ALP_BONE');
 assert.equal(c.convertMeasurement('PHOSPHATE_URINE','0,50','g/24h').unit,'g/24h');assert.equal(c.convertMeasurement('CALCIUM_URINE','48','mg/24h').value,'48');
});

test('long prescription lists are batched without losing entries, decimals or parenthesized names',()=>{
 const c=load(['splitPrescriptionAnalysisText']);const entries=Array.from({length:180},(_,i)=>'Esame sintetico '+i+' (metodo A, B)');
 const text=entries.join('\n');const chunks=c.splitPrescriptionAnalysisText(text);assert.ok(chunks.length>1);assert.equal(chunks.join('\n'),text);assert.ok(chunks.every(x=>x.length<=900));
 assert.equal(c.splitPrescriptionAnalysisText('Vitamina 1,25 OH; AST, ALT').join('\n'),'Vitamina 1,25 OH\nAST\nALT');
});
test('short comma-separated prescription list stays in one analysis batch',()=>{
 const c=load(['splitPrescriptionAnalysisText']);
 const labels=['emocromo','pcr','vitamina d','creatinina','got','gpt','glucosio','colesterolo totale','colesterolo hdl','trigliceridi','esame urine','ACTH','cortisolo','D-Dimero','sodio','potassio','elettroforesi proteica','catecolamine urinarie','catecolamine plasmatiche','Rx torace'];
 const chunks=c.splitPrescriptionAnalysisText(labels.join(', '));
 assert.equal(chunks.length,1);
 assert.equal(chunks[0].split('\n').length,labels.length);
});
test('mixed punctuation in a plain prescription list keeps every independently resolvable exam',async()=>{
 const c=resolverContext();
 load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{
   extractPrescriptionListTextBatch:()=>{throw Error('IA non attesa per una lista già risolvibile');}
 },c);
 const source='esame urine; PSA; emoglobina glicata, glucosio, emocromo, creatinina, ast, alt';
 const result=await c.extractPrescriptionListWithQwenText(source);
 assert.deepEqual(Array.from(result.items,x=>x.raw_label),
   ['esame urine','PSA','emoglobina glicata','glucosio','emocromo','creatinina','ast','alt']);
 const mapped=c.resolvePrescriptionListItems(result.items);
 assert.equal(mapped.resolved.length,8);
 assert.equal(mapped.uncertain.length,0);
 const withDashes=await c.extractPrescriptionListWithQwenText('PSA - ALT; D-Dimero / PCR');
 assert.deepEqual(Array.from(withDashes.items,x=>x.raw_label),['PSA','ALT','D-Dimero','PCR']);
 const compactDashes=await c.extractPrescriptionListWithQwenText('esame urine-PSA-emoglobina glicata');
 assert.deepEqual(Array.from(compactDashes.items,x=>x.raw_label),['esame urine','PSA','emoglobina glicata']);
 const compound=await c.extractPrescriptionListWithQwenText('IgG SOTTOCLASSI - Sottoclasse IgG1 [S]; - PSA');
 assert.deepEqual(Array.from(compound.items,x=>x.raw_label),
   ['IgG SOTTOCLASSI - Sottoclasse IgG1 [S]','PSA']);
});
test('reviewed prescription labels select routine CRP, morning ACTH, protein electrophoresis and catecholamine groups',()=>{
 const c=resolverContext();
 for(const [label,code] of [['pcr','90.72.3_2'],['ACTH','90.15.2_2'],['elettroforesi proteica','90.38.4_0'],['protidogramma','90.38.4_0'],['catecolamine urinarie','CATE'],['catecolamine plasmatiche','CATEPLA']]) {
   assert.equal(c.preferredPrescriptionCatalogEntry(label)?.code,code,label);
 }
 assert.equal(c.preferredPrescriptionCatalogEntry('HIV RNA previa PCR'),null);
 assert.equal(c.preferredPrescriptionCatalogEntry('ACTH test completo')?.code,'ACTH');
 const result=c.resolvePrescriptionListItems(['pcr','ACTH','elettroforesi proteica','catecolamine urinarie','catecolamine plasmatiche'].map(raw_label=>({raw_label})));
 assert.deepEqual(Array.from(result.resolved,item=>item.catalogCode),['90.72.3_2','90.15.2_2','90.38.4_0','CATE','CATEPLA']);
});
test('catecholamine group is confirmed by its new child row',()=>{
 const {state,context}=gridContext();
 const target={catalogCode:'CATEPLA',exam:'CATECOLAMINE PLASMATICHE',catalogEntry:{name:'CATECOLAMINE PLASMATICHE',aliases:[]}};
 const before=context.getPrescriptionWriteSnapshot(target);
 state.total='11';const added=row('90.03.6_4 ADRENALINA [P]');state.rows=[added];
 assert.equal(context.findNewPrescriptionRow(before,target),added);
 assert.equal(context.prescriptionRowMatchesItem(row('90.03.6_6 ADRENALINA [U]'),target),false);
});
test('incomplete prescription JSON retries smaller analysis batches and retains selective context',async()=>{
 let calls=0;const c=load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{extractPrescriptionListTextBatch:async(text,_cb,selective)=>{calls++;assert.equal(selective,true);if(text.includes('\n'))throw Error('IA non ha restituito JSON completo.');return {items:[{raw_label:text}],uncertain:[]};}});
 const result=await c.extractPrescriptionListWithQwenText('[x] AST\n[ ] ALT\n[x] GGT');assert.equal(result.items.length,3);assert.ok(calls>3);
});

test('prescription components follow requested reflex policies and never schedule direct bilirubin',()=>{
 const c=resolverContext();const result=c.resolvePrescriptionListItems(['Bilirubina totale','Bilirubina diretta','Bilirubina indiretta','PSA totale','PSA libero',"Elettroforesi dell'emoglobina",'Emoglobina A2 (HbA2)','Emoglobina fetale (HbF)','Colesterolo LDL'].map(raw_label=>({raw_label})));
 assert.deepEqual(Array.from(result.resolved,x=>x.catalogCode),['90.10.5_3','90.56.9_0','90.66.7_2','90.13.C_0']);
 assert.equal(result.uncertain.length,2);assert.ok(result.uncertain.every(x=>/Saltata/.test(x.reason)));
 assert.equal(result.resolved.find(x=>x.catalogCode==='90.56.9_0').requestedLabels.length,2);
 assert.equal(result.resolved.find(x=>x.catalogCode==='90.66.7_2').requestedLabels.length,3);
});
test('reviewed prescription aliases distinguish antigen subtypes, fractions and routine tests from stimulated tests',()=>{
 const c=resolverContext();for(const [label,code] of [['Folati (acido folico)','90.23.2_2'],['Pepsinogeno I','90.38.M_0'],['Pepsinogeno II','90.38.N_0'],['Anticorpi anti-Jo-1','90.47.7_0'],['Anticorpi anti-Mi-2','90.52.5_40'],['Tireoglobulina','90.41.5_0'],['17-OH progesterone','90.01.2_0'],['Androstenedione','90.17.3_0'],['IgG4 sieriche','90.68.4_5'],['HBV-DNA quantitativo','91.16.B_0'],['HCV-RNA quantitativo','91.19.4_0']])assert.equal(c.preferredPrescriptionCatalogEntry(label).code,code,label);
 const explicit=c.preferredPrescriptionCatalogEntry('90.13.B_0 Colesterolo LDL indiretto');assert.equal(explicit.code,'90.13.B_0');
});

test('P0 selective lists require a mark on the same segment and exact label boundaries',()=>{
 const c=load(['normalizeExamName','prescriptionSelectionSupported']);
 const source='[x] AST   [ ] ALT\n[ ] PSA libero\n[x] PSA totale\n☑ GGT';
 for(const label of ['AST','PSA totale','GGT']) assert.equal(c.prescriptionSelectionSupported(label,source,true),true,label);
 for(const label of ['ALT','PSA libero','T totale']) assert.equal(c.prescriptionSelectionSupported(label,source,true),false,label);
 assert.equal(c.prescriptionSelectionSupported('ALT','AST\nALT',false),true);
 assert.equal(c.prescriptionSelectionSupported('ALT','[x] AST\nALT',true),false);
});
function evidenceContext(){return load(['normalizeExamName','normalizeUnit','parseBilateralRangeFromTail','sourceLabelForAiRow','validateAiMeasurementEvidence','isValidCalendarDateParts','normalizeDateValue','parseExplicitReportDateText','validatedAiReportDate']);}
test('P1 evidence binds numeric value and independent limits to one examination',()=>{
 const c=evidenceContext(), source='AST 15 U/L 0 - 40\nALT 14 U/L 0 - 50';
 const item={raw_label:'AST',value:'15',unit:'U/L',ref_min:'0',ref_max:'40',ref_unit:'U/L',line_start:1,line_end:1};
 const valid=c.validateAiMeasurementEvidence(item,source);assert.equal(valid.ref_max,'40');assert.equal(valid._sourceEvidence.quote,source.split('\n')[0]);assert.equal(Object.isFrozen(valid._sourceEvidence),true);
 assert.equal(c.validateAiMeasurementEvidence({...item,value:'14'},source),null);
 assert.equal(c.validateAiMeasurementEvidence({...item,line_end:2},source),null);
 const badRange=c.validateAiMeasurementEvidence({...item,ref_max:'50'},source);assert.equal(badRange.ref_max,'');assert.equal(badRange.value,'15');assert.equal(badRange._rangeRejected,true);
 assert.equal(c.validateAiMeasurementEvidence({...item,quote:'invented'},source),null);
 assert.equal(c.validateAiMeasurementEvidence({...item,line_start:undefined,line_end:undefined},source+'\nAST 15 U/L 0 - 40'),null);
});
test('P1 evidence supports numeric continuations, decimal commas and one-sided limits',()=>{
 const c=evidenceContext();
 const result=c.validateAiMeasurementEvidence({raw_label:'ALT',value:'14.5',unit:'U/L',ref_max:'40'},'ALT\n14,5\nU/L\n<40');
 assert.equal(result.value,'14.5');assert.equal(result.ref_max,'40');
 assert.equal(c.validateAiMeasurementEvidence({raw_label:'AST',value:'14',unit:'U/L'},'AST\nALT 14 U/L'),null);
});
test('unknown-layout evidence accepts unit-before-value only on the cited source row',()=>{
 const c=evidenceContext();
 const source='Analita sintetico mg/dL 42\nAltro analita mg/dL 91';
 const item={raw_label:'Analita sintetico',value:'42',unit:'mg/dL',line_start:1,line_end:1};
 const valid=c.validateAiMeasurementEvidence(item,source);
 assert.equal(valid?.value,'42');
 assert.equal(valid?._sourceEvidence.quote,'Analita sintetico mg/dL 42');
 assert.equal(c.validateAiMeasurementEvidence({...item,value:'91'},source),null);
 assert.equal(c.validateAiMeasurementEvidence({...item,line_start:2,line_end:2},source),null);
});
test('unknown-layout source-first reading verifies AI rows before target resolution',async()=>{
 const c=evidenceContext();
 c.extractReportChunk=async(text)=>({results:[
     {exam:'Target sintetico',raw_label:'Analita sintetico',value:'42',unit:'mg/dL'},
     {exam:'Altro target',raw_label:'Altro analita',value:'42',unit:'mg/dL'}
   ],long_reports:[],uncertain:[],report_date:'',report_date_evidence:''});
 c.reportReallyContainsLongReportKind=()=>false;
 load(['splitReportText','extractUnknownLayoutSourceFirst'],{},c);
 const source='Analita sintetico mg/dL 42\nAltro analita 91 mg/dL';
 const result=await c.extractUnknownLayoutSourceFirst(source,['Target sintetico']);
 assert.equal(result.batchesRun,1);
 assert.equal(result.results.length,1);
 assert.equal(result.results[0].exam,'Target sintetico');
 assert.equal(result.results[0]._sourceFirstVerified,true);
 assert.equal(result.uncertain.length,1);
});
test('unknown layouts send the complete source to source-first analysis',async()=>{
 const c=load(['prepareResidualQwenPlan'],{
   extractFromReport:async()=>({labLayout:'',results:[],longReports:[]}),
   collectStrongResolvedTargets:()=>new Set(),
   detectKnownLabLayout:()=>'',
   getUnclaimedAiEvidence:()=>({count:0}),
   shouldSendResidualTargetToQwen:()=>({send:true}),
   buildResidualAiText:()=>{throw Error('unknown layout must not trim the source');},
   getLongReportKind:()=>''
 });
 const source='Intestazione non standard\nAnalita sintetico mg/dL 42';
 const plan=await c.prepareResidualQwenPlan(source,['Target sintetico']);
 assert.equal(plan.residualText,source);
 assert.deepEqual(Array.from(plan.residualTargets),['Target sintetico']);
});
test('EEC table sends every target and the complete source to AI',async()=>{
 const c=load(['prepareResidualQwenPlan'],{
   extractFromReport:async()=>({labLayout:'EEC_LAB',results:[],longReports:[]}),
   collectStrongResolvedTargets:()=>new Set(['Primo esame']),
   detectKnownLabLayout:()=>'EEC_LAB',
   getUnclaimedAiEvidence:()=>({count:0}),
   getLongReportKind:()=>''
 });
 const source='AREA SERVIZI\nESAME RISULTATO UNITA DI MISURA INTERVALLI DI RIFERIMENTO\nSg-Esame emocromocitometrico\nLEGENDA S SIERO U URINE';
 const plan=await c.prepareResidualQwenPlan(source,['Primo esame','Secondo esame']);
 assert.equal(plan.aiFirstLayout,true);
 assert.equal(plan.residualText,source);
 assert.deepEqual(Array.from(plan.residualTargets),['Primo esame','Secondo esame']);
});
test('EEC table header is recognized before the generic chemistry layout',()=>{
 const c=load(['detectKnownLabLayout'],{
   normalizeExamName:labMatching.normalizeExamName,
   reportContainsLongReportCluster:()=>true
 });
 const source='AREA SERVIZI\nESAME RISULTATO UNITA DI MISURA INTERVALLI DI RIFERIMENTO\nSg-Esame emocromocitometrico\nBIOCHIMICA CLINICA\nS-Alanina aminotransferasi 12 U/L\nLEGENDA S SIERO U URINE';
 assert.equal(c.detectKnownLabLayout(source),'EEC_LAB');
});
test('paired serology requires both source rows before accepting an AI long report',()=>{
 const c=load(['reportReallyContainsLongReportKind'],{normalizeExamName:labMatching.normalizeExamName});
 const paired='S-anticorpi anti Toxoplasma Gondii, IgG 0,2\nS-anticorpi anti Toxoplasma Gondii, IgM 0,12';
 assert.equal(c.reportReallyContainsLongReportKind(paired,'TOXO_PAIR'),true);
 assert.equal(c.reportReallyContainsLongReportKind(paired.split('\n')[0],'TOXO_PAIR'),false);
 assert.equal(c.reportReallyContainsLongReportKind('P-Test di Coombs indiretto Negativo','COOMBS_INDIRECT'),true);
 assert.equal(c.reportReallyContainsLongReportKind('Esame colturale Nessuno sviluppo','URINE_CULTURE'),true);
});
test('ULSS6 OCR columns bind split values to their own analyte',()=>{
 const c=load(['cleanReportLines','parseBilateralRangeFromTail','extractUlss6SplitColumnResults'],{
   getExamConcept:labMatching.getExamConcept,
   unitCompatibleWithConcept:labMatching.unitCompatibleWithConcept
 });
 const source=[
   'P-GLUCOSIO', '. mmol/L', '5.40\t3.50 • 5.80',
   'P-UREA', '4.80\tmmoVL\t2.00 • 8.00', '28.6\tmg/dl\t14.0-46.0',
   'P-ACIDO URICO', 'umoVL\t140-360', '299', 'mg/dL\t2.50-6.50', '4.25',
   '.S-CA 19-9\t12.40\tkU/L\t0.00-36.00',
   'S-CA 125\tkU/L\t0.00-34.00', '6.30'
 ].join('\n');
 const rows=Array.from(c.extractUlss6SplitColumnResults(source));
 assert.deepEqual(rows.map(x=>[x.exam,x.value,x.unit]),[
   ['P-GLUCOSIO','5.40','mmol/L'],
   ['P-UREA','28.6','mg/dl'],
   ['P-ACIDO URICO','4.25','mg/dL'],
   ['S-CA 19-9','12.40','kU/L'],
   ['S-CA 125','6.30','kU/L']
 ]);
 assert.deepEqual([rows[4].ref_min,rows[4].ref_max],['0.00','34.00']);
 assert.equal(labMatching.getExamConcept(rows[3].exam),'CA_19_9');
 assert.equal(labMatching.getExamConcept(rows[4].exam),'CA_125');
 assert.equal(labMatching.getExamConcept('S-CA 15-3'),null);
 assert.equal(labMatching.getExamConcept('S-CA50'),null);
 assert.equal(labMatching.unitCompatibleWithConcept('CA_125',rows[4].unit),true);
 assert.equal(c.extractUlss6SplitColumnResults('S-CA 125\tkU/L\t0.00-34.00\nValidazione clinica').length,0);
});
test('IFCC HbAlC OCR spelling resolves only with the IFCC marker',()=>{
 const c=load(['isHbA1cLabel','extractHbA1cFallback'],{
   normalizeExamName:labMatching.normalizeExamName,
   normalizeUnit:labMatching.normalizeUnit,
   normalizeValueString:x=>String(x).replace('.',',')
 });
 assert.equal(labMatching.getExamConcept('B-HbAlC (IFCC)'),'HBA1C');
 assert.equal(labMatching.getExamConcept('HbAlC'),null);
 assert.equal(c.isHbA1cLabel('B-HbAlC (IFCC)'),true);
 assert.equal(c.extractHbA1cFallback('B-HbAlC (IFCC)\t41 * mmol/mol\t19-43')?.value,'41');
});
test('CA 19-9 and CA 125 resolve to distinct prescribed rows',()=>{
 const targets=['ANTIGENE CARBOIDRATICO 19.9 (CA 19.9)','ANTIGENE CARBOIDRATICO 125 (CA 125)'];
 const c=load(['resolveExamName'],{
   normalizeExamName:labMatching.normalizeExamName,
   getExamConcept:labMatching.getExamConcept,
   specimenCompatible:labMatching.specimenCompatible,
   getAvailableExams:()=>targets
 });
 assert.equal(c.resolveExamName('S-CA 19-9').exam,targets[0]);
 assert.equal(c.resolveExamName('S-CA 125').exam,targets[1]);
});
test('source-first EEC reading rejects a partial serology pair',async()=>{
 const c=evidenceContext();
 load(['reportReallyContainsLongReportKind','splitReportText','extractUnknownLayoutSourceFirst'],{},c);
 const source='S-anticorpi anti Toxoplasma Gondii, IgG 0,2\nS-anticorpi anti Toxoplasma Gondii, IgM 0,12';
 c.extractReportChunk=async()=>({results:[],long_reports:[
   {kind:'TOXO_PAIR',exam:'Toxo IgG e IgM',text:source.split('\n')[0]},
   {kind:'TOXO_PAIR',exam:'Toxo IgG e IgM',text:source}
 ],uncertain:[],report_date:''});
 const result=await c.extractUnknownLayoutSourceFirst(source,['Toxo IgG e IgM']);
 assert.equal(result.long_reports.length,1);
 assert.equal(result.long_reports[0].text,source);
});
test('AI evidence accepts a verified 24-hour unit and a flag before the value',()=>{
 const c=evidenceContext();
 const source='Fosfato Inorganico Urinario 24h\t1,0\tg/24h\t0,4 - 1,3\nCalcio Urinario 24h\t↑\t330\tmg/24h\t100 - 300';
 const phosphate=c.validateAiMeasurementEvidence({raw_label:'Fosfato Inorganico Urinario 24h',value:'1,0',unit:'g/24h',ref_min:'0,4',ref_max:'1,3',ref_unit:'g/24h',line_start:1,line_end:1},source);
 const calcium=c.validateAiMeasurementEvidence({raw_label:'Calcio Urinario 24h',value:'330',unit:'mg/24h',ref_min:'100',ref_max:'300',ref_unit:'mg/24h',line_start:2,line_end:2},source);
 assert.equal(phosphate?.unit,'g/24h');assert.equal(calcium?.value,'330');
 assert.equal(c.validateAiMeasurementEvidence({raw_label:'Calcio Urinario 24h',value:'300',unit:'mg/24h',line_start:2,line_end:2},source),null);
});
test('P1 dates normalize format but require the same explicit report date in source',()=>{
 const c=evidenceContext(),source='Data referto: 13/11/2026\nData nascita: 10/10/1980';
 assert.equal(c.validatedAiReportDate('13/11/2026','Data referto: 13/11/2026',source),'2026-11-13');
 assert.equal(c.validatedAiReportDate('2026-11-14','Data referto: 13/11/2026',source),'');
 assert.equal(c.validatedAiReportDate('1980-10-10','Data nascita: 10/10/1980',source),'');
 assert.equal(c.validatedAiReportDate('2026-11-13','Data referto: 13/11/2026','other'),'');
});
test('P1 microalbumin concentration is accepted without treating a ratio as concentration',()=>{
 const c=load(['normalizeExamName','normalizeUnit','normalizedUnitLoose','unitCompatibleWithConcept','detectSpecimen']);
 assert.equal(c.unitCompatibleWithConcept('ACR','mg/L','Microalbuminuria'),true);
 assert.equal(c.unitCompatibleWithConcept('ACR','mg/L','Rapporto albumina creatinina'),false);
 assert.equal(c.unitCompatibleWithConcept('CREATININE','mg/g','Creatinina [S]'),false);
 assert.equal(c.detectSpecimen('Microalbuminuria per calcolo ACR'),'URINE');
});

test('P0 visual prescriptions reject candidates not confirmed by an independent image pass',async()=>{
 let calls=0;const c=load(['normalizeExamName','expandPrescriptionListPayload','extractJSONObject','extractPrescriptionListWithQwenVision'],{ollamaChat:async messages=>{
 assert.equal(messages[0].images[0],'synthetic-image');calls++;
 return calls===1?JSON.stringify({i:[['AST','X'],['ALT','X']],u:[]}):JSON.stringify({rows:[{index:0,label:'AST',selected:true,marker:'checked'},{index:1,label:'ALT',selected:false,marker:'empty'}]});
 }});vm.runInContext(source.match(/  const PRESCRIPTION_LIST_SCHEMA = \{[\s\S]*?\n  \};/)[0],c);
 const result=await c.extractPrescriptionListWithQwenVision('synthetic-image','synthetic');
 assert.equal(calls,2);assert.deepEqual(Array.from(result.items,x=>x.raw_label),['AST']);assert.equal(result.uncertain[0].text,'ALT');
});
test('P1 rejected range cannot reappear through evidence fallback',()=>{
 const c=load(['prepareRangeInput']);assert.equal(c.prepareRangeInput({_rangeRejected:true,evidence:'AST 15 U/L 0 - 40'},'U/L').max,'');
});

test('P1 model-renamed label is recovered only from a matching source measurement',()=>{
 const c=evidenceContext();
 const x=c.validateAiMeasurementEvidence({raw_label:'ASPARTATO AMINOTRANSFERASI',value:'15',unit:'U/L',line_start:1,line_end:1},'AST 15 U/L 0 - 40');
 assert.equal(x.raw_label,'AST');assert.equal(x._sourceEvidence.quote,'AST 15 U/L 0 - 40');
 assert.equal(c.validateAiMeasurementEvidence({raw_label:'ASPARTATO AMINOTRANSFERASI',value:'16',unit:'U/L',line_start:1,line_end:1},'AST 15 U/L 0 - 40'),null);
});
test('P1 ranges from another inline examination or multiple bands are not reused',()=>{
 const c=evidenceContext();
 for(const tail of ['ALT 14 U/L 0 - 50','0 - 50; 0 - 60']){
 const x=c.validateAiMeasurementEvidence({raw_label:'AST',value:'15',unit:'U/L',ref_min:'0',ref_max:'50'},'AST 15 U/L '+tail);
 assert.equal(x._rangeRejected,true);assert.equal(x.ref_max,'');
 }
});

test('urinary creatinine preferred codes exist in the catalog and are unrelated to the software version',()=>{
 const c=resolverContext();
 assert.equal(c.preferredCreationCatalogDecision('CREATININA [U] per calcolo ACR').entry.code,'90.16.3_7');
 assert.equal(c.preferredCreationCatalogDecision('CREATININA [U] 24H').entry.code,'90.16.3_3');
});

test('P1 albumin concentration cannot populate a pure ratio target',()=>{
 const c=load(['normalizeUnit','normalizedUnitLoose','unitCompatibleWithConcept']);
 assert.equal(c.unitCompatibleWithConcept('ACR','mg/L','Microalbuminuria','RAPPORTO ALBUMINA CREATININA'),false);
 assert.equal(c.unitCompatibleWithConcept('ACR','mg/L','Microalbuminuria','MICROALBUMINURIA per calcolo ACR'),true);
});

test('P1 date citations may retain a verified synthetic line prefix but never point to a different line',()=>{
 const c=evidenceContext(),source='AST 15 U/L\nData referto: 13/11/2026';
 assert.equal(c.validatedAiReportDate('2026-11-13','[L2] Data referto: 13/11/2026',source),'2026-11-13');
 assert.equal(c.validatedAiReportDate('2026-11-13','[L1] Data referto: 13/11/2026',source),'');
});

 test('both AI workflows share the same numeric interval contract',()=>{
 const c=load(['buildReferenceIntervalPrompt','buildResidualResolverSystemPrompt']);
 const contract=c.buildReferenceIntervalPrompt();assert.ok(c.buildResidualResolverSystemPrompt().includes(contract));
 const unprescribed=source.slice(source.indexOf('  async function extractUnprescribedWithQwen'),source.indexOf('  function isKnownResidualNonExamLabel'));
 assert.ok(unprescribed.includes('${buildReferenceIntervalPrompt()}'));assert.ok(!unprescribed.includes('un range bilaterale chiaro'));
 });
 test('single reference thresholds keep only their supported bound',()=>{
 const c=evidenceContext();
 for(const [tail,min,max] of [['<200','','200'],['<=200','','200'],['≤200','','200'],['>40','40',''],['>=40','40',''],['≥40','40','']]){
 const x=c.validateAiMeasurementEvidence({raw_label:'HDL',value:'53',unit:'mg/dL',ref_min:min,ref_max:max,ref_unit:'mg/dL'},'HDL 53 mg/dL '+tail);
 assert.ok(x);assert.equal(x._rangeRejected,false,tail);assert.equal(x.ref_min,min);assert.equal(x.ref_max,max);
 }
 });

test('dashboard collega righe di terapia ed esiti, anche senza farmaco selezionato', () => {
  const c = load(['clinicalNsaidReview','clinicalEvidence','clinicalDashboardFacts']);
  const row = {Accertamento:'Esame sintetico', Data:'', Valore:'', Risultato:''};
  const drug = {name:'OMNIC*20CPS 0,4MG RM', marked:true, latest:'2025-02-12', sources:[]};
  drug.sources.push({product:drug.name, date:drug.latest, marked:true});
  const session = {drugs:[drug], examRows:[row], sections:["Problemi: sintetico", "Pressione: 120/80 mmHg"]};
  const facts = c.clinicalDashboardFacts(session, 'Si può deprescrivere questo farmaco?');
  assert.ok(facts.some(f => f.url && f.text.includes('capogiri')));
  assert.ok(facts.some(f => f.text.includes('beneficio riferito')));
  assert.ok(facts.every(f => !f.text.includes('non offre una scheda')));
  const broad = c.clinicalDashboardFacts(session, 'Quali esiti sono disponibili?');
  assert.ok(broad.some(f => f.text.includes(drug.name)));
  assert.ok(broad.some(f => f.text.includes('Nessun esito')));
  assert.ok(broad.some(f => f.text.includes('120/80 mmHg')));
  const examOnly = c.clinicalDashboardFacts({drugs:[], examRows:[{...row, Valore:'12'}], sections:[]}, 'Quale valore?');
  assert.match(examOnly[0].text,/Valore: 12/);
  assert.equal(new Set(facts.map(f => f.id)).size, facts.length);
});

test('sezioni cliniche leggono solo i pannelli riconosciuti e visibili', () => {
  const section = (label, value, visible = true) => {
    const body = {innerText:value, matches:()=>false, querySelector:()=>null, getClientRects:()=>[1]};
    return {textContent:label, childElementCount:0, nextElementSibling:body, closest:()=>null, getClientRects:()=>visible ? [1] : []};
  };
  const labels = [section('Problemi attivi','Problema sintetico'), section('Dati fisiologici','Peso 75 kg'),
    section('Dati fisiologici','Pressione precedente',false), section('Anagrafica','Dato escluso')];
  const c = load(['clinicalSections'], {document:{querySelectorAll:q=>q === 'table' ? [] : labels}});
  assert.deepEqual(Array.from(c.clinicalSections()), ['Problemi attivi · Problema sintetico','Dati fisiologici · Peso 75 kg']);
});

test('quesiti dashboard distinguono il prodotto assente dal riferimento ambiguo', () => {
  const c = load(['clinicalQuestionScope','clinicalRelevantFacts']);
  const drug = name => ({name,sources:[{product:name}]});
  const session = {drugs:[drug('Farmaco Alfa'),drug('Omnic*20CPS 0,4MG RM')]};
  assert.match(c.clinicalQuestionScope(session,'Si può deprescrivere questo farmaco?').reply,/quale farmaco/i);
  assert.match(c.clinicalQuestionScope(session,'Si può deprescrivere Esempiolo?').reply,/non compare/);
  assert.equal(c.clinicalQuestionScope(session,'Si può deprescrivere Omnic?').named.length,1);
  const facts = [{id:'F1',text:'Accertamento: LDL · Valore: 100'}, {id:'F2',text:'Patologia/Intervento · voce sintetica'}, {id:'F3',text:'Accertamento: LDL · Valore: 90'}];
  assert.deepEqual(Array.from(c.clinicalRelevantFacts(facts,'Quale valore di LDL risulta?',[]),f=>f.id),['F1','F3']);
  assert.equal(c.clinicalRelevantFacts(facts,'Quali valori di LDL e quali problemi?',[]),facts);
  assert.equal(c.clinicalRelevantFacts(facts,'Quali valori di pressione arteriosa e LDL?',[]),facts);
  assert.equal(c.clinicalRelevantFacts(facts,'Quali valori di pressione arteriosa sono documentati?',[])[0].text.includes('non sono state riconosciute'),true);
});

test('griglia Patologia/Intervento riconosce righe visibili senza dedurre lo stato', () => {
  const c1 = (innerText,visible=true) => ({innerText,matches:()=>true,getClientRects:()=>visible?[1]:[]});
  const row = visible => ({getClientRects:()=>visible?[1]:[],cells:[c1(''),c1('B'),c1('Intervento sintetico'),c1('01/01/2020')]});
  const table = {getClientRects:()=>[1], tHead:{rows:[],querySelectorAll:()=>['Patologia','Intervento'].map(textContent=>({textContent}))}, tBodies:[{rows:[row(true),row(false)]}]};
  const c = load(['clinicalSections'],{document:{querySelectorAll:q=>q==='table'?[table]:[]}});
  assert.deepEqual(Array.from(c.clinicalSections()),['Patologia/Intervento · Intervento sintetico · 01/01/2020']);
});

test('cambio cartella durante Gemma scarta sia una risposta tardiva sia un errore tardivo', async () => {
  for (const fail of [false, true]) {
    const original = {key:'A', node:{}, table:{}, drugs:[], sections:['Problemi · A'], examRows:[]};
    const controls = {clinicalQuestion:{value:'Riassumi'}, clinicalAnswer:{}, clinicalAsk:{}};
    let settle;
    const c = load(['clinicalCurrent','clinicalNsaidReview','clinicalEvidence','clinicalDashboardFacts',
      'clinicalQuestionScope','clinicalRelevantFacts','readClinicalExplanation'],{
      clinicalSession:original, readClinicalDashboard:()=>original, clinicalEl:key=>controls[key],
      CONFIG:{aiModel:'modello sintetico'}, ollamaChatOnce:()=>new Promise((resolve,reject)=>{
        settle = () => fail ? reject(Error('errore tardivo')) : resolve(JSON.stringify({risposta:'Cartella A',fonti:['F1']}));
      })
    });
    vm.runInContext(source.match(/^  async function askClinicalReview\([\s\S]*?^  }/m)[0],c);
    const pending = c.askClinicalReview();
    assert.equal(typeof settle,'function');
    c.clinicalSession = {key:'B'};
    controls.clinicalAnswer.textContent='Risposta corrente per B';
    settle();
    await pending;
    assert.equal(controls.clinicalAnswer.textContent,'Risposta corrente per B');
    assert.equal(c.clinicalSession.exchange,undefined);
    assert.equal(original.exchange,undefined);
  }
});

test('la selezione conserva misure di altre sezioni nelle domande composte', () => {
  const c = load(['clinicalRelevantFacts']);
  const exams = ['Creatinina','LDL','Emoglobina','PCR','Ferritina'];
  const measures = ['peso','frequenza cardiaca','altezza','saturazione','temperatura','circonferenza vita'];
  for (const [i,exam] of exams.entries()) for (const [j,measure] of measures.entries()) {
    const facts = [{id:'F1',text:'Accertamento: '+exam+' · Valore: '+(i+1)},
      {id:'F2',text:'Dati fisiologici · '+measure+' · Valore: '+(j+50)},
      {id:'F3',text:'Patologia/Intervento · Voce sintetica'}];
    assert.deepEqual(Array.from(c.clinicalRelevantFacts(facts,'Quali valori di '+exam+' e '+measure+' risultano?',[]),f=>f.id),['F1','F2','F3']);
    assert.deepEqual(Array.from(c.clinicalRelevantFacts(facts,'Quale valore di '+exam+' e a quale data?',[]),f=>f.id),['F1']);
  }
});

test('mixed chemistry and complete urine panels keep values in their source section', () => {
  const c = transferContext();
  load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel'],{},c);
  load(['rawResultCoveredByUnprescribedComplex'],{},c);
  for (const markers of [[], ['Peso specifico 1,016', 'Nitriti assenti', 'Urobilinogeno normale']]) {
    const source = ['SYNLAB DATA MEDICA', 'DATA REFERTO', 'CHIMICA CLINICA',
      'GLUCOSIO\t95\tmg/dL', 'U - ESAME URINE COMPLETO',
      'Glucosio\t18\tmg/dL', 'Proteine\t12\tmg/dL', ...markers,
      'CHIMICA CLINICA', 'GLUCOSIO\t96\tmg/dL'].join('\n');
    const raw = c.extractUnprescribedDeterministicRaw(source, 'SYNLAB_DATA_MEDICA');
    assert.deepEqual(Array.from(raw, row => row.value), ['95', '96']);
    assert.ok(raw.every(row => !c.rawResultCoveredByUnprescribedComplex(row,[{complexKind:'URINE'}])));
    assert.ok(raw.every(row => c.prepareUnprescribedNumericCandidate(row,'',{}).item.catalogCode === '90.27.1_2'));
    const urine = c.buildSynlabLongReport(source, 'URINE');
    assert.match(urine, /Glucosio\s+18/);
    assert.match(urine, /Proteine\s+12/);
    assert.doesNotMatch(urine, /95|96|CHIMICA CLINICA/);
  }
});

test('AI numeric evidence cannot turn a urine panel component into a serum result', () => {
  const c = evidenceContext();
  const source = 'U - ESAME URINE COMPLETO\nGlucosio 18 mg/dL\nCHIMICA CLINICA\nGlucosio 95 mg/dL';
  const item = { raw_label: 'Glucosio', unit: 'mg/dL' };
  assert.equal(c.validateAiMeasurementEvidence({...item,value:'18'},source),null);
  assert.ok(c.validateAiMeasurementEvidence({...item,value:'95'},source));
});

test('scan tables use current result, unit and reference headers without consuming older values or analyte initials', () => {
  const c = transferContext();
  load(['normalizeOcrDisplayUnit','isLikelyLabUnitToken','detectUrineClusterRange','isUrineComponentLabel'],{},c);
  const source = [
    'Esame\tUnità\tRisultato\tIntervallo\tPrecedente',
    'Glucosio\tmg/dL\t94\t70 - 105\t81',
    'Creatinina\tmg/dL\t0,82\t0,55 - 1,05\t0,76',
    'Sodio\tmmol/L\t135 - 145\t139',
    'Esame\tPrecedente\tUnità\tValori di riferimento\tEsito',
    'HDL\t42\tmg/dL\t40 - 80\t53',
    'Esame\tPrecedente\tUnità\tIntervallo',
    'Sodio\t137\tmmol/L\t135 - 145',
    '=== PAGINA 2 - OCR LETTURA RAPIDA ===',
    'LDH\t190\tU/L\t120 - 240'
  ].join('\n');
  const rows = c.extractPaddleTabularResults(source);
  assert.deepEqual(Array.from(rows,r=>[r.raw_label,r.value,r.unit]), [
    ['Glucosio','94','mg/dL'],['Creatinina','0,82','mg/dL'],['HDL','53','mg/dL'],['LDH','190','U/L']
  ]);
  assert.equal(rows[1].ref_min,'0,55');
  assert.equal(rows[1].ref_max,'1,05');
});

test('PDF text and OCR extraction release the PDF.js task after success and failure', async () => {
  let destroyed = 0;
  let outcome = 'ok';
  const c = load(['withLocalPdf','extractTextFromPdfFile'], {
    extensionUrl: path => 'chrome-extension://synthetic/' + path,
    getPdfJs: async () => ({ getDocument(options) {
      assert.equal(options.wasmUrl, 'chrome-extension://synthetic/vendor/pdfjs-wasm/');
      assert.equal(options.useWorkerFetch, true);
      return { promise: outcome === 'load-error' ? Promise.reject(Error('load')) : Promise.resolve({}),
        destroy: async () => { destroyed++; } };
    }}),
    extractPdfPages: async () => { if (outcome === 'ocr-error') throw Error('ocr'); return 'synthetic'; }
  });
  const file = {arrayBuffer: async () => new ArrayBuffer(8)};
  assert.equal(await c.extractTextFromPdfFile(file), 'synthetic');
  outcome = 'ocr-error';
  await assert.rejects(c.extractTextFromPdfFile(file), /ocr/);
  outcome = 'load-error';
  await assert.rejects(c.extractTextFromPdfFile(file), /load/);
  assert.equal(destroyed,3);
});

test('a single grid row cannot substitute HDL for non-HDL or urine glucose for serum glucose', () => {
  const c = resolverContext();
  load(['resolveExamName','matchCatalog','gridMatchesCatalogEntry'],{},c);
  vm.runInContext(source.match(/  const EXAM_ALIASES = \{[\s\S]*?\n  \};/)[0],c);
  for (const [source,opposite] of [
    ['HDL','COLESTEROLO NON-HDL'], ['Colesterolo non-HDL','COLESTEROLO HDL'],
    ['Glucosio [S]','GLUCOSIO [U]'], ['Glucosio [U]','GLUCOSIO [S]']
  ]) {
    c.getAvailableExams = () => [opposite];
    assert.equal(c.resolveExamName(source).success,false);
    c.getAvailableExams = () => [opposite,source];
    assert.equal(c.resolveExamName(source).exam,source);
  }
  assert.equal(c.matchCatalogForCreation('non-HDL',{}).blocked,true);
});

test('prescription paste and async completion are tied to the originating chart', async () => {
  const B = {id:'B'};
  const A = {id:'A'};
  let visible = A, resolve, renders = 0, writes = 0;
  const c = load(['workflowChartIsCurrent','requireWorkflowSource','assertWorkflowChart',
    'beginWorkflowWrite','endWorkflowWrite','analyzePrescriptionList','compilePrescriptionList'], {
    isBusy:false, textarea:{value:'Analita di prova'}, resultsBox:{}, workflowSourceChart:A, workflowWriteTarget:null,
    sameVisitChart:chart=>visible===chart, invalidate(){c.prescriptionListItems=[];},
    prescriptionListItems:[], prescriptionListUncertain:[], prescriptionCompletedCodes:new Set(),
    prescriptionPageIsReady:()=>true, performance:{now:()=>1}, escapeHtml:String, activeTextSource:'manuale',
    discardWorkflowForChartChange(){c.prescriptionListItems=[];c.workflowSourceChart=null;c.textarea.value='';},
    setBusy(v){c.isBusy=v;}, renderPrescriptionQwenProgress(){},
    extractPrescriptionListWithQwenText:()=>new Promise(r=>{resolve=r;}),
    renderPrescriptionListAnalysis(){renders++;c.prescriptionListItems=[item()];},
    writePrescriptionListItems:async(_items,_done,_progress,valid)=>{
      writes++;assert.equal(valid(),true); visible=B; assert.equal(valid(),false);
      return {success:false,failed:item(),field:'Cartella cambiata'};
    }
  });
  const a = c.analyzePrescriptionList();
  visible=B; resolve({});
  await a;
  assert.equal(renders,0);
  assert.match(c.resultsBox.innerHTML,/Cartella/);
  visible=A;
  let ready = c.analyzePrescriptionList();
  resolve({}); await ready;
  visible=B;
  await c.compilePrescriptionList();
  assert.equal(writes,0);
  assert.equal(c.textarea.value,'');
  visible=A; c.workflowSourceChart=A; c.textarea.value='Analita di prova';
  ready=c.analyzePrescriptionList(); resolve({}); await ready;
  await c.compilePrescriptionList();
  assert.equal(writes,1);
  assert.equal(c.workflowWriteTarget,null);
  assert.match(c.resultsBox.innerHTML,/interrotta/);
});

test('guarded Eumed action is revalidated even after synchronous DOM events and while a writer is pending', () => {
  const A={id:'A'}, B={id:'B'}; let current=A;
  const c=load(['workflowChartIsCurrent','assertWorkflowChart','beginWorkflowWrite','endWorkflowWrite',
    'checkEumedWriteTarget','eumedAction'], {
    workflowSourceChart:A,workflowWriteTarget:null,sameVisitChart:chart=>current===chart
  });
  const target={isConnected:true, events:[],dispatchEvent(e){this.events.push(e);current=B;}};
  const guard = c.beginWorkflowWrite(A);
  c.eumedAction(target,'dispatchEvent','first');
  assert.throws(()=>c.eumedAction(target,'dispatchEvent','second'),/Cartella/);
  current=A; guard.cancelled=true;
  assert.throws(()=>c.eumedAction(target,'dispatchEvent','third'),/annullata/);
  assert.deepEqual(target.events,['first']);
  c.endWorkflowWrite(guard);
});

test('IA locale seleziona la riga originale della firma, senza ricopiare la data', async()=>{
  let answer={riga:1,ruolo:'firma'}, calls=0;
  const c=load(['normalizeDateValue','isValidCalendarDateParts','recoverUnprescribedAiDate'],{
    extractJSONObject:JSON.parse,isExtensionContextInvalidatedError:()=>false,
    ollamaChat:async(messages,cb,n,schema)=>{
      calls++;
      assert.equal(schema.properties.riga.maximum,1);
      assert.ok(!messages[1].content.includes('1980'));
      return JSON.stringify(answer);
    }
  });
  const sign='Documento firmato digitalmente il 23/04/2025 alle 15:10';
  assert.equal(await c.recoverUnprescribedAiDate(['Nascita 10/03/1980',sign,sign].join('\n')),'2025-04-23');
  for(const text of ['Stampa referto 23/04/2025','Referto precedente 01/01/2025','Accettazione referto 01/01/2025',
    'Data firma 31/02/2025',sign+'\nFirma 24/04/2025',sign+' - 02/03/2024','Glucosio 95 mg/dL']){
    assert.equal(await c.recoverUnprescribedAiDate(text),'');
  }
  assert.equal(calls,1);
  for(answer of [{riga:2,ruolo:'firma'},{riga:1,ruolo:'incerta'},{riga:1,ruolo:'validazione'}]){
    assert.equal(await c.recoverUnprescribedAiDate(sign),'');
  }
  c.ollamaChat=async()=>{throw Error('timeout')};
  assert.equal(await c.recoverUnprescribedAiDate(sign),'');
});

test('IA verifica asterischi e rapporti adimensionali senza accettare gli estremi al posto del valore',()=>{
  const c=evidenceContext();
  for(const [label,value,unit,tail] of [['ANALITA','13','mg/L','* 13 mg/L 20 - 40'],['PT INR','1.2','','1.2 0.9 - 1.3']]){
    const row={line_start:1,line_end:1,raw_label:label,value,unit};
    const text=label+' '+tail;
    assert.ok(c.validateAiMeasurementEvidence(row,text));
    assert.equal(c.validateAiMeasurementEvidence({...row,value:unit?'20':'0.9'},text),null);
    assert.equal(c.validateAiMeasurementEvidence({...row,unit:'ng/L'},text),null);
  }
});

test('IA conserva la citazione completa oltre una riga di metodo isolata',()=>{
  const c=evidenceContext();
  const row={line_start:1,line_end:3,_qwenUnprescribed:true,raw_label:'Analita',value:'12',unit:'mg/L'};
  const text='Analita\n(Metodo: CLIA)\n12 mg/L Mattino: 10 - 20';
  assert.equal(c.validateAiMeasurementEvidence(row,text).evidence,text);
  assert.equal(c.validateAiMeasurementEvidence({...row,line_start:3,raw_label:'analita'},text).evidence,text);
  assert.equal(c.validateAiMeasurementEvidence({...row,line_start:3,raw_label:'Altro'},text),null);
  for(const other of ['Altro analita','(Metodo: 10 mg/L)','Storico']){
    assert.equal(c.validateAiMeasurementEvidence(row,text.replace('(Metodo: CLIA)',other)),null);
  }
});

test('IA non prescritti usa solo i limiti della misura confermata',()=>{
  const c=evidenceContext();
  load(['prepareRangeInput','parseBilateralRangeText'],{},c);
  for (const [unit,tail,min,max] of [
    ['%','25 - 70\t3.1\t10³/μl\t2.1 - 4.5','25','70'],
    ['mg/dL','>45','45',''],['mg/dL','ottimale < 115','','115'],
    ['mg/dL','1,2\t-\t4,8\t3,7\t01/01/2024','1,2','4,8'],
    ['mg/dL','50 - 20','',''],['mg/dL','Mattino 20 - 50','',''],
    ['mg/dL','20 - 50\t60 - 90','',''],['mg/dL','< 35 per rischio elevato','','']
  ]) {
    const text='Analita\t31\t'+unit+'\t'+tail;
    for(const proposed of [{},{ref_min:'10',ref_max:'15'}]){
      const x=c.validateAiMeasurementEvidence({_qwenUnprescribed:true,raw_label:'Analita',value:'31',unit,line_start:1,line_end:1,...proposed},text);
      const bounds=c.prepareRangeInput(x,unit);
      assert.deepEqual([bounds.min,bounds.max],[min,max],tail);
      assert.equal(x.evidence,text);
    }
  }
});

test('seconda verifica IA recupera solo le righe mancanti confermate, senza copiare numeri dal modello',async()=>{
  const c=evidenceContext();
  load(['auditUnprescribedAiRows'],{},c);
  c.extractJSONObject=JSON.parse;
  c.isExtensionContextInvalidatedError=()=>false;
  const report=['Aaa\t12\tmg/L\t8 - 19','Bbb\t* 17\tmg/L\t10 - 15','Ccc\t20\tmg/L','Precedente\t30\tmg/L','Ddd','(Metodo: CLIA)','3\tng/ml\tMattino 2 - 5'].join('\n');
  const merged={results:[{evidence:report.split('\n')[0]}],uncertain:[]};
  let message,ids;
  c.ollamaChat=async(messages,cb,n,schema)=>{
    message=messages[1].content;ids=schema.required;
    return JSON.stringify({R1:'corrente',R2:'escludi',R3:'corrente',R4:'corrente',value:'100'});
  };
  await c.auditUnprescribedAiRows(report,merged);
  assert.deepEqual(Array.from(ids),['R1','R2','R3']);
  assert.doesNotMatch(message,/Aaa|Precedente/);
  assert.deepEqual(merged.results.slice(1).map(x=>[x.raw_label,x.value,x.ref_min,x.ref_max]),[['Bbb','17','10','15'],['Ddd','3','','']]);
  c.ollamaChat=async()=>{throw Error('timeout')};
  await c.auditUnprescribedAiRows(report,merged);
  assert.equal(merged.results.length,3);
  assert.equal(merged.uncertain.length,1);
});

test('IA distingue migliaia decimali da colonne separate, storico e seconda unità',()=>{
  const c=evidenceContext();
  const verify=(text,value,unit='kUa/L')=>c.validateAiMeasurementEvidence({
    raw_label:'Analita',value,unit,_qwenUnprescribed:true,line_start:1,line_end:1},text);
  const x=verify('Analita\t* 2 345,6\tkUa/L\tfino a\t120,0','2 345,6');
  assert.equal(x.value,'2345,6'); assert.equal(x.ref_max,'120,0');
  assert.equal(verify('Analita\t2\t345,6\tkUa/L','2345,6'),null);
  assert.equal(verify('Analita\t2 345,6\tkUa/L','345,6'),null);
  assert.equal(verify('(metodo diretto)\t12\tmg/dL','12','mg/dL'),null);
  assert.equal(verify('Analita\tS\t2\tmg/dL','2','mg/dL'),null);
  const text='Analita\t1,5\tmmol/L\tdesiderabile: > 1,1 1,9\t10/02/2023';
  const y=verify(text,'1,5','mmol/L');
  assert.deepEqual([y.ref_min,y.ref_max],['1,1','']);
  assert.equal(verify(text,'1,9','mmol/L'),null);
  assert.equal(verify(text.split(' 1,9')[0]+' 1,9','1,5','mmol/L').ref_min,'');
});

test('IA nel profilo urinario accetta soltanto un rapporto esplicito con unità compatibile',()=>{
  const c=evidenceContext();
  const verify=(label,unit)=>c.validateAiMeasurementEvidence({_qwenUnprescribed:true,raw_label:label,
    value:'<4',unit,line_start:2,line_end:2},'PROFILO URINARIO\n'+label+'\t<4\t'+unit+'\t<\t30');
  assert.equal(verify('Rapp. ALBUMINA-CREATININA','mg/g').ref_max,'30');
  assert.equal(verify('ALBUMINA','mg/g'),null);
  assert.equal(verify('Rapp. ALBUMINA-CREATININA','mg/L'),null);
});

test('IA conferma lo scopo sul documento e conserva gli esami nei referti misti',async()=>{
  let answer={tipo:'microbiologia',antibiogramma:true,ige_specifiche:true};
  const c=load(['reviewUnprescribedAiScope','extractUnprescribedWithQwen'],{
    splitReportText:s=>[s],extractJSONObject:JSON.parse,isExtensionContextInvalidatedError:()=>false,
    ollamaChat:async()=>JSON.stringify(answer)
  });
  const doc='Esame colturale\nAntibiogramma\nFarmaco\tR\t>8';
  const v=await c.extractUnprescribedWithQwen(doc);
  assert.equal(v.results.length,0);assert.equal(v.reviewOnly,true);assert.equal(v.uncertain.length,1);
  assert.equal((await c.reviewUnprescribedAiScope(doc+'\nFerro\t11\tumol/L')).reviewOnly,false);
  assert.equal(await c.reviewUnprescribedAiScope('Ferro 15 umol/L'),null);
  answer.tipo='radiologia';
  assert.equal((await c.reviewUnprescribedAiScope('Esame radiografico')).reviewOnly,true);
  answer.tipo='laboratorio';
  assert.equal((await c.reviewUnprescribedAiScope('IgE specifiche\nIgE totali 2 kUa/L')).notes.length,1);
});

test('la seconda verifica non propone conversioni o singole componenti dei pannelli come esami autonomi',async()=>{
  const c=evidenceContext();
  load(['auditUnprescribedAiRows'],{},c);
  c.extractJSONObject=JSON.parse;
  c.isExtensionContextInvalidatedError=()=>false;
  c.ollamaChat=async(messages,cb,n,schema)=>JSON.stringify(Object.fromEntries(schema.required.map(k=>[k,'corrente'])));
  const report=['MCV\t90\tfL','MCH\t30\tpg','B-EMOGLOBINA GLICATA\t38\tmmol/mol',
    'PROFILO PROTEICO','ZONA ALBUMINICA\t60\t%','S-PROTEINE TOTALI\t72\tg/L',
    'S-PSA TOTALE\t2\tug/L','S-PSA LIBERO\t1\tug/L','(metodo diretto)\t100\tmg/dL',
    'IgE TOTALI\t1 234,5\tkUa/L\tfino a\t100'].join('\n');
  const v={results:[],uncertain:[]};
  await c.auditUnprescribedAiRows(report,v);
  assert.deepEqual(v.results.map(x=>x.value),['38','72','1234,5']);
});

test('la rilettura indipendente scarta valori storici, unità discordanti e confronti mancanti',async()=>{
  const c=evidenceContext();
  load(['confirmUnresolvedAiRow','auditUnprescribedAiRows'],{},c);
  c.extractJSONObject=JSON.parse;
  c.isExtensionContextInvalidatedError=()=>false;
  const report=['Aaa\t1,5\tmg/L\t1 - 2\t1,9\t11/02/2023','Bbb\t<2\tmg/L\t<3',
    'Ccc\t3\tmg/L\t1 - 4','Ddd\t4\tmg/L\t2 - 7'].join('\n');
  for(const first of ['{}','{','{"R1":"escludi","R2":"escludi","R3":"escludi","R4":"escludi"}']){
    let calls=0;
    c.ollamaChat=async(messages,cb,n,schema)=>{
      calls++;
      if(calls===1)return first;
      assert.deepEqual({...schema.properties.valore},{type:'string'});
      const [valore,unita]=[['1,9','mg/L'],['2','mg/L'],['3','ng/L'],['4','mg/L']][calls-2];
      return JSON.stringify({valore,unita});
    };
    const merged={results:[],uncertain:[]};
    await c.auditUnprescribedAiRows(report,merged);
    assert.deepEqual(merged.results.map(x=>x.raw_label),['Ddd']);
    assert.equal(merged.uncertain.length,3);
  }
});

test('ULSS6 mantiene un pannello citofluorimetrico multipagina con tutte le conclusioni',()=>{
  const c=inlineLabContext();
  load(['laboratoryPanelRows','sliceKnownSection','cleanupKnownLongReportLines','buildUlss6LongReport'],{},c);
  const report=['EMOCROMO','WBC 5 g/L','Validazione clinica:','CITOFLUORIMETRIA',
    'Materiale Inviato S. periferico','Globuli Bianchi 5','Linfociti 2',
    'Pagina 1 di 2','=== PAGINA 2 - TESTO PDF ===','Azienda ULSS','Intestazione sintetica',
    'Esame\tEsito\tU.M.\tValori Riferimento','Linfociti T','CD3 70 % 72 +/- 7','CD4 30 %',
    'CD8 20 %','Ratio CD4/CD8 1.5','CD19 12 %','CD16 10 %','Conclusioni: testo sintetico',
    'CD5, CD20, CD10, CD38','Validazione clinica:','INDICI DI FLOGOSI','VES 15 mm/h 2 - 20',
    'P-ALBUMINA 42 g/L 32 - 51','S-PROTEINE TOTALI 68 g/L 60 - 80','S-ELETTROFORESI PROTEICA',
    'Albumina 35 g/L 32 - 50','Beta 2 4 g/L 3 - 6','Commento sintetico','P-BETA-2-MICROGLOBULINA 1 mg/L 0.6 - 2'].join('\n');
  const items=c.buildUnprescribedFixedComplexItems(report,'ULSS6_SCHIAVONIA',[],'2025-01-01');
  const flow=items.filter(x=>x.catalogCode==='91.47.C_2');
  assert.equal(flow.length,1);
  assert.match(flow[0].text,/Globuli Bianchi[\s\S]*CD3 70 % 72 \+\/- 7[\s\S]*CD38/);
  assert.doesNotMatch(flow[0].text,/Pagina|Intestazione|ULSS|VES|ALBUMINA/i);
  assert.doesNotMatch(items.find(x=>x.complexKind==='EMOCROMO').text,/CD3|CITOFLUORIMETRIA/);
  assert.doesNotMatch(items.find(x=>x.complexKind==='PROTIDOGRAMMA').text,/MICROGLOBULINA/);
  assert.equal(c.laboratoryPanelRows('CITOFLUORIMETRIA\nLinfociti 2','TIPIZZAZIONE_LINFOCITARIA').length,0);
});
test('IA distingue i pannelli, le doppie unità e gli asterischi sulla misura',async()=>{
  const c=inlineLabContext();
  load(['laboratoryPanelRows','reviewAiPanelRows','auditUnprescribedAiRows','confirmUnresolvedAiRow'],{},c);
  c.extractJSONObject=JSON.parse;
  c.isExtensionContextInvalidatedError=()=>false;
  c.ollamaChat=async(m,b,n,s)=>JSON.stringify(s.required[0]==='S1'?{S1:'TIPIZZAZIONE_LINFOCITARIA'}:{R1:'corrente',R2:'corrente'});
  const report='CITOFLUORIMETRIA\nLinfociti T\nCD3\t65\t%\nCD4\t42\t%\nConclusioni sintetiche\nValidazione clinica:\nP-GLUCOSIO\n4.95\tmmol/L\t3.70 - 5.60\n89\tmg/dL\t66 - 100\nP-IgE TOTALI\t119 * kU/L\t0 - 100';
  const merged={results:[],complex:[],uncertain:[]};
  const indexes=await c.reviewAiPanelRows(report,merged);
  await c.auditUnprescribedAiRows(report.split('\n').filter((_,i)=>!indexes.has(i)).join('\n'),merged);
  assert.equal(merged.complex.length,1);assert.match(merged.complex[0].text,/Conclusioni/);
  assert.deepEqual(merged.results.map(x=>[x.value,x.unit,x.ref_min,x.ref_max]),[['89','mg/dL','66','100'],['119','kU/L','0','100']]);
  assert.equal(c.printedLabMeasurement('P-GLUCOSIO','4.95 mmol/L 3.70 - 5.60','130 mg/dL 66 - 100'),null);
});
test('limiti espliciti e soglia convertita restano nella unità del risultato',()=>{
  const c=reportContext();
  load(['extractHbA1cFallback','isHbA1cLabel','ulss6ReferenceNotes'],{},c);
  const item=c.extractHbA1cFallback('EMOGLOBINA GLICATA\nB-HbA1C (IFCC)\t34\tmmol/mol\t20 - 40\nLivello decisionale per la diagnosi di\ndiabete: >= 48');
  const r=c.prepareRangeInput(item,item.unit);
  assert.deepEqual([r.min,r.max,r.direct],['20','40',true]);
  assert.equal(c.convertRange('HBA1C',r.min,r.max,r.unit,r.unit,r.direct).available,true);
  assert.equal(c.convertRange('FERRITIN','10','100','ug/L','ug/L').available,false);
  const pcr=c.convertRange('PCR','','2.0','mg/L','mg/dL');
  assert.equal(pcr.unit,'mg/dL');assert.equal(Number(pcr.max.replace(',','.')),0.2);assert.equal(pcr.min,'');
  const notes=c.ulss6ReferenceNotes('CALCIO URINARIO\nCalcio Campione non mmol/L\neseguito\nS-VITAMINA D 25 nmol/L < 30: fascia\n30 - 60: altra fascia\nP-ALT 12 U/L');
  assert.equal(notes.length,2);assert.doesNotMatch(notes.join(' '),/ALT/);
});

test('solo la citazione univoca risolve un avviso numerico dopo la rilettura',()=>{
  const c=load(['remainingAiSourceWarnings'],{normalizeExamName:labMatching.normalizeExamName});
  const q='P-Glucosio\n94\tmg/dL\t70 - 100';
  const w={text:'P-Glucosio',reason:"Risultato o unita proposti dall'IA non confermati nel testo"};
  const r={raw_label:'P-Glucosio',_sourceEvidence:{quote:q}};
  assert.equal(c.remainingAiSourceWarnings([w],[r],q).length,0);
  assert.equal(c.remainingAiSourceWarnings([w],[r],q+'\n'+q).length,1);
  assert.equal(c.remainingAiSourceWarnings([w],[{...r,_rangeRejected:true}],q).length,1);
  assert.equal(c.remainingAiSourceWarnings([{...w,reason:'Intervallo incerto'}],[r],q).length,1);
});


test('dashboard reads visible medicines by header even without optional columns',()=>{
  const visible={getClientRects:()=>[1]};
  const title={...visible,textContent:'SCHEDA SINTETICA',closest:()=>title};
  const cells=values=>values.map(textContent=>({textContent,innerText:textContent}));
  const row=(values,marked=false)=>({...visible,innerText:values.join(' '),cells:cells(values),
    classList:{contains:name=>marked && name==='prescrizione-continuativa'}});
  const table=(headers,values)=>({...visible,tHead:{rows:[{cells:cells(headers)}]},
    tBodies:[{rows:[row(values,true),{...row(values),getClientRects:()=>[]}]}]});
  let tables=[];
  const dashboard=load(['clinicalGrid','clinicalDate','clinicalProduct','clinicalMedicines','readClinicalDashboard'],{
    document:{querySelectorAll:s=>s==='table'?tables:[title]},location:{href:'/synthetic'},
    clinicalSections:()=>[],SegretarioConsentData:{patientHeading:()=>({state:'unrecognized'})},consentIdentity:()=>({})
  });
  const read=(...input)=>{tables=input;return dashboard.readClinicalDashboard();};
  const product='Farmaco / presidio sanitario', drug='PRODOTTO SINTETICO';
  const details=['Data presc.','Posologia','Qtà'];
  const values=['11/03/2026','TEST POSOLOGIA','2'];
  for(let mask=0;mask<8;mask++){
    const keep=(_,i)=>mask & (1<<i);
    const snap=read(table(['Stato',...details.filter(keep).reverse(),product,'SSR'],
      ['ALTRO',...values.filter(keep).reverse(),drug,'FINE']));
    assert.equal(snap.drugs.length,1);
    const d=snap.drugs[0];
    assert.equal(d.name,drug);
    assert.equal(d.marked,true);
    assert.equal(d.latest,mask&1?'2026-03-11':'');
    assert.equal(d.sources[0].dose,mask&2?values[1]:undefined);
    assert.equal(d.sources[0].quantity,mask&4?'2':undefined);
    assert.equal(snap.missingDrugColumns.length,3-details.filter(keep).length);
  }
  const short=table([' FARMACO ','Data','QUANTITÀ','Data prescrizione'],[drug,'12/07/2026','4','11/03/2026']);
  assert.equal(read(short).drugs[0].latest,'2026-03-11');
  assert.equal(read(short).drugs[0].sources[0].quantity,'4');
  const hidden=table([product,'Posologia','Qta'],[drug,'HIDDEN','3']);
  hidden.tHead.rows[0].cells[1].getClientRects=()=>[];
  assert.equal(read(hidden).drugs[0].sources[0].dose,undefined);
  assert.equal(read(hidden).drugs[0].sources[0].quantity,'3');
  const split=table(['Farmaco/Presidio\nSanitario','Posologia','Posologia'],[drug,'A','B']);
  const head=split.tHead;
  split.tHead=null;
  split.closest=()=>({querySelector:()=>head});
  assert.equal(read(split).drugs[0].sources[0].dose,undefined);
  assert.equal(read(table([product,'Data'],[drug,'11/03/2026'])).drugs[0].latest,'');
  assert.equal(read(table(['Posologia'],[drug])),null);
  assert.equal(read(table([product,'Farmaco'],[drug,'ALTRO'])),null);
  assert.equal(read(table(['Stato',product],[drug])),null);
  assert.equal(read(short,table([product],[drug])),null);
});

test('dashboard accertamenti: tutte le combinazioni delle colonne facoltative e ordine inverso',()=>{
  const visible={getClientRects:()=>[1]};
  const title={...visible,textContent:'SINTETICO',closest:()=>title};
  const cells=arr=>arr.map(innerText=>({...visible,innerText,textContent:innerText}));
  let table;
  const c=load(['clinicalGrid','clinicalDate','clinicalProduct','clinicalMedicines','readClinicalDashboard'],{
    document:{querySelectorAll:s=>s==='table'?[table]:[title]},location:{href:'/test'},
    clinicalSections:()=>[],SegretarioConsentData:{patientHeading:()=>({state:'unrecognized'})},consentIdentity:()=>({})
  });
  const optional=['Data presc.','Data','Data esito','Data prelievo','Valore','Risultato','Esito','Unità'];
  for(let mask=0;mask<256;mask++) {
    const cols=optional.filter((_,i)=>mask&(1<<i)).reverse();
    const headers=['Stato',...cols,' ACCERTAMENTO '];
    const values=['ALTRO',...cols.map(h=>'test '+h),'ESAME SINTETICO'];
    table={...visible,tHead:{rows:[{cells:cells(headers)}]},tBodies:[{rows:[
      {...visible,innerText:values.join(' '),cells:cells(values),classList:{contains:()=>false}}]}]};
    const snap=c.readClinicalDashboard();
    assert.equal(snap.examRows.length,1);
    assert.equal(snap.examRows[0].Accertamento,'ESAME SINTETICO');
    for(const h of optional)assert.equal(snap.examRows[0][h],cols.includes(h)?'test '+h:undefined);
  }
});

test('ricerca griglia: distingue nome e risultato, mantiene le date separate e rifiuta nomi ambigui',()=>{
  const CONFIG={examNameColumn:2,prescriptionDateColumn:1,resultDateColumn:3,valueColumn:4,resultColumn:5,minColumn:6,maxColumn:7};
  const cell=(textContent,id)=>({textContent,getClientRects:()=>[1],getAttribute:()=>id});
  const make=(headers,values)=>{
    const head={querySelectorAll:()=>headers};
    return {closest:()=>({querySelector:()=>head}),querySelectorAll:()=>values};
  };
  let row;
  const c=load(['examGridCells','findExamRows','rowPrescriptionDate','readExamRow'],{
    CONFIG,getGridRows:()=>[row],getPreferredExamRow:()=>row,normalizeDateValue:x=>x
  });
  row=make([cell('Risultato'),cell('Data esito'),cell('Accertamento'),cell('Valore'),cell('Data prescriz.')],
    [cell('ESAME B'),cell('11/02/2026'),cell('ESAME A'),cell('123'),cell('01/02/2026')]);
  assert.equal(c.findExamRows('ESAME A').length,1);
  assert.equal(c.findExamRows('ESAME B').length,0);
  assert.equal(c.rowPrescriptionDate(row),'01/02/2026');
  assert.equal(c.readExamRow('ESAME A')[3],'11/02/2026');
  assert.equal(c.readExamRow('ESAME A')[4],'123');
  row=make([cell('Accertamento')],[cell('ESAME A')]);
  assert.equal(c.findExamRows('ESAME A').length,1);
  assert.equal(c.rowPrescriptionDate(row),'');
  assert.equal(c.readExamRow('ESAME A')[4],undefined);
  row=make([cell('Valore','3'),cell('Accertamento','2')],[cell('ESAME A','2'),cell('9','3')]);
  assert.equal(c.readExamRow('ESAME A')[4],'9');
  assert.equal(c.findExamRows('ESAME A').length,1);
  row=make([cell('Accertamento','2'),cell('Valore','2')],[cell('ESAME A','2'),cell('9','3')]);
  assert.equal(c.findExamRows('ESAME A').length,0);
  row=make([cell('Accertamento','2'),cell('Valore','3')],[cell('ESAME A','2'),cell('9')]);
  assert.equal(c.findExamRows('ESAME A').length,0);
  for(const headers of [['Accertamento','Esame'],['Valore','Esito'],['Accertamento']]){
    row=make(headers.map(h=>cell(h)),[cell('ESAME A'),cell('ESAME B')]);
    assert.equal(c.findExamRows('ESAME A').length,0);
  }
});

// No connection to Eumed: the grid, focus and all input events are synthetic.
function syntheticReportGrid(columns) {
  const CONFIG={examNameColumn:2,prescriptionDateColumn:1,resultDateColumn:3,valueColumn:4,resultColumn:5,minColumn:6,maxColumn:7};
  const rect=(left,top=40,width=80)=>({left,right:left+width,top,bottom:top+30,width,height:30});
  const visible={getClientRects:()=>[1],getAttribute:()=>null,isConnected:true};
  const headers=columns.map(textContent=>({...visible,textContent}));
  const cells=columns.map((name,i)=>({...visible,name,textContent:name==='Accertamento'?'TEST':'',
    getBoundingClientRect:()=>rect(i*80)}));
  const controls=[],writes=[];
  const grid={querySelector:()=>({querySelectorAll:()=>headers}),
    querySelectorAll:selector=>controls.filter(c=>selector.includes(c.kind))};
  const row={...visible,closest:()=>grid,querySelectorAll:()=>cells};
  const document={activeElement:null};
  for(const [i,cell] of cells.entries()){
    if(cell.name==='Accertamento')continue;
    const input={...visible,cell,value:'',classList:{contains:()=>false},
      kind:cell.name.startsWith('Data')?'datefield':cell.name==='Risultato'?'filterselect':'numeric-field',
      closest:s=>s==='.v-grid'?grid:null,getBoundingClientRect:()=>rect(i*80+4,42,70)};
    controls.unshift(input);
  }
  const c=load(['examGridCells','examEditorForCell','assertExamEditor','openGridEditorForExam','setExamRecord',
    'setExamRecords','waitForDateInput'],{CONFIG,document,isVisibleElement:el=>!el.hidden,
    pollUntil:async fn=>fn(),ensureExamRowVisible:async()=>row,getPreferredExamRow:()=>row,
    setPreferredReportDateForExam:()=>{},log:()=>{},vaadinClick:()=>{},vaadinDoubleClick:()=>{},
    sameNumericValue:(a,b)=>a===b,selectWholeVaadinInput:input=>{document.activeElement=input;},
    readExamRow:()=>c.examGridCells(row).map(cell=>cell.textContent),
    typeVaadinChar:(input,ch,check)=>{check();input.value+=ch;input.cell.textContent=input.value;writes.push(input.cell.name);},
    Event:class{},eumedAction:()=>{}});
  return {c,CONFIG,cells,controls,row,writes,rect};
}

test('editor: reordered columns and reverse DOM input order never swap value, min and max',async()=>{
  for(const names of [['Valore','Minimo','Massimo'],['Valore','Massimo','Minimo'],['Minimo','Valore','Massimo'],
      ['Minimo','Massimo','Valore'],['Massimo','Minimo','Valore'],['Massimo','Valore','Minimo']]){
    const {c,cells,row,CONFIG}=syntheticReportGrid(['Data prescriz.',names[0],'Risultato','Accertamento',names[1],'Data esito',names[2]]);
    const result=await c.setExamRecord({exam:'TEST',value:'5',refMin:'2',refMax:'8'});
    assert.ok(result.allVerified);
    for(const cell of cells)assert.equal(cell.textContent,({Accertamento:'TEST',Valore:'5',Minimo:'2',Massimo:'8'})[cell.name]||'');
    assert.equal((await c.waitForDateInput(row,'TEST')).cell.name,'Data esito');
    assert.equal((await c.openGridEditorForExam('TEST',CONFIG.resultColumn,'result')).filter.cell.name,'Risultato');
  }
});

test('missing core columns skip only that row, missing limits preserve date and value',async()=>{
  const all=['Massimo','Accertamento','Valore','Data esito','Minimo'];
  for(const absent of [...all.map(x=>[x]),['Minimo','Massimo']]){
    const {c,writes,cells}=syntheticReportGrid(all.filter(x=>!absent.includes(x)));
    c.setExamDateResilient=async(exam,date)=>{
      assert.equal(date,'2026-03-01');
      writes.push('Data esito');
      return true;
    };
    const item={exam:'TEST',value:'5',refMin:'2',refMax:'8',reportDate:'2026-03-01'};
    const result=await c.setExamRecords([{...item,exam:'MISSING'},item]);
    assert.ok(result.fieldWarnings[0].skipped);
    if(absent.some(x=>['Accertamento','Valore','Data esito'].includes(x))){
      assert.equal(result.completed.length,0);
      assert.deepEqual(writes,[]);
      continue;
    }
    assert.equal(result.completed.length,1);
    assert.equal(writes[0],'Data esito');
    assert.equal(result.fieldWarnings.length,1+absent.length);
    for(const field of absent) assert.ok(result.fieldWarnings.some(w=>w.omitted &&
      w.field===(field==='Minimo'?'Min':'Max') && w.expected===(field==='Minimo'?'2':'8')));
    for(const cell of cells.filter(x=>x.name!=='Data esito'))
      assert.equal(cell.textContent,({Accertamento:'TEST',Valore:'5',Minimo:'2',Massimo:'8'})[cell.name]);
  }
  const {c,writes}=syntheticReportGrid(['Valore','Accertamento']);
  assert.ok((await c.setExamRecord({exam:'TEST',value:'7'})).allVerified);
  assert.deepEqual(writes,['Valore']);
});

test('editor refuses duplicate, displaced, stale and wrong-row controls before typing',async()=>{
  const {c,controls,row,rect,writes,cells}=syntheticReportGrid(['Accertamento','Minimo','Massimo','Valore','Data prescriz.']);
  assert.equal(await c.waitForDateInput(row,'TEST'),null);
  const min=controls.find(t=>t.cell.name==='Minimo');
  controls.push({...min});
  await assert.rejects(c.setExamRecord({exam:'TEST',value:'5',refMin:'2'}),/ambiguo/);
  assert.deepEqual(writes,[]);
  controls.pop();
  min.getBoundingClientRect=()=>rect(84,100,70);
  assert.equal(c.examEditorForCell(row,'TEST',6),null);
  min.getBoundingClientRect=()=>rect(84,40,140);
  assert.equal(c.examEditorForCell(row,'TEST',6),null);
  cells[0].textContent='ALTRA RIGA';
  assert.equal(c.examEditorForCell(row,'TEST',4),null);
  row.isConnected=false;
  assert.equal(c.examEditorForCell(row,'ALTRA RIGA',4),null);
});

test('focus loss after beforeinput blocks execCommand',()=>{
  const input={},document={activeElement:input};
  let executed=false;
  const c=load(['typeVaadinChar'],{document,KeyboardEvent:class{},InputEvent:class{},
    eumedAction:(t,m)=>{if(m==='execCommand')executed=true;else document.activeElement={};}});
  assert.throws(()=>c.typeVaadinChar(input,'7'),/Focus/);
  assert.equal(executed,false);
});

test('non-prescribed controls must align with a unique caption and cannot be shared',()=>{
  const rect=(left,top=0)=>({left,right:left+60,width:60,height:20,top,bottom:top+20});
  const caption={getBoundingClientRect:()=>rect(80)};
  const node=x=>({getBoundingClientRect:()=>rect(x,24)});
  let controls=[node(0),node(160)];
  const c=load(['nearestControlFromCaption'],{findCaptionTextElement:()=>caption,visibleElements:()=>controls});
  assert.equal(c.nearestControlFromCaption('Valore','input'),null);
  controls.push(node(80));
  assert.equal(c.nearestControlFromCaption('Valore','input'),controls[2]);
  controls.push(node(80));
  assert.equal(c.nearestControlFromCaption('Valore','input'),null);
  const form=load(['getNonPrescribedForm'],{nearestControlFromCaption:()=>controls[0]});
  assert.throws(()=>form.getNonPrescribedForm(),/stesso campo/);
});

test('long report action cannot fall back to a button in a former column position',()=>{
  const button=textContent=>({textContent,closest:()=>null,getAttribute:()=>null,querySelectorAll:()=>[]});
  const unrelated=button('Allegati'), correct=button('Visualizza referto lungo');
  const c=load(['longReportButton'],{isVisibleElement:()=>true});
  assert.equal(c.longReportButton({querySelectorAll:()=>[unrelated]}),null);
  assert.equal(c.longReportButton({querySelectorAll:()=>[correct,unrelated]}),correct);
  assert.equal(c.longReportButton({querySelectorAll:()=>[correct,button('Referto lungo')]}),null);
});

test('non-prescribed exams keep date and value and report absent limits on each row',async()=>{
  const form={accertamento:{},date:{},value:{},max:{}};
  const writes=[];
  const c=load(['writeNonPrescribedItemAttempt','writeNonPrescribedItem','writeNonPrescribedItems'],{
    getNonPrescribedForm:()=>form,getNonPrescribedTotalRowCount:()=>0,
    chooseNonPrescribedAccertamento:async()=>true,focusNonPrescribedDateAfterAccertamento:async()=>{},
    setNonPrescribedDate:async(input,date)=>{assert.equal(input,form.date);writes.push(date);return true;},
    replaceFormInput:async(input,value)=>{writes.push(input===form.value?'v'+value:'max'+value);return true;},
    findNonPrescribedConfirmButton:async()=>({}),vaadinClick:()=>{},waitForNonPrescribedRowAdded:async()=>({})
  });
  const result=await c.writeNonPrescribedItems(['A','B'].map(exam=>({exam,reportDate:'2026-03-01',value:'5',refMin:0,refMax:'9'})));
  assert.equal(result.completed.length,2);
  assert.deepEqual(writes,['2026-03-01','v5','max9','2026-03-01','v5','max9']);
  assert.equal(result.warnings.length,2);
  assert.match(result.warnings[1].field,/Minimo non inserito .0/);
});

test('missing limits summary names each exam and escapes input',()=>{
  const c=load(['omittedExamSummary'],{escapeHtml:s=>s.replaceAll('<','&lt;')});
  const html=c.omittedExamSummary([{exam:'<A',field:'Min',expected:'0',omitted:true},
    {exam:'B',field:'Max',expected:'5',omitted:true}]);
  assert.match(html,/&lt;A — Minimo non inserito .0.*B — Massimo non inserito .5/);
});

test('prescription: bare urinocoltura selects only midstream even with nephrostomy listed first',async()=>{
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText','prescriptionRowText',
    'normalizePrescriptionRowText','prescriptionRowMatchesItem','prescriptionCatalogOptionEvidence'],{},c);
  c.filterSelectCandidateScore=()=>9000;
  const parse=label=>c.resolvePrescriptionListItems([{raw_label:label}]);
  const payload=await c.extractPrescriptionListWithQwenText('urinocoltura');
  const [item]=c.resolvePrescriptionListItems(payload.items).resolved;
  assert.equal(item.catalogCode,'90.94.2_5');
  assert.match(item.exam,/MITTO INTERMEDIO/);
  const score=textContent=>c.prescriptionCatalogOptionEvidence({textContent},item).score;
  for(const [suffix,code] of [['da nefrostomia destra','2'],['da nefrostomia sx','6'],
      ['da catetere a permanenza','3'],['da cateterismo singolo','4'],['pediatrica','8']]){
    assert.equal(parse('urinocoltura '+suffix).resolved[0].catalogCode,'90.94.2_'+code);
    assert.equal(score('90.94.2(90.94.2_'+code+') - URINOCOLTURA '+suffix),0);
    assert.equal(score('URINOCOLTURA '+suffix),0);
  }
  assert.equal(score('90.94.2(90.94.2_5) - URINOCOLTURA DA NEFROSTOMIA DESTRA'),0);
  assert.equal(score('90.94.2(90.94.2_5) - URINOCOLTURA DA MITTO INTERMEDIO'),12000);
  assert.equal(score('URINOCOLTURA'),0);
  assert.equal(parse('urinocoltura da nefrostomia').uncertain.length,1);
  assert.equal(parse('urinocoltura da mitto intermedio').resolved[0].catalogCode,'90.94.2_5');
  c.labCatalog=c.labCatalog.filter(x=>x.code!=='90.94.2_5');
  assert.equal(parse('urinocoltura').uncertain.length,1);
});

test('prescription: urine culture variants preserve explicit collection and exclude routine urine tests',async()=>{
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  for(const name of ["esame colturale urina","esame colturale dell'urina","ESAME COLTURALE DELL’URINA",
    "esame colturale dell' urina","esame colturale urine","esame colturale delle urine","urocoltura",
    "uro-coltura","urinocultura","urocultura","esame di coltura delle urine","coltura di urina",
    "coltura urine","coltura dell’urina","test urinocoltura","esame colturale dell'urina [urinocoltura]"]){
    const payload=await c.extractPrescriptionListWithQwenText(name);
    assert.deepEqual(Array.from(c.resolvePrescriptionListItems(payload.items).resolved,x=>x.catalogCode),['90.94.2_5'],name);
    assert.equal(c.preferredPrescriptionCatalogEntry(name+' da nefrostomia destra').code,'90.94.2_2');
    assert.equal(c.resolvePrescriptionListItems([{raw_label:name+' da catetere'}]).uncertain.length,1);
  }
  assert.equal(c.resolvePrescriptionListItems([{raw_label:'esame urine'}]).resolved[0].catalogCode,'90.44.3_0');
  for(const label of ['esame colturale feci','esame urine','urina','coltura del sedimento urinario'])
    assert.equal(c.prescriptionUrineCulture(label),null);
});

test('prescription bilirubin stays one serum reflex item and ignores unrelated variants',async()=>{
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  for(const name of ['bilirubina','bilirubinemia','bil tot','bilirubina totale e frazionata','bilirubina tot e fraz','bilirubina totale e diretta']){
    const p=await c.extractPrescriptionListWithQwenText(name);
    assert.deepEqual(Array.from(c.resolvePrescriptionListItems(p.items).resolved,x=>x.catalogCode),['90.10.5_3']);
  }
  for(const label of ['bilirubina diretta','bilirubina indiretta','bilirubina urinaria','bilirubina coniugata','frazionata'])
    assert.equal(c.resolvePrescriptionListItems([{raw_label:label}]).resolved.length,0);
});

test('mixed list keeps bilirubin intact when Ollama handles a different label',async()=>{
  const c=resolverContext();
  load(['splitPrescriptionAnalysisText','extractPrescriptionListWithQwenText'],{},c);
  c.extractPrescriptionListTextBatch=async text=>{
    assert.equal(text,'protrombina');
    return {items:[{raw_label:text}],uncertain:[]};
  };
  const p=await c.extractPrescriptionListWithQwenText('bilirubina totale e frazionata; protrombina');
  const r=c.resolvePrescriptionListItems(p.items);
  assert.deepEqual(Array.from(r.resolved,x=>x.catalogCode),['90.10.5_3']);
  assert.equal(r.uncertain.length,1);
});

test('prescription variants do not depend on catalog order',()=>{
  const c=resolverContext();
  for(let i=0;i<2;i++){
    c.labCatalog.reverse();
    for(const [raw_label,code] of Object.entries({'proteinuria':'90.38.5_3','proteinuria 24h':'90.38.5_4',
        'clearance creatinina':'90.16.4_0','cortisolo urinario 24 ore':'90.15.3_4','tampone auricolare sx':'90.93.8_3',
        'CMV':'CMVAB','toxo':'TOXOPAB','emocromo':'90.62.2_2'}))
      assert.equal(c.resolvePrescriptionListItems([{raw_label}]).resolved[0]?.catalogCode,code,raw_label);
    for(const raw_label of ['emoglobina','protrombina','neutrofili','HCG','esame colturale essudato auricolare',
        'cortisolo urinario','renina','aldosterone','cortisolo salivare','metanefrine','eosinofili'])
      assert.equal(c.resolvePrescriptionListItems([{raw_label}]).uncertain.length,1,raw_label);
  }
});

test('exemption window waits for a manual decision and aborts on dismissal or chart change',async()=>{
  for(const action of ['Concedi','Non concedere','close','changed']){
    let listener,visible=true,active=true,reads=0;
    const buttons=['Concedi','Non concedere'].map(textContent=>({textContent,contains:t=>t===textContent}));
    const dialog={textContent:"Selezionare un'esenzione tra le seguenti",querySelectorAll:()=>buttons,
      addEventListener:(type,f)=>{listener=f;},removeEventListener:()=>{listener=null;}};
    const c=load(['waitPrescriptionExemption','waitForPrescriptionRowAdded'],{
      document:{querySelectorAll:()=>visible?[dialog]:[]},isActuallyVisibleInViewport:()=>true,
      sleep:async()=>{if(!visible)return;listener({target:action,isTrusted:true});visible=false;active=action!=='changed';},
      findNewPrescriptionRow:()=>{reads++;return 'row';}});
    const run=c.waitForPrescriptionRowAdded({}, {_currentChart:()=>active},100);
    if(buttons.some(b=>b.textContent===action))assert.equal(await run,'row');
    else {await assert.rejects(run,/senza scelta|cambiata/);assert.equal(reads,0);}
    assert.equal(listener,null);
  }
});

test('non-prescribed form ignores grid headings but rejects duplicate editable captions',()=>{
  const grid={};
  const rect=top=>({left:0,right:80,width:80,height:20,top,bottom:top+20});
  const label=(textContent,header=false)=>({
    textContent,contains:()=>false,getBoundingClientRect:()=>rect(0),
    closest:selector=>selector==='.v-gridlayout'?grid:(header ? {} : null)
  });
  const labels=[label('Data',true),label('Data*'),label('Accertamento',true),label('Accertamento')];
  const control={closest:()=>grid,getBoundingClientRect:()=>rect(24)};
  const c=load(['normalizeExamName','findCaptionTextElement','nearestControlFromCaption'],{
    visibleElements:(selector,root)=>{
      if(selector!=='input') return labels;
      assert.equal(root,grid);
      return [control,{...control,closest:()=>({})}];
    }
  });
  assert.equal(c.nearestControlFromCaption('Data','input'),control);
  assert.equal(c.findCaptionTextElement('Accertamento'),labels[3]);
  labels.push(label('Data *'));
  assert.equal(c.nearestControlFromCaption('Data','input'),null);
});

test('non-prescribed entry waits for redraw and stops before catalog if date stays absent',async()=>{
  let ready=false, waits=0, selections=0;
  const c=load(['writeNonPrescribedItemAttempt'],{
    sleep:async()=>{waits++;},
    getNonPrescribedForm:()=>({accertamento:{},date:ready && waits>=2?{}:null}),
    chooseNonPrescribedAccertamento:async()=>{selections++;return false;}
  });
  await assert.rejects(c.writeNonPrescribedItemAttempt({},0),/ambigui \(Data\)/);
  assert.equal(selections,0);
  ready=true;
  waits=0;
  await c.writeNonPrescribedItemAttempt({},0);
  assert.equal(waits,2);
  assert.equal(selections,1);
});

test('sierologie senza prescrizione: conserva esiti e dettagli con metodo interposto, senza doppi avvisi',async()=>{
  const c=inlineLabContext();
  load(['preferredSerologyCatalogEntry','detectSerologyComplexItems','buildSerologyExcerpt',
    'cleanupSerologyQuery','mergeUniqueLongReportText','buildRawSerologyComplexItems',
    'extractUnprescribedFromReport','validateKnownLayoutQwenResidualResults',
    'rawResultCoveredByUnprescribedComplex','isLongReportComponent','getKnownLayoutDisplayName'],{},c);
  const labels=['Ac ANTI HCV','Ac ANTI HAV IgG','Ac ANTI HAV IgM','ANTIGENE HBsAg','Ac ANTI HBs','Concentrazione','Ac ANTI HIV 1-2 e Ag HIV-1 p24'];
  const source=['Ac ANTI HCV PRESENTI','Ac ANTI HAV IgG PRESENTI','Metodo: test',
    'Titolo 3 S/CO','Ac ANTI HAV IgM ASSENTI','Metodo: test','Index 0,1 S/CO',
    'ANTIGENE HBsAg NEGATIVO','siero - Ac ANTI HBs PRESENTI','Metodo: test',
    'Concentrazione: 42 mIU/mL','SUP. A 10 PRESENTI','Ac ANTI HIV 1-2 e Ag HIV-1 p24 NEGATIVO',
    'HBV DNA PCR 15 UI/mL','ALT 20 U/L'].join('\n');
  const warning=text=>({text,reason:"Risultato o unita proposti dall'IA non confermati nel testo"});
  const run=async text=>{
    let residual;
    Object.assign(c,{ensureLabCatalog:async()=>{},detectKnownLabLayout:()=> 'BUTTERFLY_LAB',
      parseExplicitReportDateText:()=>({date:'2026-01-01'}),extractSimpleNumericReport:()=>null,
      extractUnprescribedDeterministicRaw:()=>[],buildUnprescribedFixedComplexItems:()=>[],
      buildKnownUnprescribedResidualEvidence:t=>({text:t,count:1}),
      extractUnprescribedWithQwen:async t=>{
        residual=t;
        return {results:[],complex:[],uncertain:[...labels,'ALT'].map(warning)};
      }});
    const result=await c.extractUnprescribedFromReport(text);
    assert.match(residual,/HBV DNA PCR/);
    assert.doesNotMatch(residual,/Ac ANTI|HBsAg|42 mIU/);
    return result;
  };
  const out=await run(source);
  assert.equal(out.numeric.length,0);
  assert.equal(out.complex.length,5);
  assert.ok(out.complex.every(x=>x.complexKind==='SIEROLOGIA' && !/DNA|PCR/.test(x.text)));
  const byCode=code=>out.complex.find(x=>x.catalogCode===code).text;
  assert.equal(byCode('91.19.5_0'),'Ac ANTI HCV PRESENTI');
  assert.match(byCode('91.17.6_2'),/Titolo 3 S\/CO/);
  assert.doesNotMatch(byCode('91.17.6_2'),/Index/);
  assert.match(byCode('91.17.6_3'),/Index 0,1/);
  assert.match(byCode('91.18.6_0'),/Concentrazione: 42 mIU\/mL\nSUP\. A 10 PRESENTI/);
  assert.deepEqual(Array.from(out.uncertain,x=>x.text),['ALT']);
  const ambiguous=await run(source+'\nConcentrazione: 8 mg/L');
  assert.ok(ambiguous.uncertain.some(x=>x.text==='Concentrazione'));
});

test('AOU OCR: conferma limiti su una seconda lettura, mai il dato storico',()=>{
  const c=load(['reconcileAouOcrRanges']);
  const line='P-AST\t29\tU/L\t8\t41\t10/02/25';
  const row=['P-AST','29','U/L','8','37','41','10/02/25'].map((text,i)=>({
    text,score:.98,cy:40,h:15,x1:[50,445,536,615,688,772,855][i]
  }));
  assert.equal(c.reconcileAouOcrRanges(line,row,1000),line.replace('8\t41','8 - 37\t41'));
  for(const bad of [{score:.5},{x1:770},{cy:62},{text:'5'}]){
    const items=row.map((x,i)=>i===4?{...x,...bad}:x);
    assert.equal(c.reconcileAouOcrRanges(line,items,1000),line);
  }
  assert.equal(c.reconcileAouOcrRanges(line,row.slice(0,6),1000),line);
  assert.equal(c.reconcileAouOcrRanges(line.replace('29','27'),row,1000),line.replace('29','27'));
});

test('AOU misto: separa firme, esito preliminare e colturale, dati storici e TSH',async()=>{
  const c=inlineLabContext();
  load(['aouSignedPages','extractKnownLongReportText'],{},c);
  const chemistry=['=== PAGINA 1 - OCR LETTURA RAPIDA ===','Medicina di Laboratorio Padova','Costituente','Profilo ematologico',
    'P-AST 29 U/L 8 - 37 41 10/02/25','P-TSH 2,24 mlU/L 0,25- 4,10 1,33 10/02/25',
    'Referto firmato digitalmente da: TEST il 05/03/2026 10:15'].join('\n');
  const culture=['=== PAGINA 2 - OCR LETTURA RAPIDA ===','Urina - Check-in 05/03/2026',
    'Esame microbiologico delle urine Positivo','Esame colturale Negativo',
    'Documento firmato digitalmente da TEST','il06/03/2026 12:34'].join('\n');
  const report=chemistry+'\n'+culture;
  assert.equal(c.detectKnownLabLayout(report),'AOU_PADOVA');
  assert.deepEqual(Array.from(c.aouSignedPages(report),p=>p.date),['2026-03-05','2026-03-06']);
  assert.equal(c.aouSignedPages(culture.replace('06/03','31/02'))[0].date,'');
  assert.equal(c.aouSignedPages(culture+'\nFirmato digitalmente il 07/03/2026 14:50')[0].date,'');
  const results=c.extractAouPadovaResults(chemistry);
  assert.equal(results[0].ref_max,'37');
  assert.equal(results[1].unit,'mIU/L');
  const get=t=>c.extractKnownLongReportText('AOU_PADOVA','URINE_CULTURE',t);
  assert.equal(get(report),'Esame microbiologico delle urine Positivo\nEsame colturale Negativo');
  assert.equal(get(report.replace('Negativo','Positivo')),'');
  assert.equal(get(report+'\nEsame colturale Negativo'),'');
  assert.equal(get(report.replace('Esame colturale','=== PAGINA 3 ===\nEsame colturale')),'');
});

test('AOU Toxoplasma: una coppia sulla stessa pagina, senza soglie, conserva il comparatore',()=>{
  const c=load(['cleanReportLines','aouToxoPair']);
  const m='Ac anti-Toxoplasma gondii IgM Dubbio';
  const g='Ac anti-Toxoplasma gondii IgG <5 UI/mL';
  assert.equal(c.aouToxoPair(m+'\n'+g+' Negativo: <10'),m+'\n'+g);
  for (const text of [m,g,m+'\n=== PAGINA 2 ===\n'+g,m+'\n'+g+'\n'+g,
    m+'\nAc anti-Toxoplasma gondii IgG Positivo: >=10',m+'\n'+g.replace('UI/mL','')]) {
    assert.equal(c.aouToxoPair(text),'');
  }
});

test('seconda lettura Toxoplasma: servono conferma di valore, operatore e unità',async()=>{
  const m='Ac anti-Toxoplasma gondii IgM', g='Ac anti-Toxoplasma gondi lgG';
  const text=m+'\tNegativo\n(Met. Test)\t<5\tU/mL\tNegativo: <8\n'+g+'\tPositivo: >=10';
  const items=[[m,10,90,100],[g,10,90,180],['Negativo',120,155,90],['<5',120,130,170],['U/mL',200,220,165]]
    .map(([text,x1,x2,cy])=>({text,x1,x2,cy,y1:cy-15,y2:cy+15,h:30,score:1}));
  const c=load(['retryToxoOcr'],{createImageBitmap:async()=>({close(){}}),
    document:{createElement:()=>({getContext:()=>({drawImage(){}})})},
    canvasToJpegBase64:async()=>'synthetic',extractJSONObject:JSON.parse});
  const read=async(value,unit)=>{
    const answers=[{IgM:'Negativo',IgG:value,unita:'UI/mL'},{unita:unit}];
    c.ollamaChat=async()=>JSON.stringify(answers.shift());
    return c.retryToxoOcr({},{text,items});
  };
  assert.equal(await read('5','UI/mL'),text);
  assert.equal(await read('<5','U/mL'),text);
  assert.equal(await read('<5 UI/mL','UI/mL'),m+'\tNegativo\nAc anti-Toxoplasma gondii IgG\t<5\tUI/mL');
});

test('emocromo AOU: nessuna intestazione della seconda pagina nel testo trasferito',()=>{
  const c=load(['buildAouCbcLongReport','sliceKnownSection','cleanupKnownLongReportLines','cleanReportLines']);
  const text=['PROFILO EMATOLOGICO','B-LEUCOCITI 5','=== PAGINA 2 - OCR LETTURA RAPIDA ===',
    'Intestazione sintetica','ovenienza : Codice Fiscale ASSIPCA :TEST','Costituente Risultato',
    'B-BASOFILI 0,1','1,0 %','P-ALT 27 U/L'].join('\n');
  assert.equal(c.buildAouCbcLongReport(text),'PROFILO EMATOLOGICO\nB-LEUCOCITI 5\nB-BASOFILI 0,1\n1,0 %');
});

test('pulsante referto lungo con etichetta associata, escluso Salva',()=>{
  const node={textContent:'Visualizza il referto lungo'};
  const btn={textContent:'',getAttribute:k=>k==='aria-labelledby'?'name':null,
    ownerDocument:{getElementById:()=>node},closest:()=>null,querySelectorAll:()=>[]};
  const row={querySelectorAll:()=>[btn]};
  const c=load(['longReportButton'],{isVisibleElement:()=>true});
  assert.equal(c.longReportButton(row),btn);
  btn.textContent='Salva';
  assert.equal(c.longReportButton(row),null);
});
