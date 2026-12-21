// Records a real Falstad run as vector frames + waveforms + element currents for the in-chat view (view.html).
import { gzipSync } from "node:zlib";
import { ensureHidden } from "./sim.js";
import { downsample, stats } from "./circuits.js";

const attr = (tag, name) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const setAttr = (tag, name, value) => tag.replace(new RegExp(`(\\s${name}=")[^"]*"`), `$1${value}"`);
// parts whose current flows straight from the first to the second point; the number is the body length without dots
const DOTS = { w: 0, r: 32, c: 8, l: 32, d: 16, z: 16, LED: 24, s: 32, v: 32, p: 0 };

// elements in simulator order; model definitions (dm, tm...) have no position, <o> is a scope
export const parts = (xml) => [...xml.matchAll(/<([A-Za-z0-9]+)\s[^>]*?\/?>/g)].filter((m) => m[1] !== "o" && attr(m[0], "x") !== undefined)
  .map((m) => ({ type: m[1], tag: m[0], at: m.index, pos: attr(m[0], "x").split(" ").map(Number) }));

const isPeriodic = (e) => /^(v|R)$/.test(e.type) && Number(attr(e.tag, "wf") ?? 0) > 0 && Number(attr(e.tag, "fr")) > 0;

const unescape = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, x) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[x]);

// values the user may change in the chat
export function editable(xml) {
  const out = [], names = { r: ["Резистор", "r", "Ом"], c: ["Конденсатор", "c", "Ф"], l: ["Катушка", "l", "Гн"] };
  const seen = {};
  parts(xml).forEach((e, index) => {
    const add = (name, key, unit, order) => { const value = Number(attr(e.tag, key));
      if (value > 0) { const k = name; seen[k] = (seen[k] ?? 0) + 1; out.push({ index, key, name, n: seen[k], unit, value, order }); } };
    if (isPeriodic(e)) add("Частота", "fr", "Гц", 0);
    if (e.type === "s") { const name = unescape(attr(e.tag, "lab") ?? "") || "Ключ";
      out.push({ index, key: "p", name, n: seen[name] = (seen[name] ?? 0) + 1, unit: "switch", value: Number(attr(e.tag, "p") ?? 0), order: 1 }); }
    if (names[e.type]) add(...names[e.type], 2);
  });
  return out.sort((a, b) => a.order - b.order).slice(0, 16).map(({ order, ...x }) => x);
}

export function applyChanges(xml, changes) {
  const list = parts(xml);
  for (const c of [...changes].sort((a, b) => b.index - a.index)) {
    const e = list[c.index];
    if (!e || attr(e.tag, c.key) === undefined) throw new Error(`No parameter ${c.key} on element ${c.index}.`);
    // several changes may hit one element, so read its current text again
    const now = parts(xml)[c.index];
    xml = xml.slice(0, now.at) + setAttr(now.tag, c.key, c.value) + xml.slice(now.at + now.tag.length);
  }
  return xml;
}

// Frames differ in a few colours only: keep each distinct SVG piece once and store the frames as changes.
export function pack(svgs) {
  const dict = new Map(), frames = [];
  let prev = null;
  for (const raw of svgs) {
    const ids = new Map();                                    // the exporter gives gradients random names
    for (const m of raw.matchAll(/\sid="([^"]+)"/g)) ids.set(m[1], "g" + ids.size);
    const svg = raw.replace(/\sid="([^"]+)"/g, (_, i) => ` id="${ids.get(i)}"`).replace(/url\(#([^)]+)\)/g, (_, i) => `url(#${ids.get(i) ?? i})`)
      .replace(/ (paint-order="fill stroke markers"|stroke-dasharray=""|stroke-miterlimit="10"|font-style="normal"|font-weight="normal"|text-decoration="normal")/g, "");
    const cur = (svg.match(/<[^>]+>[^<]*/g) ?? []).map((t) => { if (!dict.has(t)) dict.set(t, dict.size); return dict.get(t); });
    frames.push(prev?.length === cur.length ? { d: cur.flatMap((x, i) => (x === prev[i] ? [] : [i, x])) } : { f: cur });
    prev = cur;
  }
  return { dict: [...dict.keys()], frames };
}

export async function record({ circuit, changes = [], duration, settle, frames = 60, wallMs = 40000 }) {
  const p = await ensureHidden();
  const load = (t) => p.evaluate(async (t) => { const s = window.CircuitJS1; s.setSimRunning(false); s.ontimestep = s.onupdate = null;
    await s.importCircuit(t, false); return s.getElements().length; }, t);
  if (!(await load(circuit))) throw new Error("No circuit elements recognized; expected Falstad CircuitJS1 text or XML.");
  const xml = applyChanges(await p.evaluate(() => window.CircuitJS1.exportCircuit()), changes);
  const list = parts(xml);
  const freqs = list.filter(isPeriodic).map((e) => Number(attr(e.tag, "fr")));
  const own = Number(attr(xml.match(/<cir[^>]*>/)[0], "ts"));
  const step = freqs.length ? Math.min(own, 1 / Math.max(...freqs) / 100) : own;
  const period = freqs.length ? 1 / Math.min(...freqs) : 0;
  duration ??= period ? 3 * period : 1000 * step;
  settle ??= period ? 5 * period : 0;
  // full speed, in the hidden copy only
  const count = await load(xml.replace(/<cir[^>]*>/, (t) => setAttr(setAttr(t, "ic", "100000"), "ts", step)));
  const matched = count === list.length;                     // otherwise show the run without dots and sliders

  const r = await p.evaluate(({ duration, settle, frames, wallMs, step }) => new Promise((resolve) => {
    const s = window.CircuitJS1, elms = s.getElements();
    const names = [...new Set(elms.filter((e) => e.getLabelName).map((e) => e.getLabelName()))];
    const out = { t: [], v: Object.fromEntries(names.map((n) => [n, []])), names, svgs: [], currents: [], times: [] };
    const t0 = Date.now(), end = settle + duration;
    let pending = false, finished = false, svg;
    const finish = (why) => { if (finished) return; finished = true; clearInterval(timer);
      s.setSimRunning(false); s.ontimestep = s.onupdate = s.onsvgrendered = null; resolve({ ...out, why, simTime: s.getTime() }); };
    const due = () => settle + (out.svgs.length * duration) / frames;
    s.onsvgrendered = (_, x) => { svg = x; };
    s.ontimestep = () => { const t = s.getTime();
      if (t >= settle && out.t.length < 2e6) { out.t.push(t); for (const n of names) out.v[n].push(s.getNodeVoltage(n)); }
      if (t >= end - step / 2 || (out.svgs.length < frames && t >= due() - step / 2)) { pending = true; s.setSimRunning(false); } };
    // wire currents are only valid after the whole update, not inside ontimestep
    s.onupdate = () => { if (!pending || finished) return; pending = false;
      if (out.svgs.length < frames) { s.getCircuitAsSVG(); out.svgs.push(svg); out.times.push(s.getTime());
        out.currents.push(elms.map((e) => { const i = e.getCurrent(); return typeof i === "number" && isFinite(i) ? i : 0; })); }
      if (s.getTime() >= end - step / 2) return finish("done");
      setTimeout(() => { if (!finished) s.setSimRunning(true); }, 0); };
    let idle = 0;
    const timer = setInterval(() => { if (Date.now() - t0 > wallMs) return finish("timeout");
      idle = s.isRunning() || pending ? 0 : idle + 1; if (idle > 10) finish("halted"); }, 50);
    s.setSimRunning(true);
  }), { duration, settle, frames, wallMs, step });

  if (r.why === "halted") throw new Error(`Simulator stopped with an error at ${r.simTime} s (e.g. singular matrix or no convergence).`);
  if (!r.svgs.length) throw new Error("The calculation is too slow: nothing was recorded in time. Use a shorter duration_ms / settle_ms or a larger time step.");
  const dots = !matched ? [] : list.flatMap((e, i) => (e.type in DOTS && e.pos.length >= 4 ? [{ i, pos: e.pos, gap: DOTS[e.type] }] : []));
  if (r.why === "timeout") duration = r.simTime - settle;     // only a part was calculated
  const nodes = {};
  for (const n of r.names) nodes[n] = stats(r.t, r.v[n]);
  const round = (x) => Number(x.toPrecision(4));
  const data = { ...pack(r.svgs), times: r.times.map((t) => t - settle), duration, xml,
    dots: dots.map(({ pos, gap }) => [...pos.slice(0, 4), gap]),
    currents: r.currents.map((c) => dots.map((d) => round(c[d.i]))),
    waves: Object.fromEntries(r.names.map((n) => [n, downsample(r.t, r.v[n], 400).map(([t, v]) => [round(t - settle), round(v)])])),
    params: matched ? editable(xml) : [] };
  return { nodes, duration, settle, step, timedOut: r.why === "timeout", frames: r.svgs.length, data,
    packed: gzipSync(JSON.stringify(data), { level: 9 }).toString("base64") };
}
