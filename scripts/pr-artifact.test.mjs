import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markdownReport, publish } from './pr-artifact.mjs';

const script = fileURLToPath(new URL('./pr-artifact.mjs', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'pr-artifact-'));
after(() => rmSync(root, { recursive: true, force: true }));

const CARDS = [
  {
    id: 't1', title: 'saving keeps the heading @team <b>', project: null, outcome: 'failed', spec: 'tests/save.spec.ts:3',
    requirement: { id: 'R1', text: 'After saving, the heading says goodbye' }, expected: '"goodbye"', received: '"hello"',
    videos: ['media/t1/video-1.webm'], images: [{ name: 'Screen when step 2 failed', href: 'media/t1/image-1.png' }], checkpoints: [],
    steps: [{ n: 1, title: 'open the page', line: 4, passed: true }, { n: 2, title: 'expected: the heading says goodbye', line: 7, passed: false, hasError: true, errorGroup: 1 }],
  },
  {
    id: 't2', title: 'same pliers twice', project: 'main', outcome: 'failed', spec: 'tests/cart.spec.ts:9', requirement: null, expected: null, received: null,
    videos: ['media/t2/video-1.webm'], images: [{ name: 'Cart at checkpoint 1', href: 'media/t2/cart-checkpoint-1.png' }], steps: [],
    checkpoints: [{ n: 1, action: 'add pliers', expected: '$10.00', displayed: '$10.00', passed: true, differences: [] }, { n: 2, action: 'add pliers again', expected: '$20.00', displayed: '$10.00', passed: false, differences: ['quantity: expected 2, shown 1'] }],
  },
  { id: 't3', title: 'login works', project: null, outcome: 'passed', spec: 'tests/login.spec.ts:1', requirement: null, expected: null, received: null, videos: [], images: [], checkpoints: [], steps: [] },
];

const slot = (marker, content) => `<!--scenario-test:${marker}-->${content}<!--/scenario-test:${marker}-->`;
const CAUSE = `
    <div class="tabs__panel cause" role="tabpanel" id="t1-cause"><h3 class="h3 tabs__ph">Likely cause</h3>
      <p class="fix__lead">A hypothesis written after the red run. Nobody has checked it yet.</p>
      <p>The save handler resets the heading &amp; never reads the form.</p>
      <h4>Where to look</h4><ul><li><code>app/save.js:12</code></li></ul>
      <h4>How to check it</h4><p>Log the value in save.js.</p>
    </div>`;

function page(cards = CARDS, cause = CAUSE) {
  return [
    '<!DOCTYPE html><html><head><title>Test run</title></head><body>',
    slot('note t1 1', '<details class="cp__more"><summary class="cp__say">Opens the page with &lt;h1&gt; hello</summary><span class="cp__code">open the page</span></details>'),
    slot('note t1 2', '<span class="cp__say">expected: the heading says goodbye</span>'),
    slot('failure t1 2', '<span class="cp-err__say">The heading still says hello after saving.</span>'),
    slot('cause-panel t1', cause),
    '<video data-src="media/t1/video-1.webm"></video><img src="media/t1/image-1.png">',
    `<script type="application/json" id="scenario-test-cards">${JSON.stringify(cards).replace(/</g, '\\u003c')}</script>`,
    '</body></html>',
  ].join('\n');
}

const VIDEO = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
const IMAGE = Buffer.from('89504e470d0a1a0a', 'hex');

function dashboard(name, html = page()) {
  const dir = join(root, name);
  for (const t of ['t1', 't2']) mkdirSync(join(dir, 'media', t), { recursive: true });
  writeFileSync(join(dir, 'media', 't1', 'video-1.webm'), VIDEO);
  writeFileSync(join(dir, 'media', 't1', 'image-1.png'), IMAGE);
  writeFileSync(join(dir, 'media', 't2', 'video-1.webm'), VIDEO);
  writeFileSync(join(dir, 'media', 't2', 'cart-checkpoint-1.png'), IMAGE);
  writeFileSync(join(dir, 'index.html'), html);
  return dir;
}

test('the markdown report gives counts, then each test with its outcome, requirement, steps, failure, figures, media and likely cause', () => {
  const md = markdownReport(page());
  assert.match(md, /^# Scenario test report\n\n2 failed, 1 passed\n/);
  assert.match(md, /## Failed: saving keeps the heading \\@team \\<b\\>\n\n`tests\/save\.spec\.ts:3`\n/);
  assert.match(md, /\*\*Requirement R1:\*\* After saving, the heading says goodbye/);
  assert.match(md, /\*\*What happened:\*\* The heading still says hello after saving\./);
  assert.match(md, /\*\*Expected:\*\* "goodbye"\s+\*\*Received:\*\* "hello"/);
  assert.match(md, /\| 1 \| Opens the page with \\<h1\\> hello \| Passed \|\n\| 2 \| expected: the heading says goodbye \| \*\*Failed\*\* \|/, 'a step note written after the run replaces the step title');
  assert.match(md, /\[Recording\]\(media\/t1\/video-1\.webm\)/);
  assert.match(md, /!\[Screen when step 2 failed\]\(media\/t1\/image-1\.png\)/);
  assert.match(md, /### Likely cause\n\n> A hypothesis written after the red run\. Nobody has checked it yet\.\n\nThe save handler resets the heading & never reads the form\.\n\n\*\*Where to look\*\*\n\n- `app\/save\.js:12`\n\n\*\*How to check it\*\*\n\nLog the value in save\.js\./);
  assert.match(md, /## Failed: same pliers twice \(project main\)/);
  assert.match(md, /\| 2 \| add pliers again \| \$20\.00 \| \$10\.00 \| \*\*Mismatch\*\* \|/);
  assert.match(md, /\*\*What happened:\*\* quantity: expected 2, shown 1/);
  assert.match(md, /## Passed: login works/);
  assert.equal((md.match(/### Likely cause/g) || []).length, 1, 'a test without a written cause gets no cause section');
});

test('a media link that is a web address becomes a bare line, which GitHub turns into a player', () => {
  const md = markdownReport(page(), (ref) => `https://github.com/user-attachments/assets/${ref.replace(/\W/g, '-')}`);
  assert.match(md, /\n\nhttps:\/\/github\.com\/user-attachments\/assets\/media-t1-video-1-webm\n\n/);
  assert.match(md, /!\[Screen when step 2 failed\]\(https:\/\/github\.com\/user-attachments\/assets\/media-t1-image-1-png\)/);
});

test('a dashboard rendered before the report fields existed is refused with the reason', () => {
  assert.throws(() => markdownReport('<html></html>'), /no card index/);
  assert.throws(() => markdownReport(page([{ id: 't1', title: 'x', project: null, steps: [] }])), /rendered before the Markdown report existed/);
});

test('--out writes the report with links into the dashboard folder and calls no service', () => {
  const dir = dashboard('offline');
  const out = join(dir, 'report.md');
  const r = spawnSync(process.execPath, [script, dir, '--out', out], { encoding: 'utf8', env: { ...process.env, GH_TOKEN: '', GITHUB_TOKEN: '' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(out, 'utf8'), /\[Recording\]\(media\/t1\/video-1\.webm\)/);
});

test('wrong arguments print the usage and exit 2', () => {
  for (const args of [[], ['dir'], ['dir', '--repo', 'o/r'], ['dir', '--repo', 'o/r', '--pr', 'x'], ['dir', '--repo', 'bad', '--pr', '3'], ['dir', '--pr', '3', '--repo', 'o/r', '--name', 'bad name']]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /Usage:/);
  }
});

function fakeGitHub({ failUpload = false, uploadUrl, reservations = true } = {}) {
  const calls = [];
  let n = 0;
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ method: init.method ?? 'GET', url: u, headers: init.headers, body });
    if (u.pathname === '/repos/o/r' && !init.method) return reply(200, { id: 42 });
    if (u.pathname === '/repositories/42/pulls/7/artifacts/attachment-uploads') return reservations ? reply(201, { upload_token: `tok-${body.name}-${++n}` }) : reply(404, { message: 'Not Found' });
    if (u.hostname === 'uploads.github.com') {
      if (failUpload) return reply(500, { message: 'upload broke' });
      return reply(201, { url: uploadUrl ?? `https://github.com/user-attachments/assets/${u.searchParams.get('upload_token') ?? `direct-${++n}`}` });
    }
    if (u.pathname.startsWith('/repos/o/r/pulls/7/artifacts/') && init.method === 'PUT') return reply(200, { number: calls.length, name: u.pathname.split('/').pop() });
    return reply(404, { message: `unexpected ${init.method} ${url}` });
  };
  return { fetch, calls };
}

test('publish uploads each media file once and puts a Markdown report and the single-file dashboard on the pull request', async () => {
  const dir = dashboard('publish');
  const gh = fakeGitHub();
  const result = await publish({ dashboardDir: dir, repo: 'o/r', pr: 7, token: 'secret', fetch: gh.fetch });
  const reserves = gh.calls.filter((c) => c.url.pathname.endsWith('/attachment-uploads'));
  assert.deepEqual(reserves.map((c) => c.body), [
    { name: 'video-1.webm', size: VIDEO.length, content_type: 'video/webm' },
    { name: 'image-1.png', size: IMAGE.length, content_type: 'image/png' },
    { name: 'video-1.webm', size: VIDEO.length, content_type: 'video/webm' },
    { name: 'cart-checkpoint-1.png', size: IMAGE.length, content_type: 'image/png' },
  ]);
  const uploads = gh.calls.filter((c) => c.url.hostname === 'uploads.github.com');
  assert.equal(uploads[0].url.searchParams.get('upload_token'), 'tok-video-1.webm-1');
  assert.equal(uploads[0].url.searchParams.get('repository_id'), '42');
  assert.deepEqual(Buffer.from(uploads[0].body), VIDEO);
  assert.ok(gh.calls.every((c) => c.headers?.Authorization === 'Bearer secret'));
  const puts = gh.calls.filter((c) => c.method === 'PUT');
  assert.deepEqual(puts.map((c) => [c.url.pathname, c.body.type]), [
    ['/repos/o/r/pulls/7/artifacts/scenario-test-report', 'generic'],
    ['/repos/o/r/pulls/7/artifacts/scenario-test-dashboard', 'embedded_html'],
  ]);
  assert.match(puts[0].body.body, /\n\nhttps:\/\/github\.com\/user-attachments\/assets\/tok-video-1\.webm-1\n\n/);
  assert.doesNotMatch(puts[0].body.body, /\]\(media\//, 'no link is left pointing at the runner');
  assert.match(puts[1].body.body, /id="scenario-test-media"/);
  assert.deepEqual(result.skipped, []);
});

test('with a token that gets no upload reservation, as a person\'s token does, the files go up directly', async () => {
  const gh = fakeGitHub({ reservations: false });
  await publish({ dashboardDir: dashboard('direct'), repo: 'o/r', pr: 7, token: 't', fetch: gh.fetch });
  const uploads = gh.calls.filter((c) => c.url.hostname === 'uploads.github.com');
  assert.equal(uploads.length, 4);
  assert.ok(uploads.every((c) => !c.url.searchParams.has('upload_token') && c.url.searchParams.get('repository_id') === '42'));
  assert.match(gh.calls.find((c) => c.method === 'PUT').body.body, /\n\nhttps:\/\/github\.com\/user-attachments\/assets\/direct-1\n\n/);
});

test('a dashboard over the size limit is left out and the report still goes up', async () => {
  const dir = dashboard('big');
  const gh = fakeGitHub();
  const result = await publish({ dashboardDir: dir, repo: 'o/r', pr: 7, token: 't', fetch: gh.fetch, htmlLimit: 100 });
  assert.deepEqual(gh.calls.filter((c) => c.method === 'PUT').map((c) => c.url.pathname.split('/').pop()), ['scenario-test-report']);
  assert.match(result.skipped[0], /scenario-test-dashboard is \d+ KB, over the \d+ KB limit/);
});

test('a failed upload stops before any artifact is written', async () => {
  const gh = fakeGitHub({ failUpload: true });
  await assert.rejects(publish({ dashboardDir: dashboard('fail'), repo: 'o/r', pr: 7, token: 't', fetch: gh.fetch }), /upload of media\/t1\/video-1\.webm failed: 500 upload broke/);
  assert.equal(gh.calls.filter((c) => c.method === 'PUT').length, 0);
});

test('an upload answer that is not an https address is refused', async () => {
  const gh = fakeGitHub({ uploadUrl: 'javascript:alert(1)' });
  await assert.rejects(publish({ dashboardDir: dashboard('badurl'), repo: 'o/r', pr: 7, token: 't', fetch: gh.fetch }), /not an https address/);
});

test('media outside the dashboard folder is refused before anything is uploaded', async () => {
  const cards = structuredClone(CARDS);
  cards[0].videos = ['media/../../secret.webm'];
  const gh = fakeGitHub();
  await assert.rejects(publish({ dashboardDir: dashboard('escape', page(cards)), repo: 'o/r', pr: 7, token: 't', fetch: gh.fetch }), /outside the dashboard media folder/);
  assert.equal(gh.calls.length, 0);
});
