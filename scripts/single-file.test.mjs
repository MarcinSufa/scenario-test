import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const script = fileURLToPath(new URL('./single-file.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'single-file-'));
after(() => rmSync(root, { recursive: true, force: true }));

const VIDEO = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
const IMAGE = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c636001000000050001a5f645400000000049454e44ae426082', 'hex');

function dashboard(name, html, video = VIDEO) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'media', 't1'), { recursive: true });
  writeFileSync(join(dir, 'media', 't1', 'video-1.webm'), video);
  writeFileSync(join(dir, 'media', 't1', 'cart-checkpoint-1.png'), IMAGE);
  writeFileSync(join(dir, 'index.html'), html);
  return dir;
}

const PAGE = [
  '<script>function late() { window.lateSawBlob = document.querySelector("video").dataset.src.startsWith("blob:"); }</script>',
  '<video preload="none" controls data-src="media/t1/video-1.webm"></video>',
  '<a href="media/t1/video-1.webm">Open video file</a>',
  '<a href="media/t1/cart-checkpoint-1.png"><img loading="lazy" src="media/t1/cart-checkpoint-1.png" alt="Cart"></a>',
  '<script type="application/json">{"video":"media/t1/video-1.webm"}</script>',
  '<script>late()</script>',
].join('\n');

const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('each media file is embedded once, every reference to it points at that copy, and the page itself is left as it was', () => {
  const dir = dashboard('ok', PAGE);
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /report\.html/);
  const html = readFileSync(join(dir, 'report.html'), 'utf8');
  assert.doesNotMatch(html, /(src|href|data-src)="media\//);
  assert.equal(html.split(VIDEO.toString('base64')).length - 1, 1);
  assert.equal(html.split(IMAGE.toString('base64')).length - 1, 1);
  assert.ok(html.includes('{"video":"media/t1/video-1.webm"}'), 'text that only names a file is left alone');
  assert.ok(html.indexOf('<script>late()</script>') > html.indexOf('id="scenario-test-media"'), 'the media is restored before the page script runs');
  assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), PAGE);
});

test('in a browser the embedded files show and play, and links to them download under the file name', async () => {
  const { chromium } = await import('@playwright/test');
  const dir = dashboard('browser', PAGE);
  assert.equal(run(dir).status, 0);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(join(dir, 'report.html')).href);
    const seen = await page.evaluate(async () => {
      const img = document.querySelector('img');
      await img.decode().catch(() => {});
      const body = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
      const links = [...document.querySelectorAll('a')].map((a) => ({ href: a.href.slice(0, 5), download: a.getAttribute('download') }));
      return { width: img.naturalWidth, video: [...(await body(document.querySelector('video').dataset.src))], links, late: window.lateSawBlob };
    });
    assert.ok(seen.width > 0, 'the embedded image did not load');
    assert.deepEqual(seen.video, [...VIDEO]);
    assert.deepEqual(seen.links, [{ href: 'blob:', download: 'video-1.webm' }, { href: 'blob:', download: 'cart-checkpoint-1.png' }]);
    assert.equal(seen.late, true, 'the page script ran before the media was restored');
  } finally {
    await browser.close();
  }
});

test('--out writes the single file where asked', () => {
  const dir = dashboard('out', PAGE);
  const out = join(root, 'PROJ-1-report.html');
  const r = run(dir, '--out', out);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(readFileSync(out, 'utf8').includes(VIDEO.toString('base64')));
});

test('a referenced file that is missing stops the build and names it, so no report goes out without its evidence', () => {
  const dir = dashboard('missing', `${PAGE}\n<img src="media/t2/image-1.png">`);
  const r = run(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /media\/t2\/image-1\.png/);
  assert.throws(() => readFileSync(join(dir, 'report.html')));
});

test('a reference that climbs out of the dashboard folder is refused', () => {
  const dir = dashboard('escape', '<img src="media/../../secret.png">');
  writeFileSync(join(root, 'secret.png'), IMAGE);
  const r = run(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /outside/);
});

// GitHub shows an HTML pull request artifact under this policy, with the page inserted as markup, so its own
// <script> tags never run; inline event handlers do. Measured on viewscreen.githubusercontent.com, 2026-12-16.
const VIEWER_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src 'none'; connect-src 'none'; worker-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

async function open(browser, dir, where) {
  const page = await browser.newPage();
  if (where === 'file') {
    await page.goto(pathToFileURL(join(dir, 'report.html')).href);
    return page;
  }
  await page.route('https://viewer.test/', (route) => route.fulfill({ contentType: 'text/html', headers: { 'content-security-policy': VIEWER_CSP }, body: '<!DOCTYPE html><html></html>' }));
  await page.goto('https://viewer.test/');
  await page.evaluate((html) => { document.documentElement.innerHTML = html.replace(/^<!DOCTYPE html>/i, ''); }, readFileSync(join(dir, 'report.html'), 'utf8'));
  return page;
}

const COUNTED = `${PAGE}\n<script>window.runs = (window.runs || 0) + 1</script>`;

for (const where of ['file', 'viewer']) {
  test(`in ${where === 'file' ? 'a browser' : "GitHub's artifact viewer"} the page scripts run exactly once and the screenshots show`, async () => {
    const { chromium } = await import('@playwright/test');
    const dir = dashboard(`once-${where}`, COUNTED);
    assert.equal(run(dir).status, 0);
    const browser = await chromium.launch();
    try {
      const page = await open(browser, dir, where);
      await page.waitForFunction(() => window.runs >= 1);
      await page.waitForTimeout(300);
      const seen = await page.evaluate(async () => {
        const img = document.querySelector('img[alt="Cart"]');
        await img.decode().catch(() => {});
        return { runs: window.runs, width: img.naturalWidth };
      });
      assert.deepEqual(seen, { runs: 1, width: 1 });
    } finally {
      await browser.close();
    }
  });
}

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const PLAYER_PAGE = [
  '<div class="vid"><div class="vid__frame"><video preload="none" controls data-src="media/t1/video-1.webm"></video><p class="vid__ph">Video</p></div></div>',
  '<script>window.ticks = 0; document.addEventListener("timeupdate", function () { window.ticks++ }, true);',
  'var v = document.querySelector("video"); v.src = v.dataset.src;</script>',
].join('\n');

function recording(codec) {
  const file = join(root, `clip-${codec}.webm`);
  // keyint 1000 gives one key frame, like the shrunk recordings, so seeking has to decode from the start.
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=10:duration=3', '-c:v', codec, '-g', '1000', '-b:v', '200k', '-deadline', 'realtime', file]);
  assert.equal(r.status, 0, String(r.stderr));
  return readFileSync(file);
}

for (const codec of ['libvpx-vp9', 'libvpx']) {
  test(`in GitHub's artifact viewer, where <video> is blocked, a ${codec === 'libvpx' ? 'VP8' : 'VP9'} recording plays, pauses and seeks on a canvas the page drives like the video`, { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, async () => {
    const { chromium } = await import('@playwright/test');
    const dir = dashboard(`player-${codec}`, PLAYER_PAGE, recording(codec));
    assert.equal(run(dir).status, 0);
    const browser = await chromium.launch();
    try {
      const page = await open(browser, dir, 'viewer');
      await page.waitForSelector('.vid__frame canvas');
      const picture = () => page.evaluate(() => document.querySelector('.vid__frame canvas').toDataURL());
      const at = async (s) => {
        await page.evaluate((t) => { document.querySelector('video').currentTime = t; }, s);
        await page.waitForTimeout(400);
        return picture();
      };
      const start = await at(0);
      const later = await at(2);
      assert.notEqual(later, start, 'seeking to 2 s shows another frame');
      assert.equal(await at(0), start, 'seeking back shows the first frame again');
      assert.equal(await page.evaluate(() => document.querySelector('video').currentTime), 0);
      const played = await page.evaluate(async () => {
        const v = document.querySelector('video');
        const ticks = window.ticks;
        await v.play();
        await new Promise((r) => setTimeout(r, 800));
        const during = { paused: v.paused, time: v.currentTime };
        v.pause();
        return { during, paused: v.paused, ticked: window.ticks > ticks, duration: v.duration };
      });
      assert.equal(played.during.paused, false);
      assert.ok(played.during.time > 0.4 && played.during.time < 1.6, `played to ${played.during.time} s in 0.8 s`);
      assert.equal(played.paused, true);
      assert.ok(played.ticked, 'the page hears timeupdate while it plays');
      assert.ok(Math.abs(played.duration - 2.9) < 0.2, `duration ${played.duration}`);
      assert.ok(await page.locator('.vid.has-src').count(), 'the placeholder text is hidden');
    } finally {
      await browser.close();
    }
  });
}

test('in a browser that plays the recording, the page keeps its own <video>', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, async () => {
  const { chromium } = await import('@playwright/test');
  const dir = dashboard('native', PLAYER_PAGE, recording('libvpx-vp9'));
  assert.equal(run(dir).status, 0);
  const browser = await chromium.launch();
  try {
    const page = await open(browser, dir, 'file');
    await page.waitForFunction(() => document.querySelector('video').readyState > 0);
    assert.equal(await page.locator('.vid__frame canvas').count(), 0);
  } finally {
    await browser.close();
  }
});

test('in the viewer a recording the page cannot decode says so in the video box instead of staying blank', async () => {
  const { chromium } = await import('@playwright/test');
  const dir = dashboard('broken', PLAYER_PAGE);
  assert.equal(run(dir).status, 0);
  const browser = await chromium.launch();
  try {
    const page = await open(browser, dir, 'viewer');
    await page.waitForFunction(() => /cannot play/.test(document.querySelector('.vid__ph').textContent));
    assert.equal(await page.locator('.vid__frame canvas').count(), 0);
  } finally {
    await browser.close();
  }
});
