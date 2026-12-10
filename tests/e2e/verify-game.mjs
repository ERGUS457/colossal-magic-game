import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import puppeteer from 'puppeteer-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const PREVIEW_PORT = 4173;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const CHROMIUM_PATH = '/data/data/com.termux/files/usr/bin/chromium-browser';
const LAVAPIPE_ICD_PATH = '/data/data/com.termux/files/usr/share/vulkan/icd.d/lvp_icd.aarch64.json';
const USE_LAVAPIPE = fs.existsSync(LAVAPIPE_ICD_PATH);
const CHROMIUM_ARGS = USE_LAVAPIPE
  ? [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=vulkan',
      '--enable-features=Vulkan',
      '--ignore-gpu-blocklist',
    ]
  : [
      '--headless=new',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--enable-unsafe-swiftshader',
    ];
const CHROMIUM_ENV = USE_LAVAPIPE
  ? { ...process.env, VK_ICD_FILENAMES: LAVAPIPE_ICD_PATH }
  : process.env;

const SCREENSHOT_DIR =
  process.env.E2E_SCREENSHOT_DIR ||
  '/data/data/com.termux/files/home/.gemini/antigravity-cli/brain/cb5c7f78-a224-47cc-a0e7-919af7509940/scratch/teamwork_tmp/e2e_screenshots';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Pure-Node PNG pixel variance inspector using zlib.inflateSync.
 * Verifies the screenshot is not blank/uniform (>5% non-uniform pixels).
 */
function inspectPngPixelVariance(pngBuffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (pngBuffer.length < 33 || !pngBuffer.subarray(0, 8).equals(sig)) {
    throw new Error('Invalid PNG signature in screenshot buffer');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset + 8 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) break;

    if (type === 'IHDR') {
      width = pngBuffer.readUInt32BE(dataStart);
      height = pngBuffer.readUInt32BE(dataStart + 4);
      bitDepth = pngBuffer[dataStart + 8];
      colorType = pngBuffer[dataStart + 9];
      interlace = pngBuffer[dataStart + 12];
    } else if (type === 'IDAT') {
      idatChunks.push(pngBuffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  assert(width > 0 && height > 0, `Invalid PNG dimensions ${width}x${height}`);
  assert(bitDepth === 8, `Unsupported PNG bitDepth=${bitDepth}`);
  assert(interlace === 0, `Unsupported interlaced PNG`);
  assert(colorType === 2 || colorType === 6, `Unsupported PNG colorType=${colorType}`);

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const raw = Buffer.alloc(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = inflated[inPos++];
    const rowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const val = inflated[inPos++];
      const a = x >= bpp ? raw[rowStart + x - bpp] : 0;
      const b = y > 0 ? raw[prevRowStart + x] : 0;
      const c = y > 0 && x >= bpp ? raw[prevRowStart + x - bpp] : 0;

      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;

      raw[rowStart + x] = recon;
    }
  }

  // Sample grid across the full viewport (every 4th pixel on X and Y)
  const step = 4;
  const samples = [];
  const bucketCounts = new Map();
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let y = 0; y < height; y += step) {
    const rowStart = y * stride;
    for (let x = 0; x < width; x += step) {
      const idx = rowStart + x * bpp;
      const r = raw[idx];
      const g = raw[idx + 1];
      const b = raw[idx + 2];
      samples.push([r, g, b]);
      sumR += r;
      sumG += g;
      sumB += b;
      const bucket = `${r >> 4},${g >> 4},${b >> 4}`;
      bucketCounts.set(bucket, (bucketCounts.get(bucket) || 0) + 1);
    }
  }

  const totalSamples = samples.length;
  const meanR = sumR / totalSamples;
  const meanG = sumG / totalSamples;
  const meanB = sumB / totalSamples;

  let dominantKey = '';
  let dominantCount = 0;
  for (const [k, count] of bucketCounts.entries()) {
    if (count > dominantCount) {
      dominantCount = count;
      dominantKey = k;
    }
  }
  const [domR, domG, domB] = dominantKey.split(',').map((v) => (Number(v) << 4) + 8);

  let nonUniformCount = 0;
  let sqDiffSum = 0;
  for (let i = 0; i < totalSamples; i++) {
    const [r, g, b] = samples[i];
    const distFromDom = Math.abs(r - domR) + Math.abs(g - domG) + Math.abs(b - domB);
    if (distFromDom > 24) {
      nonUniformCount++;
    }
    const dr = r - meanR;
    const dg = g - meanG;
    const db = b - meanB;
    sqDiffSum += (dr * dr + dg * dg + db * db) / 3;
  }

  const nonUniformRatio = nonUniformCount / totalSamples;
  const stdDev = Math.sqrt(sqDiffSum / totalSamples);
  return {
    width,
    height,
    totalSamples,
    nonUniformRatio: Number(nonUniformRatio.toFixed(4)),
    stdDev: Number(stdDev.toFixed(2)),
    distinctColorBuckets: bucketCounts.size,
  };
}

async function captureAndVerifyScreenshot(page, filename, minNonUniformRatio = 0.05) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const outPath = path.join(SCREENSHOT_DIR, filename);
  const buffer = await page.screenshot({ type: 'png' });
  fs.writeFileSync(outPath, buffer);
  const stats = inspectPngPixelVariance(buffer);
  assert(
    stats.nonUniformRatio > minNonUniformRatio && stats.distinctColorBuckets >= 8,
    `Screenshot ${filename} appears blank or low-variance: ${JSON.stringify(stats)}`,
  );
  return { path: outPath, stats };
}

async function waitForServer(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

async function waitForCondition(fn, timeoutMs = 10000, pollMs = 80, label = 'condition') {
  const start = Date.now();
  let lastVal = null;
  while (Date.now() - start < timeoutMs) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await sleep(pollMs);
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

async function getGameState(page) {
  return page.evaluate(() => window.__GAME_STATE__ ?? null);
}

async function assertPhaseOverlays(page, expectedPhase) {
  const status = await page.evaluate(() => {
    const inspect = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return { exists: false, display: 'missing', visibility: 'missing' };
      const cs = getComputedStyle(el);
      return { exists: true, display: cs.display, visibility: cs.visibility };
    };
    return {
      title: inspect('[data-testid="title-overlay"]'),
      combat: inspect('[data-testid="combat-hud"]'),
      modal: inspect('[data-testid="phase-modal"]'),
    };
  });

  assert(status.title.exists, 'Missing [data-testid="title-overlay"]');
  assert(status.combat.exists, 'Missing [data-testid="combat-hud"]');
  assert(status.modal.exists, 'Missing [data-testid="phase-modal"]');

  if (expectedPhase === 'title') {
    assert(
      status.title.display !== 'none' && status.title.visibility !== 'hidden',
      `Expected title-overlay visible on 'title', got ${JSON.stringify(status.title)}`,
    );
    assert(
      status.combat.display === 'none',
      `Expected combat-hud display==='none' on 'title', got ${JSON.stringify(status.combat)}`,
    );
    assert(
      status.modal.display === 'none',
      `Expected phase-modal display==='none' on 'title', got ${JSON.stringify(status.modal)}`,
    );
  } else if (expectedPhase === 'playing') {
    assert(
      status.title.display === 'none',
      `Expected title-overlay display==='none' on 'playing', got ${JSON.stringify(status.title)}`,
    );
    assert(
      status.combat.display !== 'none' && status.combat.visibility !== 'hidden',
      `Expected combat-hud visible on 'playing', got ${JSON.stringify(status.combat)}`,
    );
    assert(
      status.modal.display === 'none',
      `Expected phase-modal display==='none' on 'playing', got ${JSON.stringify(status.modal)}`,
    );
  } else {
    assert(
      status.title.display === 'none',
      `Expected title-overlay display==='none' on '${expectedPhase}', got ${JSON.stringify(status.title)}`,
    );
    assert(
      status.modal.display !== 'none' && status.modal.visibility !== 'hidden',
      `Expected phase-modal visible on '${expectedPhase}', got ${JSON.stringify(status.modal)}`,
    );
  }
}

async function clickBySelectorsOrText(page, selectors, textPatterns = []) {
  const target = await page.evaluate(
    ({ selectors: sels, patterns }) => {
      const findMatch = () => {
        for (const sel of sels) {
          const el = document.querySelector(sel);
          if (el) return { el, matched: sel };
        }
        if (patterns.length > 0) {
          const candidates = Array.from(document.querySelectorAll('button, [role="button"], .card'));
          for (const pat of patterns) {
            const re = new RegExp(pat, 'i');
            const match = candidates.find((el) => re.test(el.textContent || ''));
            if (match) return { el: match, matched: `text:${pat}` };
          }
        }
        return null;
      };

      const found = findMatch();
      if (!found) return { ok: false, reason: 'not_found' };

      const { el, matched } = found;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
        return {
          ok: false,
          reason: `not_interactable (display=${cs.display}, visibility=${cs.visibility}, pointerEvents=${cs.pointerEvents})`,
          matched,
        };
      }

      el.scrollIntoView?.({ block: 'center', inline: 'center' });
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return { ok: false, reason: `zero_rect (${rect.width}x${rect.height})`, matched };
      }

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || (hit !== el && !el.contains(hit))) {
        const hitDesc = hit
          ? `${hit.tagName.toLowerCase()}.${String(hit.className || '').replace(/\s+/g, '.')}[data-testid=${hit.getAttribute('data-testid') || ''}]`
          : 'null';
        return {
          ok: false,
          reason: `obscured at (${cx.toFixed(1)}, ${cy.toFixed(1)}) by ${hitDesc}`,
          matched,
        };
      }

      return { ok: true, matched, cx, cy };
    },
    { selectors, patterns: textPatterns },
  );

  if (!target.ok) {
    throw new Error(
      `Pointer click failed for selectors=${JSON.stringify(selectors)} (${target.matched || 'none'}): ${target.reason}`,
    );
  }

  await page.mouse.click(target.cx, target.cy);
  return target.matched;
}

async function selectStageAndGiant(page, stageId, giantId, stageText, giantText) {
  await clickBySelectorsOrText(
    page,
    [`[data-testid="stage-card-${stageId}"]`, `[data-stage-id="${stageId}"]`, `[data-stage="${stageId}"]`],
    [stageText],
  );
  await clickBySelectorsOrText(
    page,
    [`[data-testid="giant-card-${giantId}"]`, `[data-giant-id="${giantId}"]`, `[data-giant="${giantId}"]`],
    [giantText],
  );
  await clickBySelectorsOrText(
    page,
    ['[data-testid="enter-battle-btn"]', '[data-action="start-battle"]', '[data-action="enter-battle"]'],
    ['enter battle', 'start battle'],
  );

  await waitForCondition(
    async () => {
      const s = await getGameState(page);
      return s && s.phase === 'playing' && s.stageId === stageId && s.giantId === giantId && s.giant;
    },
    10000,
    80,
    `playing state (${stageId} + ${giantId})`,
  );
  await assertPhaseOverlays(page, 'playing');
}

async function returnToTitle(page) {
  const state = await getGameState(page);
  if (state?.phase === 'title') {
    await assertPhaseOverlays(page, 'title');
    return;
  }

  if (state?.phase === 'playing') {
    let pauseClicked = false;
    try {
      await clickBySelectorsOrText(page, ['[data-testid="toggle-pause-btn"]', '[data-action="pause"]'], ['pause']);
      pauseClicked = true;
    } catch {
      pauseClicked = false;
    }
    if (!pauseClicked) {
      await page.keyboard.press('Escape');
    }
    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && (s.phase === 'paused' || s.phase === 'title' || s.phase === 'victory' || s.phase === 'defeat');
      },
      5000,
      60,
      'paused state',
    );
  }

  const afterPause = await getGameState(page);
  if (afterPause?.phase !== 'title') {
    await assertPhaseOverlays(page, afterPause?.phase || 'paused');

    await clickBySelectorsOrText(
      page,
      ['[data-testid="modal-title-btn"]', '[data-action="return-title"]', '[data-action="title"]', '[data-phase="title"]'],
      ['return to title', 'back to title', 'title screen'],
    );
    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.phase === 'title';
      },
      6000,
      60,
      'title phase',
    );
    await assertPhaseOverlays(page, 'title');
  }
}

async function pollVfxDuringWindow(page, durationMs, intervalMs = 60) {
  let maxActiveEffects = 0;
  let maxActiveMagicCircles = 0;
  let maxActiveProjectiles = 0;
  let maxActiveParticles = 0;
  const end = Date.now() + durationMs;
  while (Date.now() < end) {
    const s = await getGameState(page);
    if (s?.vfx) {
      maxActiveEffects = Math.max(maxActiveEffects, s.vfx.activeEffects || 0);
      maxActiveMagicCircles = Math.max(maxActiveMagicCircles, s.vfx.activeMagicCircles || 0);
      maxActiveProjectiles = Math.max(maxActiveProjectiles, s.vfx.activeProjectiles || 0);
      maxActiveParticles = Math.max(maxActiveParticles, s.vfx.activeParticles || 0);
    }
    await sleep(intervalMs);
  }
  return {
    maxActiveEffects,
    maxActiveMagicCircles,
    maxActiveProjectiles,
    maxActiveParticles,
  };
}

async function run() {
  const viteBin = path.join(ROOT_DIR, 'node_modules/vite/bin/vite.js');
  assert(fs.existsSync(viteBin), `Vite binary not found at ${viteBin}`);
  assert(fs.existsSync(CHROMIUM_PATH), `Chromium binary not found at ${CHROMIUM_PATH}`);

  const previewLogs = [];
  const previewProc = spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', String(PREVIEW_PORT), '--strictPort'],
    {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  previewProc.stdout.on('data', (d) => previewLogs.push(d.toString()));
  previewProc.stderr.on('data', (d) => previewLogs.push(d.toString()));

  let browser = null;

  try {
    await waitForServer(PREVIEW_URL, 20000);

    browser = await puppeteer.launch({
      executablePath: CHROMIUM_PATH,
      headless: true,
      args: CHROMIUM_ARGS,
      env: CHROMIUM_ENV,
      defaultViewport: { width: 1280, height: 800 },
    });

    const page = await browser.newPage();
    page.setDefaultTimeout(12000);

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];
    const httpErrors = [];

    await page.evaluateOnNewDocument(() => {
      window.__E2E_WEBGL_CONTEXT_LOST__ = 0;
      window.addEventListener(
        'webglcontextlost',
        () => {
          window.__E2E_WEBGL_CONTEXT_LOST__ = (window.__E2E_WEBGL_CONTEXT_LOST__ || 0) + 1;
        },
        true,
      );
    });

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.url()} (${req.failure()?.errorText || 'failed'})`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        httpErrors.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto(PREVIEW_URL, { waitUntil: 'domcontentloaded' });

    // 1. Verify initial boot & Title Screen
    const initialState = await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.webglRenderer ? s : null;
      },
      12000,
      100,
      'window.__GAME_STATE__ with webglRenderer',
    );

    assert(initialState.phase === 'title', `Expected phase='title', got '${initialState.phase}'`);
    assert(
      typeof initialState.webglRenderer === 'string' && initialState.webglRenderer.trim().length > 0,
      'Expected non-empty webglRenderer',
    );
    assert(initialState.errorCount === 0, `Initial errorCount=${initialState.errorCount}`);

    await assertPhaseOverlays(page, 'title');

    // Verify all 3 stage cards and 3 giant cards are visible and no horizontal overflow
    const titleLayout = await page.evaluate(() => {
      const stages = ['citadel', 'caldera', 'glacier'];
      const giants = ['stone_titan', 'inferno_colossus', 'astral_archon'];
      const isVisible = (el) => {
        if (!el) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      const titleOverlayVisible = isVisible(document.querySelector('[data-testid="title-overlay"]'));
      const enterBattleVisible = isVisible(document.querySelector('[data-testid="enter-battle-btn"]'));
      const stageVisible = stages.every(
        (id) =>
          isVisible(document.querySelector(`[data-testid="stage-card-${id}"]`)) ||
          isVisible(document.querySelector(`[data-stage-id="${id}"]`)) ||
          isVisible(document.querySelector(`[data-stage="${id}"]`)),
      );
      const giantVisible = giants.every(
        (id) =>
          isVisible(document.querySelector(`[data-testid="giant-card-${id}"]`)) ||
          isVisible(document.querySelector(`[data-giant-id="${id}"]`)) ||
          isVisible(document.querySelector(`[data-giant="${id}"]`)),
      );
      return {
        titleOverlayVisible,
        enterBattleVisible,
        stageVisible,
        giantVisible,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      };
    });

    assert(titleLayout.titleOverlayVisible, 'Title overlay [data-testid="title-overlay"] is not visible');
    assert(titleLayout.enterBattleVisible, 'Enter Battle button [data-testid="enter-battle-btn"] is not visible');
    assert(titleLayout.stageVisible, 'Not all 3 stage selection cards are visible on title screen');
    assert(titleLayout.giantVisible, 'Not all 3 giant selection cards are visible on title screen');
    assert(
      titleLayout.scrollWidth <= titleLayout.innerWidth,
      `Horizontal overflow detected: scrollWidth=${titleLayout.scrollWidth} > innerWidth=${titleLayout.innerWidth}`,
    );

    await sleep(300);
    const titleShot = await captureAndVerifyScreenshot(page, '01-title-screen.png');

    // 2. Stage 1: Citadel + Iron-Stone Titan
    await selectStageAndGiant(page, 'citadel', 'stone_titan', 'Ruined Citadel', 'Iron-Stone Titan');
    await sleep(450);

    const combatHudVisible = await page.evaluate(() => {
      const hud = document.querySelector('[data-testid="combat-hud"]');
      const flightBtn = document.querySelector('[data-testid="toggle-flight-btn"]');
      const lockOnBtn = document.querySelector('[data-testid="toggle-lockon-btn"]');
      if (!hud || !flightBtn || !lockOnBtn) return false;
      const hudCs = getComputedStyle(hud);
      return hudCs.display !== 'none' && hudCs.visibility !== 'hidden';
    });
    assert(combatHudVisible, 'Combat HUD [data-testid="combat-hud"] or flight/lockon buttons missing/hidden in playing phase');

    const stage1Shot = await captureAndVerifyScreenshot(page, '02-stage1-citadel.png');

    // Verify lock-on is active or toggle if needed so casts track the giant
    const preCastState = await getGameState(page);
    if (!preCastState.lockedOn) {
      await clickBySelectorsOrText(
        page,
        ['[data-testid="toggle-lockon-btn"]'],
        ['lock-on', 'lock on'],
      );
      await sleep(100);
    }

    // Trigger Flight (F), verify HUD flight toggle works too, Flash Step (ShiftLeft), and Reflective Mana Barrier (V)
    await page.keyboard.press('KeyF');
    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.player.isFlying === true;
      },
      2500,
      40,
      'player.isFlying=true after pressing F',
    );
    await clickBySelectorsOrText(page, ['[data-testid="toggle-flight-btn"]'], ['flight', 'fly']);
    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.player.isFlying === false;
      },
      2500,
      40,
      'player.isFlying=false after clicking toggle-flight-btn',
    );

    await page.keyboard.press('ShiftLeft');
    const dashObserved = await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && (s.player.isDashing || s.player.invulnRemaining > 0 || s.player.stamina < s.player.maxStamina);
      },
      2500,
      30,
      'Flash Step dash activation',
    );
    assert(Boolean(dashObserved), 'Flash Step dash did not activate');
    await sleep(260);

    await page.keyboard.down('KeyV');
    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.player.isBlocking === true;
      },
      2500,
      40,
      'player.isBlocking=true while holding V',
    );
    await page.keyboard.up('KeyV');
    await sleep(120);

    // Cast Spell 1 (Jet Lance) via keyboard '1'
    await page.keyboard.press('Digit1');
    const vfx1 = await pollVfxDuringWindow(page, 260, 40);

    // Cast Spell 2 (Hyper Thermal Plasma Ball) via keyboard '2' and capture mid-flight/detonation VFX
    await page.keyboard.press('Digit2');
    await sleep(180);
    const plasmaShot = await captureAndVerifyScreenshot(page, '03-stage1-plasma-vfx.png');
    const vfx2 = await pollVfxDuringWindow(page, 650, 50);

    // Cast Spell 3 (Grand Disintegration Cannon) via keyboard '3'
    await page.keyboard.press('Digit3');
    await sleep(220);
    const beamShot = await captureAndVerifyScreenshot(page, '04-stage1-beam-vfx.png');
    const vfx3 = await pollVfxDuringWindow(page, 1200, 70);

    // Cast Spell 4 (Astral Starfall Barrage) via keyboard '4'
    await page.keyboard.press('Digit4');
    await sleep(280);
    const starfallShot = await captureAndVerifyScreenshot(page, '05-stage1-starfall-vfx.png');
    const vfx4 = await pollVfxDuringWindow(page, 1600, 70);

    // Also test clicking HUD spell button for Jet Lance (if battle is still active)
    const beforeHudClick = await getGameState(page);
    if (beforeHudClick?.phase === 'playing') {
      await clickBySelectorsOrText(
        page,
        ['[data-testid="spell-btn-jet_lance"]', '[data-spell-id="jet_lance"]', '[data-spell="jet_lance"]', '[data-hotkey="1"]'],
        ['Jet Lance'],
      );
      await sleep(250);
    }

    const stage1End = await getGameState(page);
    const peakEffects = Math.max(
      vfx1.maxActiveEffects,
      vfx2.maxActiveEffects,
      vfx3.maxActiveEffects,
      vfx4.maxActiveEffects,
    );
    const peakMagicCircles = Math.max(
      vfx1.maxActiveMagicCircles,
      vfx2.maxActiveMagicCircles,
      vfx3.maxActiveMagicCircles,
      vfx4.maxActiveMagicCircles,
    );

    assert(
      peakEffects > 0 || peakMagicCircles > 0,
      `Expected active 3D VFX during spell casts (effects=${peakEffects}, circles=${peakMagicCircles})`,
    );
    assert(stage1End.spellsCastCount >= 4, `Expected spellsCastCount >= 4, got ${stage1End.spellsCastCount}`);
    assert(stage1End.totalDamageDealt > 0, `Expected totalDamageDealt > 0, got ${stage1End.totalDamageDealt}`);
    assert(
      stage1End.giant && stage1End.giant.hp < stage1End.giant.maxHp,
      `Expected Stage 1 giant HP drop (${stage1End.giant?.hp} / ${stage1End.giant?.maxHp})`,
    );

    // 3. Stage 2: Caldera + Inferno Colossus
    await returnToTitle(page);
    await selectStageAndGiant(page, 'caldera', 'inferno_colossus', 'Ashen Volcanic', 'Inferno Colossus');
    await sleep(450);

    await page.keyboard.press('Digit1');
    await sleep(250);
    await page.keyboard.press('Digit2');
    await sleep(400);
    const stage2Shot = await captureAndVerifyScreenshot(page, '06-stage2-caldera.png');

    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.giant && s.giant.hp < s.giant.maxHp;
      },
      12000,
      100,
      'Stage 2 giant HP drop',
    );

    const stage2End = await getGameState(page);
    assert(stage2End.stageId === 'caldera', `Expected stageId='caldera', got '${stage2End.stageId}'`);
    assert(
      stage2End.giantId === 'inferno_colossus',
      `Expected giantId='inferno_colossus', got '${stage2End.giantId}'`,
    );
    assert(
      stage2End.giant && stage2End.giant.hp < stage2End.giant.maxHp,
      `Expected Stage 2 giant HP drop (${stage2End.giant?.hp} / ${stage2End.giant?.maxHp})`,
    );

    // 4. Stage 3: Glacier + Astral Runic Archon
    await returnToTitle(page);
    await selectStageAndGiant(page, 'glacier', 'astral_archon', 'Astral Glacier', 'Astral Runic Archon');
    await sleep(450);

    await page.keyboard.press('Digit1');
    await sleep(250);
    await page.keyboard.press('Digit3');
    await sleep(450);
    const stage3Shot = await captureAndVerifyScreenshot(page, '07-stage3-glacier.png');

    await waitForCondition(
      async () => {
        const s = await getGameState(page);
        return s && s.giant && s.giant.hp < s.giant.maxHp;
      },
      12000,
      100,
      'Stage 3 giant HP drop',
    );

    const stage3End = await getGameState(page);
    assert(stage3End.stageId === 'glacier', `Expected stageId='glacier', got '${stage3End.stageId}'`);
    assert(
      stage3End.giantId === 'astral_archon',
      `Expected giantId='astral_archon', got '${stage3End.giantId}'`,
    );
    assert(
      stage3End.giant && stage3End.giant.hp < stage3End.giant.maxHp,
      `Expected Stage 3 giant HP drop (${stage3End.giant?.hp} / ${stage3End.giant?.maxHp})`,
    );

    const webglContextLostCount = await page.evaluate(() => window.__E2E_WEBGL_CONTEXT_LOST__ || 0);
    assert(stage3End.errorCount === 0, `Expected errorCount === 0, got ${stage3End.errorCount}`);
    assert(
      consoleErrors.length === 0,
      `Console errors detected: ${JSON.stringify(consoleErrors)}; httpErrors=${JSON.stringify(httpErrors)}`,
    );
    assert(pageErrors.length === 0, `Uncaught page errors detected: ${JSON.stringify(pageErrors)}`);
    assert(webglContextLostCount === 0, `WebGL context lost count=${webglContextLostCount}`);

    const summary = {
      status: 'PASS',
      webglRenderer: initialState.webglRenderer,
      errors: {
        consoleErrors: consoleErrors.length,
        pageErrors: pageErrors.length,
        webglContextLost: webglContextLostCount,
        telemetryErrorCount: stage3End.errorCount,
        failedRequests: failedRequests.length,
      },
      stage1: {
        stageId: stage1End.stageId,
        giantId: stage1End.giantId,
        spellsCastCount: stage1End.spellsCastCount,
        totalDamageDealt: stage1End.totalDamageDealt,
        giantHp: stage1End.giant.hp,
        giantMaxHp: stage1End.giant.maxHp,
        peakActiveEffects: peakEffects,
        peakActiveMagicCircles: peakMagicCircles,
      },
      stage2: {
        stageId: stage2End.stageId,
        giantId: stage2End.giantId,
        totalDamageDealt: stage2End.totalDamageDealt,
        giantHp: stage2End.giant.hp,
        giantMaxHp: stage2End.giant.maxHp,
      },
      stage3: {
        stageId: stage3End.stageId,
        giantId: stage3End.giantId,
        totalDamageDealt: stage3End.totalDamageDealt,
        giantHp: stage3End.giant.hp,
        giantMaxHp: stage3End.giant.maxHp,
      },
      screenshots: {
        title: titleShot,
        stage1: stage1Shot,
        plasmaVfx: plasmaShot,
        beamVfx: beamShot,
        starfallVfx: starfallShot,
        stage2: stage2Shot,
        stage3: stage3Shot,
      },
    };

    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    console.error('E2E verification failed:', err);
    if (previewLogs.length > 0) {
      console.error('Preview logs:\n' + previewLogs.join(''));
    }
    process.exitCode = 1;
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (!previewProc.killed) {
      previewProc.kill('SIGTERM');
      await sleep(300);
      if (previewProc.exitCode === null) {
        previewProc.kill('SIGKILL');
      }
    }
  }
}

run();
