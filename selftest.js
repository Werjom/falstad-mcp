// node selftest.js  -- checks the simulator launches and a 120-ohm line behaves as theory says
import fs from "node:fs";
import * as sim from "./sim.js";
import { record } from "./record.js";
import { transmissionLine, downsample } from "./circuits.js";
process.env.FALSTAD_HEADLESS ??= "1";
const near = (a, b, tol) => Math.abs(a - b) <= tol;
try {
  for (const [name, rl, expMax] of [["open end (1 Gohm)", 1e9, 8.57], ["matched 120 ohm", 120, 4.29]]) {
    await sim.loadCircuit(transmissionLine({ z0: 120, delay_ns: 500, source_r: 20, load_r: rl, v: 5 }));
    const r = await sim.run(8e-6, ["vend"]);
    const max = Math.max(...r.v.vend);
    const ok = near(max, expMax, 0.3);
    if (!ok) process.exitCode = 1;
    console.log(`${ok ? "PASS" : "FAIL"} ${name}: peak at line end = ${max.toFixed(2)} V (expected ~${expMax}), sim time ${(r.simTime * 1e6).toFixed(2)} us, ${r.t.length} samples`);
  }
  // the in-chat recording: an RC low-pass at its cutoff frequency passes 1/sqrt(2) of 5 V
  const r = await record({ circuit: fs.readFileSync(new URL("./examples/rc-filter.txt", import.meta.url), "utf8") });
  const ok = near(r.nodes.out.max, 3.53, 0.05) && r.frames === 60;
  if (!ok) process.exitCode = 1;
  console.log(`${ok ? "PASS" : "FAIL"} in-chat recording of an RC filter: output peak = ${r.nodes.out.max.toFixed(2)} V (expected ~3.53), ${r.frames} frames`);
} catch (e) { console.error("SELFTEST ERROR:", e.message); process.exitCode = 1; }
await sim.close();
