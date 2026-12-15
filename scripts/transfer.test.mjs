import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { probe, readLastProbe } from './probe.mjs';
import { run } from './run.mjs';

const fixtures = new Set();
const roots = new Set();
after(() => {
  for (const fixture of fixtures) fixture.cleanup();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const spec = 'tests/demo-3-cart.spec.ts';
const requirements = {
  reference: 'DEMO-3',
  kind: 'bug',
  requirements: [
    { id: 'R1', text: 'total after removing a line', actual: '10' },
    { id: 'R2', text: 'quantity badge', actual: '0' },
  ],
};
const specSource = `import { expect, test } from '@playwright/test';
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
`;
const evidenceScript = fileURLToPath(new URL('./evidence.mjs', import.meta.url));
const verifyScript = fileURLToPath(new URL('./verify.mjs', import.meta.url));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeFixture() {
  const fixture = copyFixture();
  fixtures.add(fixture);
  writeFileSync(join(fixture.dir, spec), specSource);
  git(fixture.dir, ['add', '--', spec]);
  git(fixture.dir, ['commit', '-qm', 'add the cart spec']);
  return fixture;
}

function transferRoot() {
  const root = mkdtempSync(join(tmpdir(), 'scenario-transfer-files-'));
  roots.add(root);
  return root;
}

function cloneTarget(source) {
  const root = mkdtempSync(join(dirname(source.dir), 'transfer-'));
  roots.add(root);
  const bare = join(root, 'remote.git');
  const target = join(root, 'target');
  execFileSync('git', ['clone', '--bare', source.dir, bare], { stdio: 'pipe' });
  try { git(source.dir, ['remote', 'set-url', 'origin', bare]); }
  catch { git(source.dir, ['remote', 'add', 'origin', bare]); }
  execFileSync('git', ['clone', bare, target], { stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'target@example.invalid'], { cwd: target, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Transfer Target'], { cwd: target, stdio: 'pipe' });
  writeFileSync(join(target, '.env.fixture'), readFileSync(join(source.dir, '.env.fixture')));
  return { dir: target, env: { ...process.env, SCENARIO_TEST_HOME: join(root, 'empty-home') }, home: join(root, 'empty-home') };
}

function evidencePath(fixture) {
  return evidenceDir(fixture.dir, 'demo-3-cart', fixture.env);
}

async function prepareRed(fixture, brief = requirements) {
  const profile = JSON.parse(readFileSync(join(fixture.dir, '.scenario-test', 'profile.json'), 'utf8'));
  const dir = evidencePath(fixture);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'requirements.json'), `${JSON.stringify({ ...brief, specFile: spec }, null, 2)}\n`);
  await probe({ cwd: fixture.dir, profile, environment: 'local', env: fixture.env });
  const result = await run({ cwd: fixture.dir, spec, env: fixture.env });
  assert.equal(result.problem, null, result.problem);
  assert.equal(result.verdict, 'partial');
  return { dir, result };
}

function cli(cwd, env, args, script = evidenceScript) {
  return spawnSync(process.execPath, [script, ...args], { cwd, env, encoding: 'utf8' });
}

function jsonOutput(result) {
  const line = `${result.stdout}${result.stderr}`.trim().split(/\r?\n/).at(-1);
  try { return JSON.parse(line); } catch { assert.fail(`Expected JSON output, got: ${line}`); }
}

function exportFolder(fixture, out) {
  return cli(fixture.dir, fixture.env, ['export', '--spec', spec, '--out', out]);
}

function importFolder(fixture, from, replace = false) {
  return cli(fixture.dir, fixture.env, ['import', from, ...(replace ? ['--replace'] : [])]);
}

function allFiles(root) {
  const files = [];
  for (const name of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, name.name);
    if (name.isDirectory()) files.push(...allFiles(path));
    else files.push(path);
  }
  return files;
}

test('export and import transfer the red snapshot and portable evidence without local artifacts', async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  const { dir: sourceEvidence } = await prepareRed(source);
  const refsBeforeExport = git(source.dir, ['for-each-ref']);
  const out = join(transferRoot(), 'export');

  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  const summary = jsonOutput(exported);
  assert.equal(summary.out, out);
  assert.ok(summary.files.includes('manifest.json'));
  assert.ok(summary.files.includes('red.bundle'));
  assert.match(summary.redCommit, /^[a-f0-9]{40}$/);

  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  const packedEvidence = JSON.parse(readFileSync(join(out, 'evidence.json'), 'utf8'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.specFile, spec);
  assert.equal(manifest.reference, 'DEMO-3');
  assert.deepEqual(manifest.probes, ['local']);
  assert.ok(existsSync(join(out, 'probes', 'local.json')));
  assert.equal(packedEvidence.red.snapshot, JSON.parse(readFileSync(join(sourceEvidence, 'evidence.json'), 'utf8')).red.snapshot);
  assert.equal(Object.hasOwn(packedEvidence.red, 'reportFile'), false);
  assert.equal(Object.hasOwn(packedEvidence.red, 'logFile'), false);
  assert.equal(Object.hasOwn(packedEvidence.red, 'dashboard'), false);
  const archiveText = allFiles(out).map((path) => readFileSync(path).toString('utf8')).join('\n');
  assert.doesNotMatch(archiveText, /fixture@example\.invalid|target@example\.invalid/);
  for (const home of [source.home, JSON.stringify(source.home).slice(1, -1), source.home.replaceAll('\\', '/')]) assert.equal(archiveText.includes(home), false);
  assert.equal(allFiles(out).some((path) => /(?:\.log|\.report\.json|\.webm|\.mp4)$/i.test(path)), false);
  assert.equal(allFiles(out).some((path) => /dashboard/i.test(path)), false);

  const targetProfile = JSON.parse(readFileSync(join(target.dir, '.scenario-test', 'profile.json'), 'utf8'));
  const newerProbe = await probe({ cwd: target.dir, profile: targetProfile, environment: 'local', env: target.env });
  assert.equal(newerProbe.ok, true);
  const probeBeforeImport = readLastProbe(target.dir, 'local', target.env);
  const imported = importFolder(target, out);
  assert.equal(imported.status, 0, imported.stderr);
  const importedSummary = jsonOutput(imported);
  assert.equal(importedSummary.specFile, spec);
  assert.equal(importedSummary.reference, 'DEMO-3');
  assert.equal(importedSummary.redCommitAvailable, true);
  const targetDir = evidenceDir(target.dir, 'demo-3-cart', target.env);
  const importedEvidence = JSON.parse(readFileSync(join(targetDir, 'evidence.json'), 'utf8'));
  assert.equal(importedEvidence.red.snapshot, packedEvidence.red.snapshot);
  assert.equal(summary.redCommit, packedEvidence.red.commit);
  const [wrapperCommit] = git(target.dir, ['bundle', 'list-heads', join(out, 'red.bundle')]).split(' ');
  const bundledCommit = git(target.dir, ['cat-file', 'commit', wrapperCommit]);
  assert.doesNotMatch(bundledCommit, /^parent |fixture@example\.invalid|Scenario Fixture/m);
  assert.equal(git(source.dir, ['for-each-ref']), refsBeforeExport);
  assert.deepEqual(readLastProbe(target.dir, 'local', target.env), probeBeforeImport);
  assert.equal(git(target.dir, ['rev-parse', 'refs/scenario-test/demo-3-cart/red^{tree}']), packedEvidence.red.snapshot);
  assert.deepEqual(git(target.dir, ['for-each-ref', '--format=%(refname)', 'refs/scenario-test']).split(/\r?\n/), ['refs/scenario-test/demo-3-cart/red']);
});

test('imported red snapshot makes verify report green after the fix and show the travelled spec diff when code changed', async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  writeFileSync(join(source.dir, '.transfer-commit-marker'), 'not part of the test snapshot\n');
  git(source.dir, ['add', '.transfer-commit-marker']);
  git(source.dir, ['commit', '-qm', 'source commit absent from target']);
  const { dir: sourceEvidence } = await prepareRed(source);
  const evidenceFile = join(sourceEvidence, 'evidence.json');
  const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'));
  evidence.red.causes = [
    { test: 'R1 total after removing a line', project: 'main', locations: [{ file: 'tests/app.ts', line: 1 }] },
    { test: 'R2 quantity badge', project: 'main', locations: [{ file: 'tests/app.ts', line: 1 }], writtenAfterFix: true },
  ];
  writeFileSync(evidenceFile, `${JSON.stringify(evidence, null, 2)}\n`);
  const out = join(transferRoot(), 'export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  const imported = importFolder(target, out);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(jsonOutput(imported).redCommitAvailable, false);

  target.env.FIXTURE_FIXED = '1';
  const green = cli(target.dir, target.env, ['--spec', spec], verifyScript);
  assert.equal(green.status, 0, green.stderr);
  const greenResult = jsonOutput(green);
  assert.equal(greenResult.result, 'green');
  assert.deepEqual(greenResult.causeCheck.map((item) => item.changed), [[], []]);
  assert.equal(greenResult.causeCheck[0].check, 'red commit not available');
  assert.equal(greenResult.causeCheck[1].check, 'not independent');

  const specPath = join(target.dir, spec);
  writeFileSync(specPath, `${readFileSync(specPath, 'utf8')}\n// destination-only test edit\n`);
  const changed = cli(target.dir, target.env, ['--spec', spec], verifyScript);
  assert.equal(changed.status, 1);
  const changedResult = jsonOutput(changed);
  assert.equal(changedResult.result, 'needs-acceptance');
  assert.deepEqual(changedResult.changedFiles, [spec]);
  assert.match(changedResult.specDiff, /destination-only test edit/);
});

test('a confirmation after import changes the partial verdict to red-first', async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  await prepareRed(source);
  const out = join(transferRoot(), 'export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  const imported = importFolder(target, out);
  assert.equal(imported.status, 0, imported.stderr);

  const confirmation = cli(target.dir, target.env, ['confirm', '--spec', spec, '--test', 'R2 quantity badge', '--answer', 'bug']);
  assert.equal(confirmation.status, 0, confirmation.stderr);
  assert.equal(jsonOutput(confirmation).verdict, 'red-first');
  const evidenceFile = join(evidenceDir(target.dir, 'demo-3-cart', target.env), 'evidence.json');
  const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'));
  assert.equal(evidence.red.tests.find((item) => item.title === 'R2 quantity badge').outcome, 'proved-red-person');
  assert.equal(evidence.verdict, 'red-first');
});

test('portable evidence preserves derived assertions and import refuses malformed fields before writing', async () => {
  const source = makeFixture();
  const { dir: sourceEvidence } = await prepareRed(source);
  const out = join(transferRoot(), 'derived-export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  const packedPath = join(out, 'evidence.json');
  const packed = JSON.parse(readFileSync(packedPath, 'utf8'));
  const title = packed.red.tests[0].title;
  packed.red.tests[0].assertion = { line: 12, text: "expect(total).toBe('10');" };
  packed.red.tests[0].derivedActual = { value: '10', reasoning: 'The fixture establishes this total.' };
  writeFileSync(packedPath, `${JSON.stringify(packed, null, 2)}\n`);

  const validFolder = join(transferRoot(), 'valid-derived');
  mkdirSync(validFolder);
  for (const file of allFiles(out)) {
    const destination = join(validFolder, file.slice(out.length + 1));
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, readFileSync(file));
  }
  const validTarget = cloneTarget(source);
  const imported = importFolder(validTarget, validFolder);
  assert.equal(imported.status, 0, imported.stderr);
  const copied = JSON.parse(readFileSync(join(evidenceDir(validTarget.dir, 'demo-3-cart', validTarget.env), 'evidence.json'), 'utf8'));
  const copiedFact = copied.red.tests.find((item) => item.title === title);
  assert.deepEqual(copiedFact.assertion, { line: 12, text: "expect(total).toBe('10');" });
  assert.deepEqual(copiedFact.derivedActual, { value: '10', reasoning: 'The fixture establishes this total.' });

  for (const [field, breakEvidence] of [
    ['assertion', (red) => { red.tests[0].assertion = { line: '12', text: 'expect(total).toBe(10);' }; }],
    ['derivedActual', (red) => { red.tests[0].derivedActual = { value: 10, reasoning: 'The fixture establishes this total.' }; }],
    ['simulated', (red) => { red.tests[0].simulated = 'patched the shipping response'; }],
    ['simulated-item', (red) => { red.tests[0].simulated = [{ description: 'patched' }]; }],
    ['skippedSetup', (red) => { red.skippedSetup = 'seed'; }],
    ['skippedSetup-item', (red) => { red.skippedSetup = [1]; }],
  ]) {
    const folder = join(transferRoot(), `bad-${field}`);
    mkdirSync(folder);
    for (const file of allFiles(validFolder)) {
      const destination = join(folder, file.slice(validFolder.length + 1));
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, readFileSync(file));
    }
    const badEvidence = JSON.parse(readFileSync(join(folder, 'evidence.json'), 'utf8'));
    breakEvidence(badEvidence.red);
    writeFileSync(join(folder, 'evidence.json'), JSON.stringify(badEvidence));
    const target = cloneTarget(source);
    const rejected = importFolder(target, folder);
    assert.equal(rejected.status, 1, field);
    assert.match(jsonOutput(rejected).problem, /malformed/, field);
    assert.equal(existsSync(join(target.home, 'evidence')), false);
  }
});

test('a command from open confirmations can confirm a derived red after export and import', async () => {
  const { outcomeOf } = await import('./lib/outcome.mjs');
  const source = makeFixture();
  const target = cloneTarget(source);
  const brief = { reference: 'DEMO-3', kind: 'bug', requirements: [{ id: 'R1', text: 'total after removing a line', actual: '10', actualSource: 'derived', actualReasoning: 'The fixture sets the remaining total to 10.' }] };
  const { dir: sourceEvidence } = await prepareRed(source, brief);
  const before = JSON.parse(readFileSync(join(sourceEvidence, 'evidence.json'), 'utf8'));
  assert.equal(before.verdict, 'partial');
  assert.deepEqual(before.red.tests.find((item) => item.requirement === 'R1').derivedActual, { value: '10', reasoning: brief.requirements[0].actualReasoning });
  const out = join(transferRoot(), 'derived-confirm-export');
  assert.equal(exportFolder(source, out).status, 0);
  assert.equal(importFolder(target, out).status, 0);

  const targetEvidenceFile = join(evidenceDir(target.dir, 'demo-3-cart', target.env), 'evidence.json');
  const targetEvidence = JSON.parse(readFileSync(targetEvidenceFile, 'utf8'));
  const confirmation = outcomeOf({
    brief: { ...brief, specFile: spec }, evidence: targetEvidence,
    stages: [{ stage: 'red', result: { verdict: 'partial' } }],
  }).openConfirmations[0];
  assert.ok(confirmation.commands.bug.includes("--answer bug"));
  const tokens = confirmation.commands.bug.match(/"[^\"]*"|'[^']*'|[^\s]+/g).map((token) => token.replace(/^['"]|['"]$/g, ''));
  tokens[0] = process.execPath;
  tokens[1] = evidenceScript;
  const confirmed = spawnSync(tokens[0], tokens.slice(1), { cwd: target.dir, env: target.env, encoding: 'utf8' });
  assert.equal(confirmed.status, 0, confirmed.stderr);
  assert.equal(jsonOutput(confirmed).verdict, 'red-first');
  const after = JSON.parse(readFileSync(targetEvidenceFile, 'utf8'));
  assert.equal(after.verdict, 'red-first');
  assert.equal(after.red.tests.find((item) => item.requirement === 'R1').outcome, 'proved-red-person');
});

test('unsafe spec path, mismatched bundle tree, and existing red are refused without writes', async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  await prepareRed(source);
  const out = join(transferRoot(), 'export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);

  const unsafe = join(dirname(out), 'unsafe');
  mkdirSync(unsafe);
  for (const file of allFiles(out)) {
    const relative = file.slice(out.length + 1);
    const dest = join(unsafe, relative);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(file));
  }
  for (const name of ['manifest.json', 'requirements.json', 'evidence.json']) {
    const content = JSON.parse(readFileSync(join(unsafe, name), 'utf8'));
    writeFileSync(join(unsafe, name), JSON.stringify({ ...content, specFile: '../outside.spec.ts' }));
  }
  const unsafeImport = importFolder(target, unsafe);
  assert.equal(unsafeImport.status, 1);
  assert.ok(jsonOutput(unsafeImport).problem);
  assert.equal(existsSync(join(target.home, 'evidence')), false);

  const mismatch = join(dirname(out), 'mismatch');
  mkdirSync(mismatch);
  for (const file of allFiles(out)) {
    const relative = file.slice(out.length + 1);
    const dest = join(mismatch, relative);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(file));
  }
  const wrongRepo = mkdtempSync(join(tmpdir(), 'scenario-wrong-bundle-'));
  roots.add(wrongRepo);
  execFileSync('git', ['init', '-q'], { cwd: wrongRepo, stdio: 'pipe' });
  writeFileSync(join(wrongRepo, 'other.txt'), 'different tree');
  git(wrongRepo, ['add', '-A']);
  git(wrongRepo, ['-c', 'user.name=Other', '-c', 'user.email=other@example.invalid', 'commit', '-qm', 'wrong tree']);
  const wrongBundle = join(wrongRepo, 'wrong.bundle');
  execFileSync('git', ['bundle', 'create', wrongBundle, 'HEAD'], { cwd: wrongRepo, stdio: 'pipe' });
  writeFileSync(join(mismatch, 'red.bundle'), readFileSync(wrongBundle));
  const mismatchImport = importFolder(target, mismatch);
  assert.equal(mismatchImport.status, 1);
  assert.ok(jsonOutput(mismatchImport).problem);
  assert.equal(existsSync(join(target.home, 'evidence')), false);
  assert.equal(git(target.dir, ['for-each-ref', 'refs/scenario-test']), '');

  const validImport = importFolder(target, out);
  assert.equal(validImport.status, 0, validImport.stderr);
  const before = allFiles(join(target.home, 'evidence')).map((path) => [path, readFileSync(path)]);
  const existingRed = importFolder(target, out);
  assert.equal(existingRed.status, 1);
  assert.ok(jsonOutput(existingRed).problem);
  for (const [path, contents] of before) assert.deepEqual(readFileSync(path), contents);
  const replaced = importFolder(target, out, true);
  assert.equal(replaced.status, 0, replaced.stderr);
});

test('export masks the values of the variables the profile requires', async () => {
  const source = makeFixture();
  await prepareRed(source, { ...requirements, requirements: [{ ...requirements.requirements[0], text: 'total for fixture-user-value' }, requirements.requirements[1]] });
  const out = join(transferRoot(), 'export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  for (const name of ['requirements.json', 'evidence.json']) assert.doesNotMatch(readFileSync(join(out, name), 'utf8'), /fixture-user-value/, name);
  assert.match(readFileSync(join(out, 'requirements.json'), 'utf8'), /\[masked\]/);
});

test('a replacement import that fails after it started leaves the earlier proof and red ref as they were', { skip: process.getuid?.() === 0 && 'root ignores read-only files' }, async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  await prepareRed(source);
  const out = join(transferRoot(), 'export');
  assert.equal(exportFolder(source, out).status, 0);
  assert.equal(importFolder(target, out).status, 0);
  const dir = evidencePath(target);
  const before = readFileSync(join(dir, 'evidence.json'), 'utf8');
  const ref = git(target.dir, ['for-each-ref', 'refs/scenario-test']);
  chmodSync(join(dir, 'requirements.json'), 0o444);
  try {
    const failed = importFolder(target, out, true);
    assert.equal(failed.status, 1, failed.stdout);
  } finally {
    chmodSync(join(dir, 'requirements.json'), 0o644);
  }
  assert.equal(readFileSync(join(dir, 'evidence.json'), 'utf8'), before);
  assert.equal(git(target.dir, ['for-each-ref', 'refs/scenario-test']), ref);
});

test('export refuses a nonempty destination and an absent red run', async () => {
  const fixture = makeFixture();
  const root = transferRoot();
  const absent = join(root, 'no-red');
  const noRed = exportFolder(fixture, absent);
  assert.equal(noRed.status, 1);
  assert.ok(jsonOutput(noRed).problem);
  assert.equal(existsSync(absent), false);

  await prepareRed(fixture);
  const occupied = join(root, 'occupied');
  mkdirSync(occupied);
  writeFileSync(join(occupied, 'keep.txt'), 'keep');
  const refused = exportFolder(fixture, occupied);
  assert.equal(refused.status, 1);
  assert.ok(jsonOutput(refused).problem);
  assert.equal(readFileSync(join(occupied, 'keep.txt'), 'utf8'), 'keep');
  const empty = join(root, 'empty');
  mkdirSync(empty);
  const accepted = exportFolder(fixture, empty);
  assert.equal(accepted.status, 0, accepted.stderr);
});

test('import checks needsSetup against the profile of the receiving clone before it writes', async () => {
  const source = makeFixture();
  const target = cloneTarget(source);
  await prepareRed(source);
  const out = join(transferRoot(), 'export');
  const exported = exportFolder(source, out);
  assert.equal(exported.status, 0, exported.stderr);
  const briefFile = join(out, 'requirements.json');
  writeFileSync(briefFile, JSON.stringify({ ...JSON.parse(readFileSync(briefFile, 'utf8')), needsSetup: ['seed'] }));

  const refused = importFolder(target, out);
  assert.equal(refused.status, 1);
  assert.match(jsonOutput(refused).problem, /Unknown optional setup seed/);
  assert.equal(existsSync(join(target.home, 'evidence')), false);
  assert.equal(git(target.dir, ['for-each-ref', 'refs/scenario-test']), '');

  const profileFile = join(target.dir, '.scenario-test', 'profile.json');
  writeFileSync(profileFile, JSON.stringify({ ...JSON.parse(readFileSync(profileFile, 'utf8')), configFiles: ['playwright.config.ts'], optionalSetup: { seed: { provides: 'records' } } }));
  const accepted = importFolder(target, out);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(evidencePath(target), 'requirements.json'), 'utf8')).needsSetup, ['seed']);
});
