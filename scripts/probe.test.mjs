import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, join, resolve } from 'node:path';
import { copyFixture } from './__fixtures__/copy-fixture.mjs';
import { evidenceDir } from './lib/context.mjs';
import { probe, readLastProbe, typedRoute } from './probe.mjs';

const fx = copyFixture();
after(() => fx.cleanup());

const profile = JSON.parse(readFileSync(join(fx.dir, '.scenario-test', 'profile.json'), 'utf8'));
const probePath = join(fx.dir, profile.probePath);

test('reports the base URL the run really used and records it for later runs', async () => {
  const result = await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(result.ok, true);
  assert.equal(result.kind, null);
  assert.equal(result.effectiveBaseUrl, 'http://127.0.0.1:9/');
  const recorded = readLastProbe(fx.dir, 'local', fx.env);
  assert.equal(recorded.effectiveBaseUrl, result.effectiveBaseUrl);
  assert.match(recorded.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(result.snapshot, null);
  assert.equal(result.snapshotFile, null);
  const artifactsDir = join(dirname(result.logFile), basename(result.logFile, '.log') + '-artifacts');
  assert.equal(existsSync(artifactsDir), true);
});

test('a config that does not follow the profile is caught, naming both addresses', async () => {
  const result = await probe({ cwd: fx.dir, profile: { ...profile, baseUrlVar: undefined }, environment: 'elsewhere', env: fx.env });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'base-url-mismatch');
  assert.equal(result.effectiveBaseUrl, 'http://127.0.0.1:9/');
  assert.equal(result.expectedBaseUrl, 'http://127.0.0.1:10/');
  assert.equal(readLastProbe(fx.dir, 'elsewhere', fx.env), null);
  assert.equal(existsSync(join(dirname(result.logFile), `${basename(result.logFile, '.log')}.json`)), false);
});

test('a trailing slash is not a difference', async () => {
  const result = await probe({ cwd: fx.dir, profile: { ...profile, baseUrlVar: undefined, environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: 'http://127.0.0.1:9' } } }, environment: 'local', env: fx.env });
  assert.equal(result.ok, true);
  assert.equal(result.expectedBaseUrl, 'http://127.0.0.1:9');
});

test('a base URL mismatch leaves no probe result or snapshot file', async () => {
  const server = createServer((_request, response) => response.end('<h1>Private page content</h1>'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const actualBaseUrl = `http://127.0.0.1:${address.port}/`;
    const mismatchedProfile = { ...profile, baseUrlVar: undefined, environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: 'http://127.0.0.1:1/' } } };
    const result = await probe({ cwd: fx.dir, profile: mismatchedProfile, environment: 'local', route: 'cart', extraEnv: { FIXTURE_BASE_URL: actualBaseUrl }, env: fx.env });
    assert.equal(result.kind, 'base-url-mismatch');
    assert.equal(result.snapshotFile, null);
    assert.equal(existsSync(join(dirname(result.logFile), `${basename(result.logFile, '.log')}.json`)), false);
    assert.equal(readdirSync(dirname(result.logFile)).some((name) => name === `${basename(result.logFile, '.log')}.snapshot.txt`), false);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('a nonzero probe exit removes its raw page result', async () => {
  const command = `node -e "require('fs').writeFileSync(process.env.SCENARIO_TEST_PROBE_OUT, JSON.stringify({ baseURL: 'http://127.0.0.1:9/', snapshot: 'private page' })); process.exit(1)" {spec}`;
  const result = await probe({ cwd: fx.dir, profile: { ...profile, runCommand: command }, environment: 'local', route: 'cart', env: fx.env });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'inconclusive');
  assert.equal(result.failure, null);
  assert.equal(existsSync(join(dirname(result.logFile), `${basename(result.logFile, '.log')}.json`)), false);
});

test('a failed login project is a dependency problem', async () => {
  const result = await probe({ cwd: fx.dir, profile, environment: 'local', extraEnv: { FIXTURE_LOGIN: 'fail', FIXTURE_USER: 'fixture-user-value' }, env: fx.env });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'dependency-failed');
  assert.equal(result.failure.project, 'setup');
  assert.equal(result.failure.file, 'tests/auth.setup.ts');
  assert.equal(result.failure.title, 'authenticate');
  assert.equal(result.failure.status, 'failed');
  assert.match(result.failure.location, /^tests\/auth\.setup\.ts:\d+$/);
  assert.equal(result.failure.message, 'Error: fixture login failed for [masked]');
  assert.doesNotMatch(JSON.stringify(result), /fixture-user-value/);
});

test('a timing out login project is reported as a dependency failure', async () => {
  const result = await probe({ cwd: fx.dir, profile, environment: 'local', extraEnv: { FIXTURE_LOGIN: 'timeout' }, env: fx.env });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'dependency-failed');
  assert.equal(result.failure.project, 'setup');
  assert.equal(result.failure.title, 'authenticate');
  assert.equal(result.failure.status, 'timedOut');
  assert.match(result.failure.message, /timeout/i);
});

test('the probe spec is gone afterwards, also when the run fails', async () => {
  assert.equal(existsSync(probePath), false);
  await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(existsSync(probePath), false);
  await probe({ cwd: fx.dir, profile: { ...profile, baseUrlVar: undefined }, environment: 'elsewhere', extraEnv: { FIXTURE_LOGIN: 'fail' }, env: fx.env });
  assert.equal(existsSync(probePath), false);
});

test('a file of the person at the probe path is neither overwritten nor deleted', async () => {
  const personal = 'export const userData = true;\n';
  writeFileSync(probePath, personal, 'utf8');
  try {
    const result = await probe({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'probe-path-taken');
    assert.equal(readFileSync(probePath, 'utf8'), personal);
  } finally {
    rmSync(probePath, { force: true });
  }
});

test('a snapshot is refused for an environment not marked as test data only, before anything runs', async () => {
  const outDir = evidenceDir(fx.dir, '_probe', fx.env);
  const reportsBefore = readdirSync(outDir).filter((name) => name.endsWith('.report.json'));
  const result = await probe({ cwd: fx.dir, profile, environment: 'shared', route: 'cart', env: fx.env });
  assert.equal(result.ok, false);
  assert.equal(result.kind, 'snapshot-refused');
  assert.equal(result.snapshot, null);
  assert.deepEqual(readdirSync(outDir).filter((name) => name.endsWith('.report.json')), reportsBefore);
});

test('a route gives the accessibility tree of that page', { skip: !process.env.SCENARIO_TEST_BROWSER }, async () => {
  const server = createServer((_request, response) => response.end('<h1>Cart</h1>'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    const localProfile = { ...profile, baseUrlVar: 'FIXTURE_BASE_URL', environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: `http://127.0.0.1:${address.port}/` } } };
    const result = await probe({ cwd: fx.dir, profile: localProfile, environment: 'local', route: 'cart', env: fx.env });
    assert.equal(result.ok, true);
    assert.match(result.snapshot, /heading "Cart"/);
    assert.ok(existsSync(result.snapshotFile));
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('a route on a Playwright without ariaSnapshot says which version is needed', async () => {
  const old = copyFixture();
  try {
    writeFileSync(join(old.dir, 'playwright.config.ts'), `import { chromium, defineConfig } from '@playwright/test';
const browserType = Object.getPrototypeOf(chromium);
const launch = browserType.launch;
browserType.launch = async function (...args) {
  const browser = await launch.apply(this, args);
  const page = await browser.newPage();
  delete Object.getPrototypeOf(page.locator('body')).ariaSnapshot;
  await page.close();
  return browser;
};
export default defineConfig({ testDir: './tests', use: { baseURL: process.env.FIXTURE_BASE_URL }, projects: [{ name: 'main' }] });
`);
    const result = await probe({ cwd: old.dir, profile, environment: 'local', route: 'cart', env: old.env });
    assert.equal(result.ok, false);
    assert.equal(result.kind, 'route-unsupported');
    assert.equal(result.problem, '--route needs Playwright 1.49 or newer');
    assert.equal(result.snapshotFile, null);
    assert.equal(existsSync(join(dirname(result.logFile), `${basename(result.logFile, '.log')}.json`)), false);
    assert.equal(existsSync(join(old.dir, profile.probePath)), false);
  } finally {
    old.cleanup();
  }
});

test('a route that is not a Windows path stays as typed', () => {
  const neverCalled = () => assert.fail('nothing to restore');
  for (const route of ['cart', '/cart', '/', '/cart?next=/a', 'http://127.0.0.1:9/cart']) assert.equal(typedRoute(route, neverCalled), route);
});

test('a route that cannot be restored is refused with a way out', () => {
  const missing = () => { throw new Error('spawn cygpath ENOENT'); };
  for (const restore of [missing, (path) => path, () => '']) {
    assert.throws(() => typedRoute('C:/Program Files/Git/cart', restore), /"C:\/Program Files\/Git\/cart" is a Windows path.*without the leading slash/);
  }
});

test('the command refuses a Windows path as a route before it runs anything', () => {
  const run = spawnSync(process.execPath, [resolve(import.meta.dirname, 'probe.mjs'), '--env', 'local', '--route', 'C:/Program Files/Git/cart'], { cwd: fx.dir, env: { ...fx.env, PATH: dirname(process.execPath) }, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(JSON.parse(run.stderr).error, /is a Windows path/);
});

test('a route typed in Git Bash is the one that is opened', { skip: process.platform !== 'win32' }, () => {
  const bash = resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe');
  const script = "import { typedRoute } from './scripts/probe.mjs'; console.log(JSON.stringify(process.argv.slice(1).map((route) => [route, typedRoute(route)])));";
  const routes = ['/cart', '/', '/#/cart', '/c/items', '/a b', '/żółw'];
  const command = `node --input-type=module -e "$SCRIPT" -- ${routes.map((route) => `'${route}'`).join(' ')}`;
  const pairs = JSON.parse(execFileSync(bash, ['-c', command], { cwd: resolve(import.meta.dirname, '..'), env: { ...process.env, SCRIPT: script }, encoding: 'utf8' }));
  assert.match(pairs[0][0], /^[A-Z]:\/.*\/cart$/, 'Git Bash rewrites the argument, otherwise this test proves nothing');
  assert.deepEqual(pairs.map(([, route]) => route), routes);
});
