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

function dashboard(name, html) {
  const dir = join(root, name);
  mkdirSync(join(dir, 'media', 't1'), { recursive: true });
  writeFileSync(join(dir, 'media', 't1', 'video-1.webm'), VIDEO);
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
