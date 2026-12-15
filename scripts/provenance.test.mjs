import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { probe } from './probe.mjs';

const runScript = fileURLToPath(new URL('./run.mjs', import.meta.url));
const verifyScript = fileURLToPath(new URL('./verify.mjs', import.meta.url));

test('red and green commands record setup provenance and simulated input in evidence and JSON output', async (t) => {
  const fx = copyFixture();
  t.after(() => fx.cleanup());
  const spec = 'tests/demo-2-clean.spec.ts';
  const specPath = join(fx.dir, spec);
  const setupPath = join(fx.dir, 'tests', 'auth.setup.ts');
  const setup = readFileSync(setupPath, 'utf8');
  const profilePath = join(fx.dir, '.scenario-test', 'profile.json');
  const profile = JSON.parse(readFileSync(profilePath, 'utf8'));
  profile.pageObjects = ['tests/pages/**'];
  writeFileSync(profilePath, JSON.stringify(profile));
  mkdirSync(join(fx.dir, 'tests', 'pages'), { recursive: true });
  writeFileSync(join(fx.dir, 'tests', 'pages', 'cart page.ts'), 'export const page = "cart";\n');
  const source = readFileSync(specPath, 'utf8').replace("{ type: 'requirement', description: 'R1' }", "{ type: 'requirement', description: 'R1' }, { type: 'simulated', description: 'patched the shipping response' }");
  const dir = evidenceDir(fx.dir, 'demo-2-clean', fx.env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'requirements.json'), JSON.stringify({ reference: 'DEMO-2', kind: 'bug', specFile: spec, requirements: [{ id: 'R1', text: 'total', actual: '10' }, { id: 'R2', text: 'empty cart' }, { id: 'R3', text: 'receipt' }] }));
  writeFileSync(specPath, source);
  writeFileSync(setupPath, `${setup}\n// provenance edit\n`);
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const red = spawnSync(process.execPath, [runScript, '--spec', spec], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(red.status, 0, red.stderr);
  const redOutput = JSON.parse(red.stdout.trim().split(/\r?\n/).at(-1));
  const evidenceFile = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8'));
  assert.deepEqual(evidenceFile.red.modifiedSetup, ['tests/auth.setup.ts']);
  assert.ok(evidenceFile.red.tests.find((fact) => fact.requirement === 'R1').simulated.includes('patched the shipping response'));
  assert.deepEqual(redOutput.modifiedSetup, ['tests/auth.setup.ts']);
  assert.deepEqual(redOutput.uncommittedTestFiles, ['tests/pages/cart page.ts']);
  assert.deepEqual(redOutput.simulated, [{ test: 'R1 total after removing a line', requirement: 'R1', description: 'patched the shipping response' }]);

  const green = spawnSync(process.execPath, [verifyScript, '--spec', spec], { cwd: fx.dir, env: { ...fx.env, FIXTURE_FIXED: '1' }, encoding: 'utf8' });
  assert.equal(green.status, 0, green.stdout);
  const greenOutput = JSON.parse(green.stdout.trim().split(/\r?\n/).at(-1));
  const updated = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8'));
  assert.deepEqual(updated.green.modifiedSetup, ['tests/auth.setup.ts']);
  assert.deepEqual(greenOutput.modifiedSetup, ['tests/auth.setup.ts']);
  assert.deepEqual(greenOutput.uncommittedTestFiles, ['tests/pages/cart page.ts']);
});

test('a committed tree gives empty provenance lists', async (t) => {
  const fx = copyFixture();
  t.after(() => fx.cleanup());
  const spec = 'tests/demo-2-clean.spec.ts';
  const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
  const git = (...args) => spawnSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', ...args], { cwd: fx.dir, encoding: 'utf8' });
  git('add', '-A');
  git('commit', '-m', 'fixture', '--allow-empty');
  assert.equal(git('status', '--porcelain').stdout, '');
  const dir = evidenceDir(fx.dir, 'demo-2-clean', fx.env);
  writeFileSync(join(dir, 'requirements.json'), JSON.stringify({ reference: 'DEMO-2', kind: 'bug', specFile: spec, requirements: [{ id: 'R1', text: 'total', actual: '10' }, { id: 'R2', text: 'empty cart' }, { id: 'R3', text: 'receipt' }] }));
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const red = spawnSync(process.execPath, [runScript, '--spec', spec], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(red.status, 0, red.stdout);
  const output = JSON.parse(red.stdout);
  assert.deepEqual([output.modifiedSetup, output.uncommittedTestFiles, output.simulated], [[], [], []]);
});

test('a spec named with backslashes runs as the same spec and is not listed as other uncommitted test code', async (t) => {
  const fx = copyFixture();
  t.after(() => fx.cleanup());
  const spec = 'tests/demo-2-clean.spec.ts';
  const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
  writeFileSync(join(fx.dir, spec), `${readFileSync(join(fx.dir, spec), 'utf8')}\n// edited\n`);
  const dir = evidenceDir(fx.dir, 'demo-2-clean', fx.env);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'requirements.json'), JSON.stringify({ reference: 'DEMO-2', kind: 'bug', specFile: spec, requirements: [{ id: 'R1', text: 'total', actual: '10' }, { id: 'R2', text: 'empty cart' }, { id: 'R3', text: 'receipt' }] }));
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  const red = spawnSync(process.execPath, [runScript, '--spec', spec.replaceAll('/', '\\')], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(red.status, 0, red.stdout);
  assert.deepEqual(JSON.parse(red.stdout.trim().split(/\r?\n/).at(-1)).uncommittedTestFiles, []);
  assert.equal(JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')).specFile, spec);
});
