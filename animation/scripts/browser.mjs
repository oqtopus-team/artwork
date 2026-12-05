// Launch Chromium through playwright-core, falling back to any browser build
// already cached in ~/Library/Caches/ms-playwright (or PLAYWRIGHT_BROWSERS_PATH)
// when the exact revision expected by this playwright-core is not installed.
import { readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform() === 'darwin') return join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (platform() === 'win32') return join(homedir(), 'AppData', 'Local', 'ms-playwright');
  return join(homedir(), '.cache', 'ms-playwright');
}

export async function findCachedChromium() {
  const cache = cacheDir();
  if (!existsSync(cache)) return undefined;
  const dirs = (await readdir(cache)).sort().reverse();
  const candidates = [];
  for (const d of dirs) {
    if (d.startsWith('chromium_headless_shell-')) {
      for (const sub of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac-x64', 'chrome-headless-shell-linux64']) {
        candidates.push(join(cache, d, sub, 'chrome-headless-shell'));
      }
    } else if (d.startsWith('chromium-')) {
      for (const sub of ['chrome-mac-arm64', 'chrome-mac', 'chrome-mac-x64']) {
        candidates.push(join(cache, d, sub, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'));
        candidates.push(join(cache, d, sub, 'Chromium.app', 'Contents', 'MacOS', 'Chromium'));
      }
      candidates.push(join(cache, d, 'chrome-linux', 'chrome'), join(cache, d, 'chrome-linux64', 'chrome'));
    }
  }
  return candidates.find((c) => existsSync(c));
}

export async function launch() {
  try {
    return await chromium.launch();
  } catch (err) {
    const executablePath = await findCachedChromium();
    if (!executablePath) throw err;
    console.log(`Using cached Chromium: ${executablePath}`);
    return chromium.launch({ executablePath });
  }
}
