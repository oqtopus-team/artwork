// Playwright capture & verification harness.
//
//   node scripts/capture.mjs            # all sheets
//   node scripts/capture.mjs calib turn # selected sheets
//
// Serves the repository root locally, renders deterministic frames through
// the OqtopusAnimator API and writes contact sheets to animation/captures/.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';
import { launch } from './browser.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..', 'captures');
const ALL = ['calib', 'instances', 'idle', 'blink', 'turn', 'swim', 'showcase', 'motions', 'standalone', 'page'];
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : ALL;

// ---------------------------------------------------------------------------
// In-page helpers (serialised into the browser)
// ---------------------------------------------------------------------------

async function pageSetup() {
  const mod = await import('/animation/oqtopus-animator.js');
  window.OQ = mod;
  const style = document.createElement('style');
  style.textContent = `
    body { margin: 0; font: 13px/1.3 ui-monospace, Menlo, monospace; background: #1c1c22; color: #ddd; display: block; min-height: 0; height: auto; }
    .sheet { padding: 16px; width: max-content; }
    .sheet h1 { font-size: 16px; margin: 0 0 12px; color: #fff; }
    .grid { display: grid; gap: 10px; }
    .cell { position: relative; }
    .cell .frame { width: var(--s); height: var(--s); border-radius: 6px; overflow: hidden; position: relative; }
    .cell .frame > svg, .cell .frame > img, .cell .frame > canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .cell .lbl { margin-top: 4px; color: #bbb; }
    .bg-checker { background: repeating-conic-gradient(#cfcfd4 0 25%, #f4f4f6 0 50%) 0 0 / 24px 24px; }
    .bg-dark { background: #14141a; }
    .bg-light { background: #ffffff; }
    .bg-gif { background: #222129; }
  `;
  document.head.appendChild(style);
  let counter = 0;
  window.makeSheet = ({ title, cols, size = 260, cells }) => {
    document.body.innerHTML = '';
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    const h1 = document.createElement('h1');
    h1.textContent = title;
    sheet.appendChild(h1);
    const grid = document.createElement('div');
    grid.className = 'grid';
    grid.style.gridTemplateColumns = `repeat(${cols}, ${size}px)`;
    grid.style.setProperty('--s', `${size}px`);
    for (const c of cells) {
      const cell = document.createElement('div');
      cell.className = 'cell';
      const frame = document.createElement('div');
      frame.className = `frame bg-${c.bg ?? 'checker'}`;
      if (c.img) {
        const img = document.createElement('img');
        img.src = c.img;
        if (c.imgOpacity !== undefined) img.style.opacity = c.imgOpacity;
        frame.appendChild(img);
      }
      if (c.mode || c.state) {
        const anim = new OQ.OqtopusAnimator(frame, { idPrefix: `c${counter++}-` });
        if (c.state) anim.renderState(c.state);
        else anim.setMode(c.mode).setTime(c.t);
        if (c.outline) {
          const svg = anim.svg;
          for (const id of ['layer-red', 'layer-blue', 'layer-overlap']) {
            svg.querySelector(`[id$="${id}"]`).setAttribute('fill', 'none');
          }
          svg.querySelector('[id$="layer-red"]').setAttribute('stroke', '#e21331');
          svg.querySelector('[id$="layer-blue"]').setAttribute('stroke', '#1f1fdd');
          for (const id of ['layer-red', 'layer-blue']) svg.querySelector(`[id$="${id}"]`).setAttribute('stroke-width', '3');
        }
        if (c.opacity !== undefined) anim.svg.style.opacity = c.opacity;
        if (c.viewBox) anim.svg.setAttribute('viewBox', c.viewBox);
      }
      if (c.html) frame.insertAdjacentHTML('beforeend', c.html);
      cell.appendChild(frame);
      const lbl = document.createElement('div');
      lbl.className = 'lbl';
      lbl.textContent = c.label ?? '';
      cell.appendChild(lbl);
      grid.appendChild(cell);
    }
    sheet.appendChild(grid);
    document.body.appendChild(sheet);
    return true;
  };

  // Rasterise path data into an alpha mask (1000x1000 user space).
  window.maskOf = (paths, ellipses = []) => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 1000;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#000';
    for (const d of paths) ctx.fill(new Path2D(d));
    for (const e of ellipses) {
      ctx.beginPath();
      ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const data = ctx.getImageData(0, 0, 1000, 1000).data;
    const m = new Uint8Array(1000 * 1000);
    for (let i = 0; i < m.length; i++) m[i] = data[i * 4 + 3] > 127 ? 1 : 0;
    return m;
  };
  window.iou = (a, b) => {
    let i = 0;
    let u = 0;
    for (let k = 0; k < a.length; k++) {
      i += a[k] & b[k];
      u += a[k] | b[k];
    }
    return i / u;
  };
  window.originalSilhouettes = async () => {
    const txt = await (await fetch('/SVG/oqtopus-normal_symbol.svg')).text();
    const doc = new DOMParser().parseFromString(txt, 'image/svg+xml');
    const get = (cls) => [...doc.querySelectorAll(`path.${cls}`)].map((p) => p.getAttribute('d'));
    const eyes = [
      { cx: 790.99, cy: 291.99, rx: 12.64, ry: 45.1 },
      { cx: 833.69, cy: 335.62, rx: 10.25, ry: 36.5 },
    ];
    return { red: [...get('cls-5'), ...get('cls-4')], blue: [...get('cls-2'), ...get('cls-4')], eyes };
  };
}

// ---------------------------------------------------------------------------

const sheetShot = async (page, name) => {
  const el = await page.$('.sheet');
  const file = join(OUT, `${name}.png`);
  await el.screenshot({ path: file });
  console.log(`  wrote captures/${name}.png`);
  return file;
};

const results = {};
const failures = [];
/** Record an assertion; any failure makes the script exit nonzero. */
const check = (ok, msg) => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
  return ok;
};
const watchErrors = (pg, label) => {
  pg.on('pageerror', (e) => {
    console.error(`${label} PAGE ERROR`, e.message);
    failures.push(`${label} pageerror: ${e.message}`);
  });
  pg.on('console', (m) => m.type() === 'error' && console.error(`${label} CONSOLE`, m.text()));
};

async function main() {
  await mkdir(OUT, { recursive: true });
  const srv = await startServer();
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: 2200, height: 1400 }, deviceScaleFactor: 1 });
  watchErrors(page, 'capture');
  await page.goto(`${srv.url}/animation/index.html?capture=1`);
  await page.evaluate(pageSetup);

  const REST = { turn: 0, blink: 0, idleAmount: 0, swimAmount: 0 };

  if (wanted.includes('calib')) {
    console.log('calib: original logo vs turn=0');
    const metrics = await page.evaluate(async (rest) => {
      const orig = await originalSilhouettes();
      const geo = OQ.computeGeometry(rest);
      const r = iou(maskOf(orig.red, orig.eyes), maskOf([geo.red]));
      const b = iou(maskOf(orig.blue, orig.eyes), maskOf([geo.blue]));
      return { redIoU: r, blueIoU: b };
    }, REST);
    results.calibration = metrics;
    console.log(`  silhouette IoU  red=${metrics.redIoU.toFixed(4)}  blue=${metrics.blueIoU.toFixed(4)}`);
    check(metrics.redIoU > 0.95 && metrics.blueIoU > 0.95, 'side pose silhouette IoU vs original logo > 0.95 (both layers)');
    await page.evaluate((rest) => {
      makeSheet({
        title: 'Calibration: original logo (left) · turn=0 render (middle) · overlay (right)',
        cols: 3,
        size: 520,
        cells: [
          { label: 'SVG/oqtopus-normal_symbol.svg', img: '/SVG/oqtopus-normal_symbol.svg', bg: 'light' },
          { label: 'OqtopusAnimator turn=0 (rest)', state: rest, bg: 'light' },
          { label: 'overlay: original @45% + our outlines', img: '/SVG/oqtopus-normal_symbol.svg', imgOpacity: 0.45, state: rest, outline: true, bg: 'light' },
        ],
      });
    }, REST);
    await sheetShot(page, '01-calibration');
    // Large overlay for detail inspection.
    await page.evaluate((rest) => {
      makeSheet({
        title: 'Overlay detail (original filled @45%, red/blue strokes = generated silhouettes)',
        cols: 1,
        size: 1000,
        cells: [{ img: '/SVG/oqtopus-normal_symbol.svg', imgOpacity: 0.45, state: rest, outline: true, bg: 'light' }],
      });
    }, REST);
    await sheetShot(page, '01b-calibration-overlay');
  }

  if (wanted.includes('instances')) {
    console.log('instances: multiple animators on one page');
    const inst = await page.evaluate(() => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const mk = (opts) => {
        const el = document.createElement('div');
        host.appendChild(el);
        return new OQ.OqtopusAnimator(el, opts);
      };
      const a = mk();
      const b = mk({});
      const bare = mk({ idPrefix: '' });
      const info = (anim) => {
        const clip = anim.svg.querySelector('clipPath');
        const ref = anim.refs.overlap.getAttribute('clip-path');
        return {
          clipId: clip.id,
          ref,
          refResolves: document.getElementById(ref.slice(5, -1)) === clip,
          hasPath: (anim.refs.blue.getAttribute('d') ?? '').length > 100,
        };
      };
      const out = { a: info(a), b: info(b), bare: info(bare) };
      out.startIsAlias = typeof a.start === 'function' && a.start() === a && a.playing === true;
      a.pause();
      out.allIds = [...host.querySelectorAll('[id]')].map((n) => n.id);
      host.remove();
      return out;
    });
    results.instances = inst;
    console.log(`  default clip ids: ${inst.a.clipId}, ${inst.b.clipId}; explicit '' → ${inst.bare.clipId}`);
    check(inst.a.clipId !== inst.b.clipId, 'two default OqtopusAnimator instances get distinct <clipPath> ids');
    check(/^oqtopus-\d+-red-clip$/.test(inst.a.clipId) && /^oqtopus-\d+-red-clip$/.test(inst.b.clipId), 'auto prefixes follow oqtopus-<n>-');
    check(inst.a.refResolves && inst.b.refResolves && inst.bare.refResolves, 'each overlap clip-path resolves to its own instance clipPath');
    check(inst.bare.clipId === 'red-clip', "explicit idPrefix '' is respected (bare ids)");
    check(new Set(inst.allIds).size === inst.allIds.length, 'no duplicate element ids across instances');
    check(inst.a.hasPath && inst.b.hasPath, 'all instances render geometry');
    check(inst.startIsAlias, 'start() is an alias of play() and returns the animator');
  }

  const modeSheet = async (name, title, mode, entries, cols = 4) => {
    await page.evaluate(
      ({ title, mode, entries, cols }) =>
        makeSheet({
          title,
          cols,
          size: 300,
          cells: entries.map(([label, t, bg]) => ({ label: `${label} (t=${t.toFixed(2)}s)`, mode, t, bg: bg ?? 'gif' })),
        }),
      { title, mode, entries, cols },
    );
    await sheetShot(page, name);
  };

  if (wanted.includes('idle')) {
    console.log('idle');
    await modeSheet('02-idle', 'idle — 4 phases of the 4 s loop', 'idle', [
      ['phase 0', 0],
      ['phase 1/4', 1],
      ['phase 2/4', 2],
      ['phase 3/4', 3],
    ]);
  }
  if (wanted.includes('blink')) {
    console.log('blink');
    await modeSheet('03-blink', 'blink — open → half → closed → reopen', 'blink', [
      ['open', 1.0],
      ['half (closing)', 1.265],
      ['closed', 1.36],
      ['reopening', 1.55],
    ]);
    // Blink at every turn angle.
    await page.evaluate(() =>
      makeSheet({
        title: 'blink works at any turn angle (closed eyes at turn 0 · 0.25 · 0.5 · 0.75 · 1)',
        cols: 5,
        size: 240,
        cells: [0, 0.25, 0.5, 0.75, 1].map((turn) => ({ label: `turn=${turn}`, state: { turn, blink: 1, idleAmount: 0 }, bg: 'gif' })),
      }),
    );
    await sheetShot(page, '03b-blink-angles');
    // Zoomed eye region: open → closing → closed at side, 3/4 and front.
    await page.evaluate(() => {
      const cells = [];
      for (const turn of [0, 0.5, 1]) {
        const eyes = OQ.computeGeometry({ turn, idleAmount: 0 }).eyes;
        const cx = (eyes[0].cx + eyes[1].cx) / 2;
        const cy = (eyes[0].cy + eyes[1].cy) / 2;
        const vb = `${cx - 110} ${cy - 110} 220 220`;
        for (const blink of [0, 0.35, 0.7, 1]) cells.push({ label: `turn=${turn} blink=${blink}`, state: { turn, blink, idleAmount: 0 }, viewBox: vb, bg: 'gif' });
      }
      makeSheet({ title: 'blink zoom (eye region): open → 35% → 70% → closed, at turn 0 · 0.5 · 1', cols: 4, size: 220, cells });
    });
    await sheetShot(page, '03c-blink-zoom');
  }
  if (wanted.includes('turn')) {
    console.log('turn');
    await page.evaluate(() =>
      makeSheet({
        title: 'turn — renderState({ turn }) at 0% · 20% · 40% · 60% · 80% · 100%',
        cols: 6,
        size: 240,
        cells: [0, 0.2, 0.4, 0.6, 0.8, 1].map((turn) => ({ label: `turn=${Math.round(turn * 100)}%`, state: { turn, idleAmount: 0 }, bg: 'gif' })),
      }),
    );
    await sheetShot(page, '04-turn');
    await page.evaluate(() =>
      makeSheet({
        title: 'turn — outlines (crossing / kink inspection)',
        cols: 6,
        size: 240,
        cells: [0, 0.2, 0.4, 0.6, 0.8, 1].map((turn) => ({ label: `turn=${Math.round(turn * 100)}%`, state: { turn, idleAmount: 0 }, outline: true, bg: 'light' })),
      }),
    );
    await sheetShot(page, '04b-turn-outlines');
    await page.evaluate(() =>
      makeSheet({
        title: 'turn — detail at 50% and 100% (front)',
        cols: 2,
        size: 560,
        cells: [0.5, 1].map((turn) => ({ label: `turn=${turn}`, state: { turn, idleAmount: 0 }, bg: 'gif' })),
      }),
    );
    await sheetShot(page, '04d-turn-detail');
    await modeSheet('04c-turn-mode', 'turn mode timeline (with follow-through)', 'turn', [
      ['side', 0.5],
      ['turning', 1.4],
      ['turning', 1.8],
      ['turning', 2.2],
      ['front', 3.2],
      ['blink @front', 3.55],
      ['returning', 5.0],
      ['side', 7.0],
    ]);
  }
  if (wanted.includes('swim')) {
    console.log('swim');
    await modeSheet('05-swim', 'swim — contraction → peak thrust → extension → recovery', 'swim', [
      ['contraction', 0.64],
      ['peak thrust', 0.8],
      ['extension', 0.98],
      ['recovery', 1.3],
    ]);
  }
  if (wanted.includes('showcase')) {
    console.log('showcase');
    const times = [0, 0.6, 1.3, 3.5, 4.4, 4.8, 5.2, 6.0, 6.6, 7.2, 9.0, 9.4, 9.8, 10.6, 11.2, 11.9];
    await modeSheet(
      '06-showcase',
      'showcase — 16 samples of the 12 s loop (cf. 8-bit GIF contact sheet)',
      'showcase',
      times.map((t) => ['', t]),
    );
    // Seam check: last frame vs first frame.
    const seam = await page.evaluate(() => {
      const a = OQ.computeGeometry(OQ.getModeState('showcase', 0));
      const b = OQ.computeGeometry(OQ.getModeState('showcase', 12 - 1e-4));
      let m = 0;
      for (const L of ['redSegments', 'blueSegments']) {
        a[L].forEach((seg, i) => seg.forEach((p, k) => (m = Math.max(m, Math.hypot(p.x - b[L][i][k].x, p.y - b[L][i][k].y)))));
      }
      return m;
    });
    results.showcaseSeamMaxDelta = seam;
    console.log(`  loop seam: max control-point delta between t=12-0.1ms and t=0 is ${seam.toFixed(4)} units`);
    check(seam < 0.5, 'showcase loop is seamless (wrap delta < 0.5 units)');
  }
  if (wanted.includes('motions')) {
    console.log('new motions');
    const NEW = {
      lookUp: [0, 0.45, 1.0, 1.6, 2.45, 3.2, 4.0, 4.6],
      wave: [0, 0.35, 0.7, 1.1, 1.5, 2.3, 3.4, 3.9],
      curious: [0, 0.9, 1.3, 2.2, 2.6, 3.5, 3.9, 4.6],
      happy: [0, 0.2, 0.45, 0.75, 1.0, 1.3, 1.55, 2.4],
      doze: [0, 0.75, 1.5, 2.25, 3.0, 3.75, 4.5, 5.25],
    };
    await page.evaluate((NEW) => {
      const cells = [];
      for (const [mode, times] of Object.entries(NEW)) {
        for (const t of times) cells.push({ label: `${mode} t=${t.toFixed(2)}s`, mode, t, bg: 'gif' });
      }
      makeSheet({ title: 'new motions — rows: lookUp · wave · curious · happy · doze (8 samples each)', cols: 8, size: 210, cells });
    }, NEW);
    await sheetShot(page, '09-new-motions');
    await page.evaluate((NEW) => {
      const cells = [];
      for (const [mode, times] of Object.entries(NEW)) {
        for (const t of times) cells.push({ label: `${mode} t=${t.toFixed(2)}s`, mode, t, bg: 'light', outline: true });
      }
      makeSheet({ title: 'new motions — outlines (crossing / kink inspection)', cols: 8, size: 210, cells });
    }, NEW);
    await sheetShot(page, '09a-new-motions-outlines');
    await page.evaluate(() => {
      const cells = [];
      for (const lookUp of [0, 1, -0.5]) {
        for (const turn of [0, 0.5, 1]) cells.push({ label: `turn=${turn} lookUp=${lookUp}`, state: { turn, lookUp, idleAmount: 0 }, bg: 'gif' });
      }
      makeSheet({ title: 'lookUp at any angle — rows: lookUp 0 · 1 · −0.5; cols: turn 0 · 0.5 · 1', cols: 3, size: 300, cells });
    });
    await sheetShot(page, '09b-lookup-angles');
    await page.evaluate(() => {
      const cells = [];
      for (const turn of [0, 0.5, 1]) {
        const eyes = OQ.computeGeometry({ turn, idleAmount: 0 }).eyes;
        const cx = (eyes[0].cx + eyes[1].cx) / 2;
        const cy = (eyes[0].cy + eyes[1].cy) / 2;
        const vb = `${cx - 110} ${cy - 110} 220 220`;
        for (const smile of [0, 0.35, 0.7, 1]) cells.push({ label: `turn=${turn} smile=${smile}`, state: { turn, smile, idleAmount: 0 }, viewBox: vb, bg: 'gif' });
      }
      makeSheet({ title: 'smile zoom (eye region): 0 → 0.35 → 0.7 → 1 (⌒ ⌒), at turn 0 · 0.5 · 1', cols: 4, size: 220, cells });
    });
    await sheetShot(page, '09c-smile-zoom');
  }

  if (wanted.includes('standalone')) {
    console.log('standalone svg');
    const svgPage = await browser.newPage({ viewport: { width: 600, height: 600 } });
    watchErrors(svgPage, 'standalone');
    await svgPage.goto(`${srv.url}/animation/oqtopus-animated.svg`);
    const d0 = await svgPage.$eval('#layer-blue', (n) => n.getAttribute('d'));
    await svgPage.waitForTimeout(700);
    const d1 = await svgPage.$eval('#layer-blue', (n) => n.getAttribute('d'));
    const animated = d0 !== d1;
    const shot = await svgPage.screenshot({ omitBackground: true });
    await writeFile(join(OUT, '07-standalone-raw.png'), shot);
    await svgPage.close();
    const alpha = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const px = (x, y) => ctx.getImageData(x, y, 1, 1).data[3];
      const corners = [px(2, 2), px(img.width - 3, 2), px(2, img.height - 3), px(img.width - 3, img.height - 3)];
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let transparent = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] === 0) transparent++;
      return { corners, transparentRatio: transparent / (d.length / 4) };
    }, shot.toString('base64'));
    results.standalone = { animated, ...alpha };
    console.log(`  script animates: ${animated}; corner alpha=${alpha.corners.join(',')}; transparent px=${(alpha.transparentRatio * 100).toFixed(1)}%`);
    check(animated, 'standalone SVG script animates (path d changes over 700 ms)');
    check(alpha.corners.every((a) => a === 0), 'standalone SVG corners are fully transparent (alpha 0)');
    check(alpha.transparentRatio > 0.5, 'standalone SVG background is transparent (>50% pixels alpha 0)');
    await page.evaluate(() => {
      const bgs = ['checker', 'dark', 'light', 'gif'];
      makeSheet({
        title: 'standalone oqtopus-animated.svg (<img>, transparent) on checkerboard · dark · light · GIF navy',
        cols: 4,
        size: 300,
        cells: bgs.map((bg) => ({ label: bg, img: '/animation/oqtopus-animated.svg', bg })),
      });
    });
    await page.waitForTimeout(400);
    await sheetShot(page, '07-standalone-backgrounds');
    await page.evaluate(() => {
      makeSheet({
        title: 'Raw transparent screenshot of the standalone SVG (omitBackground) composited on checkerboard',
        cols: 1,
        size: 400,
        cells: [{ label: '07-standalone-raw.png', img: '/animation/captures/07-standalone-raw.png', bg: 'checker' }],
      });
    });
    await page.waitForTimeout(200);
    await sheetShot(page, '07b-standalone-alpha');
  }
  if (wanted.includes('page')) {
    console.log('index.html');
    const p2 = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    watchErrors(p2, 'index');
    await p2.goto(`${srv.url}/animation/index.html`);
    await p2.waitForTimeout(800);
    await p2.screenshot({ path: join(OUT, '08-index.png') });
    const ui = (fn, arg) => p2.evaluate(fn, arg);
    check(await ui(() => !!window.oqtopus && window.oqtopus.playing), 'index: animator mounted and playing');
    check(
      await ui(() => {
        const ref = window.oqtopus.refs.overlap.getAttribute('clip-path').slice(5, -1);
        return document.getElementById(ref)?.tagName === 'clipPath';
      }),
      'index: overlap clip-path resolves to a clipPath',
    );
    const t0 = await ui(() => window.oqtopus.time);
    await p2.waitForTimeout(300);
    check((await ui(() => window.oqtopus.time)) > t0, 'index: time advances while playing');

    for (const m of ['idle', 'blink', 'swim', 'showcase', 'lookUp', 'wave', 'curious', 'happy', 'doze', 'turn']) {
      await p2.click(`[data-mode="${m}"]`);
      check(
        await ui((m) => window.oqtopus.mode === m && document.querySelector(`[data-mode="${m}"]`).getAttribute('aria-pressed') === 'true', m),
        `index: mode button "${m}" switches mode`,
      );
    }
    for (const bg of ['light', 'checker', 'dark']) {
      await p2.click(`[data-bg="${bg}"]`);
      check(await ui((bg) => document.getElementById('stage').classList.contains(`bg-${bg}`), bg), `index: background "${bg}"`);
    }
    await p2.click('#play');
    check(await ui(() => window.oqtopus.playing === false), 'index: Pause stops playback');
    await p2.click('#play');
    check(await ui(() => window.oqtopus.playing === true), 'index: Play resumes playback');
    await p2.fill('#speed', '0.5');
    check(await ui(() => window.oqtopus.speed === 0.5), 'index: speed slider sets speed');
    await p2.fill('#speed', '1');
    await p2.check('#turnOn');
    await p2.fill('#turn', '0.75');
    check(await ui(() => window.oqtopus.turnOverride === 0.75 && window.oqtopus.lastState.turn === 0.75), 'index: manual turn override applies');
    await p2.uncheck('#turnOn');
    check(await ui(() => window.oqtopus.turnOverride === null), 'index: releasing override restores auto turn');
    await p2.check('#lookOn');
    await p2.fill('#look', '0.8');
    check(await ui(() => window.oqtopus.lookUpOverride === 0.8 && window.oqtopus.lastState.lookUp === 0.8), 'index: manual look-up override applies');
    await p2.uncheck('#lookOn');
    check(await ui(() => window.oqtopus.lookUpOverride === null), 'index: releasing look-up override restores auto');
    await p2.click('#blink');
    check(await ui(() => window.oqtopus.extraBlinks.length > 0), 'index: Blink button triggers a blink');
    await p2.check('#overlay');
    check(await ui(() => document.getElementById('stage').classList.contains('show-overlay')), 'index: original logo overlay toggles on');
    const overlayLoaded = await ui(() => {
      const img = document.querySelector('.stage img.overlay');
      return img.complete && img.naturalWidth > 0;
    });
    check(overlayLoaded, 'index: overlay image ../SVG/oqtopus-normal_symbol.svg loads');
    await p2.waitForTimeout(500);
    await p2.screenshot({ path: join(OUT, '08b-index-dark-turn-overlay.png') });
    console.log('  wrote captures/08-index.png, 08b-index-dark-turn-overlay.png');
    await p2.close();
  }

  results.failures = failures;
  await writeFile(join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close();
  await srv.close();
  if (failures.length) {
    console.error(`\n${failures.length} check(s) FAILED:`);
    failures.forEach((f) => console.error(`  - ${f}`));
    process.exit(1);
  }
  console.log('\nAll capture checks passed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
