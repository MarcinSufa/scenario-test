import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { probe } from './probe.mjs';
import { verify } from './verify.mjs';

const fx = copyFixture();
after(() => fx.cleanup());
const verifyScript = fileURLToPath(new URL('./verify.mjs', import.meta.url));
const runScript = fileURLToPath(new URL('./run.mjs', import.meta.url));
const evidencePath = evidenceDir(fx.dir, 'demo-2-clean', fx.env);
const specPath = join(fx.dir, 'tests', 'demo-2-clean.spec.ts');
const helperPath = join(fx.dir, 'tests', 'app.ts');
const originalHelper = readFileSync(helperPath, 'utf8');
const requirements = { reference: 'DEMO-2', kind: 'bug', requirements: [
  { id: 'R1', text: 'total after removing a line', actual: '10' },
  { id: 'R2', text: 'quantity badge' },
  { id: 'R3', text: 'discount line' },
] };
const spec = `import { expect, test } from '@playwright/test';
import { app } from './app';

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

test.fixme('R3 discount line', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'gap', description: 'not covered' }] }, async () => {});
`;

test('verify returns inconclusive when its evidence lock is held', async () => {
  mkdirSync(evidencePath, { recursive: true });
  const lockPath = join(evidencePath, '.lock');
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), specPath: 'tests/demo-2-clean.spec.ts' }));
  try {
    const result = await verify({ cwd: fx.dir, spec: 'tests/demo-2-clean.spec.ts', env: fx.env });
    assert.equal(result.result, 'inconclusive');
    assert.match(result.problem, /locked/i);
  } finally {
    rmSync(lockPath, { force: true });
  }
});

function output(result) {
  return JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
}

function cli(script, args = [], extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], { cwd: fx.dir, env: { ...fx.env, ...extraEnv }, encoding: 'utf8' });
}

const withDisputedR3 = { ...requirements, requirements: requirements.requirements.map((item) => item.id === 'R3' ? { ...item, dispute: { question: 'Show the discount line or not?', sources: ['Description'] } } : item) };

async function prepareRed(brief = requirements) {
  rmSync(evidencePath, { recursive: true, force: true });
  mkdirSync(evidencePath, { recursive: true });
  writeFileSync(join(evidencePath, 'requirements.json'), `${JSON.stringify(brief, null, 2)}\n`);
  writeFileSync(specPath, spec);
  writeFileSync(helperPath, originalHelper);
  await probe({ cwd: fx.dir, profile: JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8')), environment: 'local', env: fx.env });
  const red = cli(runScript, ['--spec', 'tests/demo-2-clean.spec.ts']);
  assert.equal(red.status, 0, red.stderr);
}

test('green on unchanged test code, naming the gap', async () => {
  await prepareRed();
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 0, result.stderr);
  const summary = output(result);
  assert.equal(summary.result, 'green-with-gaps');
  assert.deepEqual(summary.gaps, ['R3']);
  assert.ok(summary.dashboard);
  assert.ok(existsSync(summary.dashboard));
  const evidence = JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'));
  assert.equal(evidence.green.snapshot, evidence.red.snapshot);
});

test('the reference finds the spec', async () => {
  await prepareRed();
  const result = cli(verifyScript, ['--spec', 'demo-2'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(output(result).result, 'green-with-gaps');
});

test('without a red run there is nothing to verify', () => {
  rmSync(evidencePath, { recursive: true, force: true });
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(output(result).result, 'inconclusive');
});

test('a verification setup failure names the dependency and its masked failure', async () => {
  await prepareRed();
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_LOGIN: 'fail', FIXTURE_USER: 'fixture-user-value' });
  assert.equal(result.status, 1, result.stderr);
  const summary = output(result);
  assert.equal(summary.result, 'inconclusive');
  assert.equal(summary.kind, 'dependency-failed');
  assert.equal(summary.failure.project, 'setup');
  assert.equal(summary.failure.file, 'tests/auth.setup.ts');
  assert.equal(summary.failure.title, 'authenticate');
  assert.equal(summary.failure.status, 'failed');
  assert.equal(summary.failure.message, 'Error: fixture login failed for [masked]');
  assert.match(summary.problem, /Setup project "setup" failed at "authenticate"/);
  assert.ok(summary.logFile);
  assert.ok(summary.dashboard);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /fixture-user-value/);
});

test('verification is inconclusive when test code changes while Playwright is running', async (t) => {
  await prepareRed();
  spawnSync('git', ['update-ref', '-d', 'refs/scenario-test/demo-2-clean/green'], { cwd: fx.dir });
  const helperPath = join(fx.dir, 'tests', 'app.ts');
  const source = readFileSync(specPath, 'utf8');
  const helper = readFileSync(helperPath, 'utf8');
  t.after(() => {
    writeFileSync(specPath, source);
    writeFileSync(helperPath, helper);
  });
  writeFileSync(specPath, `import { appendFileSync } from 'node:fs';\n${source}\ntest('mutates helper during run', async () => appendFileSync('tests/app.ts', '\\n'));\n`);

  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });

  assert.equal(result.status, 1, result.stderr);
  assert.equal(output(result).result, 'inconclusive');
  assert.match(output(result).problem, /test code changed during the run/i);
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).green, null);
  assert.equal(spawnSync('git', ['show-ref', '--verify', '--hash', 'refs/scenario-test/demo-2-clean/green'], { cwd: fx.dir, encoding: 'utf8' }).stdout.trim(), '');
});

test('ordinary assertion failures remain conclusive after Playwright exits nonzero', async () => {
  await prepareRed();
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts']);
  assert.equal(result.status, 1, result.stderr);
  const summary = output(result);
  assert.equal(summary.result, 'failed');
  assert.ok(summary.failures.some((failure) => failure.status === 'failed'));
  assert.equal(`${result.stdout}${result.stderr}`.includes('Received: 10'), false);
});

test('a renamed test is not the same run', async () => {
  await prepareRed();
  writeFileSync(specPath, spec.replace('R2 quantity badge', 'R2 renamed quantity badge'));
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 1, result.stderr);
  const summary = output(result);
  assert.equal(summary.result, 'inconclusive');
  assert.match(summary.problem, /R2 quantity badge/);
  assert.match(summary.problem, /R2 renamed quantity badge/);
});

test('changed test code needs a person', async () => {
  await prepareRed();
  const appPath = join(fx.dir, 'tests', 'app.ts');
  writeFileSync(appPath, `${readFileSync(appPath, 'utf8')}\n// changed helper\n`);
  const pending = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(pending.status, 1, pending.stderr);
  assert.equal(output(pending).result, 'needs-acceptance');
  assert.deepEqual(output(pending).changedFiles, ['tests/app.ts']);
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).green, null);
  const accepted = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts', '--accept'], { FIXTURE_FIXED: '1' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(output(accepted).result, 'green-on-changed-test-code');
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).green.acceptedBy, 'person');
});

test('a gap on a disputed requirement turned into a test after the red run stops verification before Playwright, even with --accept', async () => {
  await prepareRed(withDisputedR3);
  writeFileSync(specPath, spec.replace("test.fixme('R3 discount line', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'gap', description: 'not covered' }] }, async () => {});", `test('R3 discount line', { annotation: [{ type: 'requirement', description: 'R3' }] }, async () => {
  await test.step('expected: no discount line', async () => {
    expect(1).toBe(1);
  });
});`));
  const greenLogs = () => readdirSync(evidencePath).filter((name) => /^green-.+\.log$/.test(name));
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts', '--accept'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(output(result).result, 'inconclusive');
  assert.match(output(result).problem, /disputed requirements have a test: R3;/);
  assert.deepEqual(greenLogs(), []);
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).green, null);
});

test('a brief that became fully disputed after the red run names its requirements even with the spec gone', async () => {
  await prepareRed();
  writeFileSync(join(evidencePath, 'requirements.json'), `${JSON.stringify({ ...requirements, requirements: requirements.requirements.map((item) => ({ ...item, dispute: { question: 'Which total?', sources: ['Description'] } })) }, null, 2)}\n`);
  rmSync(specPath);
  try {
    const result = cli(verifyScript, ['--spec', 'DEMO-2'], { FIXTURE_FIXED: '1' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(output(result).problem, /^Every requirement is disputed \(R1, R2, R3\)/);
  } finally {
    writeFileSync(specPath, spec);
  }
});

test('an edit inside an expected step is called out', async () => {
  await prepareRed();
  writeFileSync(specPath, spec.replace('expected: total is 5', 'expected: total is 6'));
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 1, result.stderr);
  const summary = output(result);
  assert.equal(summary.result, 'needs-acceptance');
  assert.deepEqual(summary.expectedStepsChanged, ['R1 total after removing a line > expected: total is 5']);
  assert.match(summary.specDiff, /expected: total is 6/);
});

function loseRedSnapshot() {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: fx.dir, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const { red } = JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8'));
  for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/scenario-test').split(/\r?\n/).filter(Boolean)) git('update-ref', '-d', ref);
  git('prune', '--expire=now');
  assert.notEqual(spawnSync('git', ['cat-file', '-e', red.snapshot], { cwd: fx.dir }).status, 0);
}

test('on a runner without the red snapshot, unchanged test code is still proved by its hash', async () => {
  await prepareRed();
  loseRedSnapshot();
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(output(result).result, 'green-with-gaps');
});

test('without the red snapshot, a changed helper is compared with the exact tree rebuilt from the red commit', async () => {
  await prepareRed();
  loseRedSnapshot();
  writeFileSync(helperPath, `${originalHelper}\n// changed\n`);
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  const summary = output(result);
  assert.equal(summary.result, 'needs-acceptance', summary.problem);
  assert.deepEqual(summary.changedFiles, ['tests/app.ts']);
});

test('a red snapshot that cannot be rebuilt stops verification and says how to bring it over, even with --accept', async () => {
  await prepareRed();
  loseRedSnapshot();
  writeFileSync(specPath, `${spec}\n// edited\n`);
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts', '--accept'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 1);
  const summary = output(result);
  assert.equal(summary.result, 'inconclusive');
  assert.match(summary.problem, /refs\/scenario-test\/demo-2-clean\/red/);
  assert.match(summary.problem, /evidence\.mjs export --spec tests\/demo-2-clean\.spec\.ts --out <folder>/);
  assert.match(summary.problem, /evidence\.mjs import <folder> --replace/);
  assert.equal(summary.logFile, null);
  assert.equal(JSON.parse(readFileSync(join(evidencePath, 'evidence.json'), 'utf8')).green, null);
});

test('a spec found by its reference but gone from disk is inconclusive, not a crash, when the red snapshot is lost', async () => {
  await prepareRed();
  loseRedSnapshot();
  rmSync(specPath);
  try {
    const result = cli(verifyScript, ['--spec', 'DEMO-2'], { FIXTURE_FIXED: '1' });
    assert.equal(result.status, 1);
    const summary = output(result);
    assert.equal(summary.result, 'inconclusive');
    assert.match(summary.problem, /refs\/scenario-test\/demo-2-clean\/red/);
  } finally {
    writeFileSync(specPath, spec);
  }
});

test('the pull request block gets its green line', async () => {
  await prepareRed();
  const result = cli(verifyScript, ['--spec', 'tests/demo-2-clean.spec.ts'], { FIXTURE_FIXED: '1' });
  assert.equal(result.status, 0, result.stderr);
  const block = cli(fileURLToPath(new URL('./evidence.mjs', import.meta.url)), ['block', '--spec', 'tests/demo-2-clean.spec.ts']);
  assert.equal(block.status, 0, block.stderr);
  assert.match(block.stdout, /^Green run: \d{4}-\d{2}-\d{2}, environment local, commit [a-f0-9]{7}, green with gaps: R3$/m);
});
