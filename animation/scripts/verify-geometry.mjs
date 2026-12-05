// Headless geometry checks over every mode (no browser needed).
//
//   node scripts/verify-geometry.mjs
//
// For each sampled frame and both layers it verifies:
//   * the outline polyline never self-intersects (no tentacle crossings,
//     webbing pinches or inverted bulbs)
//   * tentacle bulb angles stay strictly ordered
//   * both eyes stay inside the red ∩ blue (#180d21) head intersection
//   * no contour kinks (minimum radius of curvature)
//   * loops are seamless and frame-to-frame motion has no jumps
import { computeGeometry, getModeState, MODES, MODE_DURATIONS, curvatureStats, eyeSamples } from '../oqtopus-animator.js';

const FPS = 60;
const SAMPLES = 8;
const KINK_RADIUS = 6; // contour radius of curvature below this is a kink
const MAX_STEP = 24; // max node displacement between frames at 60 fps (units)

function flatten(segs) {
  const pts = [];
  for (const [p0, p1, p2, p3] of segs) {
    for (let i = 0; i < SAMPLES; i++) {
      const t = i / SAMPLES;
      const mt = 1 - t;
      const a = mt * mt * mt;
      const b = 3 * mt * mt * t;
      const c = 3 * mt * t * t;
      const d = t * t * t;
      pts.push({ x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y });
    }
  }
  return pts;
}

function segIntersect(a, b, c, d) {
  const o = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

function selfIntersections(pts) {
  const n = pts.length;
  const boxes = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    boxes.push([Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)]);
  }
  let hits = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const A = boxes[i];
      const B = boxes[j];
      if (A[2] < B[0] || B[2] < A[0] || A[3] < B[1] || B[3] < A[1]) continue;
      if (segIntersect(pts[i], pts[(i + 1) % n], pts[j], pts[(j + 1) % n])) hits++;
    }
  }
  return hits;
}

function distToPoly(pts, p) {
  let m = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    m = Math.min(m, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return m;
}

function inside(pts, p) {
  let c = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Max control-point displacement between two geometries (both layers + group offset). */
function maxDelta(a, b) {
  let m = 0;
  for (const L of ['redSegments', 'blueSegments']) {
    a[L].forEach((seg, i) => seg.forEach((p, k) => (m = Math.max(m, Math.hypot(p.x - b[L][i][k].x, p.y - b[L][i][k].y)))));
  }
  return m + Math.hypot(a.transform.x - b.transform.x, a.transform.y - b.transform.y);
}

const frames = [];
for (const mode of MODES) {
  const dur = MODE_DURATIONS[mode];
  for (let f = 0; f < dur * FPS; f++) frames.push({ label: `${mode}@${(f / FPS).toFixed(3)}s`, state: getModeState(mode, f / FPS), mode, f });
}
for (let k = 0; k <= 100; k++) {
  const turn = k / 100;
  frames.push({ label: `turn=${turn}`, state: { turn, idleAmount: 0 } });
  frames.push({ label: `turn=${turn}+blink`, state: { turn, blink: 1, idleAmount: 0 } });
  for (const sp of [0.2, 0.4, 0.5, 0.7]) {
    frames.push({ label: `turn=${turn}+swim${sp}`, state: { turn, swimAmount: 1, swimPhase: sp, idleAmount: 1, idlePhase: sp } });
  }
}
// Expressive channels at any angle: turn × lookUp × (blink | smile),
// smile sweep, wave at several turns / phases, lean·gaze, flare·squash.
for (let k = 0; k <= 20; k++) {
  const turn = k / 20;
  for (const lookUp of [-0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
    for (const [blink, smile] of [[0, 0], [1, 0], [0, 1], [0.5, 0.5], [0.85, 0]]) {
      frames.push({ label: `turn=${turn}+lookUp=${lookUp}+blink=${blink}+smile=${smile}`, state: { turn, lookUp, blink, smile, idleAmount: 0 } });
    }
  }
  for (let m = 0; m <= 10; m++) frames.push({ label: `turn=${turn}+smile=${m / 10}`, state: { turn, smile: m / 10, idleAmount: 0 } });
  for (const wave of [0.25, 0.5, 1]) {
    for (const wavePhase of [0, 0.25, 0.5, 0.75]) {
      frames.push({ label: `turn=${turn}+wave=${wave}@${wavePhase}`, state: { turn, wave, wavePhase, lean: 5 * wave, idleAmount: 1, idlePhase: wavePhase } });
    }
  }
  for (const lean of [-14, 14]) {
    for (const gaze of [-1, 1]) frames.push({ label: `turn=${turn}+lean=${lean}+gaze=${gaze}`, state: { turn, lean, gaze, leanVelocity: lean, lookUp: 0.2, idleAmount: 1, idlePhase: 0.3 } });
  }
  for (const [flare, squash] of [[1, -0.55], [-0.6, 0.9], [1, 0.9]]) {
    frames.push({ label: `turn=${turn}+flare=${flare}+squash=${squash}`, state: { turn, flare, squash, smile: 1, idleAmount: 0.4 } });
  }
}

const problems = [];
let minRadius = Infinity;
let minRadiusAt = '';
let minGap = Infinity;
let minEyeThickness = Infinity;
let prev = null;
let maxStep = 0;
let maxStepAt = '';

for (const fr of frames) {
  const geo = computeGeometry(fr.state);
  const polys = {};
  for (const layer of ['red', 'blue']) {
    const segs = geo[`${layer}Segments`];
    const pts = flatten(segs);
    polys[layer] = pts;
    const hits = selfIntersections(pts);
    if (hits) problems.push(`${fr.label}: ${layer} outline self-intersects (${hits})`);
    const { minRadius: r } = curvatureStats(segs, 16);
    if (r < minRadius) {
      minRadius = r;
      minRadiusAt = `${fr.label} (${layer})`;
    }
    if (r < KINK_RADIUS) problems.push(`${fr.label}: ${layer} kink, radius ${r.toFixed(2)}`);
  }
  const angs = geo.debug.blueAngles;
  for (let i = 1; i < angs.length; i++) {
    const g = angs[i] - angs[i - 1];
    minGap = Math.min(minGap, g);
    if (g <= 0) problems.push(`${fr.label}: tentacle order inverted (${angs.map((a) => a.toFixed(1)).join(',')})`);
  }
  for (const [ei, e] of geo.eyes.entries()) {
    // Eye path: closed, non-self-intersecting, and at least 2 units inside
    // the red ∩ blue head intersection along its actual Bézier outline.
    const eyePts = eyeSamples(e, 16);
    const eh = selfIntersections(eyePts);
    if (eh) problems.push(`${fr.label}: eye ${ei} path self-intersects (${eh})`);
    for (const p of eyePts) {
      if (!inside(polys.red, p) || !inside(polys.blue, p) || distToPoly(polys.red, p) < 2 || distToPoly(polys.blue, p) < 2) {
        problems.push(`${fr.label}: eye leaves the dark intersection`);
        break;
      }
    }
    minEyeThickness = Math.min(minEyeThickness, e.ry * 2);
  }
  if (fr.mode && prev && prev.mode === fr.mode && fr.f > 0) {
    const d = maxDelta(geo, prev.geo);
    if (d > maxStep) {
      maxStep = d;
      maxStepAt = fr.label;
    }
    if (d > MAX_STEP) problems.push(`${fr.label}: jump of ${d.toFixed(1)} units in one 60 fps frame`);
  }
  prev = { mode: fr.mode, geo };
}

// Seamless loops: last frame flows into the first.
for (const mode of MODES) {
  const dur = MODE_DURATIONS[mode];
  const a = computeGeometry(getModeState(mode, 0));
  const b = computeGeometry(getModeState(mode, dur - 1 / FPS));
  const m = maxDelta(a, b);
  console.log(`loop seam ${mode.padEnd(8)} wrap step ${m.toFixed(2)} units`);
  if (m > MAX_STEP) problems.push(`${mode}: loop seam jump ${m.toFixed(1)}`);
}

console.log(`frames checked:          ${frames.length} (x2 layers)`);
console.log(`min curvature radius:    ${minRadius.toFixed(2)} at ${minRadiusAt}`);
console.log(`min eye path thickness:  ${minEyeThickness.toFixed(2)} units (closed lid centre)`);
console.log(`min bulb angle gap:      ${minGap.toFixed(2)}°`);
console.log(`max 60fps frame step:    ${maxStep.toFixed(2)} units at ${maxStepAt}`);
if (problems.length) {
  const uniq = [...new Set(problems)];
  console.log(`\n${uniq.length} problem(s):`);
  uniq.slice(0, 40).forEach((p) => console.log(`  - ${p}`));
  process.exit(1);
}
console.log('\nOK: no outline or eye-path self-intersections, ordering inversions, eye escapes, kinks or jumps.');
