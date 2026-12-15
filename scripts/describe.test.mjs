import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { listSteps, validateNotes, withNotes } from './lib/notes.mjs';
import { runPlaywright } from './lib/playwright-run.mjs';
import { probe } from './probe.mjs';

const fx = copyFixture();
after(() => fx.cleanup());
const specFile = 'tests/demo-4-notes.spec.ts';
const evidencePath = evidenceDir(fx.dir, 'demo-4-notes', fx.env);
const TITLE = 'R1 total after removing a line';
let dashboard;

function cli(name, args, input) {
  return spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}`, import.meta.url)), ...args], { cwd: fx.dir, env: fx.env, input, encoding: 'utf8' });
}

function cliAsync(name, args, input) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(`./${name}`, import.meta.url)), ...args], { cwd: fx.dir, env: fx.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
}

function dashboardHtml(cards) {
  const slots = cards.flatMap((c) => c.steps.map((s) =>
    `<tr id="${c.id}-cp${s.n}"><td>${s.n}</td><td><!--scenario-test:note ${c.id} ${s.n}--><span class="cp__say">${s.title}</span><!--/scenario-test:note ${c.id} ${s.n}--></td></tr>`
    + (!s.passed && (s.error || s.hasError) ? `<tr><td><!--scenario-test:failure ${c.id} ${s.n}--><span class="cp-err__say">fallback</span><!--/scenario-test:failure ${c.id} ${s.n}--></td></tr>` : ''),
  )).join('\n');
  return `<!DOCTYPE html><html><body><table>${slots}</table><script type="application/json" id="scenario-test-cards">${JSON.stringify(cards).replace(/</g, '\\u003c')}</script></body></html>`;
}

const describe = (mode, input) => cli('describe.mjs', [mode, '--dashboard', dashboard], input === undefined ? undefined : JSON.stringify(input));
const html = () => readFileSync(dashboard, 'utf8');
const stepCell = (page, n) => page.match(new RegExp(`id="t1-cp${n}"[^>]*>.*?</td><td>(.*?)</td>`))[1];
const failureRow = (page) => page.match(/<tr class="cp-detail">(.*?)<\/tr>/s)[1];

before(async () => {
  writeFileSync(join(fx.dir, specFile), `import { expect, test } from '@playwright/test';
import { app } from './app';

test('${TITLE}', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
  await test.step('page is cart', async () => {
    expect(app.page).toBe('cart');
  });
  await test.step('expected: total is 5', async () => {
    expect(app.total).toBe('5');
  });
});
`);
  execFileSync('git', ['add', '-A'], { cwd: fx.dir });
  execFileSync('git', ['commit', '-qm', 'notes fixture'], { cwd: fx.dir });
  mkdirSync(evidencePath, { recursive: true });
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify({ reference: 'DEMO-4', kind: 'bug', specFile, requirements: [{ id: 'R1', text: 'total after removing a line', actual: '10' }] }));
  await probe({ cwd: fx.dir, profile: JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8')), environment: 'local', env: fx.env });
  const red = cli('run.mjs', ['--spec', specFile]);
  assert.equal(red.status, 0, red.stderr);
  dashboard = JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).red.dashboard;
});

test('a failed step says what happened in plain words and keeps the raw error behind Show details', () => {
  const row = failureRow(html());
  assert.match(row, /<details class="cp-err"><summary>.*The app showed &quot;10&quot;, the test expected &quot;5&quot;\..*Show details<\/span><\/summary><pre class="out">/s);
  assert.match(row, /toBe\(expected\)/);
});

test('list gives each test with its steps, so an agent can write notes for them', () => {
  const result = describe('list');
  assert.equal(result.status, 0, result.stderr);
  const [card] = JSON.parse(result.stdout);
  assert.equal(card.test, TITLE);
  assert.deepEqual(card.steps.map((s) => [s.n, s.title, s.passed]), [[1, 'page is cart', true], [2, 'expected: total is 5', false]]);
  assert.match(card.steps[1].error, /Received: "10"/);
});

test('step notes replace the step text and keep the code one click away; a failure note replaces the plain sentence', () => {
  const result = describe('write', { test: TITLE, steps: { 1: 'Open the cart', 2: 'Check the total is 5' }, failure: 'The total still counts the removed line: 10 instead of 5.' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).steps, 2);
  const page = html();
  assert.match(stepCell(page, 1), /<details class="cp__more"><summary class="cp__say">Open the cart<\/summary><span class="cp__code">page is cart<\/span><\/details>/);
  assert.match(stepCell(page, 2), /<summary class="cp__say">Check the total is 5<\/summary><span class="cp__code">expected: total is 5</);
  assert.match(failureRow(page), /<span class="cp-err__say">The total still counts the removed line: 10 instead of 5\.<\/span>/);
  assert.doesNotMatch(failureRow(page), /The app showed/);
});

test('writing a note again replaces it instead of adding a second one', () => {
  assert.equal(describe('write', { test: TITLE, steps: { 1: 'Open the shopping cart' } }).status, 0);
  const cell = stepCell(html(), 1);
  assert.match(cell, /Open the shopping cart/);
  assert.doesNotMatch(cell, /Open the cart</);
  assert.equal(cell.match(/<details/g).length, 1);
});

test('notes are escaped and credentials in them are masked', () => {
  assert.equal(describe('write', { test: TITLE, steps: { 1: 'Open <img src=x onerror=alert(1)> with token=abcdef1234567890xyz' } }).status, 0);
  const cell = stepCell(html(), 1);
  assert.match(cell, /&lt;img src=x/);
  assert.doesNotMatch(cell, /abcdef1234567890xyz/);
});

test('bad notes change nothing and say what is wrong', () => {
  const before = html();
  const cases = [
    [{ test: 'No such test', steps: { 1: 'x' } }, /Unknown test title/],
    [{ test: TITLE, steps: { 9: 'x' } }, /has no step 9/],
    [{ test: TITLE, steps: { 1: 'two\nlines' } }, /one line/],
    [{ test: TITLE, steps: { 1: 'two\rlines' } }, /one line/],
    [{ test: TITLE, steps: { 1: 'x'.repeat(121) } }, /longer than 120/],
    [{ test: TITLE, failure: 'two\nlines' }, /one line/],
    [{ test: TITLE, failure: 'x'.repeat(301) }, /longer than 300/],
    [{ test: TITLE, note: 'x' }, /Unknown field: note/],
    [{ test: TITLE }, /Give steps or failure/],
  ];
  for (const [input, message] of cases) {
    const result = describe('write', input);
    assert.equal(result.status, 1, JSON.stringify(input));
    assert.match(result.stderr, message);
  }
  assert.equal(html(), before);
});

test('describe refuses a file that is not a dashboard', () => {
  const result = cli('describe.mjs', ['list', '--dashboard', join(fx.dir, specFile)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a dashboard index\.html/);
});

test('list omits assertion errors when the environment is not marked testDataOnly', async () => {
  const sharedSpec = 'tests/demo-4-shared.spec.ts';
  const sharedEvidence = evidenceDir(fx.dir, 'demo-4-shared', fx.env);
  writeFileSync(join(fx.dir, sharedSpec), `import { expect, test } from '@playwright/test';
import { app } from './app';

test('shared failure', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
  await test.step('check customer total', async () => {
    expect(app.total).toBe('5');
  });
});
`);
  execFileSync('git', ['add', '-A'], { cwd: fx.dir });
  execFileSync('git', ['commit', '-qm', 'shared notes fixture'], { cwd: fx.dir });
  mkdirSync(sharedEvidence, { recursive: true });
  writeFileSync(join(sharedEvidence, 'requirements.json'), JSON.stringify({ reference: 'DEMO-4S', kind: 'bug', specFile: sharedSpec, requirements: [{ id: 'R1', text: 'total is 5' }] }));
  await probe({ cwd: fx.dir, profile: JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8')), environment: 'shared', env: fx.env });
  const red = cli('run.mjs', ['--spec', sharedSpec, '--env', 'shared']);
  assert.equal(red.status, 0, red.stderr);
  const sharedDashboard = JSON.parse(readFileSync(join(sharedEvidence, 'evidence.json'), 'utf8')).red.dashboard;

  const listed = cli('describe.mjs', ['list', '--dashboard', sharedDashboard]);
  assert.equal(listed.status, 0, listed.stderr);
  const [card] = JSON.parse(listed.stdout);
  assert.equal(card.test, 'shared failure');
  assert.equal(Object.hasOwn(card.steps[0], 'error'), false);
  assert.equal(Object.hasOwn(card.steps[0], 'hasError'), false);
  assert.equal(Object.hasOwn(card.steps[0], 'errorGroup'), false);
  assert.doesNotMatch(listed.stdout, /Received:|Expected:/);

  const page = readFileSync(sharedDashboard, 'utf8');
  assert.match(page, /"hasError":true,"errorGroup":1/);
  assert.match(page, /The app showed &quot;10&quot;, the test expected &quot;5&quot;\./);

  const written = cli('describe.mjs', ['write', '--dashboard', sharedDashboard], JSON.stringify({ test: 'shared failure', steps: { 1: 'Check the total' } }));
  assert.equal(written.status, 0, written.stderr);
  assert.match(readFileSync(sharedDashboard, 'utf8'), /<summary class="cp__say">Check the total<\/summary>/);
});

test('cart checkpoint cards expose no step slots in list and refuse step notes cleanly', async () => {
  const cartSpec = 'tests/demo-4-cart.spec.ts';
  writeFileSync(join(fx.dir, cartSpec), `import { test } from '@playwright/test';

test('Cart checkout', async ({}, testInfo) => {
  await test.step('add mug to cart', async () => {
    await testInfo.attach('cart-checkpoint', {
      contentType: 'application/json',
      body: Buffer.from(JSON.stringify({
        index: 1,
        action: 'Add mug',
        match: true,
        expected: { lines: [], totalCents: 1000 },
        displayed: { lines: [], totalCents: 1000, totalText: '$10.00' },
        mismatches: [],
      })),
    });
  });
});
`);
  const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
  const r = await runPlaywright({ cwd: fx.dir, profile, environment: 'local', spec: cartSpec, outDir: join(evidencePath, 'cart-run'), label: 'cart', env: fx.env });
  assert.equal(r.problem, null);
  const page = readFileSync(r.dashboardFile, 'utf8');
  const [listed] = listSteps(page);
  assert.equal(listed.test, 'Cart checkout');
  assert.deepEqual(listed.steps, []);
  assert.throws(() => validateNotes({ test: 'Cart checkout', steps: { 1: 'Add mug' } }, page), /has no steps/);
});

test('concurrent describe write calls serialize and keep both updates', async () => {
  const [first, second] = await Promise.all([
    cliAsync('describe.mjs', ['write', '--dashboard', dashboard], JSON.stringify({ test: TITLE, steps: { 1: 'Parallel note one' } })),
    cliAsync('describe.mjs', ['write', '--dashboard', dashboard], JSON.stringify({ test: TITLE, steps: { 2: 'Parallel note two' } })),
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  const page = html();
  assert.match(stepCell(page, 1), /Parallel note one/);
  assert.match(stepCell(page, 2), /Parallel note two/);
});

test('array input, project disambiguation, and card id disambiguation work for duplicate titles', () => {
  const page = dashboardHtml([
    { id: 't1', title: 'shared', project: 'chromium', steps: [{ n: 1, title: 'step a', line: 1, passed: true }] },
    { id: 't2', title: 'shared', project: 'firefox', steps: [{ n: 1, title: 'step b', line: 2, passed: true }] },
    { id: 't3', title: 'shared', project: 'chromium', steps: [{ n: 1, title: 'step c', line: 3, passed: true }] },
  ]);

  assert.throws(() => validateNotes({ test: 'shared', steps: { 1: 'a' } }, page), /add project\. Projects: chromium, firefox/);
  assert.throws(() => validateNotes({ test: 'shared', project: 'chromium', steps: { 1: 'a' } }, page), /add id\. Ids: t1, t3/);

  const valid = validateNotes([
    { id: 't1', test: 'shared', steps: { 1: 'Chrome suite A' } },
    { test: 'shared', project: 'firefox', steps: { 1: 'Firefox suite A' } },
    { id: 't3', steps: { 1: 'Chrome suite B' } },
  ], page);
  const updated = withNotes(page, valid);
  assert.match(updated, /id="t1-cp1"[\s\S]*?Chrome suite A/);
  assert.match(updated, /id="t2-cp1"[\s\S]*?Firefox suite A/);
  assert.match(updated, /id="t3-cp1"[\s\S]*?Chrome suite B/);
});

test('nested and distinct failed steps are both handled for failure notes', () => {
  const nestedError = 'Error: expect(a).toBe(b)\nExpected: "5"\nReceived: "10"';
  const nestedPage = dashboardHtml([
    {
      id: 't1',
      title: 'nested failure',
      project: null,
      steps: [
        { n: 1, title: 'outer step', line: 1, passed: false, error: nestedError },
        { n: 2, title: 'inner step', line: 2, passed: false, error: nestedError },
      ],
    },
  ]);
  const nestedUpdated = withNotes(nestedPage, validateNotes({ test: 'nested failure', failure: 'Total was 10 instead of 5.' }, nestedPage));
  assert.equal(nestedUpdated.match(/Total was 10 instead of 5\./g).length, 2);

  const softPage = dashboardHtml([
    {
      id: 't1',
      title: 'soft failures',
      project: null,
      steps: [
        { n: 1, title: 'check total', line: 1, passed: false, error: 'Error: total mismatch\nExpected: "5"\nReceived: "10"' },
        { n: 2, title: 'check badge', line: 2, passed: false, error: 'Error: badge mismatch\nExpected: "2"\nReceived: "3"' },
      ],
    },
  ]);
  assert.throws(() => validateNotes({ test: 'soft failures', failure: 'One sentence.' }, softPage), /several failed steps \(1, 2\)/);
  const softUpdated = withNotes(softPage, validateNotes({ test: 'soft failures', failure: { 1: 'Total was 10 instead of 5.', 2: 'Badge was 3 instead of 2.' } }, softPage));
  assert.match(softUpdated, /Total was 10 instead of 5\./);
  assert.match(softUpdated, /Badge was 3 instead of 2\./);

  const passingPage = dashboardHtml([{ id: 't1', title: 'passes', project: null, steps: [{ n: 1, title: 'ok', line: 1, passed: true }] }]);
  assert.throws(() => validateNotes({ test: 'passes', failure: 'Nothing failed.' }, passingPage), /no failed step to explain/);
});

test('failure details toggle uses separate hidden/visible labels and select syncs Now on screen', () => {
  const page = html();
  assert.match(page, /<span class="cp-err__less">Hide details<\/span><span class="cp-err__more">Show details<\/span>/);
  assert.match(page, /\.cp-err__less,\.cp-err\[open\] \.cp-err__more\{display:none\}/);
  assert.match(page, /nowPanel\(art,timed,timed\[0\]\)/);
  assert.match(page, /function mmss\(s\)\{s=Math\.max\(0,Math\.round\(s\)\)/);
});

test('without testDataOnly a single failure sentence is refused for distinct errors and shared by one repeated error', () => {
  const page = (groups) => dashboardHtml([{
    id: 't1',
    title: 'hidden errors',
    project: null,
    steps: groups.map((errorGroup, i) => ({ n: i + 1, title: `step ${i + 1}`, line: i + 1, passed: false, hasError: true, errorGroup })),
  }]);
  assert.throws(() => validateNotes({ test: 'hidden errors', failure: 'One sentence.' }, page([1, 2])), /several failed steps \(1, 2\)/);
  const shared = withNotes(page([1, 1]), validateNotes({ test: 'hidden errors', failure: 'One sentence.' }, page([1, 1])));
  assert.equal(shared.match(/One sentence\./g).length, 2);
  const old = page([undefined, undefined]);
  assert.throws(() => validateNotes({ test: 'hidden errors', failure: 'One sentence.' }, old), /several failed steps/);
});
