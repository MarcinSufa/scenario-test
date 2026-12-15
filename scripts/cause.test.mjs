import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { probe } from './probe.mjs';

const fx = copyFixture();
after(() => fx.cleanup());
const script = (name) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const specFile = 'tests/demo-3-cause.spec.ts';
const evidencePath = evidenceDir(fx.dir, 'demo-3-cause', fx.env);
const sourceFile = 'src/total.ts';

function cli(name, args, { input, env = {} } = {}) {
  return spawnSync(process.execPath, [script(name), ...args], { cwd: fx.dir, env: { ...fx.env, ...env }, input, encoding: 'utf8' });
}

function lastJson(result) {
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

function readEvidence() {
  return JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'));
}

function dashboard() {
  return readFileSync(readEvidence().red.dashboard, 'utf8');
}

function cause(overrides = {}) {
  return {
    test: 'R1 total after removing a line',
    summary: 'The total is summed before the removed line is dropped, so it still counts it.',
    confidence: 'medium',
    locations: [{ file: sourceFile, line: 2 }],
    basis: ['The expected step fails with the old total 10 after the line is removed.'],
    check: 'Remove a line and read the total the cart service returns.',
    ...overrides,
  };
}

function writeCause(value) {
  return cli('cause.mjs', ['--spec', specFile], { input: JSON.stringify(value) });
}

before(async () => {
  mkdirSync(join(fx.dir, 'src'), { recursive: true });
  writeFileSync(join(fx.dir, sourceFile), 'export function total(lines: number[]) {\n  return lines.reduce((sum, line) => sum + line, 0);\n}\n');
  writeFileSync(join(fx.dir, specFile), `import { expect, test } from '@playwright/test';
import { app } from './app';

test.describe('cart', () => {
  test('R1 total after removing a line', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
    await test.step('expected: total is 5', async () => {
      expect(app.total).toBe('5');
    });
  });

  test('R2 quantity badge', { annotation: [{ type: 'requirement', description: 'R2' }] }, async () => {
    await test.step('expected: badge shows 3', async () => {
      expect(app.badge).toBe('3');
    });
  });
});
`);
  execFileSync('git', ['add', '-A'], { cwd: fx.dir });
  execFileSync('git', ['commit', '-qm', 'cause fixture'], { cwd: fx.dir });
  mkdirSync(evidencePath, { recursive: true });
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify({ reference: 'DEMO-3', kind: 'bug', specFile, requirements: [
    { id: 'R1', text: 'total after removing a line', actual: '10' },
    { id: 'R2', text: 'quantity badge' },
  ] }));
  await probe({ cwd: fx.dir, profile: JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8')), environment: 'local', env: fx.env });
  const red = cli('run.mjs', ['--spec', specFile]);
  assert.equal(red.status, 0, red.stderr);
});

test('a likely cause for a proved red test lands in the evidence and as a tab on its dashboard card', () => {
  const result = writeCause(cause());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lastJson(result).writtenAfterFix, false);
  const recorded = readEvidence().red.causes;
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].test, 'R1 total after removing a line');
  assert.deepEqual(recorded[0].locations, [{ file: sourceFile, line: 2 }]);
  assert.equal(recorded[0].commit, readEvidence().red.commit);
  const html = dashboard();
  const index = JSON.parse(html.match(/<script type="application\/json" id="scenario-test-cards">([\s\S]*?)<\/script>/)[1]);
  const article = (title) => {
    const { id } = index.find((card) => card.title === title);
    return html.split('<article').find((card) => card.startsWith(` class="scn" id="${id}"`));
  };
  const r1 = article('R1 total after removing a line');
  const r2 = article('R2 quantity badge');
  assert.match(r1, /role="tab"[^>]*>Likely cause<span class="tab__meta">Hypothesis, medium confidence</);
  assert.doesNotMatch(r2, /Likely cause/);
  assert.match(html, /src\/total\.ts:2/);
  assert.match(html, /The total is summed before the removed line is dropped/);
  assert.match(html, /Nobody has checked it yet/);
});

test('writing the cause again replaces it instead of adding a second tab', () => {
  const result = writeCause(cause({ summary: 'A second, better hypothesis.', confidence: 'high' }));
  assert.equal(result.status, 0, result.stderr);
  const html = dashboard();
  assert.equal(html.match(/>Likely cause<span/g).length, 1);
  assert.match(html, /A second, better hypothesis\./);
  assert.doesNotMatch(html, /summed before the removed line/);
  assert.equal(readEvidence().red.causes.length, 1);
});

test('the cause text is escaped and credentials in it are masked', () => {
  const result = writeCause(cause({ summary: 'Shown as <img src=x onerror=alert(1)> with token=abcdef1234567890xyz' }));
  assert.equal(result.status, 0, result.stderr);
  const html = dashboard();
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x/);
  assert.doesNotMatch(html, /abcdef1234567890xyz/);
  assert.doesNotMatch(JSON.stringify(readEvidence()), /abcdef1234567890xyz/);
});

test('a test that is not proved red gets no cause', () => {
  const before = readFileSync(join(evidencePath, 'evidence.json'), 'utf8');
  const result = writeCause(cause({ test: 'R2 quantity badge' }));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /red-unconfirmed/);
  assert.equal(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'), before);
});

test('a location must be a file inside the repository', () => {
  for (const file of ['../outside.ts', 'src/missing.ts', join(fx.dir, sourceFile)]) {
    const result = writeCause(cause({ locations: [{ file, line: 1 }] }));
    assert.equal(result.status, 1, file);
    assert.match(result.stderr, /location/i, file);
  }
});

test('unknown fields and a missing confidence are rejected', () => {
  assert.match(writeCause({ ...cause(), verdict: 'bug' }).stderr, /Unknown field: verdict/);
  assert.match(writeCause(cause({ confidence: 'certain' })).stderr, /confidence/);
});

test('verify says whether the fix changed a file the cause named', () => {
  assert.equal(writeCause(cause()).status, 0);
  writeFileSync(join(fx.dir, sourceFile), readFileSync(join(fx.dir, sourceFile), 'utf8').replace('sum + line', 'sum + line * 1'));
  const result = cli('verify.mjs', ['--spec', specFile], { env: { FIXTURE_FIXED: '1' } });
  assert.equal(result.status, 0, result.stderr);
  const expected = [{ test: 'R1 total after removing a line', project: readEvidence().red.causes[0].project, named: [sourceFile], changed: [sourceFile], against: `everything since the red commit ${readEvidence().red.commit.slice(0, 7)}` }];
  assert.deepEqual(lastJson(result).causeCheck, expected);
  assert.deepEqual(readEvidence().green.causeCheck, expected);
});

test('with --fix, verify compares the cause with that commit only and says what it compared against', () => {
  const commit = (message) => {
    execFileSync('git', ['add', '-A'], { cwd: fx.dir });
    execFileSync('git', ['commit', '-qm', message], { cwd: fx.dir });
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fx.dir, encoding: 'utf8' }).trim();
  };
  const unrelated = commit('other work that touches the named file');
  writeFileSync(join(fx.dir, 'src/other.ts'), 'export const other = 1;\n');
  const fix = commit('the fix');
  const check = (args) => {
    const result = cli('verify.mjs', ['--spec', specFile, ...args], { env: { FIXTURE_FIXED: '1' } });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return lastJson(result).causeCheck[0];
  };
  assert.deepEqual(check(['--fix', fix]), { ...check(['--fix', fix]), against: `commit ${fix.slice(0, 7)}`, changed: [] });
  assert.deepEqual(check(['--fix', unrelated]).changed, [sourceFile]);
  assert.deepEqual(check(['--fix', `${unrelated}^..${fix}`]).changed, [sourceFile]);
  assert.match(check([]).against, /^everything since the red commit [a-f0-9]{7}$/);
});

test('a --fix that is not a commit in the repository is refused', () => {
  for (const value of ['no-such-commit', '--output=x']) {
    const result = cli('verify.mjs', ['--spec', specFile, '--fix', value], { env: { FIXTURE_FIXED: '1' } });
    assert.equal(result.status, 1, value);
    assert.match(lastJson(result).problem, /--fix/, value);
  }
});

test('a cause written after uncommitted and committed app changes is marked not independent', () => {
  writeFileSync(join(fx.dir, sourceFile), 'export function total(lines: number[]) {\n  return lines.reduce((sum, line) => sum + line, 0);\n}\n');
  writeFileSync(join(fx.dir, sourceFile), readFileSync(join(fx.dir, sourceFile), 'utf8').replace('sum + line', 'sum + line * 2'));
  const uncommitted = writeCause(cause());
  assert.equal(uncommitted.status, 0, uncommitted.stderr);
  assert.equal(lastJson(uncommitted).writtenAfterFix, true);
  assert.equal(readEvidence().red.causes[0].writtenAfterFix, true);
  const html = dashboard();
  assert.match(html, /not independent/);
  assert.match(html, /app code had already changed when it was written/);
  assert.doesNotMatch(html, /written from the code at the red commit/);

  execFileSync('git', ['add', sourceFile], { cwd: fx.dir });
  execFileSync('git', ['commit', '-qm', 'commit app change before cause'], { cwd: fx.dir });
  const committed = writeCause(cause({ summary: 'A cause after the app change was committed.' }));
  assert.equal(committed.status, 0, committed.stderr);
  assert.equal(lastJson(committed).writtenAfterFix, true);
  assert.equal(readEvidence().red.causes[0].writtenAfterFix, true);
  const verified = cli('verify.mjs', ['--spec', specFile], { env: { FIXTURE_FIXED: '1' } });
  assert.equal(verified.status, 0, verified.stderr || verified.stdout);
  assert.equal(lastJson(verified).causeCheck[0].check, 'not independent');
  assert.equal(readEvidence().green.causeCheck[0].check, 'not independent');
});

test('a test code change alone does not mark a cause as written after the fix', () => {
  rmSync(join(fx.dir, 'src/other.ts'));
  writeFileSync(join(fx.dir, sourceFile), 'export function total(lines: number[]) {\n  return lines.reduce((sum, line) => sum + line, 0);\n}\n');
  writeFileSync(join(fx.dir, specFile), `${readFileSync(join(fx.dir, specFile), 'utf8')}\nvoid 0;\n`);
  const result = writeCause(cause());
  assert.equal(result.status, 0, result.stderr);
  assert.equal(lastJson(result).writtenAfterFix, false);
  assert.equal(Object.hasOwn(readEvidence().red.causes[0], 'writtenAfterFix'), false);
});
