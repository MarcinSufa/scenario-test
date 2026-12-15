import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { probe } from './probe.mjs';
import { evidenceDir, specNameOf } from './lib/context.mjs';
import { run } from './run.mjs';
import { verify } from './verify.mjs';

function prepareOptionalSetup(fx, { spec = 'scenario-test-probe.spec.ts', mainDependencies = ['seed'], loginFails = false, prepare = false } = {}) {
  mkdirSync(join(fx.dir, 'tests'), { recursive: true });
  const prepareProject = prepare ? `\n  { name: 'prepare', testMatch: /prepare\\.setup\\.ts/, dependencies: ['seed'] },` : '';
  const config = `import { defineConfig } from '@playwright/test';\nexport default defineConfig({ testDir: './tests', reporter: 'list', use: { baseURL: process.env.FIXTURE_BASE_URL }, projects: [\n  { name: 'setup', testMatch: /login\\.setup\\.ts/ },\n  { name: 'seed', testMatch: /seed\\.setup\\.ts/, dependencies: ['setup'] },${prepareProject}\n  { name: 'main', testMatch: /(scenario-test-probe\\.spec\\.ts|${spec.replaceAll('.', '\\.')})$/, dependencies: ${JSON.stringify(mainDependencies)} },\n] });\n`;
  writeFileSync(join(fx.dir, 'playwright.config.ts'), config);
  const profilePath = join(fx.dir, '.scenario-test', 'profile.json');
  const profile = {
    ...JSON.parse(readFileSync(profilePath, 'utf8')),
    configFiles: ['playwright.config.ts'],
    optionalSetup: { seed: { provides: 'fixture records', dataFile: 'tests/seed-data.json' } },
  };
  writeFileSync(profilePath, JSON.stringify(profile));
  const markerFile = join(fx.dir, 'setup-markers.txt');
  const loginExpectation = loginFails ? "expect('login failed').toBe('login passed');" : '';
  writeFileSync(join(fx.dir, 'tests', 'login.setup.ts'), `import { test, expect } from '@playwright/test';\nimport { appendFileSync } from 'node:fs';\ntest('login setup', async () => { appendFileSync(process.env.OPTIONAL_SETUP_MARKERS, 'login\\n'); ${loginExpectation} });\n`);
  writeFileSync(join(fx.dir, 'tests', 'seed.setup.ts'), `import { test, expect } from '@playwright/test';\nimport { appendFileSync } from 'node:fs';\ntest('optional seed fails if run', async () => { appendFileSync(process.env.OPTIONAL_SETUP_MARKERS, 'seed\\n'); expect('seed ran').toBe('seed skipped'); });\n`);
  if (prepare) writeFileSync(join(fx.dir, 'tests', 'prepare.setup.ts'), `import { test } from '@playwright/test';\nimport { appendFileSync } from 'node:fs';\ntest('prepare setup', async () => { appendFileSync(process.env.OPTIONAL_SETUP_MARKERS, 'prepare\\n'); });\n`);
  return { profile, profilePath, markerFile, env: { ...fx.env, OPTIONAL_SETUP_MARKERS: markerFile } };
}

function resultProjectNames(report) {
  const names = [];
  function visit(suites) {
    for (const suite of suites || []) {
      for (const spec of suite.specs || []) {
        for (const testCase of spec.tests || []) {
          if ((testCase.results || []).length) names.push(testCase.projectName);
        }
      }
      visit(suite.suites);
    }
  }
  visit(report.suites);
  return names;
}

test('probe skips the failing optional seed and the Playwright setup marker proves login ran', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx);

    const result = await probe({
      cwd: fx.dir,
      profile: setup.profile,
      environment: 'local',
      env: setup.env,
    });

    assert.equal(result.ok, true, result.failure || result.kind || 'probe failed');
    assert.equal(readFileSync(setup.markerFile, 'utf8'), 'login\n');
  } finally {
    fx.cleanup();
  }
});

test('an optional seed reached only through another setup project is skipped too', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx, { mainDependencies: ['prepare'], prepare: true });
    const result = await probe({ cwd: fx.dir, profile: setup.profile, environment: 'local', env: setup.env });
    assert.equal(result.ok, true, result.failure || result.kind || 'probe failed');
    assert.deepEqual(readFileSync(setup.markerFile, 'utf8').trim().split(/\r?\n/), ['login', 'prepare']);
  } finally {
    fx.cleanup();
  }
});

test('red records the omitted seed and verify keeps that condition after the profile entry is removed', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx, { spec: 'optional-run.spec.ts' });
    const { profile, profilePath, markerFile, env } = setup;
    const spec = 'tests/optional-run.spec.ts';
    writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\ntest('self contained scenario is red', async () => expect(1).toBe(2));\n`);
    const probeResult = await probe({ cwd: fx.dir, profile, environment: 'local', env });
    assert.equal(probeResult.ok, true, probeResult.failure || probeResult.kind || 'probe failed');

    const evidencePath = join(evidenceDir(fx.dir, specNameOf(spec, profile), env), 'requirements.json');
    writeFileSync(evidencePath, JSON.stringify({ reference: null, kind: 'scenario', requirements: [], specFile: spec }));
    const red = await run({ cwd: fx.dir, spec, env });
    assert.equal(red.problem, null, red.problem || 'red run did not complete');
    const evidenceFile = join(evidenceDir(fx.dir, specNameOf(spec, profile), env), 'evidence.json');
    const evidence = JSON.parse(readFileSync(evidenceFile, 'utf8'));
    assert.deepEqual(evidence.red.skippedSetup, ['seed']);
    const redReport = JSON.parse(readFileSync(evidence.red.reportFile, 'utf8'));
    const redProjects = resultProjectNames(redReport);
    assert.ok(redProjects.includes('setup'));
    assert.equal(redProjects.includes('seed'), false);

    writeFileSync(join(fx.dir, spec), `import { test, expect } from '@playwright/test';\ntest('self contained scenario is red', async () => expect(1).toBe(1));\n`);
    const withoutOptionalSetup = { ...profile };
    delete withoutOptionalSetup.optionalSetup;
    writeFileSync(profilePath, JSON.stringify(withoutOptionalSetup));
    const green = await verify({ cwd: fx.dir, spec, accept: true, env });
    assert.equal(green.result, 'green-on-changed-test-code');
    const greenReport = JSON.parse(readFileSync(green.logFile.replace(/\.log$/, '.report.json'), 'utf8'));
    assert.equal(resultProjectNames(greenReport).includes('seed'), false);
    assert.deepEqual(readFileSync(markerFile, 'utf8').trim().split(/\r?\n/), ['login', 'login', 'login']);
  } finally {
    fx.cleanup();
  }
});

test('a brief that needs the optional seed gets dependency-failed when that seed fails', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx, { spec: 'optional-needs-seed.spec.ts' });
    const { profile, env, markerFile } = setup;
    const spec = 'tests/optional-needs-seed.spec.ts';
    writeFileSync(join(fx.dir, spec), `import { test } from '@playwright/test';\ntest('scenario needs seeded records', async () => {});\n`);
    const probeResult = await probe({ cwd: fx.dir, profile, environment: 'local', env });
    assert.equal(probeResult.ok, true, probeResult.failure || probeResult.kind || 'probe failed');
    const evidenceDirectory = evidenceDir(fx.dir, specNameOf(spec, profile), env);
    writeFileSync(join(evidenceDirectory, 'requirements.json'), JSON.stringify({ reference: null, kind: 'scenario', requirements: [], needsSetup: ['seed'], specFile: spec }));

    const result = await run({ cwd: fx.dir, spec, env });
    assert.equal(result.kind, 'dependency-failed');
    assert.match(result.problem, /seed/);
    assert.deepEqual(readFileSync(markerFile, 'utf8').trim().split(/\r?\n/), ['login', 'login', 'seed']);
  } finally {
    fx.cleanup();
  }
});

test('a failing login remains a dependency-failed setup project', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx, { loginFails: true });
    const { profile, markerFile, env } = setup;
    const result = await probe({ cwd: fx.dir, profile, environment: 'local', env });
    assert.equal(result.kind, 'dependency-failed');
    assert.match(JSON.stringify(result.failure), /setup/i);
    assert.deepEqual(readFileSync(markerFile, 'utf8').trim().split(/\r?\n/), ['login']);
  } finally {
    fx.cleanup();
  }
});

test('probe CLI with --with-setup seed runs the seed and reports dependency-failed naming seed', () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx);
    const cli = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'probe.mjs'), '--with-setup', 'seed'], {
      cwd: fx.dir,
      env: setup.env,
      encoding: 'utf8',
    });
    assert.equal(cli.status, 1);
    assert.match(cli.stdout, /dependency-failed/);
    assert.match(cli.stdout, /seed/);
    assert.deepEqual(readFileSync(setup.markerFile, 'utf8').trim().split(/\r?\n/), ['login', 'seed']);
    assert.equal(existsSync(join(fx.dir, setup.profile.probePath)), false);
  } finally {
    fx.cleanup();
  }
});

test('probe CLI rejects an unknown --with-setup name and leaves no probe spec', () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx);
    const cli = spawnSync(process.execPath, [join(process.cwd(), 'scripts', 'probe.mjs'), '--with-setup', 'missing'], {
      cwd: fx.dir,
      env: setup.env,
      encoding: 'utf8',
    });
    assert.equal(cli.status, 1);
    assert.match(cli.stderr, /Unknown optional setup missing/);
    assert.equal(existsSync(join(fx.dir, setup.profile.probePath)), false);
  } finally {
    fx.cleanup();
  }
});

test('an unknown needsSetup name is inconclusive before Playwright starts and spends no budget', async () => {
  const fx = copyFixture();
  try {
    const setup = prepareOptionalSetup(fx, { spec: 'optional-unknown.spec.ts' });
    const spec = 'tests/optional-unknown.spec.ts';
    writeFileSync(join(fx.dir, spec), `import { test } from '@playwright/test';\ntest('scenario', async () => {});\n`);
    const probeResult = await probe({ cwd: fx.dir, profile: setup.profile, environment: 'local', env: setup.env });
    assert.equal(probeResult.ok, true, probeResult.failure || probeResult.kind || 'probe failed');
    const directory = evidenceDir(fx.dir, specNameOf(spec, setup.profile), setup.env);
    writeFileSync(join(directory, 'requirements.json'), JSON.stringify({ reference: null, kind: 'scenario', requirements: [], needsSetup: ['missing'], specFile: spec }));

    const result = await run({ cwd: fx.dir, spec, env: setup.env });
    assert.match(result.problem, /Unknown optional setup missing/);
    assert.equal(result.logFile, null);
    assert.equal(readdirSync(directory).some((name) => /^red-.+\.log$/.test(name)), false);
    assert.equal(readFileSync(setup.markerFile, 'utf8'), 'login\n');
  } finally {
    fx.cleanup();
  }
});
