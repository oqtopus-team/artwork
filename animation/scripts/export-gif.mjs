// Export seamless transparent animated GIF samples of every mode.
//
//   node scripts/export-gif.mjs                 # all modes → samples/
//   node scripts/export-gif.mjs idle swim       # selected modes
//   node scripts/export-gif.mjs --out /tmp/x --dither bayer --stats diff
//
// Pipeline (deterministic, no dropped frames):
//   1. Playwright renders OqtopusAnimator at exact timestamps t = i / fps for
//      i = 0 … duration·fps − 1 (the duplicate end frame t = duration is
//      excluded, so the GIF wraps cleanly into t = 0) with omitBackground.
//   2. ffmpeg two-pass palette: palettegen (reserve_transparent) →
//      paletteuse (alpha_threshold, dither) → GIF, loop forever.
//   3. Verification: the GIF is decoded back to RGBA and every frame is
//      compared with the thresholded source frame. Ghosting / trails show up
//      as alpha mismatches; fringes or halos show up as colour error on edge
//      pixels. Any ghosting fails the run (exit 1).
//   4. Temporary PNG frames are deleted.
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, stat, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './static-server.mjs';
import { launch } from './browser.mjs';
import { MODE_DURATIONS } from '../oqtopus-animator.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const OUT = resolve(opt('out', join(ROOT, 'samples')));
const SIZE = Number(opt('size', 400));
const DITHER = opt('dither', 'none'); // none | bayer | sierra2_4a ...
const STATS = opt('stats', 'full'); // full | diff | single
const GIFFLAGS = opt('gifflags', 'default'); // default | none
const ALPHA_THRESHOLD = Number(opt('alpha', 128));
const KEEP_FRAMES = args.includes('--keep-frames');
const modesArg = args.filter((a) => !a.startsWith('--'));

/** Frame rate per mode. Every duration × fps is an integer and 100/fps is a whole centisecond. */
const FPS = { showcase: 20, idle: 25, blink: 25, turn: 25, swim: 25, lookUp: 25, wave: 25, curious: 25, happy: 25, doze: 25 };
const MODES = modesArg.length ? modesArg : Object.keys(FPS);
/** samples/oqtopus-<name>.gif (lower-case, e.g. lookUp → oqtopus-lookup.gif). */
const gifName = (mode) => `oqtopus-${mode.toLowerCase()}.gif`;

function run(cmd, argv, { capture = false } = {}) {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, argv, { stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'] });
    const out = [];
    let err = '';
    if (capture) p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok(Buffer.concat(out)) : fail(new Error(`${cmd} exited ${code}\n${err.slice(-2000)}`))));
  });
}

// ---------------------------------------------------------------------------
// 1. Render frames
// ---------------------------------------------------------------------------

async function renderFrames(page, mode, fps, dir) {
  const count = Math.round(MODE_DURATIONS[mode] * fps);
  if (Math.abs(count - MODE_DURATIONS[mode] * fps) > 1e-9) throw new Error(`${mode}: duration × fps is not an integer`);
  await page.evaluate((mode) => window.__anim.pause().setMode(mode), mode);
  const stage = await page.$('#stage');
  for (let i = 0; i < count; i++) {
    // t = i / fps, i < count: t = duration is the next loop's t = 0.
    await page.evaluate((t) => window.__anim.setTime(t), i / fps);
    await stage.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.png`), omitBackground: true });
  }
  return count;
}

// ---------------------------------------------------------------------------
// 2. Encode
// ---------------------------------------------------------------------------

async function encode(dir, fps, file) {
  const dither = DITHER === 'none' ? 'dither=none' : DITHER === 'bayer' ? 'dither=bayer:bayer_scale=3' : `dither=${DITHER}`;
  const newPal = STATS === 'single' ? ':new=1' : '';
  const diffMode = STATS === 'diff' ? ':diff_mode=rectangle' : '';
  const vf =
    `split[a][b];` +
    `[a]palettegen=reserve_transparent=1:stats_mode=${STATS}:max_colors=256[p];` +
    `[b][p]paletteuse=alpha_threshold=${ALPHA_THRESHOLD}:${dither}${newPal}${diffMode}`;
  const argv = ['-y', '-v', 'error', '-framerate', String(fps), '-i', join(dir, 'f%04d.png'), '-filter_complex', vf];
  if (GIFFLAGS === 'none') argv.push('-gifflags', '0');
  argv.push('-loop', '0', file);
  await run('ffmpeg', argv);
}

// ---------------------------------------------------------------------------
// 3. Verify (decode GIF and compare with the thresholded sources)
// ---------------------------------------------------------------------------

async function decodeRGBA(input, extra = []) {
  return run('ffmpeg', ['-v', 'error', ...extra, '-i', input, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'], { capture: true });
}

/** Walk the GIF block structure: loop count, per-frame disposal, delay and transparency. */
function parseGifBlocks(buf) {
  if (buf.toString('latin1', 0, 6) !== 'GIF89a') throw new Error('not a GIF89a file');
  let i = 13;
  const lsdPacked = buf[10];
  if (lsdPacked & 0x80) i += 3 * (1 << ((lsdPacked & 7) + 1));
  const skipSubBlocks = () => {
    while (buf[i] !== 0) i += buf[i] + 1;
    i += 1;
  };
  let loop = null;
  let frames = 0;
  let transparentFlag = false;
  const disposals = new Set();
  const delays = new Set();
  while (i < buf.length) {
    const b = buf[i];
    if (b === 0x3b) break; // trailer
    if (b === 0x21) {
      const label = buf[i + 1];
      if (label === 0xf9) {
        const packed = buf[i + 3];
        disposals.add((packed >> 2) & 7);
        delays.add(buf.readUInt16LE(i + 4));
        if (packed & 1) transparentFlag = true;
        i += 2;
        skipSubBlocks();
      } else if (label === 0xff && buf.toString('latin1', i + 3, i + 14) === 'NETSCAPE2.0') {
        loop = buf.readUInt16LE(i + 16);
        i += 2;
        skipSubBlocks();
      } else {
        i += 2;
        skipSubBlocks();
      }
    } else if (b === 0x2c) {
      frames++;
      const packed = buf[i + 9];
      i += 10;
      if (packed & 0x80) i += 3 * (1 << ((packed & 7) + 1));
      i += 1; // LZW minimum code size
      skipSubBlocks();
    } else {
      throw new Error(`unexpected GIF block 0x${b.toString(16)} at ${i}`);
    }
  }
  return { loop, frames, transparentFlag, disposals: [...disposals], delays: [...delays] };
}

async function probe(file) {
  const out = await run(
    'ffprobe',
    ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,r_frame_rate,width,height', '-of', 'json', file],
    { capture: true },
  );
  const s = JSON.parse(out.toString()).streams[0];
  const gif = parseGifBlocks(await readFile(file));
  const { loop, disposals, transparentFlag, delays } = gif;
  return { frames: Number(s.nb_read_frames), width: s.width, height: s.height, loop, disposals, transparentFlag, delaysCs: delays, gifFrames: gif.frames };
}

async function verify(dir, file, count) {
  const px = SIZE * SIZE;
  const gif = await decodeRGBA(file);
  const src = await decodeRGBA(join(dir, 'f%04d.png'), ['-framerate', '25']);
  if (gif.length !== src.length) throw new Error(`decoded size mismatch ${gif.length} vs ${src.length}`);
  let ghostPx = 0;
  let ghostFrames = 0;
  let edgeErr = 0;
  let edgeN = 0;
  let edgeMax = 0;
  let fillErr = 0;
  let fillN = 0;
  let semiAlpha = 0;
  let transparentPx = 0;
  for (let f = 0; f < count; f++) {
    let frameGhost = 0;
    const o = f * px * 4;
    for (let i = 0; i < px; i++) {
      const k = o + i * 4;
      const sa = src[k + 3];
      const ga = gif[k + 3];
      if (ga !== 0 && ga !== 255) semiAlpha++;
      if (ga === 0) transparentPx++;
      const expectOpaque = sa >= ALPHA_THRESHOLD;
      if (expectOpaque !== ga > 0) {
        frameGhost++;
        continue;
      }
      if (!expectOpaque) continue;
      const e = Math.max(Math.abs(src[k] - gif[k]), Math.abs(src[k + 1] - gif[k + 1]), Math.abs(src[k + 2] - gif[k + 2]));
      if (sa < 255) {
        edgeErr += e;
        edgeN++;
        if (e > edgeMax) edgeMax = e;
      } else {
        fillErr += e;
        fillN++;
      }
    }
    ghostPx += frameGhost;
    if (frameGhost) ghostFrames++;
  }
  return {
    ghostPixels: ghostPx,
    ghostFrames,
    semiTransparentPixels: semiAlpha,
    transparentRatio: transparentPx / (px * count),
    edgeMeanErr: edgeN ? edgeErr / edgeN : 0,
    edgeMaxErr: edgeMax,
    fillMeanErr: fillN ? fillErr / fillN : 0,
  };
}

/**
 * Decode a GIF in Chromium (WebCodecs ImageDecoder composites frames exactly
 * like <img> does, including disposal) and write a contact sheet of sampled
 * frames over dark, light and checkerboard backgrounds plus a 4× nearest-
 * neighbour edge crop, to captures/gif-<mode>.png.
 */
async function browserSheet(browser, srvUrl, mode, file) {
  const page = await browser.newPage({ viewport: { width: 1800, height: 1200 } });
  await page.goto(`${srvUrl}/animation/index.html?capture=1`);
  const b64 = (await readFile(file)).toString('base64');
  const info = await page.evaluate(
    async ({ b64, mode }) => {
      document.head.querySelectorAll('style').forEach((s) => s.remove());
      document.body.innerHTML = '';
      Object.assign(document.body.style, { margin: '0', background: '#1c1c22', color: '#ddd', font: '13px ui-monospace, Menlo, monospace' });
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const dec = new ImageDecoder({ data: bytes, type: 'image/gif' });
      await dec.tracks.ready;
      const track = dec.tracks.selectedTrack;
      const n = track.frameCount;
      const frames = [];
      let semi = 0;
      const durations = new Set();
      for (let i = 0; i < n; i++) {
        const { image } = await dec.decode({ frameIndex: i });
        durations.add(image.duration);
        const cv = new OffscreenCanvas(image.displayWidth, image.displayHeight);
        const ctx = cv.getContext('2d');
        ctx.drawImage(image, 0, 0);
        image.close();
        const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
        for (let k = 3; k < d.length; k += 4) if (d[k] !== 0 && d[k] !== 255) semi++;
        frames.push(cv);
      }
      // 10 evenly spaced samples + the seam pair (last frame → first frame).
      const picks = [...Array(10)].map((_, k) => Math.round((k * n) / 10)).concat([n - 1, 0]);
      const bgs = [
        ['dark', '#14141a'],
        ['light', '#ffffff'],
        ['checker', null],
      ];
      const S = 150;
      const sheet = document.createElement('div');
      sheet.className = 'sheet';
      sheet.style.cssText = 'padding:14px;width:max-content';
      const h = document.createElement('div');
      h.style.cssText = 'color:#fff;font-size:15px;margin-bottom:10px';
      h.textContent = `${mode}.gif decoded by Chromium ImageDecoder: ${n} frames; columns = frames ${picks.join(', ')} (last two = loop seam ${n - 1} → 0)`;
      sheet.appendChild(h);
      const paint = (ctx, w, hgt, bg) => {
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, w, hgt);
        } else {
          for (let y = 0; y < hgt; y += 10) for (let x = 0; x < w; x += 10) {
            ctx.fillStyle = ((x + y) / 10) % 2 ? '#cfcfd6' : '#f5f5f7';
            ctx.fillRect(x, y, 10, 10);
          }
        }
      };
      for (const [name, bg] of bgs) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:6px';
        const lbl = document.createElement('div');
        lbl.style.width = '60px';
        lbl.textContent = name;
        row.appendChild(lbl);
        for (const fi of picks) {
          const c = document.createElement('canvas');
          c.width = c.height = S;
          const ctx = c.getContext('2d');
          paint(ctx, S, S, bg);
          ctx.drawImage(frames[fi], 0, 0, S, S);
          c.title = `frame ${fi}`;
          row.appendChild(c);
        }
        sheet.appendChild(row);
      }
      // 4x nearest-neighbour crops of an edge-rich region (head rim + tentacles).
      const zoomRow = document.createElement('div');
      zoomRow.style.cssText = 'display:flex;gap:10px;margin-top:8px;align-items:flex-start';
      const zl = document.createElement('div');
      zl.style.width = '60px';
      zl.style.fontSize = '11px';
      zl.textContent = '4× crop';
      zoomRow.appendChild(zl);
      // Pick the 80×80 window with the most outer (alpha) edge pixels.
      const mid = picks[5];
      const md = frames[mid].getContext('2d').getImageData(0, 0, frames[mid].width, frames[mid].height);
      const W = md.width;
      const A = (x, y) => md.data[(y * W + x) * 4 + 3];
      let best = { n: -1, x: 0, y: 0 };
      for (let y0 = 0; y0 + 80 <= md.height; y0 += 20) {
        for (let x0 = 0; x0 + 80 <= W; x0 += 20) {
          let edges = 0;
          for (let y = y0; y < y0 + 80; y++) for (let x = x0; x < x0 + 79; x++) if ((A(x, y) > 0) !== (A(x + 1, y) > 0)) edges++;
          if (edges > best.n) best = { n: edges, x: x0, y: y0 };
        }
      }
      zl.textContent = `4× crop f${mid} @${best.x},${best.y}`;
      for (const [, bg] of bgs) {
        const c = document.createElement('canvas');
        c.width = c.height = 320;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        paint(ctx, 320, 320, bg);
        ctx.drawImage(frames[mid], best.x, best.y, 80, 80, 0, 0, 320, 320);
        zoomRow.appendChild(c);
      }
      sheet.appendChild(zoomRow);
      document.body.appendChild(sheet);
      return { frameCount: n, semiTransparent: semi, durationsUs: [...durations] };
    },
    { b64, mode },
  );
  const capDir = join(ROOT, 'captures');
  await mkdir(capDir, { recursive: true });
  const shot = join(capDir, `gif-${mode}.png`);
  await (await page.$('.sheet')).screenshot({ path: shot });
  await page.close();
  return { ...info, sheet: shot };
}

// ---------------------------------------------------------------------------

async function main() {
  await mkdir(OUT, { recursive: true });
  const srv = await startServer();
  const browser = await launch();
  const page = await browser.newPage({ viewport: { width: SIZE + 40, height: SIZE + 40 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${srv.url}/animation/index.html?capture=1`);
  await page.evaluate(async (size) => {
    const { OqtopusAnimator } = await import('/animation/oqtopus-animator.js');
    document.head.querySelectorAll('style').forEach((s) => s.remove());
    document.body.innerHTML = '';
    document.documentElement.style.background = 'transparent';
    Object.assign(document.body.style, { margin: '0', background: 'transparent' });
    const stage = document.createElement('div');
    stage.id = 'stage';
    Object.assign(stage.style, { width: `${size}px`, height: `${size}px`, background: 'transparent' });
    document.body.appendChild(stage);
    window.__anim = new OqtopusAnimator(stage);
    window.__anim.svg.setAttribute('width', size);
    window.__anim.svg.setAttribute('height', size);
    window.__anim.svg.style.display = 'block';
  }, SIZE);

  const settings = `dither=${DITHER} stats_mode=${STATS} gifflags=${GIFFLAGS} alpha_threshold=${ALPHA_THRESHOLD}`;
  console.log(`GIF export → ${OUT}\n  ${SIZE}×${SIZE}, ${settings}`);
  const report = [];
  let failed = false;
  for (const mode of MODES) {
    const fps = FPS[mode];
    const dir = await mkdtemp(join(tmpdir(), `oqtopus-gif-${mode}-`));
    try {
      const t0 = Date.now();
      const count = await renderFrames(page, mode, fps, dir);
      const file = join(OUT, gifName(mode));
      await encode(dir, fps, file);
      const info = await probe(file);
      const v = await verify(dir, file, count);
      const size = (await stat(file)).size;
      const ok =
        v.ghostPixels === 0 &&
        info.frames === count &&
        info.gifFrames === count &&
        info.disposals.length === 1 &&
        info.disposals[0] === 2 &&
        info.delaysCs.length === 1 &&
        info.delaysCs[0] === 100 / fps &&
        info.loop === 0 &&
        info.transparentFlag &&
        info.width === SIZE &&
        v.semiTransparentPixels === 0;
      const chrome = await browserSheet(browser, srv.url, mode, file);
      const chromeOk = chrome.frameCount === count && chrome.semiTransparent === 0 && chrome.durationsUs.length === 1 && chrome.durationsUs[0] === 1e6 / fps;
      if (!ok || !chromeOk) failed = true;
      console.log(
        `       chromium: ${chrome.frameCount} frames, frame duration ${chrome.durationsUs.map((d) => d / 1000).join('/')} ms, ` +
          `semi-transparent px ${chrome.semiTransparent} → ${chromeOk ? 'OK' : 'FAIL'}; sheet captures/gif-${mode}.png`,
      );
      report.push({ mode, file, fps, ...info, size, ...v, ok });
      console.log(
        `  ${ok ? 'OK  ' : 'FAIL'} ${mode.padEnd(8)} ${String(count).padStart(3)} frames @${fps}fps (${MODE_DURATIONS[mode]}s) ` +
          `${(size / 1024).toFixed(0).padStart(5)} KiB  loop=${info.loop} disposal=${info.disposals.join('/')} delay=${info.delaysCs.join('/')}cs ` +
          `ghost px=${v.ghostPixels} edgeErr mean=${v.edgeMeanErr.toFixed(2)} max=${v.edgeMaxErr} fillErr=${v.fillMeanErr.toFixed(2)} ` +
          `(${((Date.now() - t0) / 1000).toFixed(1)}s)`,
      );
    } finally {
      if (KEEP_FRAMES) console.log(`    frames kept in ${dir}`);
      else await rm(dir, { recursive: true, force: true });
    }
  }
  await browser.close();
  await srv.close();
  if (errors.length) {
    console.error(`page errors:\n  ${errors.join('\n  ')}`);
    failed = true;
  }
  const leftovers = (await readdir(tmpdir())).filter((d) => d.startsWith('oqtopus-gif-'));
  if (!KEEP_FRAMES && leftovers.length) console.warn(`  note: stale temp dirs in ${tmpdir()}: ${leftovers.join(', ')}`);
  if (failed) {
    console.error('\nGIF export verification FAILED');
    process.exit(1);
  }
  console.log('\nAll GIFs verified: exact frame counts, infinite loop, binary transparency, zero ghost pixels.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
