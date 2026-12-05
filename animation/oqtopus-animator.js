/**
 * OQTOPUS character animator.
 *
 * Zero-dependency ES module that procedurally generates the OQTOPUS mascot as
 * two smooth, single closed cubic Bézier silhouettes (red + blue) with a
 * clipped overlap layer and white eyes, and animates them by continuous
 * parameter morphing (no frame switching).
 *
 * Coordinate system: the same 1000x1000 user space as
 * `SVG/oqtopus-normal_symbol.svg`, y pointing down. Polar angles are in
 * degrees and increase clockwise on screen (0 = right, 90 = down).
 *
 * Every rendered frame is a pure function of a state object, so real-time
 * playback (requestAnimationFrame) and exact timestamp captures produce the
 * same geometry for the same time value.
 */

export const PALETTE = Object.freeze({
  red: '#e21331',
  blue: '#1f1fdd',
  overlap: '#180d21',
  eye: '#ffffff',
});

export const MODES = Object.freeze(['showcase', 'idle', 'blink', 'turn', 'swim', 'lookUp', 'wave', 'curious', 'happy', 'doze']);

/** Loop length (seconds) of every mode. All periodic sub-motions divide it. */
export const MODE_DURATIONS = Object.freeze({
  showcase: 12,
  idle: 4,
  blink: 4,
  turn: 8,
  swim: 3.2,
  lookUp: 5,
  wave: 4,
  curious: 5,
  happy: 3.2,
  doze: 6,
});

// ---------------------------------------------------------------------------
// Math helpers
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const smoother = (t) => {
  t = clamp(t);
  return t * t * t * (t * (6 * t - 15) + 10);
};
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
const wrap01 = (x) => x - Math.floor(x);
const lerp2 = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

const pt = (x, y) => ({ x, y });
const add = (a, b) => pt(a.x + b.x, a.y + b.y);
const sub = (a, b) => pt(a.x - b.x, a.y - b.y);
const mul = (a, s) => pt(a.x * s, a.y * s);
const neg = (a) => pt(-a.x, -a.y);
const len = (a) => Math.hypot(a.x, a.y);
const norm = (a) => {
  const l = len(a) || 1;
  return pt(a.x / l, a.y / l);
};
const dot = (a, b) => a.x * b.x + a.y * b.y;
const polar = (angDeg, r) => pt(Math.cos(angDeg * DEG) * r, Math.sin(angDeg * DEG) * r);
/** Normal on the side traversed first when walking the outline clockwise. */
const lead = (d) => pt(d.y, -d.x);
const rotateAround = (p, c, angDeg) => {
  const a = angDeg * DEG;
  const cs = Math.cos(a);
  const sn = Math.sin(a);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return pt(c.x + dx * cs - dy * sn, c.y + dx * sn + dy * cs);
};
const rotVec = (v, angDeg) => rotateAround(v, pt(0, 0), angDeg);

function lerpDeep(a, b, t) {
  if (typeof a === 'number') return lerp(a, b, t);
  if (Array.isArray(a)) return a.map((v, i) => lerpDeep(v, b[i], t));
  const out = {};
  for (const k of Object.keys(a)) out[k] = lerpDeep(a[k], b[k], t);
  return out;
}

function cloneDeep(o) {
  return JSON.parse(JSON.stringify(o));
}

// ---------------------------------------------------------------------------
// Pose definitions
// ---------------------------------------------------------------------------
//
// A pose describes the blue (base) silhouette. The red silhouette is the same
// construction transformed by the `chroma` rigid offset (rotation about a
// pivot expressed relative to the head centre + translation), which
// reproduces the iconic mis-registered print look of the logo.
//
// Tentacles are listed in outline traversal order (clockwise):
//   index 0 = bottom-right (side) / outer-right (front)
//   index 3 = upper-left  (side) / outer-left  (front)
// Their polar angles strictly increase with the index in every pose, and all
// morphing is linear in those angles, so ordering is preserved for any turn.

/** Side rest pose, calibrated against SVG/oqtopus-normal_symbol.svg. */
export const SIDE_POSE = Object.freeze({
  head: { cx: 669, cy: 382, rw: 215, rh: 215, tilt: 45, a0: 206, a1: 447 },
  tentacles: [
    { ang: 107, dist: 406, rootAng: 101, rootIn: 0.7, curl: -0.04, r: 61, neck: 1.9, joint: 114.5, wMid: 18.3, wNeck: 12.2, midAt: 0.5 },
    { ang: 134.7, dist: 483, rootAng: 135, rootIn: 0.7, curl: 0.02, r: 78, neck: 1.75, joint: 111.5, wMid: 23.4, wNeck: 15.6, midAt: 0.425 },
    { ang: 159.8, dist: 394, rootAng: 158, rootIn: 0.7, curl: 0.02, r: 61, neck: 1.9, joint: 113, wMid: 18.3, wNeck: 13, midAt: 0.55 },
    { ang: 176.3, dist: 470, rootAng: 185, rootIn: 0.7, curl: -0.01, r: 68, neck: 2.3, joint: 116, wMid: 20.4, wNeck: 13.6, midAt: 0.4 },
  ],
  webs: [
    { lift: 0.7, k: 0.9 },
    { lift: 0.7, k: 0.9 },
    { lift: 1, k: 1.5 },
  ],
  headK: { start: 0.75, end: 0.5 },
  chroma: { rot: -11.8, px: -88, py: 163, tx: 2.5, ty: 0 },
  eyes: { yaw: 27.5, spread: 13.5, lat: 46.2, tilt: 45, rx: 0.06, ry: 0.214, lidScale: 0.68, lidTilt: 22, lidSag: 0.021 },
});

/** Symmetric front pose (turn = 1). */
export const FRONT_POSE = Object.freeze({
  head: { cx: 500, cy: 380, rw: 226, rh: 210, tilt: 0, a0: 133, a1: 407 },
  tentacles: [
    { ang: 57, dist: 392, rootAng: 61, rootIn: 0.7, curl: -0.08, r: 60, neck: 1.75, joint: 106, wMid: 25, wNeck: 15.5, midAt: 0.42 },
    { ang: 81, dist: 418, rootAng: 80.5, rootIn: 0.7, curl: -0.03, r: 63, neck: 1.75, joint: 106, wMid: 24, wNeck: 16, midAt: 0.42 },
    { ang: 99, dist: 418, rootAng: 99.5, rootIn: 0.7, curl: 0.03, r: 63, neck: 1.75, joint: 106, wMid: 24, wNeck: 16, midAt: 0.42 },
    { ang: 123, dist: 392, rootAng: 119, rootIn: 0.7, curl: 0.08, r: 60, neck: 1.75, joint: 106, wMid: 25, wNeck: 15.5, midAt: 0.42 },
  ],
  webs: [
    { lift: 1.1, k: 1 },
    { lift: 1.1, k: 1 },
    { lift: 1.1, k: 1 },
  ],
  headK: { start: 1, end: 1 },
  chroma: { rot: -6, px: 0, py: 200, tx: -6, ty: -10 },
  eyes: { yaw: 0, spread: 16, lat: 8, tilt: 0, rx: 0.06, ry: 0.205, lidScale: 1, lidTilt: 0, lidSag: 0.0092 },
});

/** Per-tentacle refinements of the red layer in the side pose (faded out by turn). */
export const RED_DELTA_SIDE = Object.freeze({
  tentacles: [
    { ang: -0.3, dist: -3, rootAng: -2.3, curl: 0.005, wMid: -9, wNeck: -5.3, r: 0.8 },
    { ang: 0, dist: -3, rootAng: -0.3, curl: 0, wMid: -0.3, wNeck: -2.6, r: 0.8 },
    { ang: 0, dist: -2, rootAng: 0, curl: -0.01, wMid: -6.5, wNeck: -0.6, r: 0 },
    { ang: 0.1, dist: -1.5, rootAng: 2.3, curl: 0.007, wMid: -4.8, wNeck: -2.2, r: 0.8 },
  ],
});

/** Default geometry configuration; pass a custom one to computeGeometry for calibration. */
export const DEFAULT_CONFIG = Object.freeze({ side: SIDE_POSE, front: FRONT_POSE, redDeltaSide: RED_DELTA_SIDE });

// ---------------------------------------------------------------------------
// Geometry construction
// ---------------------------------------------------------------------------

function headFrame(head) {
  return { c: pt(head.cx, head.cy), rw: head.rw, rh: head.rh, tilt: head.tilt };
}

/** Distance from head centre to the head ellipse along screen angle `ang`. */
function headRadiusAt(head, ang) {
  const l = (ang - head.tilt) * DEG;
  const c = Math.cos(l) / head.rw;
  const s = Math.sin(l) / head.rh;
  return 1 / Math.sqrt(c * c + s * s);
}

/** Ellipse parameter (radians) for a screen polar angle, unwrapped near it. */
function headParamAt(head, ang) {
  const l = (ang - head.tilt) * DEG;
  let t = Math.atan2(Math.sin(l) / head.rh, Math.cos(l) / head.rw);
  while (t - l > Math.PI) t -= TAU;
  while (l - t > Math.PI) t += TAU;
  return t;
}

function headPoint(head, t) {
  const local = pt(head.rw * Math.cos(t), head.rh * Math.sin(t));
  return add(pt(head.cx, head.cy), rotVec(local, head.tilt));
}

function headDeriv(head, t) {
  return rotVec(pt(-head.rw * Math.sin(t), head.rh * Math.cos(t)), head.tilt);
}

function headArcNodes(head, headK, segments = 8) {
  const t0 = headParamAt(head, head.a0);
  const t1 = headParamAt(head, head.a1);
  const dt = (t1 - t0) / segments;
  const k = (4 / 3) * Math.tan(dt / 4);
  const nodes = [];
  for (let i = 0; i <= segments; i++) {
    const t = t0 + dt * i;
    const d = headDeriv(head, t);
    nodes.push({
      p: headPoint(head, t),
      t: norm(d),
      hIn: i === 0 ? undefined : k * len(d),
      hOut: i === segments ? undefined : k * len(d),
      kIn: i === 0 ? headK.start : 1,
      kOut: i === segments ? headK.end : 1,
    });
  }
  return nodes;
}

/** Centre-line skeleton of a tentacle: root → quadratic stem → neck → bulb. */
function tentacleFrame(head, T) {
  const C = pt(head.cx, head.cy);
  const B = add(C, polar(T.ang, T.dist));
  const Rh = headRadiusAt(head, T.rootAng);
  const P0 = add(C, polar(T.rootAng, Rh * T.rootIn));
  const dv = sub(B, P0);
  const L = len(dv);
  const P1 = add(mul(add(P0, B), 0.5), mul(lead(norm(dv)), T.curl * L));
  const u = norm(sub(B, P1));
  const N = sub(B, mul(u, T.r * T.neck));
  const q = (s) => add(add(mul(P0, (1 - s) * (1 - s)), mul(P1, 2 * s * (1 - s))), mul(N, s * s));
  const dq = (s) => add(mul(sub(P1, P0), 2 * (1 - s)), mul(sub(N, P1), 2 * s));

  // Place the mid-stem node a fixed fraction of the way from the head rim
  // to the neck so the webbing fillets have a consistent footprint.
  const dN = len(sub(N, C));
  const target = Rh + Math.max(0, dN - Rh) * T.midAt;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 28; i++) {
    const m = (lo + hi) / 2;
    if (len(sub(q(m), C)) < target) lo = m;
    else hi = m;
  }
  return { C, B, P0, P1, u, N, q, dq, sMid: (lo + hi) / 2 };
}

function tentacleNodes(head, T) {
  const { B, P0, P1, u, N, q, dq, sMid: s } = tentacleFrame(head, T);
  const M = q(s);
  const tm = norm(dq(s));
  const nm = lead(tm);
  const nu = lead(u);

  const phi = T.joint;
  const bulbPt = (a) => add(B, add(mul(u, T.r * Math.cos(a * DEG)), mul(nu, T.r * Math.sin(a * DEG))));
  const bulbTan = (a) => norm(sub(mul(u, Math.sin(a * DEG)), mul(nu, Math.cos(a * DEG))));
  const steps = [phi, phi / 2, 0, -phi / 2, -phi];
  const hk = (4 / 3) * Math.tan(((phi / 2) * DEG) / 4) * T.r;

  const nodes = [
    { p: add(M, mul(nm, T.wMid)), t: tm },
    { p: add(N, mul(nu, T.wNeck)), t: u },
  ];
  steps.forEach((a, j) => {
    nodes.push({
      p: bulbPt(a),
      t: bulbTan(a),
      hIn: j === 0 ? undefined : hk,
      hOut: j === steps.length - 1 ? undefined : hk,
    });
  });
  nodes.push({ p: sub(N, mul(nu, T.wNeck)), t: neg(u) });
  nodes.push({ p: sub(M, mul(nm, T.wMid)), t: neg(tm) });
  return { nodes, bulb: B, r: T.r, neck: N, root: P0, ctrl: P1 };
}

/**
 * Concave metaball-style web between two neighbouring stems. The node sits
 * above the midpoint of the adjacent stem edge nodes, lifted towards the
 * head by `lift` half-gaps, so the gap always ends in a round "U".
 */
function webNode(head, W, a, b, rimClamp = 0) {
  const C = pt(head.cx, head.cy);
  const M = mul(add(a.p, b.p), 0.5);
  const gap = sub(b.p, a.p);
  const half = Math.max(len(gap) / 2, 4);
  const inward = norm(sub(C, M));
  let t = sub(gap, mul(inward, dot(gap, inward)));
  if (len(t) < 1e-3) t = pt(-inward.y, inward.x);
  let p = add(M, mul(inward, half * W.lift));
  if (rimClamp > 0) {
    // While an arm is raised the gap beside it is wide; keep that web on the
    // head rim instead of sinking into the head. Blended by `rimClamp` so it
    // fades in continuously (and leaves every other pose untouched).
    const ang = Math.atan2(p.y - C.y, p.x - C.x) / DEG;
    const minR = headRadiusAt(head, ang);
    if (len(sub(p, C)) < minR) p = lerp2(p, add(C, polar(ang, minR)), clamp(rimClamp));
  }
  return {
    p,
    t: norm(t),
    kIn: W.k,
    kOut: W.k,
  };
}

/** Auto handle length for a cubic joining two oriented nodes. */
function autoHandle(A, B) {
  const chord = len(sub(B.p, A.p));
  const c = clamp(dot(A.t, B.t), -1, 1);
  const turn = Math.acos(c);
  const cq = Math.cos(turn / 4);
  return chord / (3 * cq * cq);
}

/** Build the outline node ring for one layer from a (modulated) pose. */
export function buildOutline(pose) {
  const head = pose.head;
  const nodes = headArcNodes(head, pose.headK || { start: 1, end: 1 });
  const tentacles = pose.tentacles.map((T) => tentacleNodes(head, T));
  tentacles.forEach((tn, i) => {
    nodes.push(...tn.nodes);
    if (i < pose.webs.length) {
      const a = tn.nodes[tn.nodes.length - 1];
      const b = tentacles[i + 1].nodes[0];
      nodes.push(webNode(head, pose.webs[i], a, b, pose.rimClamp ?? 0));
    }
  });
  return { nodes, tentacles };
}

function transformNodes(nodes, fn, rotDeg) {
  return nodes.map((n) => ({ ...n, p: fn(n.p), t: rotVec(n.t, rotDeg) }));
}

/** Convert an oriented node ring into closed cubic segments. */
export function nodesToSegments(nodes) {
  const segs = [];
  for (let i = 0; i < nodes.length; i++) {
    const A = nodes[i];
    const B = nodes[(i + 1) % nodes.length];
    const auto = autoHandle(A, B);
    const hA = (A.hOut ?? auto) * (A.hOut === undefined ? A.kOut ?? 1 : 1);
    const hB = (B.hIn ?? auto) * (B.hIn === undefined ? B.kIn ?? 1 : 1);
    segs.push([A.p, add(A.p, mul(A.t, hA)), sub(B.p, mul(B.t, hB)), B.p]);
  }
  return segs;
}

const fmt = (v) => {
  const s = (Math.round(v * 100) / 100).toFixed(2);
  return s.replace(/\.?0+$/, '') || '0';
};

export function segmentsToPath(segs) {
  if (!segs.length) return '';
  let d = `M${fmt(segs[0][0].x)},${fmt(segs[0][0].y)}`;
  for (const [, c1, c2, p] of segs) {
    d += `C${fmt(c1.x)},${fmt(c1.y)} ${fmt(c2.x)},${fmt(c2.y)} ${fmt(p.x)},${fmt(p.y)}`;
  }
  return `${d}Z`;
}

/**
 * Signed curvature samples of a closed cubic outline. Used by the calibration
 * and verification tools to detect kinks (tiny radius) on the contour.
 */
export function curvatureStats(segs, samples = 12) {
  let minRadius = Infinity;
  let minAt = -1;
  const radii = [];
  segs.forEach(([p0, p1, p2, p3], si) => {
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const mt = 1 - t;
      const d1 = add(add(mul(sub(p1, p0), 3 * mt * mt), mul(sub(p2, p1), 6 * mt * t)), mul(sub(p3, p2), 3 * t * t));
      const d2 = add(mul(add(sub(p2, mul(p1, 2)), p0), 6 * mt), mul(add(sub(p3, mul(p2, 2)), p1), 6 * t));
      const sp = len(d1);
      if (sp < 1e-6) {
        radii.push(0);
        minRadius = 0;
        minAt = si;
        continue;
      }
      const k = (d1.x * d2.y - d1.y * d2.x) / (sp * sp * sp);
      const r = 1 / Math.max(Math.abs(k), 1e-9);
      radii.push(Math.sign(k) * r);
      if (r < minRadius) {
        minRadius = r;
        minAt = si;
      }
    }
  });
  return { minRadius, minAt, radii };
}

// ---------------------------------------------------------------------------
// Pose evaluation (turn + motion modulation)
// ---------------------------------------------------------------------------

/**
 * Swim stroke profile. g: +1 contracted, -1 fully extended. s: surge.
 * With `cycles` set, phases outside [0, cycles) are at rest (used for a
 * bounded number of strokes, so lagged layers never sample a phantom stroke).
 */
export function swimProfile(p, cycles) {
  if (cycles !== undefined && (p <= 0 || p >= cycles)) return { g: 0, s: 0 };
  p = wrap01(p);
  let g;
  if (p < 0.4) g = smoother(p / 0.4);
  else if (p < 0.6) g = 1 - 2 * smoother((p - 0.4) / 0.2);
  else g = -1 + smoother((p - 0.6) / 0.4);
  let s;
  if (p < 0.4) s = -0.15 * smoother(p / 0.4);
  else if (p < 0.62) s = -0.15 + 1.15 * easeOutCubic((p - 0.4) / 0.22);
  else s = 1 - smoother((p - 0.62) / 0.38);
  return { g, s };
}

const MIN_TENTACLE_GAP = 9; // degrees between adjacent bulb / root angles

function enforceOrdering(tentacles) {
  for (let i = 1; i < tentacles.length; i++) {
    const a = tentacles[i - 1];
    const b = tentacles[i];
    if (b.ang < a.ang + MIN_TENTACLE_GAP) b.ang = a.ang + MIN_TENTACLE_GAP;
    if (b.rootAng < a.rootAng + MIN_TENTACLE_GAP) b.rootAng = a.rootAng + MIN_TENTACLE_GAP;
  }
}

/**
 * Order-preserving collision avoidance between neighbouring tentacles.
 * Measures the clearance between each bulb and the neighbour's bulb and
 * outer stem (beyond the web), and spreads the pair apart angularly when it
 * drops below `margin`. Guarantees tentacles never touch or cross while
 * swaying / swimming / turning.
 */
function resolveClearance(pose, margin = 7) {
  const skel = (T) => {
    const f = tentacleFrame(pose.head, T);
    const pts = [];
    for (let k = 0; k <= 6; k++) {
      const s = lerp(f.sMid, 1, k / 6);
      pts.push({ p: f.q(s), w: lerp(T.wMid, T.wNeck, k / 6) });
    }
    // Neck flare towards the bulb (approximate teardrop envelope).
    const flare = [];
    for (let k = 1; k <= 3; k++) {
      const a = k / 4;
      flare.push({ p: lerp2(f.N, f.B, a), w: lerp(T.wNeck, T.r * 0.9, a * a) });
    }
    return { B: f.B, r: T.r, pts, all: [...pts, ...flare] };
  };
  for (let iter = 0; iter < 6; iter++) {
    let moved = false;
    const sk = pose.tentacles.map(skel);
    for (let i = 0; i + 1 < sk.length; i++) {
      const A = sk[i];
      const Bk = sk[i + 1];
      let c = len(sub(A.B, Bk.B)) - A.r - Bk.r;
      for (const s of Bk.all) c = Math.min(c, len(sub(s.p, A.B)) - A.r - s.w);
      for (const s of A.all) c = Math.min(c, len(sub(s.p, Bk.B)) - Bk.r - s.w);
      for (const a of A.all) for (const b of Bk.all) c = Math.min(c, len(sub(a.p, b.p)) - a.w - b.w);
      if (c < margin) {
        const push = (margin - c) * 0.55;
        const Ti = pose.tentacles[i];
        const Tj = pose.tentacles[i + 1];
        Ti.ang -= push / Ti.dist / DEG;
        Tj.ang += push / Tj.dist / DEG;
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * Evaluate the modulated base pose for one layer.
 * @param {object} state  render state (see renderState)
 * @param {number} lag    phase lag (in cycles) applied to periodic motions
 */
function evaluatePose(state, lag, cfg) {
  const SIDE = cfg.side;
  const FRONT = cfg.front;
  const turn = clamp(state.turn ?? 0);
  const pose = cloneDeep(lerpDeep(SIDE, FRONT, turn));

  // Secondary motion: tentacles follow the body turn with a small lag.
  const vel = state.turnVelocity ?? 0;
  pose.tentacles.forEach((T, i) => {
    const ti = clamp(turn - vel * (0.05 + 0.03 * i));
    const lagged = lerpDeep(SIDE.tentacles[i], FRONT.tentacles[i], ti);
    T.ang = lagged.ang;
    T.curl = lagged.curl + clamp(vel, -2, 2) * 0.035;
    // Mid-turn perspective foreshortening of the tentacle reach.
    T.dist *= 1 - 0.05 * Math.sin(Math.PI * turn);
  });

  const head = pose.head;
  const idleAmt = state.idleAmount ?? 1;
  const idleP = (state.idlePhase ?? 0) - lag;
  const w = TAU * idleP;

  // Breathing squash & stretch of the head.
  head.rw *= 1 + 0.016 * idleAmt * Math.sin(w);
  head.rh *= 1 - 0.013 * idleAmt * Math.sin(w);

  // Travelling sinusoidal sway along the tentacle fan.
  pose.tentacles.forEach((T, i) => {
    const ph = w - i * 0.55;
    T.ang += idleAmt * 2.8 * Math.sin(ph);
    T.curl += idleAmt * 0.045 * Math.sin(ph - 1.1);
    T.dist *= 1 + idleAmt * 0.018 * Math.sin(ph + 0.6);
  });

  // --- Expressive parameters (all default to 0 = no effect) ---------------
  pose.eyes.lat0 = pose.eyes.lat;
  pose.eyes.yaw += clamp(state.gaze ?? 0, -1, 1) * 9;
  const lookUp = clamp(state.lookUp ?? 0, -0.5, 1);
  if (lookUp !== 0) {
    // Eyes climb the dome; the front view also stretches up a little.
    pose.eyes.lat += lookUp * lerp(12, 26, turn);
    // Keep the eye-to-eye distance as they climb (spread shrinks with cos lat).
    pose.eyes.spread *= clamp(Math.cos(pose.eyes.lat0 * DEG) / Math.cos(pose.eyes.lat * DEG), 0.8, 1.6);
    head.rh *= 1 + 0.035 * lookUp * turn;
    head.rw *= 1 - 0.015 * lookUp * turn;
  }
  const squash = state.squash ?? 0;
  head.rw *= 1 + 0.06 * squash;
  head.rh *= 1 - 0.07 * squash;
  const lookVel = state.lookUpVelocity ?? 0;
  const lean = state.lean ?? 0;
  const leanVel = state.leanVelocity ?? 0;
  const flare = state.flare ?? 0;
  const fanMean = pose.tentacles.reduce((acc, T) => acc + T.ang, 0) / pose.tentacles.length;
  pose.tentacles.forEach((T, i) => {
    // Lagged copies give buoyant follow-through on the trailing tentacles.
    const lagT = 0.07 + 0.035 * i;
    const lu = clamp(lookUp - lookVel * lagT, -0.5, 1);
    const ln = lean - leanVel * lagT;
    // Body rotations (lean / pitch) are applied to the whole group; the
    // tentacles counter-rotate by half so they keep hanging with gravity.
    T.ang -= 0.5 * (ln + pitchAngle(lu, turn));
    T.dist *= 1 + 0.05 * Math.max(lu, 0) * (1 - 0.4 * turn);
    if (lu > 0) T.ang = 90 + (T.ang - 90) * (1 - 0.08 * lu * turn);
    // Fan flare (+) / gather (−).
    T.ang = fanMean + (T.ang - fanMean) * (1 + 0.2 * flare);
    T.dist *= 1 + 0.07 * flare;
    T.curl *= 1 + 0.9 * flare;
  });
  // The wave is designed front-on; the side view lifts a little less.
  const wave = clamp(state.wave ?? 0) * lerp(0.75, 1, turn);
  if (wave > 0) {
    // Lift tentacle 0 (outer-right at the front) outward and up. The head
    // arc end and the root retract with it so the outline stays simple.
    const T = pose.tentacles[0];
    const osc = Math.sin(TAU * (state.wavePhase ?? 0));
    pose.rimClamp = wave;
    // The head arc now ends above the raised arm (a normal concave
    // "armpit" fillet), and the root moves up the right side of the body.
    // The waving oscillation fades in/out with lift² so raising and
    // lowering the arm stay smooth.
    const w2 = wave * wave;
    head.a1 -= 56 * wave + 10 * osc * w2;
    T.rootAng -= 48 * wave;
    T.ang -= 66 * wave + 10 * osc * w2;
    T.curl += -0.08 * wave + 0.05 * osc * w2; // outward "elbow" bow
    T.dist *= 1 - 0.2 * wave;
    T.wMid *= 1 + 0.28 * wave;
    T.wNeck *= 1 + 0.2 * wave;
    for (let i = 1; i < pose.tentacles.length; i++) pose.tentacles[i].ang += 4 * wave * (1.2 - 0.2 * i);
  }

  // Swim stroke.
  const swimAmt = state.swimAmount ?? 0;
  if (swimAmt > 0) {
    const g0 = swimProfile((state.swimPhase ?? 0) - lag, state.swimCycles).g * swimAmt;
    head.rh *= 1 - 0.06 * g0;
    head.rw *= 1 + 0.045 * g0;
    const mean = pose.tentacles.reduce((s, T) => s + T.ang, 0) / pose.tentacles.length;
    const meanRoot = pose.tentacles.reduce((s, T) => s + T.rootAng, 0) / pose.tentacles.length;
    pose.tentacles.forEach((T, i) => {
      const g = swimProfile((state.swimPhase ?? 0) - lag - 0.022 * i, state.swimCycles).g * swimAmt;
      const gc = Math.max(g, 0); // contraction part
      const ge = Math.max(-g, 0); // extension part
      T.dist *= 1 - 0.07 * gc + 0.12 * ge;
      T.ang = mean + (T.ang - mean) * (1 - 0.1 * gc + 0.16 * ge);
      T.rootAng = meanRoot + (T.rootAng - meanRoot) * (1 - 0.05 * gc + 0.06 * ge);
      T.curl += 0.05 * gc - 0.03 * ge;
      T.wMid *= 1 + 0.08 * gc - 0.1 * ge;
      T.wNeck *= 1 + 0.06 * gc - 0.08 * ge;
    });
  }

  // Keep every stem long enough that the neck never sinks into the head.
  pose.tentacles.forEach((T) => {
    const minDist = headRadiusAt(head, T.ang) + T.r * T.neck + 0.9 * T.r;
    if (T.dist < minDist) T.dist = minDist;
  });

  enforceOrdering(pose.tentacles);
  resolveClearance(pose);
  return pose;
}

/** Body pitch (degrees) for a lookUp amount: tilts back in the side view. */
function pitchAngle(lookUp, turn) {
  return -lookUp * lerp(18, 3, turn);
}

function chromaTransform(pose) {
  const ch = pose.chroma;
  const pivot = pt(pose.head.cx + ch.px, pose.head.cy + ch.py);
  const fn = (p) => add(rotateAround(p, pivot, ch.rot), pt(ch.tx, ch.ty));
  return { fn, rot: ch.rot };
}

function applyDelta(pose, delta, amount) {
  if (!delta || amount <= 0) return pose;
  delta.tentacles?.forEach((d, i) => {
    for (const k of Object.keys(d)) pose.tentacles[i][k] += d[k] * amount;
  });
  return pose;
}

/** Closed-lid half-width / centre half-thickness as fractions of the head radius. */
const LID_HALF_WIDTH = 0.107;
const LID_HALF_THICKNESS = 0.0125;
/** Cubic Bézier circle constant: 4/3·(√2 − 1). */
const KAPPA = 0.5522847498;
/** Upward arc depth of a smiling closed eye, as a fraction of the head radius. */
const SMILE_ARC = 0.04;

/**
 * Eyes on the spherical face, each a closed 4-segment cubic Bézier loop in
 * its own frame (x right, y down): top → right corner → bottom → left corner.
 *
 *   blink = 0  exact KAPPA ellipse: the original upright logo eye.
 *   blink ↑    the upper lid sweeps down fast while the lower lid rises
 *              slowly and the corners sink with the closing line, so the
 *              eye goes through a D / half-moon shape (flat top, round
 *              bottom), never a round dot.
 *   blink = 1  a thin lens that tapers to the corners and follows a gently
 *              sagging arc (the relaxed upper lid). The corner tangents turn
 *              perpendicular to the arc, so the tips stay crisp.
 *
 * View-dependent pose parameters (interpolated by `turn`):
 *   lidScale  closed width factor (compact at the 3/4 side, "— —" at the front)
 *   lidSag    arc depth / R (deeper relaxed curve at the side)
 *   lidTilt   lid rotation following the head's 3D slope (0° at the front)
 * plus cos(longitude) foreshortening, so the far eye is narrower and finer.
 */
function eyeGeometry(pose, headCenter, blink, smile = 0) {
  const e = pose.eyes;
  const R = (pose.head.rw + pose.head.rh) / 2;
  const lat = e.lat * DEG;
  // A smile closes the eye too, but into an upward "⌒" arc: the lower lid
  // (cheek) leads, the lids meet higher and the arc sag is negated. `sw`
  // blends the blink-style and smile-style closures continuously.
  const sm = clamp(smile);
  const b = Math.max(clamp(blink), sm);
  const sw = b > 0 ? clamp(sm / b) : 0;
  // Easing per feature: upper lid fast, lower lid slow, width and arc late.
  const fast = 1 - Math.pow(1 - b, 1.7);
  const slow = Math.pow(b, 2.2);
  const eU = lerp(fast, slow, sw);
  const eL = lerp(slow, fast, sw);
  const eW = b * b;
  // Looking up/down slides the eyes along the sphere; they foreshorten
  // vertically as they move away from the view-facing latitude.
  const vf = clamp(Math.cos(lat) / Math.cos((e.lat0 ?? e.lat) * DEG), 0.7, 1.05);
  const out = [];
  for (const sgn of [-1, 1]) {
    const lon = (e.yaw + sgn * e.spread) * DEG;
    const local = pt(pose.head.rw * Math.cos(lat) * Math.sin(lon), -pose.head.rh * Math.sin(lat));
    const c = add(headCenter, rotVec(local, e.tilt));
    // Perspective foreshortening on the spherical face.
    const cl = Math.max(Math.cos(lon), 0.2);
    const f = 0.45 + 0.55 * cl;
    const rx0 = e.rx * R * f;
    const ry0 = e.ry * R * f * vf;

    const rxClosed = LID_HALF_WIDTH * R * cl * e.lidScale * lerp(1, 0.92, sw);
    const tC = LID_HALF_THICKNESS * R * (0.8 + 0.2 * cl) * lerp(1, 1.35, sw);
    const sag = lerp(e.lidSag, -SMILE_ARC, sw) * R * eW;
    // Where the lids meet: below centre for a blink (upper lid travels
    // further), slightly above it for a smile (cheeks push up).
    const yLine = lerp(0.3, -0.1, sw) * ry0;

    const rx = lerp(rx0, rxClosed, eW);
    const yC = yLine * eU; // corners sink with the closing line
    const yTop = lerp(-ry0, yLine + sag - tC, eU);
    const yBot = lerp(ry0, yLine + sag + tC, eL);
    const phi = Math.atan2(2 * sag, rx); // arc slope at the tips
    const tR = pt(Math.sin(phi), Math.cos(phi));
    const tL = pt(Math.sin(phi), -Math.cos(phi));
    const hT = rx * (lerp(KAPPA, 0.6, b) + 0.12 * Math.sin(Math.PI * b)); // flatter top mid-blink
    const hB = rx * KAPPA;
    const hU = Math.max(Math.abs(yC - yTop) * KAPPA, 0.6 * tC);
    const hD = Math.max((yBot - yC) * KAPPA, 0.6 * tC);

    const T = pt(0, yTop);
    const Rn = pt(rx, yC);
    const Bn = pt(0, yBot);
    const L = pt(-rx, yC);
    const localSegs = [
      [T, pt(hT, yTop), sub(Rn, mul(tR, hU)), Rn],
      [Rn, add(Rn, mul(tR, hD)), pt(hB, yBot), Bn],
      [Bn, pt(-hB, yBot), sub(L, mul(tL, hD)), L],
      [L, add(L, mul(tL, hU)), pt(-hT, yTop), T],
    ];
    out.push({
      cx: c.x,
      cy: c.y,
      rot: e.lidTilt * b * (1 - sw),
      local: localSegs,
      rx,
      ry: (yBot - yTop) / 2,
    });
  }
  return out;
}

/** Absolute cubic segments of an eye (its local loop rotated and translated). */
export function eyeSegments(e) {
  const o = pt(e.cx, e.cy);
  return e.local.map((seg) => seg.map((p) => add(o, rotVec(p, e.rot))));
}

/** Points sampled along an eye's Bézier outline. */
export function eyeSamples(e, perSegment = 6) {
  const pts = [];
  for (const [p0, p1, p2, p3] of eyeSegments(e)) {
    for (let i = 0; i < perSegment; i++) {
      const t = i / perSegment;
      const mt = 1 - t;
      pts.push(
        pt(
          mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
          mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
        ),
      );
    }
  }
  return pts;
}

/**
 * Keep each eye inside the dark head intersection: if any point of an eye
 * gets closer than `margin` to either layer's head rim, slide the eye
 * towards that head's centre.
 */
function keepEyesInside(eyes, heads, margin = 7) {
  for (const e of eyes) {
    for (let iter = 0; iter < 4; iter++) {
      let worst = 0;
      let pull = null;
      for (const h of heads) {
        for (const p of eyeSamples(e, 3)) {
          const l = rotVec(sub(p, h.c), -h.tilt);
          const rr = Math.hypot(l.x / (h.rw - margin), l.y / (h.rh - margin));
          if (rr > 1 + worst) {
            worst = rr - 1;
            pull = h;
          }
        }
      }
      if (!pull) break;
      const dir = norm(sub(pull.c, pt(e.cx, e.cy)));
      const step = worst * ((pull.rw + pull.rh) / 2) + 0.5;
      e.cx += dir.x * step;
      e.cy += dir.y * step;
    }
  }
}

/**
 * Pure geometry for a render state. Returns path data for both layers, the
 * eye Bézier paths, the group transform and debug info.
 */
export function computeGeometry(state = {}, cfg = DEFAULT_CONFIG) {
  const redLag = state.redLag ?? 0.035;
  const turn = clamp(state.turn ?? 0);

  const bluePose = evaluatePose(state, 0, cfg);
  const redPose = applyDelta(evaluatePose(state, redLag, cfg), cfg.redDeltaSide, 1 - turn);

  const blueOutline = buildOutline(bluePose);
  const redOutline = buildOutline(redPose);
  const ch = chromaTransform(redPose);
  const redNodes = transformNodes(redOutline.nodes, ch.fn, ch.rot);

  const blueSegs = nodesToSegments(blueOutline.nodes);
  const redSegs = nodesToSegments(redNodes);

  const blueCenter = pt(bluePose.head.cx, bluePose.head.cy);
  const redCenter = ch.fn(pt(redPose.head.cx, redPose.head.cy));
  const core = mul(add(blueCenter, redCenter), 0.5);
  const heads = [
    { c: blueCenter, rw: bluePose.head.rw, rh: bluePose.head.rh, tilt: bluePose.head.tilt },
    { c: redCenter, rw: redPose.head.rw, rh: redPose.head.rh, tilt: redPose.head.tilt + ch.rot },
  ];
  // Containment offset is solved on the *open* eyes and applied unchanged
  // at every blink amount, so blinking never slides an eye sideways. A
  // second pass is only a safety net for the (smaller) lid shapes.
  const openEyes = eyeGeometry(bluePose, core, 0, 0);
  const solved = openEyes.map((e) => ({ ...e }));
  keepEyesInside(solved, heads);
  const eyes = eyeGeometry(bluePose, core, state.blink ?? 0, state.smile ?? 0).map((e, i) => ({
    ...e,
    cx: e.cx + solved[i].cx - openEyes[i].cx,
    cy: e.cy + solved[i].cy - openEyes[i].cy,
  }));
  keepEyesInside(eyes, heads);
  for (const e of eyes) {
    e.segments = eyeSegments(e);
    e.d = segmentsToPath(e.segments);
  }

  return {
    red: segmentsToPath(redSegs),
    blue: segmentsToPath(blueSegs),
    redSegments: redSegs,
    blueSegments: blueSegs,
    eyes,
    transform: {
      x: state.x ?? 0,
      y: (state.y ?? 0) - clamp(state.lookUp ?? 0, -0.5, 1) * lerp(8, 16, turn),
      rot: (state.rot ?? 0) + (state.lean ?? 0) + pitchAngle(clamp(state.lookUp ?? 0, -0.5, 1), turn),
      cx: core.x,
      cy: core.y,
    },
    debug: {
      blueAngles: bluePose.tentacles.map((T) => T.ang),
      redAngles: redPose.tentacles.map((T) => T.ang + ch.rot),
      blueRootAngles: bluePose.tentacles.map((T) => T.rootAng),
      headCenter: core,
    },
  };
}

// ---------------------------------------------------------------------------
// Timelines
// ---------------------------------------------------------------------------

/** Blink envelope for time since blink start (seconds). */
export function blinkCurve(dt) {
  if (dt < 0 || dt > 0.46) return 0;
  if (dt < 0.13) return smoother(dt / 0.13);
  if (dt < 0.2) return 1;
  return 1 - smoother((dt - 0.2) / 0.26);
}

function segmentValue(t, keys) {
  // keys: [[time, value], ...] sorted; smooth (quintic) interpolation.
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1];
      const [t1, v1] = keys[i];
      return lerp(v0, v1, smoother((t - t0) / (t1 - t0)));
    }
  }
  return keys[keys.length - 1][1];
}

const TURN_KEYS = {
  turn: [
    [0, 0],
    [0.9, 0],
    [2.7, 1],
    [4.4, 1],
    [6.2, 0],
    [8, 0],
  ],
  showcase: [
    [0, 0],
    [4.0, 0],
    [5.6, 1],
    [8.6, 1],
    [10.2, 0],
    [12, 0],
  ],
};

const BLINK_TIMES = {
  idle: [],
  blink: [1.2, 2.9],
  turn: [3.4],
  swim: [],
  showcase: [3.4, 6.5, 7.9, 11.1],
  lookUp: [2.45],
  wave: [1.95],
  curious: [2.15],
  happy: [],
  doze: [],
};

const sinT = (t, period, phase = 0) => Math.sin(TAU * (t / period) + phase);

/**
 * Expressive mode timelines: loop time → partial state. Every channel is
 * periodic in the mode's duration (keyframes start and end on the same
 * value), so the loops are seamless.
 */
const EXPRESSIONS = {
  // Anticipation dip → crane up → curious hold (+ blink) → settle. 3/4 view
  // so both the head pitch and the upward gaze read clearly.
  lookUp: (t) => ({
    turn: 0.2,
    lookUp: segmentValue(t, [
      [0, 0],
      [0.45, -0.18],
      [1.5, 1],
      [3.5, 1],
      [4.5, 0],
      [5, 0],
    ]),
  }),
  // Front greeting: tentacle 0 lifts and waves, body leans into it.
  wave: (t) => {
    const lift = segmentValue(t, [
      [0, 0],
      [0.9, 1],
      [2.95, 1],
      [3.95, 0],
      [4, 0],
    ]);
    return { turn: 1, wave: lift, wavePhase: t / 0.8, lean: 5 * lift, smile: 0 };
  },
  // Thinking: tilt the head, glance and look up slightly with it, hold, return.
  curious: (t) => {
    const lean = segmentValue(t, [
      [0, 0],
      [0.6, 0],
      [1.3, 13],
      [3.1, 13],
      [3.9, 0],
      [5, 0],
    ]);
    return { turn: 1, lean, gaze: (lean / 13) * 0.8, lookUp: (lean / 13) * 0.2 };
  },
  // Two joyful bounces per loop: squash on the ground, stretch on take-off,
  // tentacles flare at the apex and gather on landing; smiling ⌒ ⌒ eyes.
  happy: (t) => {
    const q = wrap01(t / 1.6 - 0.82); // q = 0 at touchdown
    const G = 0.36; // ground share of the bounce
    let h = 0;
    let squash = 0;
    let flare = 0;
    if (q < G) {
      const g = Math.sin((Math.PI * q) / G);
      squash = 0.9 * g;
      flare = -0.6 * g;
    } else {
      const u = (q - G) / (1 - G);
      h = Math.sin(Math.PI * u);
      squash = -0.55 * Math.sin(Math.PI * clamp(u / 0.45)) * (u < 0.45 ? 1 : 0);
      flare = Math.sin(Math.PI * u);
    }
    const smile = segmentValue(t, [
      [0, 0.35],
      [0.5, 1],
      [2.7, 1],
      [3.2, 0.35],
    ]);
    return { turn: 1, y: -80 * h, squash, flare, smile, lean: 4 * sinT(t, 3.2), idleAmount: 0.4 };
  },
  // Sleepy: heavy lids breathing between 0.85 and 1, slow nod, slow drift.
  doze: (t) => ({
    turn: 0.85,
    blink: 0.925 + 0.075 * sinT(t, 6, -Math.PI / 2),
    lookUp: -0.22 - 0.13 * (0.5 - 0.5 * Math.cos(TAU * (t / 6))),
    lean: 2.5 * sinT(t, 6, -1),
  }),
};

function floatMotion(idlePhase, amt = 1) {
  const w = TAU * idlePhase;
  return { y: -10 * amt * Math.sin(w), rot: 1.4 * amt * Math.sin(w - 0.7) };
}

/**
 * Deterministic animation state for a mode at time `t` (seconds).
 * Options: { turnOverride, lookUpOverride, extraBlinks: [absoluteTime] }
 *
 * State channels (all optional, default 0 unless noted):
 *   turn 0..1 (side → front), turnVelocity, blink 0..1, smile 0..1,
 *   lookUp −0.5..1 (+ lookUpVelocity), lean (deg, + leanVelocity),
 *   gaze −1..1, wave 0..1 + wavePhase (cycles), squash −1..1, flare −1..1,
 *   idlePhase / idleAmount (default 1), swimPhase / swimAmount / swimCycles,
 *   x, y, rot (group offset / rotation).
 */
export function getModeState(mode, t, opts = {}) {
  const duration = MODE_DURATIONS[mode] ?? MODE_DURATIONS.showcase;
  const lt = ((t % duration) + duration) % duration;
  const state = {
    turn: 0,
    turnVelocity: 0,
    blink: 0,
    idlePhase: 0,
    idleAmount: 1,
    swimPhase: 0,
    swimAmount: 0,
    x: 0,
    y: 0,
    rot: 0,
  };

  const idlePeriod = { swim: 3.2, lookUp: 5, curious: 5, happy: 3.2, doze: 6 }[mode] ?? 4;
  state.idlePhase = lt / idlePeriod;

  const expr = EXPRESSIONS[mode];
  if (expr) {
    const cur = expr(lt);
    const wrapT = (x) => ((x % duration) + duration) % duration;
    const h = 1 / 240;
    const a = expr(wrapT(lt - h));
    const b = expr(wrapT(lt + h));
    for (const [k, v] of Object.entries(cur)) {
      if (k === 'y') state.y += v;
      else state[k] = v;
    }
    state.lookUpVelocity = ((b.lookUp ?? 0) - (a.lookUp ?? 0)) / (2 * h);
    state.leanVelocity = ((b.lean ?? 0) - (a.lean ?? 0)) / (2 * h);
  }

  if (mode === 'turn' || mode === 'showcase') {
    const keys = TURN_KEYS[mode];
    const h = 1 / 240;
    state.turn = segmentValue(lt, keys);
    state.turnVelocity = (segmentValue(lt + h, keys) - segmentValue(lt - h, keys)) / (2 * h);
  }

  if (mode === 'swim') {
    state.swimAmount = 1;
    state.swimPhase = lt / 1.6;
    state.idleAmount = 0.5;
  }
  if (mode === 'showcase' && lt < 3.6) {
    // Exactly two strokes. Phases outside [0, 2) are at rest, and the window
    // runs a little past the second stroke so lagged tentacles / the red
    // layer finish their follow-through before swimming switches off.
    state.swimAmount = 1;
    state.swimPhase = lt / 1.6;
    state.swimCycles = 2;
  }

  for (const bt of BLINK_TIMES[mode] ?? []) state.blink = Math.max(state.blink, blinkCurve(lt - bt));
  if (opts.lookUpOverride !== undefined && opts.lookUpOverride !== null) {
    state.lookUp = clamp(opts.lookUpOverride, -0.5, 1);
    state.lookUpVelocity = 0;
  }
  for (const bt of opts.extraBlinks ?? []) state.blink = Math.max(state.blink, blinkCurve(t - bt));

  if (opts.turnOverride !== undefined && opts.turnOverride !== null) {
    state.turn = clamp(opts.turnOverride);
    state.turnVelocity = 0;
  }

  const fm = floatMotion(state.idlePhase, state.idleAmount);
  state.y += fm.y;
  state.rot += fm.rot;

  if (state.swimAmount > 0) {
    const { g, s } = swimProfile(state.swimPhase, state.swimCycles);
    // Surge along the body's up axis (up-right at side, up at front).
    const tilt = lerp(SIDE_POSE.head.tilt, FRONT_POSE.head.tilt, state.turn) * DEG;
    const axis = pt(Math.sin(tilt), -Math.cos(tilt));
    state.x += axis.x * 46 * s * state.swimAmount;
    state.y += axis.y * 46 * s * state.swimAmount;
    state.rot += -2.2 * g * state.swimAmount;
  }
  return state;
}

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

let nextInstanceId = 0;
/** Monotonic unique id prefix for auto-created character SVGs. */
function nextIdPrefix() {
  nextInstanceId += 1;
  return `oqtopus-${nextInstanceId}-`;
}

/**
 * Create the character SVG element.
 * @param {object} [opts]
 * @param {Document} [opts.document]
 * @param {string} [opts.idPrefix] prefix for element ids. When omitted a
 *   unique per-instance prefix (`oqtopus-<n>-`) is generated so several
 *   instances on one page never share a `<clipPath>` id. Pass `''` for the
 *   bare ids (`red-clip`, `layer-red`, …) when only one instance exists.
 * @param {string|number} [opts.width] / [opts.height]
 */
export function createOqtopusSVG(opts = {}) {
  const doc = opts.document ?? globalThis.document;
  const p = opts.idPrefix ?? nextIdPrefix();
  const el = (name, attrs = {}) => {
    const n = doc.createElementNS(SVG_NS, name);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  };
  const svg = el('svg', {
    viewBox: opts.viewBox ?? '0 0 1000 1000',
    width: opts.width ?? '100%',
    height: opts.height ?? '100%',
    role: 'img',
    'aria-label': 'OQTOPUS character animation',
  });
  svg.setAttribute('xmlns', SVG_NS);
  const defs = el('defs');
  const clip = el('clipPath', { id: `${p}red-clip` });
  clip.appendChild(el('path', { id: `${p}red-clip-path` }));
  defs.appendChild(clip);
  svg.appendChild(defs);
  const g = el('g', { id: `${p}oqtopus` });
  g.appendChild(el('path', { id: `${p}layer-red`, fill: PALETTE.red }));
  g.appendChild(el('path', { id: `${p}layer-blue`, fill: PALETTE.blue }));
  g.appendChild(el('path', { id: `${p}layer-overlap`, fill: PALETTE.overlap, 'clip-path': `url(#${p}red-clip)` }));
  const eyes = el('g', { id: `${p}eyes`, fill: PALETTE.eye });
  eyes.appendChild(el('path', { id: `${p}eye-left` }));
  eyes.appendChild(el('path', { id: `${p}eye-right` }));
  g.appendChild(eyes);
  svg.appendChild(g);
  svg.dataset.idPrefix = p;
  applyGeometry(bindOqtopusSVG(svg, p), computeGeometry(getModeState('showcase', 0)));
  return svg;
}

/** Locate the animated elements inside an existing character SVG. */
export function bindOqtopusSVG(svg, idPrefix = svg.dataset?.idPrefix ?? '') {
  const q = (id) => svg.querySelector(`[id="${idPrefix}${id}"]`);
  return {
    svg,
    group: q('oqtopus'),
    red: q('layer-red'),
    blue: q('layer-blue'),
    overlap: q('layer-overlap'),
    clip: q('red-clip-path'),
    eyes: [q('eye-left'), q('eye-right')],
  };
}

const f2 = (v) => fmt(v);

export function applyGeometry(refs, geo) {
  refs.red.setAttribute('d', geo.red);
  refs.clip.setAttribute('d', geo.red);
  refs.blue.setAttribute('d', geo.blue);
  refs.overlap.setAttribute('d', geo.blue);
  geo.eyes.forEach((e, i) => {
    const n = refs.eyes[i];
    n.setAttribute('d', e.d);
  });
  const t = geo.transform;
  refs.group.setAttribute(
    'transform',
    `translate(${f2(t.x)} ${f2(t.y)}) rotate(${f2(t.rot)} ${f2(t.cx)} ${f2(t.cy)})`,
  );
}

/**
 * Real-time / deterministic animator.
 *
 *   const anim = new OqtopusAnimator(container, { mode: 'showcase' });
 *   anim.play();                 // requestAnimationFrame playback
 *   anim.setMode('turn').setTime(1.25); // exact frame for captures
 *   anim.renderState({ turn: 0.5, blink: 1 });
 */
export class OqtopusAnimator {
  constructor(target, opts = {}) {
    const doc = opts.document ?? target?.ownerDocument ?? globalThis.document;
    if (target && target.tagName && target.tagName.toLowerCase() === 'svg' && target.querySelector('[id$="layer-red"]')) {
      this.svg = target;
    } else {
      // idPrefix undefined → createOqtopusSVG generates a unique prefix.
      this.svg = createOqtopusSVG({ document: doc, idPrefix: opts.idPrefix });
      if (target) target.appendChild(this.svg);
    }
    this.refs = bindOqtopusSVG(this.svg, opts.idPrefix ?? this.svg.dataset?.idPrefix ?? '');
    this.mode = MODES.includes(opts.mode) ? opts.mode : 'showcase';
    this.speed = opts.speed ?? 1;
    this.time = 0;
    this.turnOverride = null;
    this.lookUpOverride = null;
    this.extraBlinks = [];
    this.playing = false;
    this._raf = null;
    this._last = null;
    this._win = doc?.defaultView ?? globalThis;
    this.render();
    if (opts.autoplay) this.play();
  }

  setMode(mode) {
    if (!MODES.includes(mode)) throw new Error(`Unknown mode: ${mode}`);
    this.mode = mode;
    this.time = 0;
    this.extraBlinks = [];
    this.render();
    return this;
  }

  setTime(seconds) {
    this.time = seconds;
    this.render();
    return this;
  }

  setSpeed(speed) {
    this.speed = speed;
    return this;
  }

  /** Force a turn value in [0,1] (null releases control back to the mode). */
  setTurnOverride(v) {
    this.turnOverride = v === null || v === undefined ? null : clamp(Number(v));
    this.render();
    return this;
  }

  /** Force a lookUp value in [-0.5,1] (null releases control back to the mode). */
  setLookUpOverride(v) {
    this.lookUpOverride = v === null || v === undefined ? null : clamp(Number(v), -0.5, 1);
    this.render();
    return this;
  }

  /** Trigger a one-off blink at the current time. */
  blink() {
    this.extraBlinks = [...this.extraBlinks.filter((b) => this.time - b < 1), this.time];
    this.render();
    return this;
  }

  getState() {
    return getModeState(this.mode, this.time, {
      turnOverride: this.turnOverride,
      lookUpOverride: this.lookUpOverride,
      extraBlinks: this.extraBlinks,
    });
  }

  render() {
    return this.renderState(this.getState());
  }

  /** Render an explicit state ({ turn, blink, swimPhase, idlePhase, ... }). */
  renderState(state) {
    const geo = computeGeometry(state);
    applyGeometry(this.refs, geo);
    this.lastState = state;
    return geo;
  }

  /** Alias of play(). */
  start() {
    return this.play();
  }

  play() {
    if (this.playing) return this;
    this.playing = true;
    this._last = null;
    const raf = this._win.requestAnimationFrame?.bind(this._win);
    const tick = (now) => {
      if (!this.playing) return;
      if (this._last !== null) this.time += (Math.min(now - this._last, 100) / 1000) * this.speed;
      this._last = now;
      this.render();
      this._raf = raf(tick);
    };
    this._raf = raf(tick);
    return this;
  }

  pause() {
    this.playing = false;
    if (this._raf !== null) this._win.cancelAnimationFrame?.(this._raf);
    this._raf = null;
    return this;
  }

  toggle() {
    return this.playing ? this.pause() : this.play();
  }

  destroy() {
    this.pause();
    this.svg.remove();
  }
}
