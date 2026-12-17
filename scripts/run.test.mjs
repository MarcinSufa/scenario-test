import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture, serveFrom } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir, repoSlug } from './lib/context.mjs';
import { probe } from './probe.mjs';
import { run } from './run.mjs';

const fx = copyFixture();
after(() => fx.cleanup());
const script = fileURLToPath(new URL('./run.mjs', import.meta.url));
const evidencePath = evidenceDir(fx.dir, 'demo-1-cart-total', fx.env);
const requirements = { reference: 'DEMO-1', kind: 'bug', requirements: [{ id: 'R1', text: 'total after removing a line', actual: '10' }, { id: 'R2', text: 'quantity badge', actual: '0' }, { id: 'R3', text: 'discount line' }, { id: 'R4', text: 'empty cart message' }, { id: 'R5', text: 'e-mail receipt arrives' }, { id: 'R6', text: 'export button' }, { id: 'R7', text: 'passes only on a retry' }] };
const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
const specPath = join(fx.dir, 'tests', 'demo-1-cart-total.spec.ts');
const helperPath = join(fx.dir, 'tests', 'app.ts');
const originalSpec = readFileSync(specPath, 'utf8');
const originalHelper = readFileSync(helperPath, 'utf8');

function cli(args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [script, '--spec', 'tests/demo-1-cart-total.spec.ts', ...args], { cwd: fx.dir, env: { ...fx.env, ...extraEnv }, encoding: 'utf8' });
}

test('run returns inconclusive when its evidence lock is held', async () => {
  mkdirSync(evidencePath, { recursive: true });
  const lockPath = join(evidencePath, '.lock');
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), specPath: 'tests/demo-1-cart-total.spec.ts' }));
  try {
    const result = await run({ cwd: fx.dir, spec: 'tests/demo-1-cart-total.spec.ts', env: fx.env });
    assert.match(result.problem, /locked/i);
  } finally {
    rmSync(lockPath, { force: true });
  }
});

function prepare() {
  rmSync(evidencePath, { recursive: true, force: true });
  mkdirSync(evidencePath, { recursive: true });
  spawnSync('git', ['update-ref', '-d', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir });
  spawnSync('git', ['update-ref', '-d', 'refs/scenario-test/demo-1-cart-total/green'], { cwd: fx.dir });
  writeFileSync(specPath, originalSpec);
  writeFileSync(helperPath, originalHelper);
  writeFileSync(join(evidencePath, 'requirements.json'), `${JSON.stringify(requirements, null, 2)}\n`);
}

function output(result) {
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

test('without a recorded probe for that environment nothing runs', () => {
  prepare();
  const result = cli();
  assert.equal(result.status, 1, result.stderr);
  assert.match(output(result).problem, /probe/i);
  assert.equal(existsSync(evidencePath), true);
  assert.equal(readdirSync(evidencePath).some((name) => name.endsWith('.report.json')), false);
});

test('a dev server from another checkout on the profile port stops the run before Playwright reuses it', async () => {
  prepare();
  const profilePath = join(fx.dir, '.scenario-test', 'profile.json');
  const other = mkdtempSync(join(tmpdir(), 'other checkout '));
  const server = await serveFrom(other);
  try {
    writeFileSync(profilePath, JSON.stringify({ ...profile, environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: `http://127.0.0.1:${server.port}/` } } }));
    const result = await run({ cwd: fx.dir, spec: 'tests/demo-1-cart-total.spec.ts', env: fx.env });
    assert.match(result.problem, new RegExp(`port ${server.port}`, 'i'));
    assert.match(result.problem, /other checkout/i);
    assert.equal(readdirSync(evidencePath).some((name) => name.endsWith('.report.json')), false);
  } finally {
    server.stop();
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    rmSync(other, { recursive: true, force: true });
  }
});

test('a spent repair budget is reported before any environment problem', async () => {
  prepare();
  for (const stamp of ['20200101T000000Z', '20200101T000100Z', '20200101T000200Z']) writeFileSync(join(evidencePath, `red-${stamp}.log`), 'earlier run\n');
  const profilePath = join(fx.dir, '.scenario-test', 'profile.json');
  const other = mkdtempSync(join(tmpdir(), 'other checkout '));
  const server = await serveFrom(other);
  try {
    writeFileSync(profilePath, JSON.stringify({ ...profile, environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: `http://127.0.0.1:${server.port}/` } } }));
    const result = await run({ cwd: fx.dir, spec: 'tests/demo-1-cart-total.spec.ts', env: fx.env });
    assert.match(result.problem, /repair budget/i);
  } finally {
    server.stop();
    writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    rmSync(other, { recursive: true, force: true });
  }
});

test('three setup failures do not spend the repair budget recorded on the next spec run', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const setupReport = {
    config: { rootDir: join(fx.dir, 'tests'), projects: [{ name: 'setup' }, { name: 'main' }] },
    suites: [{ specs: [
      { title: 'authenticate', file: 'auth.setup.ts', tests: [{ projectName: 'setup', results: [{ status: 'failed' }] }] },
      { title: 'R1 total after removing a line', file: 'demo-1-cart-total.spec.ts', tests: [{ projectName: 'main', results: [] }] },
    ] }] };
  for (const stamp of ['20200101T000000Z', '20200101T000100Z', '20200101T000200Z']) {
    writeFileSync(join(evidencePath, `red-${stamp}.log`), 'setup failed\n');
    writeFileSync(join(evidencePath, `red-${stamp}.report.json`), JSON.stringify(setupReport));
  }
  const summary = output(cli());
  assert.equal(summary.problem, null);
  assert.equal(summary.runs, 1);
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).red.runs, 1);
});

test('a report without a loaded spec still counts toward the repair budget', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  for (const stamp of ['20200101T000000Z', '20200101T000100Z', '20200101T000200Z']) {
    writeFileSync(join(evidencePath, `red-${stamp}.log`), 'spec could not load\n');
    writeFileSync(join(evidencePath, `red-${stamp}.report.json`), JSON.stringify({ errors: [{ message: 'Syntax error' }], suites: [] }));
  }
  const result = cli();
  assert.equal(result.status, 1);
  assert.match(output(result).problem, /repair budget/i);
});

test('a probe that saw another address than the profile says stops the run', () => {
  prepare();
  const path = join(fx.home, 'evidence', repoSlug(fx.dir), '_probe', 'last-local.json');
  mkdirSync(join(fx.home, 'evidence', repoSlug(fx.dir), '_probe'), { recursive: true });
  writeFileSync(path, JSON.stringify({ effectiveBaseUrl: 'http://127.0.0.1:11/', at: new Date().toISOString() }));
  const result = cli();
  assert.equal(result.status, 1, result.stderr);
  assert.match(output(result).problem, /http:\/\/127\.0\.0\.1:11/);
  assert.match(output(result).problem, /http:\/\/127\.0\.0\.1:9/);
});

const dispute = { question: 'Show 10 or 12 after removing a line?', sources: ['Description', 'Comment 1 (2026-01-05)'] };

function redLogs() {
  return readdirSync(evidencePath).filter((name) => /^red-.+\.log$/.test(name));
}

test('a test on a disputed requirement stops the red run before Playwright and spends no run', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const brief = { ...requirements, requirements: requirements.requirements.map((item) => ['R2', 'R4'].includes(item.id) ? { ...item, dispute } : item) };
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify(brief));
  const result = cli();
  assert.equal(result.status, 1, result.stderr);
  assert.match(output(result).problem, /R2, R4/);
  assert.match(output(result).problem, /disputed/);
  assert.deepEqual(redLogs(), []);
});

test('a brief where every requirement is disputed stops the red run before Playwright and spends no run', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const brief = { ...requirements, requirements: requirements.requirements.map((item) => ({ ...item, dispute })) };
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify(brief));
  const result = cli();
  assert.equal(result.status, 1, result.stderr);
  assert.match(output(result).problem, /^Every requirement is disputed \(R1, R2, R3, R4, R5, R6, R7\)/);
  assert.deepEqual(redLogs(), []);
});

test('a brief where every requirement is disputed names them even before the spec is written', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  rmSync(specPath);
  const brief = { ...requirements, requirements: requirements.requirements.map((item) => ({ ...item, dispute })) };
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify(brief));
  try {
    const result = cli();
    assert.equal(result.status, 1, result.stderr);
    assert.match(output(result).problem, /^Every requirement is disputed \(R1, R2, R3, R4, R5, R6, R7\)/);
    assert.deepEqual(redLogs(), []);
  } finally {
    writeFileSync(specPath, originalSpec);
  }
});

test('a missing spec without disputes still reports the missing probe first', () => {
  prepare();
  rmSync(join(fx.home, 'evidence', repoSlug(fx.dir), '_probe'), { recursive: true, force: true });
  rmSync(specPath);
  try {
    const result = cli();
    assert.equal(result.status, 1, result.stderr);
    assert.match(output(result).problem, /^No recorded probe for environment local$/);
  } finally {
    writeFileSync(specPath, originalSpec);
  }
});

test('the red run is classified, recorded and summarised', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const result = cli();
  assert.equal(result.status, 0, result.stderr);
  const summary = output(result);
  assert.equal(summary.verdict, 'partial');
  assert.ok(summary.dashboard);
  assert.ok(existsSync(summary.dashboard));
  assert.deepEqual(summary.counts, { provedRed: 1, alreadyHolds: 1, gaps: 1, unconfirmed: 3, testBugs: 1 });
  const evidence = JSON.parse(readFileSync(summary.evidenceFile, 'utf8'));
  const tree = spawnSync('git', ['rev-parse', 'refs/scenario-test/demo-1-cart-total/red^{tree}'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim();
  assert.equal(evidence.red.snapshot, tree);
  assert.equal(evidence.red.runs, 1);
  assert.equal(evidence.red.tests.length, 7);
  assert.equal(evidence.red.expectedSteps.length, 6);
});

test('a spec assertion is attached to its failed fact with its source line and credentials masked', async () => {
  const { copyFixture } = await import('./__fixtures__/copy-fixture.mjs');
  const { evidenceDir: getEvidenceDir } = await import('./lib/context.mjs');
  const { probe: runProbe } = await import('./probe.mjs');
  const { run: runSpec } = await import('./run.mjs');
  const fx = copyFixture();
  const spec = 'tests/assertion-source.spec.ts';
  const token = 'ghp_' + 'a'.repeat(36);
  const sourceLine = `  expect(1, 'token: ${token}').toBe(2);`;
  const source = `import { expect, test } from '@playwright/test';\ntest('R1 fails in the spec', { annotation: { type: 'requirement', description: 'R1' } }, async () => {\n${sourceLine}\n});\n`;
  const dir = getEvidenceDir(fx.dir, 'assertion-source', fx.env);
  try {
    writeFileSync(join(fx.dir, spec), source);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'requirements.json'), JSON.stringify({ reference: 'R1', kind: 'bug', specFile: spec, requirements: [{ id: 'R1', text: 'one is two' }] }));
    const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
    await runProbe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
    const result = await runSpec({ cwd: fx.dir, spec, env: fx.env });
    assert.equal(result.problem, null, result.problem);
    const fact = result.tests.find((item) => item.title === 'R1 fails in the spec');
    assert.deepEqual(fact.assertion, { line: 3, text: "expect(1, 'token: [masked]').toBe(2);" });
    const saved = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')).red.tests.find((item) => item.title === fact.title);
    assert.deepEqual(saved.assertion, fact.assertion);
    assert.doesNotMatch(JSON.stringify({ result, saved }), new RegExp(token));
    assert.match(fact.message, /token: \[masked\]/);

    const helperSpec = 'tests/helper-assertion.spec.ts';
    const helper = 'tests/assertion-helper.ts';
    const helperLine = '  expect(1).toBe(2);';
    writeFileSync(join(fx.dir, helper), `import { expect } from '@playwright/test';\nexport function failFromHelper() {\n${helperLine}\n}\n`);
    writeFileSync(join(fx.dir, helperSpec), `import { test } from '@playwright/test';\nimport { failFromHelper } from './assertion-helper';\ntest('R1 fails in a helper', { annotation: { type: 'requirement', description: 'R1' } }, async () => {\n  await test.step('expected: helper result is wrong', async () => failFromHelper());\n});\n`);
    const helperDir = getEvidenceDir(fx.dir, 'helper-assertion', fx.env);
    mkdirSync(helperDir, { recursive: true });
    writeFileSync(join(helperDir, 'requirements.json'), JSON.stringify({ reference: 'R1', kind: 'bug', specFile: helperSpec, requirements: [{ id: 'R1', text: 'one is two' }] }));
    const helperResult = await runSpec({ cwd: fx.dir, spec: helperSpec, env: fx.env });
    assert.equal(helperResult.problem, null, helperResult.problem);
    assert.equal(Object.hasOwn(helperResult.tests.find((item) => item.title === 'R1 fails in a helper'), 'assertion'), false);
  } finally {
    fx.cleanup();
  }
});

test('nothing a test printed reaches the output', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const result = cli();
  assert.equal(`${result.stdout}${result.stderr}`.includes('FIXTURE-LEAK-TOKEN'), false);
  const summary = output(result);
  assert.ok(readFileSync(summary.logFile, 'utf8').includes('FIXTURE-LEAK-TOKEN'));
});

test('assertion messages containing credentials are masked in output and evidence', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const token = 'ghp_' + 'a'.repeat(36);
  writeFileSync(specPath, originalSpec.replace("expect(app.badge).toBe('3')", `expect(app.badge, 'token: ${token}').toBe('3')`));
  const result = cli();
  assert.equal(result.status, 0, result.stderr);
  const outputText = `${result.stdout}${result.stderr}`;
  const evidenceText = readFileSync(join(evidencePath, 'evidence.json'), 'utf8');
  assert.doesNotMatch(outputText, new RegExp(token));
  assert.doesNotMatch(evidenceText, new RegExp(token));
  assert.match(outputText, /token: \[masked\]/);
  assert.match(outputText, /Received: \\"7\\"/);
  const confirmed = spawnSync(process.execPath, [fileURLToPath(new URL('./evidence.mjs', import.meta.url)), 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', 'R2 quantity badge', '--answer', 'bug'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  const rerun = output(cli());
  assert.equal(rerun.tests.find((item) => item.title === 'R2 quantity badge').outcome, 'proved-red-person');
});

test('for an environment not marked as test data only no message is printed', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'shared', env: fx.env });
  const result = cli(['--env', 'shared']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(output(result).tests.every((item) => !Object.hasOwn(item, 'message')));
});

test('a confirmation moves the requirement and is refused for a test that is not an unconfirmed red', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const first = output(cli());
  const confirm = (title) => spawnSync(process.execPath, [fileURLToPath(new URL('./evidence.mjs', import.meta.url)), 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', title, '--answer', 'bug'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  const accepted = confirm('R2 quantity badge');
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(output(accepted).counts.provedRed, 2);
  assert.deepEqual(output(accepted).requirements.find((item) => item.id === 'R2'), { id: 'R2', outcome: 'proved-red', confirmedBy: 'person' });
  assert.equal(JSON.parse(readFileSync(first.evidenceFile, 'utf8')).red.tests.find((item) => item.title === 'R2 quantity badge').outcome, 'proved-red-person');
  const rerun = output(cli());
  assert.equal(rerun.tests.find((item) => item.title === 'R2 quantity badge').outcome, 'proved-red-person');
  assert.equal(JSON.parse(readFileSync(first.evidenceFile, 'utf8')).red.tests.find((item) => item.title === 'R2 quantity badge').outcome, 'proved-red-person');
  const held = confirm('R4 empty cart message');
  assert.equal(held.status, 1);
  const unknown = confirm('unknown');
  assert.equal(unknown.status, 1);
  assert.match(`${unknown.stdout}${unknown.stderr}`, /R1 total after removing a line/);
  assert.ok(existsSync(first.evidenceFile));
});

test('a confirmation is refused inside a headless run and leaves the evidence as it was', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const { evidenceFile } = output(cli());
  const before = readFileSync(evidenceFile, 'utf8');
  const runDir = mkdtempSync(join(tmpdir(), 'headless run '));
  try {
    for (const answer of ['bug', 'test-wrong']) {
      const refused = spawnSync(process.execPath, [fileURLToPath(new URL('./evidence.mjs', import.meta.url)), 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', 'R2 quantity badge', '--answer', answer], { cwd: fx.dir, env: { ...fx.env, SCENARIO_TEST_RUN_DIR: runDir }, encoding: 'utf8' });
      assert.equal(refused.status, 1, answer);
      assert.match(refused.stderr, /person/i);
      assert.equal(readFileSync(evidenceFile, 'utf8'), before);
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('credentials in a derived actual are masked in output and evidence', async () => {
  prepare();
  const derived = requirements.requirements.map((item) => item.id === 'R1' ? { ...item, actualSource: 'derived', actualReasoning: 'The seeded login password=hunter2secret leaves 10.' } : item);
  writeFileSync(join(evidencePath, 'requirements.json'), JSON.stringify({ ...requirements, requirements: derived }));
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const result = cli();
  const summary = output(result);
  assert.deepEqual(summary.tests.find((item) => item.requirement === 'R1').derivedActual, { value: '10', reasoning: 'The seeded login password=[masked] leaves 10.' });
  assert.doesNotMatch(`${result.stdout}${readFileSync(summary.evidenceFile, 'utf8')}`, /hunter2secret/);
});

test('a same-title confirmation requires a project and lists the choices', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const first = output(cli());
  const evidenceFile = first.evidenceFile;
  const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'));
  const matching = evidence.red.tests.find((item) => item.title === 'R2 quantity badge');
  evidence.red.tests.push({ ...matching, project: 'firefox', message: 'different failure', errorHash: 'different' });
  writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  const evidenceScript = fileURLToPath(new URL('./evidence.mjs', import.meta.url));
  const ambiguous = spawnSync(process.execPath, [evidenceScript, 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', matching.title, '--answer', 'bug'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /chromium|main/);
  assert.match(ambiguous.stderr, /firefox/);
  const selected = spawnSync(process.execPath, [evidenceScript, 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', matching.title, '--project', matching.project, '--answer', 'bug'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(selected.status, 0, selected.stderr);
  assert.equal(JSON.parse(readFileSync(evidenceFile, 'utf8')).red.tests.find((item) => item.title === matching.title && item.project === matching.project).outcome, 'proved-red-person');
  const wrong = spawnSync(process.execPath, [evidenceScript, 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', matching.title, '--project', 'firefox', '--answer', 'test-wrong'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(wrong.status, 0, wrong.stderr);
  assert.equal(JSON.parse(readFileSync(evidenceFile, 'utf8')).red.tests.find((item) => item.title === matching.title && item.project === 'firefox').outcome, 'test-bug');
});

test('a second run counts and reports an edited expected step', async () => {
  prepare();
  rmSync(join(evidencePath, 'evidence.json'), { force: true });
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  output(cli());
  const specPath = join(fx.dir, 'tests', 'demo-1-cart-total.spec.ts');
  const source = readFileSync(specPath, 'utf8');
  writeFileSync(specPath, source.replace('expected: badge shows 3', 'expected: badge shows 4'));
  const second = output(cli(['--replace-red']));
  assert.equal(second.runs, 2);
  assert.deepEqual(second.expectedStepsChanged, ['R2 quantity badge > expected: badge shows 3']);
});

test('after the first run and two repair runs the next run is refused unless --over-budget is given and recorded', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  for (const stamp of ['20200101T000000Z', '20200101T000100Z', '20200101T000200Z']) writeFileSync(join(evidencePath, `red-${stamp}.log`), 'earlier run\n');
  const logsBefore = readdirSync(evidencePath).filter((name) => name.endsWith('.log')).length;

  const refused = cli();
  assert.equal(refused.status, 1);
  assert.match(output(refused).problem, /repair budget/i);
  assert.match(output(refused).problem, /--over-budget/);
  assert.equal(readdirSync(evidencePath).filter((name) => name.endsWith('.log')).length, logsBefore);

  const allowed = output(cli(['--over-budget']));
  assert.equal(allowed.problem, null);
  assert.equal(allowed.runs, 4);
  const evidence = JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'));
  assert.equal(evidence.red.runs, 4);
  assert.equal(evidence.red.overBudget, true);
});

test('a changed assertion cannot overwrite saved red evidence without --replace-red', async () => {
  prepare();
  rmSync(join(evidencePath, 'evidence.json'), { force: true });
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const first = output(cli());
  const firstEvidence = JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'));
  const evidenceFile = join(evidencePath, 'evidence.json');
  const before = readFileSync(evidenceFile, 'utf8');
  const ref = spawnSync('git', ['rev-parse', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim();
  const specPath = join(fx.dir, 'tests', 'demo-1-cart-total.spec.ts');
  writeFileSync(specPath, readFileSync(specPath, 'utf8').replace("toBe('5')", "toBe('6')"));

  const refused = cli();
  assert.equal(refused.status, 1);
  assert.match(output(refused).problem, /expected steps changed.*replace-red/i);
  assert.match(output(refused).problem, /R1 total after removing a line/);
  assert.equal(readFileSync(evidenceFile, 'utf8'), before);
  assert.equal(spawnSync('git', ['rev-parse', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim(), ref);

  const replaced = cli(['--replace-red']);
  assert.equal(replaced.status, 0, replaced.stderr);
  const evidence = JSON.parse(readFileSync(first.evidenceFile, 'utf8'));
  assert.equal(evidence.green, null);
  assert.notDeepEqual(evidence.red.expectedSteps, firstEvidence.red.expectedSteps);
  assert.deepEqual(output(replaced).expectedStepsChanged, ['R1 total after removing a line > expected: total is 5']);
});

test('a setup failure leaves red evidence unchanged and names the dependency', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile: JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8')), environment: 'local', env: fx.env });
  output(cli());
  const evidenceFile = join(evidencePath, 'evidence.json');
  const before = readFileSync(evidenceFile, 'utf8');
  const failed = cli([], { FIXTURE_LOGIN: 'fail', FIXTURE_USER: 'fixture-user-value' });
  assert.equal(failed.status, 1);
  const summary = output(failed);
  assert.equal(summary.kind, 'dependency-failed');
  assert.equal(summary.failure.project, 'setup');
  assert.equal(summary.failure.title, 'authenticate');
  assert.equal(summary.failure.message, 'Error: fixture login failed for [masked]');
  assert.match(summary.problem, /Setup project "setup" failed at "authenticate"/);
  assert.ok(summary.logFile);
  assert.ok(summary.dashboard);
  assert.doesNotMatch(`${failed.stdout}${failed.stderr}`, /fixture-user-value/);
  assert.equal(readFileSync(evidenceFile, 'utf8'), before);
});

test('a red run is inconclusive when test code changes while Playwright is running', async (t) => {
  prepare();
  rmSync(join(evidencePath, 'evidence.json'), { force: true });
  spawnSync('git', ['update-ref', '-d', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir });
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const specPath = join(fx.dir, 'tests', 'demo-1-cart-total.spec.ts');
  const helperPath = join(fx.dir, 'tests', 'app.ts');
  const source = readFileSync(specPath, 'utf8');
  const helper = readFileSync(helperPath, 'utf8');
  t.after(() => {
    writeFileSync(specPath, source);
    writeFileSync(helperPath, helper);
  });
  writeFileSync(specPath, `import { appendFileSync } from 'node:fs';\n${source}\ntest('mutates helper during run', async () => appendFileSync('tests/app.ts', '\\n'));\n`);

  const result = cli();

  assert.equal(result.status, 1);
  assert.match(output(result).problem, /test code changed during the run/i);
  assert.equal(existsSync(join(evidencePath, 'evidence.json')), false);
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--hash', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim(), '');
});

test('a later run cannot replace proved red evidence without --replace-red', async () => {
  prepare();
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const first = output(cli());
  const evidenceFile = join(evidencePath, 'evidence.json');
  const before = readFileSync(evidenceFile, 'utf8');
  const ref = spawnSync('git', ['rev-parse', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim();
  const changed = { ...requirements, requirements: requirements.requirements.map((item) => item.id === 'R1' ? { ...item, actual: 'not the received value' } : item) };
  writeFileSync(join(evidencePath, 'requirements.json'), `${JSON.stringify(changed, null, 2)}\n`);

  const refused = cli();
  assert.equal(refused.status, 1);
  assert.match(output(refused).problem, /proved red.*replace-red/i);
  assert.equal(readFileSync(evidenceFile, 'utf8'), before);
  assert.equal(spawnSync('git', ['rev-parse', 'refs/scenario-test/demo-1-cart-total/red'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim(), ref);

  const replaced = cli(['--replace-red']);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(JSON.parse(readFileSync(first.evidenceFile, 'utf8')).green, null);
});

test('a confirmation is dropped when its failing step changes', async () => {
  prepare();
  rmSync(join(evidencePath, 'evidence.json'), { force: true });
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const first = output(cli());
  const confirm = spawnSync(process.execPath, [fileURLToPath(new URL('./evidence.mjs', import.meta.url)), 'confirm', '--spec', 'tests/demo-1-cart-total.spec.ts', '--test', 'R2 quantity badge', '--answer', 'test-wrong'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(confirm.status, 0, confirm.stderr);
  const specPath = join(fx.dir, 'tests', 'demo-1-cart-total.spec.ts');
  const source = readFileSync(specPath, 'utf8');
  writeFileSync(specPath, source.replace(/expected: badge shows [34]/, 'expected: badge shows 5'));

  const second = cli(['--replace-red']);
  assert.equal(second.status, 0, second.stderr);
  const evidence = JSON.parse(readFileSync(first.evidenceFile, 'utf8'));
  assert.deepEqual(evidence.confirmations, []);
  assert.equal(evidence.requirements.find((item) => item.id === 'R2').outcome, 'unconfirmed');
});
