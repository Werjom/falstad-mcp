// Generators for Falstad circuit-description text.
// Element formats follow the simulator's own examples (tlterm.txt): r = resistor, v = voltage
// source (flags, waveform 2 = square, freq, maxV, bias, phase, duty), 171 = transmission line
// (flags, delay, Z0, width, resistance), 207 = labeled node, g = ground, w = wire.
export function transmissionLine({ z0 = 120, delay_ns = 500, source_r = 20, load_r = 1e9, v = 5, pulse_ns } = {}) {
  const delay = delay_ns * 1e-9;
  const pw = (pulse_ns ?? delay_ns * 10) * 1e-9;           // time the source stays high
  const dt = delay / 50;
  return [
    `$ 1 ${dt} 10 50 5.0 50`,
    `v 64 96 64 32 0 2 ${1 / (2 * pw)} ${v / 2} ${v / 2} 0.0 0.5`,
    `r 112 32 64 32 0 ${source_r}`,
    `171 112 32 528 32 0 ${delay} ${z0} 64 0.0`,
    `w 64 96 112 96 0`,
    `w 528 32 560 32 0`,
    `w 528 96 560 96 0`,
    `r 560 32 560 96 0 ${load_r}`,
    `g 528 96 528 112 0`,
    `207 112 32 112 8 0 vstart`,
    `207 528 32 528 8 0 vend`,
  ].join("\n");
}

// keeps first/last samples and spreads the rest evenly, returning at most n points
export function downsample(t, v, n = 60) {
  if (t.length <= n) return t.map((x, i) => [x, v[i]]);
  const out = [];
  for (let i = 0; i < n; i++) { const k = Math.round((i * (t.length - 1)) / (n - 1)); out.push([t[k], v[k]]); }
  return out;
}

export function stats(t, v) {
  if (!v.length) return null;
  let min = Infinity, max = -Infinity, tmax = 0, tmin = 0;
  v.forEach((x, i) => { if (x < min) { min = x; tmin = t[i]; } if (x > max) { max = x; tmax = t[i]; } });
  return { min, max, t_min: tmin, t_max: tmax, final: v[v.length - 1], samples: v.length };
}
