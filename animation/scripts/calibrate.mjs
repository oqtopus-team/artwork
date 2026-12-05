// Side-pose calibration helper (development tool).
//
// Fits the turn=0 pose parameters to the original logo silhouettes
// (red = .cls-5 ∪ .cls-4, blue = .cls-2 ∪ .cls-4) by bounded coordinate
// descent on the raster IoU, then prints the fitted values. The result is
// reviewed by eye and pasted (rounded) into oqtopus-animator.js — the
// animator itself never depends on this script.
//
//   node scripts/calibrate.mjs [sweeps]
import { writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';
import { launch } from './browser.mjs';

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'captures');
const sweeps = Number(process.argv[2] ?? 8);

const srv = await startServer();
const browser = await launch();
const page = await browser.newPage();
await page.goto(`${srv.url}/animation/index.html?capture=1`);
page.on('console', (m) => console.log(m.text()));

const fit = await page.evaluate(async (sweeps) => {
  const OQ = await import('/animation/oqtopus-animator.js');
  const S = 0.5;
  const W = 500;
  const cv = document.createElement('canvas');
  cv.width = cv.height = W;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const mask = (paths, ellipses = []) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, W);
    ctx.setTransform(S, 0, 0, S, 0, 0);
    for (const d of paths) ctx.fill(new Path2D(d));
    for (const e of ellipses) {
      ctx.beginPath();
      ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const data = ctx.getImageData(0, 0, W, W).data;
    const m = new Uint8Array(W * W);
    for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3] > 127 ? 1 : 0;
    return m;
  };
  const iou = (a, b) => {
    let i = 0;
    let u = 0;
    for (let k = 0; k < a.length; k++) {
      i += a[k] & b[k];
      u += a[k] | b[k];
    }
    return i / u;
  };
  const txt = await (await fetch('/SVG/oqtopus-normal_symbol.svg')).text();
  const doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
  const get = (cls) => [...doc.querySelectorAll(`path.${cls}`)].map((p) => p.getAttribute('d'));
  const eyes = [
    { cx: 790.99, cy: 291.99, rx: 12.64, ry: 45.1 },
    { cx: 833.69, cy: 335.62, rx: 10.25, ry: 36.5 },
  ];
  const target = { red: mask([...get('cls-5'), ...get('cls-4')], eyes), blue: mask([...get('cls-2'), ...get('cls-4')], eyes) };

  const cfg = JSON.parse(JSON.stringify(OQ.DEFAULT_CONFIG));
  const REST = { turn: 0, blink: 0, idleAmount: 0, swimAmount: 0 };
  // IoU minus a fairness penalty on tight curvature (kinks / cusps).
  const R_MIN = 16;
  const score = (layer) => {
    const geo = OQ.computeGeometry(REST, cfg);
    const { radii } = OQ.curvatureStats(geo[`${layer}Segments`], 10);
    let pen = 0;
    for (const r of radii) {
      const a = Math.abs(r);
      if (a < R_MIN) pen += (R_MIN / Math.max(a, 0.5) - 1) ** 2;
    }
    return iou(target[layer], mask([geo[layer]])) - 0.0008 * pen;
  };

  const params = [];
  const P = (obj, key, step, lo, hi, layer) => params.push({ obj, key, step, lo, hi, layer });
  const side = cfg.side;
  // Blue (base) parameters.
  P(side.head, 'a0', 2, 175, 215, 'blue');
  P(side.head, 'a1', 2, 425, 465, 'blue');
  P(side.headK, 'start', 0.1, 0.75, 1.4, 'blue');
  P(side.headK, 'end', 0.1, 0.75, 1.4, 'blue');
  side.tentacles.forEach((T) => {
    P(T, 'ang', 1, T.ang - 10, T.ang + 10, 'blue');
    P(T, 'dist', 4, T.dist - 40, T.dist + 40, 'blue');
    P(T, 'rootAng', 2, T.rootAng - 14, T.rootAng + 14, 'blue');
    P(T, 'curl', 0.02, -0.25, 0.25, 'blue');
    P(T, 'r', 2, T.r - 10, T.r + 10, 'blue');
    P(T, 'wMid', 2, 0.3 * T.r, 0.75 * T.r, 'blue');
    P(T, 'wNeck', 1.5, 0.2 * T.r, 0.42 * T.r, 'blue');
    P(T, 'neck', 0.1, 1.3, 2.3, 'blue');
    P(T, 'joint', 3, 92, 116, 'blue');
    P(T, 'midAt', 0.05, 0.1, 0.55, 'blue');
  });
  side.webs.forEach((Wb) => {
    P(Wb, 'lift', 0.1, 0.6, 4, 'blue');
    P(Wb, 'k', 0.1, 0.9, 1.5, 'blue');
  });
  // Red layer: chroma + per-tentacle deltas.
  P(side.chroma, 'rot', 0.5, -16, -6, 'red');
  P(side.chroma, 'px', 6, -200, 40, 'red');
  P(side.chroma, 'py', 6, 80, 320, 'red');
  P(side.chroma, 'tx', 2, -30, 30, 'red');
  P(side.chroma, 'ty', 2, -30, 30, 'red');
  cfg.redDeltaSide = { tentacles: [0, 1, 2, 3].map((i) => ({ ang: 0, dist: 0, rootAng: 0, curl: 0, wMid: 0, wNeck: 0, r: 0, ...(OQ.DEFAULT_CONFIG.redDeltaSide.tentacles[i] ?? {}) })) };
  cfg.redDeltaSide.tentacles.forEach((D) => {
    P(D, 'ang', 1, -10, 10, 'red');
    P(D, 'dist', 4, -40, 40, 'red');
    P(D, 'rootAng', 2, -12, 12, 'red');
    P(D, 'curl', 0.02, -0.2, 0.2, 'red');
    P(D, 'wMid', 2, -10, 10, 'red');
    P(D, 'wNeck', 1.5, -6, 6, 'red');
    P(D, 'r', 2, -8, 8, 'red');
  });

  const log = [];
  for (const layer of ['blue', 'red']) {
    let best = score(layer);
    log.push(`${layer} start ${best.toFixed(4)}`);
    const ps = params.filter((p) => p.layer === layer);
    for (let sw = 0; sw < sweeps; sw++) {
      let improved = 0;
      for (const p of ps) {
        for (const dir of [1, -1]) {
          const old = p.obj[p.key];
          const nv = Math.min(p.hi, Math.max(p.lo, old + dir * p.step));
          if (nv === old) continue;
          p.obj[p.key] = nv;
          const s = score(layer);
          if (s > best + 1e-5) {
            best = s;
            improved++;
            break;
          }
          p.obj[p.key] = old;
        }
      }
      if (!improved) ps.forEach((p) => (p.step /= 2));
      log.push(`${layer} sweep ${sw} ${best.toFixed(4)} (${improved} moves)`);
    }
  }
  const geo = OQ.computeGeometry(REST, cfg);
  const pure = (l) => iou(target[l], mask([geo[l]]));
  const report = `final IoU blue=${pure('blue').toFixed(4)} red=${pure('red').toFixed(4)}; min curvature radius blue=${OQ.curvatureStats(geo.blueSegments).minRadius.toFixed(1)} red=${OQ.curvatureStats(geo.redSegments).minRadius.toFixed(1)}`;
  return { cfg: { side: cfg.side, redDeltaSide: cfg.redDeltaSide }, log, report };
}, sweeps);

console.log(fit.log.join('\n'));
console.log(fit.report);
await mkdir(OUT, { recursive: true });
await writeFile(join(OUT, 'calibration-fit.json'), JSON.stringify(fit.cfg, null, 2));
console.log('wrote captures/calibration-fit.json');
await browser.close();
await srv.close();
