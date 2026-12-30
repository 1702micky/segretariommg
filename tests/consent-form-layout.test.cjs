const test=require("node:test");
const assert=require("node:assert/strict");
const {readPage,classifyLabel}=require("../vendor/segretario-mmg/consent-form-layout.js");
const OPS={save:1,restore:2,transform:3,constructPath:4,stroke:5,rectangle:6,moveTo:7,lineTo:8,fill:9};
const t=(str,x,y,width)=>({str,transform:[10,0,0,10,x,y],width,height:10});
function page({items=[],annotations=[],ops=[],rotate=0}={}) {
  return {view:[0,0,600,800],rotate,
    getTextContent:async()=>({items}),getAnnotations:async()=>annotations,
    getOperatorList:async()=>({fnArray:ops.map(o=>o[0]),argsArray:ops.map(o=>o[1])})};
}
test("distinguishes reversed name labels, unambiguous date and matching measurement unit",()=>{
  assert.equal(classifyLabel("Nome e cognome")?.key,"fullNameNameFirst");
  assert.equal(classifyLabel("Cognome e nome")?.key,"fullNameSurnameFirst");
  assert.equal(classifyLabel("Nato/a il:")?.key,"birth");
  assert.deepEqual(classifyLabel("Creatinina sierica (µmol/L)"),{key:"creatinine",unit:"µmol/L"});
  assert.equal(classifyLabel("Cognome del medico"),null);
  assert.equal(classifyLabel("Peso (mg/dL)"),null);
  assert.equal(classifyLabel("Creatinina urinaria"),null);
});
test("matches independent columns by physical location, not PDF item order",async()=>{
  const result=await readPage(page({items:[
    t("Nome:",257,568,32),t("_________",295,568,90),
    t("Data di nascita:",24,541,68),t("Cognome:",24,568,43),
    t("_________",77,568,90),t("_________",100,541,90)
  ]}),OPS);
  assert.equal(result.flat.length,3);
  assert.equal(result.flat.find(f=>f.key==="name").rect[0],295);
  assert.equal(result.flat.find(f=>f.key==="surname").rect[0],77);
  assert.equal(result.flat.find(f=>f.key==="birth").rect[0],100);
});
test("matches generic AcroForm alongside explicitly stroked blank field",async()=>{
  const result=await readPage(page({items:[t("Cognome:",20,700,44),t("Nome:",20,640,30)],
    annotations:[{subtype:"Widget",fieldType:"Tx",id:"Text1",rect:[75,695,180,712]}],
    ops:[[OPS.constructPath,[[OPS.rectangle],[62,635,150,15]]],[OPS.stroke,[]]]
  }),OPS);
  assert.equal(result.native.get("Text1").key,"surname");
  assert.equal(result.flat[0].key,"name");
});
test("refuses occupied, horizontally ambiguous, rotated or transformed destinations",async()=>{
  const result=await readPage(page({items:[t("Cognome:",20,700,44),t("Nome:",20,640,30),t("Valore già presente",70,640,80),t("Peso (kg):",20,590,42)],
    annotations:[{subtype:"Widget",fieldType:"Tx",id:"T1",rect:[70,695,170,712]},
      {subtype:"Widget",fieldType:"Tx",id:"T2",rect:[73,695,190,712]}],
    ops:[[OPS.constructPath,[[OPS.rectangle],[62,635,150,15]]],[OPS.stroke,[]],
      [OPS.transform,[1,0,0,1,1,1]],[OPS.constructPath,[[OPS.rectangle],[66,585,150,15]]],[OPS.stroke,[]]]
  }),OPS);
  assert.equal(result.flat.length,0);
  assert.equal(result.native.size,0);
  assert.equal((await readPage(page({rotate:90,items:[t("Nome:",20,700,20)]}),OPS)).flat.length,0);
});
test("does not invent fields in scans or when text today is already adjacent",async()=>{
  assert.match((await readPage(page(),OPS)).warnings[0],/Nessuna etichetta/);
  const result=await readPage(page({items:[t("Nome:",20,700,35),t("Esempio",57,700,38),t("_________",98,700,75)]}),OPS);
  assert.equal(result.flat.length,0);
});

test("uses line and closed rectangle from PDF.js 6.5 packed stroke, not fill",async()=>{
  const result=await readPage(page({items:[t("Nome:",20,700,25),t("Cognome:",20,650,45),t("Peso:",20,610,23)],
    ops:[
      [OPS.constructPath,[OPS.stroke,[new Float32Array([0,55,698,1,145,698])]]],
      [OPS.constructPath,[OPS.stroke,[new Float32Array([0,72,644,1,155,644,1,155,662,1,72,662,4])]]],
      [OPS.constructPath,[OPS.fill,[new Float32Array([0,55,608,1,145,608])]]]
    ]
  }),OPS);
  assert.deepEqual(result.flat.map(f=>f.key),["name","surname"]);
});

test("consent diagnostics distinguish missing text, invalid geometry and unmatched labels without source content", async()=>{
  const empty=await readPage(page(),OPS);
  assert.match(empty.diagnostics.join(" "),/Nessun testo digitale/);
  const invalid=await readPage(page({items:[t("PRIVATE",0,5,0)]}),OPS);
  assert.match(invalid.diagnostics.join(" "),/coordinate non valide=1/);
  const result=await readPage(page({items:[t("Cognome:",20,700,44),t("PRIVATE",10,650,40),
    t("Nome:",20,600,30),t("_________",55,600,110)]}),OPS);
  const report=result.diagnostics.join("\n");
  assert.match(report,/surname etichette=1, senza posizione=1/);
  assert.match(report,/Abbinamenti grafici=1/);
  assert.doesNotMatch(report,/PRIVATE|Cognome|Nome/);
});

test("uses measured glyph advances for combined blanks and rejects uncertain geometry",async()=>{
  const text="Cognome _________ Nome __________";
  const ops={...OPS,showText:42};
  const glyphs=Array.from(text,unicode=>({unicode,width:500}));
  glyphs.splice(2,0,10);
  const read=width=>readPage(page({items:[t(text,20,600,width)],ops:[[42,[glyphs]]]}),ops);
  const result=await read(text.length*5-0.1);
  assert.deepEqual(result.flat.map(f=>f.key),["surname","name"]);
  assert.equal(result.flat[0].rect[0],59.9);
  assert.equal(result.flat[1].inline,true);
  assert.equal((await read(220)).flat.length,0);
  assert.equal((await readPage(page({items:[t(text,20,600,165)]}),ops)).flat.length,0);
});

test("flat renal pair uses glyphs, rejects overlays and never maps a threshold",async()=>{
  const text="Creatininemia ____ (mg/dl) e VFG _____ eseguito il ..../..../....";
  const ops={...OPS,showText:42,paintFormXObjectBegin:43};
  const glyphs=Array.from(text,unicode=>({unicode,width:500}));
  const read=(extra=[],other=[])=>readPage(page({
    items:[t(text,20,600,text.length*5),...other],ops:[[42,[glyphs]],...extra]
  }),ops);
  const blank=await read();
  assert.deepEqual(blank.flat.map(f=>f.key),["creatinine","vfg"]);
  assert.equal(blank.flat[0].unit,"mg/dL");
  assert.ok(blank.flat[0].rect[2]<blank.flat[1].rect[0]);
  const busy=await read([[43,[[1,0,0,1,100,604],[0,0,20,8]]]]);
  assert.equal(busy.flat.length,0);
  assert.match(busy.diagnostics.join(" "),/occupata o ambigua=true/);
  const filled=await read([], [t("PRIVATE",100,606,30)]);
  assert.equal(filled.flat.length,0);
  assert.doesNotMatch(filled.diagnostics.join(" "),/PRIVATE/);
  assert.equal(classifyLabel("VFG < 30 ml/min"),null);
});

test("printed boxes pair only adjacent choices and lock both when a mark overlaps",async()=>{
  const items=[t("□ no",20,620,19),t("□ si",55,620,15),t("☐",20,590,6),t("M",29,590,7),t("□ F",55,590,16)];
  const result=await readPage(page({items,annotations:[{rect:[20,619,26,626]}]}),OPS);
  assert.deepEqual(result.boxes.map(b=>b.locked),[true,true,false,false]);
  assert.equal(result.boxes[2].group,result.boxes[3].group);
  assert.notEqual(result.boxes[0].group,result.boxes[2].group);
  assert.equal(result.flat.length,0);
});

test("bracket choices pair across columns without preselecting or marking occupied controls",async()=>{
  const texts=["[ ] SI","[ ] NO","[ ]","[ ]"];
  const ops={...OPS,showText:42};
  const items=[t(texts[0],50,650,24),t(texts[1],100,650,24),t(texts[2],50,610,18),
    t("NEGATIVA",74,610,48),t(texts[3],275,610,18),t("POSITIVA",299,610,48),t("[X] SI",50,550,24)];
  const result=await readPage(page({items,annotations:[{rect:[53,650,60,657]}],
    ops:texts.map((text,i)=>[42,[Array.from(text,unicode=>({unicode,width:i<2?400:600}))]])}),ops);
  assert.equal(result.boxes.length,4);
  assert.deepEqual(result.boxes.map(b=>b.locked),[true,true,false,false]);
  assert.equal(result.boxes[2].group,result.boxes[3].group);
  assert.notEqual(result.boxes[0].group,result.boxes[2].group);
  assert.equal(result.flat.length,0);
});

test("inline patient line excludes unrelated blanks and refuses mg/ml as mg/dL",async()=>{
  const lines=["La valutazione clinico-anamnestica per il/la Sig./ra __________________",
    "La creatininemia è di ___ mg/ml (dato obbligatorio)", "FIRMA DELL’UTENTE ________________"];
  const read=(extra=[])=>readPage(page({items:[...lines.map((s,i)=>t(s,20,700-i*35,s.length*6)),...extra],
    ops:lines.map(text=>[42,[Array.from(text,unicode=>({unicode,width:600}))]])}),{...OPS,showText:42});
  const result=await read();
  assert.deepEqual(result.flat.map(f=>f.key),["fullNameSurnameFirst"]);
  assert.equal(result.flat[0].rect[0],20+lines[0].indexOf("_")*6);
  assert.match(result.warnings.join(" "),/mg\/mL/);
  const filled=await read([t("PRIVATE",result.flat[0].rect[0]+5,700,25)]);
  assert.equal(filled.flat.length,0);
  assert.doesNotMatch(filled.diagnostics.join(" "),/PRIVATE/);
});

test("date is available only next to the requesting physician's signature, never an automatic field",async()=>{
  const date="Data __/__/____";
  const read=role=>readPage(page({items:[t(date,50,300,90),t(role,50,289,200),t(date,50,200,90)],
    ops:[[42,[Array.from(date,unicode=>({unicode,width:600}))]]]}),{...OPS,showText:42});
  const doctor=await read("TIMBRO e FIRMA DEL MEDICO RICHIEDENTE______");
  assert.equal(doctor.doctorDate.parts.length,3);
  assert.equal(doctor.flat.length,0);
  assert.equal((await read("FIRMA DEL MEDICO RADIOLOGO")).doctorDate,undefined);
  assert.equal((await read("FIRMA DELL’UTENTE")).doctorDate,undefined);
});

test("CI-DXI separates the two birth dates and locks marked alternatives",async()=>{
  const items=[t("CI-DXI-01_03",10,10,60),t("QUESTIONARIO MDC",200,740,100),
    t("Data di Nascita:",20,670,58),t("…",81,670,6),t(".... /",87,670,15),t("….… /……….....…",102,670,56),
    t("Io sottoscritto",14,180,58),t("………………",76,180,281),t("nato il",361,180,27),t("…………",391,180,92),
    t("[Sì]",30,420,12),t("[No] Esempio",48,420,65),t("[M]",300,690,13),t("[F]",320,690,10),
    t("Data: …../…../……",30,305,101),t("firma del Medico Curante / Richiedente",142,305,127)];
  const r=await readPage(page({items}),OPS);
  assert.deepEqual(r.flat.map(f=>f.key),["birth","fullNameSurnameFirst","birth"]);
  assert.equal(r.flat[0].parts.length,3);
  assert.equal(r.doctorDate.parts.length,3);
  assert.equal(r.boxes.length,4);
  assert.deepEqual(r.warnings,[]);
  const filled=await readPage(page({items:[...items,t("01",82,672,10)],annotations:[{rect:[51,420,60,427]}]}),OPS);
  assert.deepEqual(filled.flat.map(f=>f.key),["fullNameSurnameFirst","birth"]);
  assert.deepEqual(filled.boxes.map(b=>b.locked),[true,true,false,false]);
  assert.equal((await readPage(page({items:items.slice(1)}),OPS)).boxes.length,0);
});

test("CI-DXI keeps independent dates and units and skips occupied renal rows",async()=>{
  const items=[t("CI-DXI-01_03",10,10,60),t("QUESTIONARIO MDC",200,740,100),
    t("Creatininemia",20,477,53),t("eseguita in data",75,477,58),t("………….., valore: …",135,477,92),
    t(".",227,477,2),t("………….",229,477,40),t("Filtrato Glomerulare (eGFR)",275,477,105),
    t("eseguito in data …………., valore: ………",383,477,165),t("..",548,477,5),t("………….",553,477,27)];
  const r=await readPage(page({items}),OPS);
  assert.deepEqual(r.flat.map(f=>f.key),["creatinineDate","creatinine","vfgDate","vfg"]);
  assert.ok(r.flat.every(f=>f.compact && !f.unit && !f.paired));
  const filled=await readPage(page({items:[...items,t("1",225,479,5)]}),OPS);
  assert.deepEqual(filled.flat.map(f=>f.key),["vfgDate","vfg"]);
});

test("CT questionnaire finds size, separate renal values, physician date and printed choices",async()=>{
  const items=[t("MOD.RAD.40.26.00",381,780,81),t("A CURA DEL CURANTE",37,474,92),
    t("Peso"+"_".repeat(49)+" Altezza"+"_".repeat(56),32,585,517),
    t("eGFR/CREATININEMIA",34,450,93),t("(entro 3 mesi per pazienti esterni salvo eventi intercorrenti; entro 7 giorni se pazienti ricoverati)______________",129,450,407),
    t("Data",36,213,18),t("__________________",56,213,81),t("Firma del Medico curante (con timbro)",224,213,144),
    t("NO // SI // NON NOTA",284,426,93),t("NO //",335,255,22),t("SI",363,255,9)];
  const r=await readPage(page({items}),OPS);
  assert.deepEqual(r.flat.map(f=>f.key),["weight","height","vfg","creatinine"]);
  assert.ok(r.flat[2].rect[1]>=r.flat[3].rect[3]);
  assert.equal(r.doctorDate.rect[0],56);
  assert.deepEqual(r.boxes.map(b=>b.group),[0,0,0,3,3]);
  const busy=await readPage(page({items,annotations:[{rect:[450,449,480,455]},{rect:[287,425,295,434]}]}),OPS);
  assert.deepEqual(busy.flat.map(f=>f.key),["weight","height"]);
  assert.deepEqual(busy.boxes.map(b=>b.locked),[true,true,true,false,false]);
});

test("CT patient fields depend on the signer and never default to the represented person",async()=>{
  const blank="_".repeat(40);
  const items=[t("MOD.RAD.40.26.00",381,780,81),t("Il/la sottoscritto/a"+blank,57,690,386),
    t("nato/a il "+blank+" a "+blank,57,672,370),t("CF"+blank+" residente a "+blank,57,654,468),
    t("□",57,618,6),t("in qualità di assistito",93,618,89),t("□",57,601,6),
    t("in qualità di esercente potestà genitoriale o tutore",93,601,369),
    t(blank+", nato/a il",57,583,329),t(blank,389,583,142),t(blank+" CF"+blank,64,565,467)];
  const r=await readPage(page({items}),OPS);
  assert.equal(r.flat.length,0);
  assert.deepEqual(r.boxes.map(b=>b.role),["self","proxy"]);
  assert.equal(r.boxes[0].group,r.boxes[1].group);
  assert.ok(r.boxes[0].identity.every(f=>f.rect[1]>640));
  assert.ok(r.boxes[1].identity.every(f=>f.rect[3]<600));
  const filled=await readPage(page({items,annotations:[{rect:[120,670,158,680]}]}),OPS);
  assert.equal(filled.boxes[0].identity,undefined);
  assert.equal(filled.flat.length,0);
});

test("CI-DXI detects the two vector choices only together and protects prefilled marks",async()=>{
  const items=[t("CI-DXI-01_03",14,19,100),t("QUESTIONARIO MDC",245,738,105),t("TIPO DI ESAME RICHIESTO:",14,655,111),
    t("TC con MDC organo-iodato",314,655,110),t("RM con MDC paramagnetico",456.5,655,117)];
  const blank=await readPage(page({items}),OPS);
  assert.deepEqual(blank.boxes.map(b=>b.answer),["TC","RM"]);
  assert.equal(blank.boxes[0].group,blank.boxes[1].group);
  assert.ok(blank.boxes.every(b=>!b.locked));
  const marked=await readPage(page({items,annotations:[{rect:[301,654,310,663]}]}),OPS);
  assert.ok(marked.boxes.every(b=>b.locked));
  assert.equal((await readPage(page({items:items.slice(0,-1)}),OPS)).boxes.length,0);
});
