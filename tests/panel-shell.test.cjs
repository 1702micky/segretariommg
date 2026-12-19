const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load(name, globals, api) {
  const file = path.join(__dirname, "../vendor/segretario-mmg", name);
  return vm.runInNewContext(fs.readFileSync(file, "utf8") + "\n" + api, globals);
}

function eventTarget() {
  const handlers = {};
  return {
    addEventListener(name, callback) { handlers[name] = callback; },
    fire(name, event = {}) { handlers[name](event); },
  };
}

test("view mounts one host and renders static styles and the existing update subpanel", () => {
  const shadow = {};
  const appended = [];
  const host = { style: {}, attachShadow(options) {
    assert.equal(options.mode, "open");
    return shadow;
  }};
  const document = { body: { appendChild: node => appended.push(node) },
    createElement(tag) { assert.equal(tag, "div"); return host; } };
  const api = load("panel-view.js", {}, "SegretarioPanelView");
  const view = api.mount(document, '<div id="synthetic-update"></div>');
  assert.equal(view.host, host);
  assert.equal(view.shadow, shadow);
  assert.deepEqual(appended, [host]);
  assert.equal(host.id, "segretario-mmg-host");
  assert.equal(host.style.top, "70px");
  for (const id of ["panel", "launcher", "workflowMain", "fileInput", "synthetic-update",
    "downloadDiagnostics", "clinicalView", "documentResult"]) {
    assert.match(shadow.innerHTML, new RegExp(`id="${id}"`));
  }
});

test("position restore, clamping, drag suppression and saved position are independent of clinical data", async () => {
  const header = eventTarget(), launcher = eventTarget(), window = eventTarget();
  window.innerWidth = 500;
  window.innerHeight = 350;
  const host = { style: {}, getBoundingClientRect() { return {
    left: parseFloat(this.style.left) || 0, top: parseFloat(this.style.top) || 0,
    width: 100, height: 100
  }; } };
  let saved, opened = 0, prevented = 0;
  const chrome = { storage: { local: { get: async () => ({
    segretarioMmgPosition: { left: 700, top: -25 }
  }), set: async value => { saved = value; } } } };
  const api = load("panel-position.js", { window, chrome }, "SegretarioPanelPosition");
  const position = api.attach({ host, header, launcher, showPanel: () => { opened++; } });
  await position.restore();
  assert.equal(host.style.left, "400px");
  assert.equal(host.style.top, "0px");
  const preventDefault = () => { prevented++; };
  header.fire("mousedown", { button: 0, target: { closest: () => true }, preventDefault });
  window.fire("mousemove", { clientX: 360, clientY: 30 });
  assert.equal(host.style.left, "400px");

  launcher.fire("mousedown", { button: 0, clientX: 405, clientY: 5, preventDefault });
  window.fire("mousemove", { clientX: 365, clientY: 25 });
  window.fire("mouseup");
  launcher.fire("click", { preventDefault });
  assert.equal(opened, 0);
  assert.equal(prevented, 2);
  assert.equal(saved.segretarioMmgPosition.left, 360);
  assert.equal(saved.segretarioMmgPosition.top, 20);

  launcher.fire("click", { preventDefault });
  assert.equal(opened, 1);
  window.innerWidth = 250;
  window.fire("resize");
  assert.equal(host.style.left, "150px");
});
