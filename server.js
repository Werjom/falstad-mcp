#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fs from "node:fs";
import * as sim from "./sim.js";
import { record } from "./record.js";
import { transmissionLine, downsample, stats } from "./circuits.js";

const server = new McpServer({ name: "falstad-circuit-sim", version: "0.2.0" });
const text = (s) => ({ content: [{ type: "text", text: typeof s === "string" ? s : JSON.stringify(s, null, 1) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e?.message ?? e) }] });
// one simulator page is shared, so calls run strictly one after another
let queue = Promise.resolve();
const wrap = (fn) => (a) => (queue = queue.then(() => fn(a)).catch(fail));

server.registerTool("build_transmission_line", {
  description: "Build and load a test circuit: square-wave source -> source resistor -> lossless transmission line -> load resistor. " +
    "Labeled nodes: 'vstart' (line input) and 'vend' (line end). Use load_r=1e9 for an open end, 0.001 for a short.",
  inputSchema: { z0: z.number().default(120).describe("line characteristic impedance, ohms"),
    delay_ns: z.number().default(500).describe("one-way delay, ns (about 5 ns per metre of cable)"),
    source_r: z.number().default(20).describe("driver output resistance, ohms"),
    load_r: z.number().default(1e9).describe("load resistor at the far end, ohms"),
    v: z.number().default(5).describe("source amplitude, volts (0..v square wave)"),
    pulse_ns: z.number().optional().describe("time the source stays high, ns (default 10x delay)") },
}, wrap(async (a) => { const circuit = transmissionLine(a); await sim.loadCircuit(circuit);
  return text({ loaded: true, nodes: await sim.labels(), circuit }); }));

server.registerTool("load_circuit", {
  description: "Load a circuit in Falstad CircuitJS1 format (classic text or the XML that export_circuit returns). Replaces the current circuit and resets time to 0. " +
    "The user watches the simulator window: parts appear one by one in line order, so put the main parts first and wires after them.",
  inputSchema: { circuit: z.string(),
    build_seconds: z.number().min(0).max(40).default(12).describe("duration of the visible part-by-part assembly; 0 = load at once"),
    start: z.boolean().default(false).describe("leave the simulation running in the window for the user to watch") },
}, wrap(async ({ circuit, build_seconds, start }) => { await sim.buildLive(circuit, build_seconds);
  if (start) await sim.setRunning(true);
  return text({ loaded: true, nodes: await sim.labels() }); }));

// In-chat view (MCP Apps): the host renders view.html inside the message and passes it the tool result.
const VIEW = "ui://falstad/circuit-view.html", VIEW_MIME = "text/html;profile=mcp-app";
server.registerResource("circuit-view", VIEW, { mimeType: VIEW_MIME, description: "Animated circuit shown inside the chat" }, async () => ({
  contents: [{ uri: VIEW, mimeType: VIEW_MIME, text: fs.readFileSync(new URL("./view.html", import.meta.url), "utf8"), _meta: { ui: { prefersBorder: true } } }] }));

server.registerTool("show_in_chat", {
  description: "Simulate a circuit in Falstad without opening any window and show it to the user right inside the chat: the drawing with moving current, " +
    "voltage colours, waveforms of labeled nodes (207) and sliders for the main values. Prefer this when the user asks to show or explain a circuit; " +
    "use load_circuit when they want the live simulator window. Label the nodes worth plotting (e.g. in, out).",
  inputSchema: { circuit: z.string().optional().describe("Falstad text or XML; default = the circuit loaded last"),
    title: z.string().max(120).optional().describe("short caption, in the user's language"),
    duration_ms: z.number().positive().optional().describe("recorded time; default = 3 periods of the slowest source, or 1000 time steps. Set it for circuits without a periodic source (555, logic)"),
    settle_ms: z.number().min(0).optional().describe("time simulated before recording; default = 5 periods, or 0 without a periodic source"),
    changes: z.array(z.object({ index: z.number().int().min(0), key: z.enum(["fr", "r", "c", "l", "p"]), value: z.number().min(0) })).max(20).optional()
      .describe("used by the sliders in the chat; leave empty") },
  _meta: { ui: { resourceUri: VIEW }, "ui/resourceUri": VIEW },
}, wrap(async ({ circuit, title, duration_ms, settle_ms, changes }) => {
  circuit ??= await sim.openCircuit();
  if (!circuit) throw new Error("No circuit loaded yet; pass `circuit`.");
  const r = await record({ circuit, changes, duration: duration_ms && duration_ms / 1000, settle: settle_ms === undefined ? undefined : settle_ms / 1000 });
  const nodes = Object.fromEntries(Object.entries(r.nodes).filter(([, s]) => s).map(([n, s]) => [n, { min: +s.min.toFixed(4), max: +s.max.toFixed(4), final: +s.final.toFixed(4) }]));
  // the recording goes to the view through _meta, so it costs the model no context
  return { ...text({ shown_in_chat: "if the client supports MCP Apps; otherwise use load_circuit and screenshot", recorded_ms: r.duration * 1000, timed_out: r.timedOut, nodes }),
    _meta: { falstad: { title, packed: r.packed, args: { duration_ms, settle_ms, title } } } };
}));

server.registerTool("run_simulation", {
  description: "Advance the simulation by `duration_ns` nanoseconds and return voltage waveforms (downsampled) plus min/max/final for labeled nodes. " +
    "Nodes must be named with a labeled-node element (207) in the circuit.",
  inputSchema: { duration_ns: z.number().positive(), nodes: z.array(z.string()).optional().describe("label names; default = all labels in the circuit"),
    points: z.number().int().min(5).max(400).default(60) },
}, wrap(async ({ duration_ns, nodes, points }) => {
  const names = nodes?.length ? nodes : await sim.labels();
  if (!names.length) throw new Error("No labeled nodes to record; add 207 label elements or pass `nodes`.");
  const r = await sim.run(duration_ns * 1e-9, names);
  if (r.halted) throw new Error(`Simulator stopped with an error at ${r.simTime * 1e9} ns (e.g. singular matrix or no convergence); the screenshot tool shows its message.`);
  const out = { sim_time_ns: r.simTime * 1e9, timed_out: r.timedOut, nodes: {} };
  for (const n of names) {
    const s = stats(r.t, r.v[n]);
    out.nodes[n] = { ...s, t_min: s && s.t_min * 1e9, t_max: s && s.t_max * 1e9,
      waveform_ns_volts: downsample(r.t, r.v[n], points).map(([t, v]) => [+(t * 1e9).toFixed(2), +v.toFixed(4)]) };
  }
  return text(out);
}));

server.registerTool("read_node_voltage", {
  description: "Present voltage of a labeled node.", inputSchema: { node: z.string() },
}, wrap(async ({ node }) => text({ node, volts: await sim.nodeVoltage(node) })));

server.registerTool("export_circuit", { description: "Current circuit in Falstad XML format (can be passed back to load_circuit).", inputSchema: {} },
  wrap(async () => text(await sim.exportCircuit())));

server.registerTool("screenshot", { description: "PNG screenshot of the simulator window.", inputSchema: {} },
  wrap(async () => ({ content: [{ type: "image", data: (await sim.screenshot()).toString("base64"), mimeType: "image/png" }] })));

// clients stop a stdio server by closing its stdin; close the browser too
const shutdown = async () => { await sim.close(); process.exit(0); };
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, shutdown);
process.stdin.on("end", shutdown);
await server.connect(new StdioServerTransport());
