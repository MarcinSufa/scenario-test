import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFixture, serveFrom } from './__fixtures__/copy-fixture.mjs';
import { PROBE_MARKER, preflight, probeOwnershipPath } from './preflight.mjs';

const fx = copyFixture();
after(() => fx.cleanup());

const profilePath = join(fx.dir, '.scenario-test', 'profile.json');
const scriptPath = fileURLToPath(new URL('./preflight.mjs', import.meta.url));
const baseProfile = JSON.parse(readFileSync(profilePath, 'utf8'));
const envFilePath = join(fx.dir, baseProfile.envFile);

function setProfile(changes = {}) {
  const profile = { ...baseProfile, ...changes };
  writeFileSync(profilePath, JSON.stringify(profile), 'utf8');
  return profile;
}

function gitignore() {
  return join(fx.dir, '.gitignore');
}

test('a required name with no value, or an empty one, is reported by name', async () => {
  writeFileSync(envFilePath, 'A=1\nB=\n', 'utf8');
  const profile = setProfile({ envFile: '.env.fixture', environments: { local: { ...baseProfile.environments.local, requires: ['A', 'B'] } } });
  const missing = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.deepEqual(missing.missing, ['B']);
  assert.deepEqual((await preflight({ cwd: fx.dir, profile, environment: 'local', env: { ...fx.env, B: 'x' } })).missing, []);
});

test('no value of the env file reaches the result or the CLI output', async () => {
  const secret = 'hunter2-value';
  writeFileSync(envFilePath, `FIXTURE_USER=${secret}\n`, 'utf8');
  const profile = setProfile();
  const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(JSON.stringify(result).includes(secret), false);
  const cli = spawnSync(process.execPath, [scriptPath, '--env', 'local'], { cwd: fx.dir, env: fx.env, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(`${cli.stdout}${cli.stderr}`.includes(secret), false);
});

test('a missing env file is named and every required name counts as missing', async () => {
  const profile = setProfile({ envFile: '.missing.env', environments: { local: { ...baseProfile.environments.local, requires: ['A', 'B'] } } });
  const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(result.envFileMissing, true);
  assert.deepEqual(result.missing, ['A', 'B']);
  assert.equal(result.ok, false);
});

test('an env file or storage state that git does not ignore is reported', async () => {
  const profile = setProfile({ storageState: 'tests/.auth/user.json' });
  writeFileSync(gitignore(), '', 'utf8');
  const statePath = join(fx.dir, profile.storageState);
  mkdirSync(join(fx.dir, 'tests', '.auth'), { recursive: true });
  writeFileSync(statePath, '{}', 'utf8');
  const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.deepEqual(result.notIgnored.sort(), ['.env.fixture', 'tests/.auth/user.json']);
});

test('any HTTP answer counts as reachable, a refused connection does not', async () => {
  writeFileSync(gitignore(), '.env.fixture\n', 'utf8');
  const statuses = [];
  for (const status of [200, 302]) {
    const server = createServer((_request, response) => response.writeHead(status).end());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      const profile = setProfile({ environments: { local: { ...baseProfile.environments.local, baseUrl: `http://127.0.0.1:${address.port}/`, startedByPlaywright: false } } });
      const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
      statuses.push(result.baseUrl.status);
      assert.equal(result.baseUrl.checked, true);
      assert.equal(result.ok, true, JSON.stringify(result));
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  }
  assert.deepEqual(statuses, [200, 302]);
  const profile = setProfile({ environments: { local: { ...baseProfile.environments.local, baseUrl: 'http://127.0.0.1:1/', startedByPlaywright: false } } });
  const refused = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(refused.ok, false);
  assert.equal(refused.baseUrl.checked, true);
  assert.equal(refused.baseUrl.status, null);
  assert.ok(refused.baseUrl.error);
});

test('an environment started by Playwright is not asked for an answer', async () => {
  writeFileSync(gitignore(), '.env.fixture\n', 'utf8');
  const profile = setProfile({ environments: { local: { ...baseProfile.environments.local, baseUrl: 'http://127.0.0.1:1/', startedByPlaywright: true } } });
  const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.deepEqual(result.baseUrl, { checked: false, status: null, error: null });
  assert.equal(result.ok, true);
});

test('a leftover probe is deleted, a file of the person at that path is left alone', async () => {
  const profile = setProfile();
  const probePath = join(fx.dir, profile.probePath);
  const content = `${PROBE_MARKER} test-id\nexport {};\n`;
  const ownerPath = probeOwnershipPath(fx.dir, profile, fx.env);
  mkdirSync(dirname(ownerPath), { recursive: true });
  writeFileSync(ownerPath, JSON.stringify({ content }), 'utf8');
  writeFileSync(probePath, content, 'utf8');
  const removed = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(removed.removedProbe, true);
  assert.equal(existsSync(probePath), false);
  const personal = 'export const userData = true;\n';
  writeFileSync(probePath, personal, 'utf8');
  const taken = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
  assert.equal(taken.probePathTaken, true);
  assert.equal(taken.ok, false);
  assert.equal(readFileSync(probePath, 'utf8'), personal);
  rmSync(probePath);
});

test('a dev server started from another checkout on the profile port stops preflight', async () => {
  writeFileSync(gitignore(), '.env.fixture\n', 'utf8');
  const other = mkdtempSync(join(tmpdir(), 'other checkout '));
  const server = await serveFrom(other);
  try {
    const profile = setProfile({ environments: { local: { ...baseProfile.environments.local, baseUrl: `http://127.0.0.1:${server.port}/`, startedByPlaywright: true } } });
    const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
    assert.equal(result.ok, false);
    assert.equal(result.foreignServer.port, server.port);
    assert.equal(result.foreignServer.checkout.toLowerCase(), resolve(other).replaceAll('\\', '/').toLowerCase());
  } finally {
    server.stop();
    rmSync(other, { recursive: true, force: true });
  }
});

test('a dev server started from this checkout passes preflight', async () => {
  writeFileSync(gitignore(), '.env.fixture\nnode_modules/\n', 'utf8');
  const server = await serveFrom(fx.dir);
  try {
    const profile = setProfile({ environments: { local: { ...baseProfile.environments.local, baseUrl: `http://127.0.0.1:${server.port}/`, startedByPlaywright: true } } });
    const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
    assert.equal(result.foreignServer, null);
    assert.equal(result.ok, true);
  } finally {
    server.stop();
    rmSync(join(fx.dir, 'node_modules'), { recursive: true, force: true });
  }
});

test('a missing workDir stops preflight and an existing subfolder passes', async () => {
  writeFileSync(gitignore(), '.env.fixture\n', 'utf8');
  const missing = await preflight({ cwd: fx.dir, profile: setProfile({ workDir: 'ui/web-e2e' }), environment: 'local', env: fx.env });
  assert.equal(missing.ok, false);
  assert.equal(missing.workDirProblem, 'workDir ui/web-e2e is not a directory');
  mkdirSync(join(fx.dir, 'ui', 'web-e2e'), { recursive: true });
  try {
    const present = await preflight({ cwd: fx.dir, profile: setProfile({ workDir: 'ui/web-e2e' }), environment: 'local', env: fx.env });
    assert.equal(present.workDirProblem, null);
    assert.equal(present.ok, true);
  } finally {
    rmSync(join(fx.dir, 'ui'), { recursive: true, force: true });
  }
});

test('a dev server started from the workDir subfolder passes preflight', async () => {
  writeFileSync(gitignore(), '.env.fixture\nnode_modules/\n', 'utf8');
  const sub = join(fx.dir, 'ui', 'web-e2e');
  mkdirSync(sub, { recursive: true });
  const server = await serveFrom(sub);
  try {
    const profile = setProfile({ workDir: 'ui/web-e2e', environments: { local: { ...baseProfile.environments.local, baseUrl: `http://127.0.0.1:${server.port}/`, startedByPlaywright: true } } });
    const result = await preflight({ cwd: fx.dir, profile, environment: 'local', env: fx.env });
    assert.equal(result.foreignServer, null);
    assert.equal(result.ok, true);
  } finally {
    server.stop();
    rmSync(join(fx.dir, 'ui'), { recursive: true, force: true });
  }
});
