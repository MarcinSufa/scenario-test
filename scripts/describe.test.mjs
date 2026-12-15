import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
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
    [{ test: TITLE, steps: { 1: 'x'.repeat(121) } }, /longer than 120/],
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
