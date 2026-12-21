// Drives the bundled CircuitJS1 build (./app) in a headless Chromium-family browser.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "app");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".txt": "text/plain", ".wasm": "application/wasm" };

let server, base, browser, page, lastCircuit, hiddenBrowser, hiddenPage;
const headless = () => process.env.FALSTAD_HEADLESS === "1";   // default: a visible window the user can watch and use

function startServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      const file = path.normalize(path.join(root, p === "/" ? "circuitjs.html" : p));
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${server.address().port}/`; resolve(); });
  });
}

async function launch(hide = headless()) {
  const opts = process.env.FALSTAD_BROWSER_PATH ? { executablePath: process.env.FALSTAD_BROWSER_PATH } : null;
  const tries = opts ? [opts] : [{ channel: "msedge" }, { channel: "chrome" }];
  let err;
  for (const t of tries) {
    try { return await chromium.launch({ headless: hide, ...t,
      args: hide ? [] : ["--window-size=1280,900"] }); } catch (e) { err = e; }
  }
  throw new Error("No Edge/Chrome found (set FALSTAD_BROWSER_PATH to a browser .exe): " + err?.message);
}

async function openSimulator(page) {
  page.on("pageerror", (e) => console.error("page error:", e.message));
  // the page references a dropbox script; keep everything local so it also works (and starts fast) offline
  await page.route((url) => !url.href.startsWith(base), (r) => r.abort());
  // start with an empty circuit: otherwise the page loads its default one asynchronously and may overwrite ours
  await page.goto(base + "circuitjs.html?cct=" + encodeURIComponent("$ 1 0.000005 10 50 5 50"), { waitUntil: "load" });
  await page.waitForFunction(() => !!window.CircuitJS1, null, { timeout: 30000 });
  await page.evaluate(() => window.CircuitJS1.setSimRunning(false));
}

// Separate invisible simulator for in-chat recordings, so the user's window is never disturbed.
export async function ensureHidden() {
  if (hiddenPage && !hiddenPage.isClosed()) return hiddenPage;
  if (!server) await startServer();
  if (!hiddenBrowser?.isConnected()) hiddenBrowser = await launch(true);
  const p = await hiddenBrowser.newPage({ viewport: { width: 1200, height: 800 } });
  await openSimulator(p);
  return hiddenPage = p;
}

// the circuit in the visible window, or null when there is none
export async function openCircuit() {
  if (page && !page.isClosed()) return exportCircuit();
  return lastCircuit ?? null;
}

export async function ensure() {
  if (page && !page.isClosed()) return page;
  if (!server) await startServer();
  if (!browser?.isConnected()) browser = await launch();   // also recovers from a crashed browser
  page = await browser.newPage({ viewport: headless() ? { width: 1200, height: 800 } : null });
  await openSimulator(page);
  // the user may have closed the window: bring back the last loaded circuit
  if (lastCircuit) await page.evaluate((t) => window.CircuitJS1.importCircuit(t, false), lastCircuit);
  return page;
}

export async function loadCircuit(text) {
  const p = await ensure();
  const count = await p.evaluate(async (t) => {
    const sim = window.CircuitJS1;
    sim.setSimRunning(false); await sim.importCircuit(t, false);
    return sim.getElements().length;
  }, text);
  if (!count) throw new Error("No circuit elements recognized; expected Falstad CircuitJS1 text or XML.");
  lastCircuit = text;
}

// names of the labeled nodes in the loaded circuit (works for both the text and the XML format)
export async function labels() {
  const p = await ensure();
  return p.evaluate(() => [...new Set(window.CircuitJS1.getElements().filter((e) => e.getLabelName).map((e) => e.getLabelName()))]);
}

// getNodeVoltage() silently returns 0 for unknown names, so check them first
async function checkNodes(names) {
  const known = await labels();
  const bad = names.filter((n) => !known.includes(n));
  if (bad.length) throw new Error(`Unknown node(s): ${bad.join(", ")}. Labeled nodes in this circuit: ${known.join(", ") || "none"}`);
}

export async function exportCircuit() {
  const p = await ensure();
  return p.evaluate(() => window.CircuitJS1.exportCircuit());
}

// Runs the simulation for `duration` simulated seconds from its current state,
// sampling the named (label) nodes at every time step.
export async function run(duration, nodes, wallTimeoutMs = 45000) {   // below the usual 60 s MCP request timeout
  const p = await ensure();
  await checkNodes(nodes);
  return p.evaluate(({ duration, nodes, wallTimeoutMs }) => new Promise((resolve) => {
    const sim = window.CircuitJS1;
    const until = sim.getTime() + duration;
    const reached = () => sim.getTime() >= until - sim.getTimeStep() / 2;
    const t = []; const v = Object.fromEntries(nodes.map((n) => [n, []]));
    sim.ontimestep = (s) => { t.push(s.getTime()); for (const n of nodes) v[n].push(s.getNodeVoltage(n));
      if (reached()) s.setSimRunning(false); };   // stops right after this step, without overshoot
    const t0 = Date.now();
    const timer = setInterval(() => {
      const done = reached(), late = Date.now() - t0 > wallTimeoutMs;
      const halted = !done && !sim.isRunning();             // simulator error, e.g. singular matrix
      if (done || late || halted) { clearInterval(timer); sim.setSimRunning(false); sim.ontimestep = null;
        resolve({ t, v, simTime: sim.getTime(), timedOut: !done && !halted, halted }); }
    }, 20);
    sim.setSimRunning(true);
  }), { duration, nodes, wallTimeoutMs });
}

export async function screenshot() {
  const p = await ensure();
  await p.waitForTimeout(200);   // the canvas repaints asynchronously after a load
  return p.screenshot({ type: "png" });
}

const PART_NAMES = { r: "резистор", c: "конденсатор", l: "катушка", d: "диод", z: "стабилитрон", t: "транзистор", f: "MOSFET",
  v: "источник напряжения", R: "источник сигнала", g: "земля", w: "провод", s: "переключатель", L: "кнопка / логический вход", x: "надпись",
  162: "светодиод", 150: "логический элемент И", 151: "элемент И-НЕ", 152: "элемент ИЛИ", 153: "элемент ИЛИ-НЕ", 154: "исключающее ИЛИ",
  155: "D-триггер", 156: "JK-триггер", 157: "семисегментный индикатор", 164: "счётчик", 171: "длинная линия", 197: "дешифратор", 207: "метка узла",
  I: "инвертор", a: "операционный усилитель", T: "трансформатор" };

// Assembles the circuit part by part in the window so the user can watch, then loads it completely.
export async function buildLive(text, seconds) {
  await loadCircuit(text);                                   // validates the circuit
  if (!(seconds > 0) || text.trimStart().startsWith("<")) return;   // XML is loaded at once
  const p = await ensure();
  await p.bringToFront();
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const isHead = (l) => /^[$!.]/.test(l);                    // options and models
  const isPart = (l) => !isHead(l) && !/^(o|h|38|%|\?|B)\s/.test(l);   // scopes, hints, sliders refer to part numbers: final load only
  const parts = lines.filter(isPart);
  // blank texts in the corners keep zoom and position constant while the circuit grows
  const nums = parts.map((l) => l.split(/\s+/).slice(1, 5).map(Number));
  const xs = nums.flatMap((n) => [n[0], n[2]]), ys = nums.flatMap((n) => [n[1], n[3]]);
  const min = (a) => a.reduce((m, x) => Math.min(m, x)), max = (a) => a.reduce((m, x) => Math.max(m, x));
  const corner = (x, y) => `x ${x} ${y} ${x} ${y} 4 1 \\s`;
  const head = [...lines.filter(isHead), corner(min(xs), min(ys)), corner(max(xs), max(ys))].join("\n");
  const steps = parts.map((l) => { const type = l.split(/\s+/)[0]; return { l, name: PART_NAMES[type] ?? "деталь", weight: type === "w" ? 0.35 : 1 }; });
  await p.evaluate(async ({ text, head, steps, seconds }) => {
    const sim = window.CircuitJS1, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const bar = document.createElement("div");
    bar.style.cssText = "position:fixed;left:16px;bottom:16px;z-index:9999;padding:8px 16px;background:#1b2a41;color:#fff;font:20px sans-serif;border-radius:6px;pointer-events:none";
    document.body.appendChild(bar);
    try {
      const total = steps.reduce((s, x) => s + x.weight, 0), t0 = performance.now();
      let done = 0, acc = head;
      for (const [i, s] of steps.entries()) {
        acc += "\n" + s.l; bar.textContent = `${i + 1} / ${steps.length}  + ${s.name}`;
        await sim.importCircuit(acc, false);
        done += s.weight;
        await sleep(Math.max(0, t0 + (done / total) * seconds * 1000 - performance.now()));
      }
    } finally { bar.remove(); await sim.importCircuit(text, false); }
  }, { text, head, steps, seconds });
}

// Leaves the simulation running in the window (or stops it).
export async function setRunning(on) {
  const p = await ensure();
  await p.evaluate((x) => window.CircuitJS1.setSimRunning(x), on);
}

export async function nodeVoltage(name) {
  const p = await ensure();
  await checkNodes([name]);
  return p.evaluate((n) => window.CircuitJS1.getNodeVoltage(n), name);
}

export async function close() { for (const b of [browser, hiddenBrowser]) try { await b?.close(); } catch {} try { server?.close(); } catch {} }
