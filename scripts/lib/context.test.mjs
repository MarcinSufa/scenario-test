import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertSafeRelativePath,
  environmentOf,
  evidenceDir,
  homeDir,
  loadProfile,
  playwrightCwd,
  readEnvFile,
  repoSlug,
  slugOfUrl,
  specNameOf,
  validateProfile,
  withDashboardLock,
  withSpecLock,
  workDirProblem,
} from './context.mjs';
import * as contextExports from './context.mjs';

const profile = {
  version: 1,
  testDir: 'e2e',
  specPath: 'e2e/{module}/{ref}-{summary}.spec.ts',
  probePath: 'e2e/scenario-test-probe.spec.ts',
  runCommand: 'pnpm exec playwright test {spec} --project=chromium',
  configFiles: ['playwright.config.ts'],
  rules: ['e2e/CLAUDE.md'],
  pageObjects: ['e2e/*/pages/**'],
  helpers: ['e2e/shared/helpers/**'],
  envFile: '.env.e2e',
  baseUrlVar: 'E2E_BASE_URL',
  storageState: 'e2e/.auth/user.json',
  environments: {
    local: { baseUrl: 'https://app.local.example.com:5003/app/', startedByPlaywright: true, testDataOnly: true, requires: ['E2E_USER_EMAIL', 'E2E_USER_PASSWORD'] },
    dev: { baseUrl: 'https://dev.app.example.com/app/', testDataOnly: true, requires: ['E2E_USER_EMAIL', 'E2E_USER_PASSWORD'] },
  },
  redEnvironment: 'local',
  greenEnvironment: 'local',
  jira: { site: 'example.atlassian.net' },
};

const temporaryDirectory = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const writeProfile = (path, value) => {
  mkdirSync(join(path, '.scenario-test'), { recursive: true });
  writeFileSync(join(path, '.scenario-test', 'profile.json'), JSON.stringify(value), 'utf8');
};

test('https and ssh forms of one remote give one slug', () => {
  const slug = 'github-com-acme-web-app';
  for (const url of [
    'https://github.com/acme/web-app.git',
    'git@github.com:acme/web-app.git',
    'https://user:secret@github.com/Acme/web-app',
    'ssh://git@github.com/acme/web-app.git/',
  ]) assert.equal(slugOfUrl(url), slug);
});

test('a repository with no origin is keyed by the folder holding its git directory, the same from a linked worktree', () => {
  const root = temporaryDirectory('scenario-test-');
  try {
    const repo = join(root, 'my repo');
    const linked = join(root, 'linked repo');
    mkdirSync(repo);
    git(repo, 'init');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    writeFileSync(join(repo, 'README.md'), 'test\n');
    git(repo, 'add', 'README.md');
    git(repo, 'commit', '-m', 'initial');
    git(repo, 'worktree', 'add', '-b', 'linked', linked);
    assert.equal(repoSlug(repo), 'local-my-repo');
    assert.equal(repoSlug(linked), 'local-my-repo');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the profile in the repository wins over the one in the home folder', () => {
  const root = temporaryDirectory('scenario-test-');
  try {
    const repo = join(root, 'repo');
    const home = join(root, 'home');
    mkdirSync(repo);
    git(repo, 'init');
    git(repo, 'remote', 'add', 'origin', 'https://github.com/org/repo.git');
    const repoProfile = { ...profile, testDir: 'repo-e2e' };
    const homeProfile = { ...profile, testDir: 'home-e2e' };
    writeProfile(repo, repoProfile);
    mkdirSync(join(home, 'profiles'), { recursive: true });
    writeFileSync(join(home, 'profiles', 'github-com-org-repo.json'), JSON.stringify(homeProfile), 'utf8');
    const loaded = loadProfile(repo, { SCENARIO_TEST_HOME: home });
    assert.deepEqual(loaded.profile, repoProfile);
    assert.equal(loaded.path, join(repo, '.scenario-test', 'profile.json'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a missing profile names both places it looked', () => {
  const root = temporaryDirectory('scenario-test-');
  try {
    const repo = join(root, 'repo');
    const home = join(root, 'home');
    mkdirSync(repo);
    git(repo, 'init');
    git(repo, 'remote', 'add', 'origin', 'https://github.com/org/repo.git');
    assert.throws(() => loadProfile(repo, { SCENARIO_TEST_HOME: home }), (error) => {
      assert.match(error.message, /\.scenario-test[\\/]profile\.json/);
      assert.match(error.message, new RegExp(`profiles[\\\\/]github-com-org-repo\\.json`));
      return true;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the example profile is valid', () => {
  assert.deepEqual(validateProfile(profile), []);
});

test('validateProfile names each problem', () => {
  const invalidProfiles = [
    [{ ...profile, version: 2 }, 'version'],
    [{ ...profile, runCommand: 'pnpm exec playwright test' }, 'runCommand'],
    [{ ...profile, redEnvironment: 'prod' }, 'redEnvironment'],
    [{ ...profile, environments: { ...profile.environments, local: { ...profile.environments.local, baseUrl: 'https://user:pw@host/' } } }, 'credentials'],
    [{ ...profile, environments: { ...profile.environments, local: { ...profile.environments.local, requires: ['E2E USER'] } } }, 'requires'],
    [{ ...profile, environments: { ...profile.environments, local: { baseUrl: 'https://host/', requires: [] } } }, 'testDataOnly'],
    [{ ...profile, environments: {} }, 'environments'],
    [Object.fromEntries(Object.entries(profile).filter(([key]) => key !== 'probePath')), 'probePath'],
  ];
  for (const [value, term] of invalidProfiles) assert.ok(validateProfile(value).some((problem) => problem.includes(term)), `Expected a ${term} problem`);
});

test('optionalSetup validates its shape, entries, values, and generated-config requirement', () => {
  const invalidProfiles = [
    [{ ...profile, optionalSetup: [] }, 'optionalSetup'],
    [{ ...profile, optionalSetup: null }, 'optionalSetup'],
    [{ ...profile, optionalSetup: 'seed' }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: null } }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: [] } }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: { provides: '' } } }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: { provides: 1 } } }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: { provides: 'cart data', dataFile: '' } } }, 'optionalSetup'],
    [{ ...profile, optionalSetup: { seed: { provides: 'cart data', dataFile: 1 } } }, 'optionalSetup'],
    [{ ...profile, configFiles: [], optionalSetup: { seed: { provides: 'cart data' } } }, 'optionalSetup'],
  ];
  for (const [value, term] of invalidProfiles) assert.ok(validateProfile(value).some((problem) => problem.includes(term)), `Expected an ${term} problem`);
  assert.deepEqual(validateProfile({ ...profile, optionalSetup: { seed: { provides: 'cart data', dataFile: 'tests/seed.json' } } }), []);
  assert.deepEqual(validateProfile(profile), []);
});

test('dashboard is optional, and its name, logo and theme are each checked', () => {
  const problemsOf = (dashboard) => validateProfile({ ...profile, dashboard });
  for (const dashboard of [null, [], 'Acme QA']) assert.deepEqual(problemsOf(dashboard), ['dashboard must be an object']);
  for (const brandName of ['', '   ', 7, null, 'x'.repeat(61)]) assert.match(problemsOf({ brandName }).join(), /^dashboard brandName [^,]*60/);
  for (const logo of ['../logo.svg', '/logo.svg', 'C:/logo.svg', 'brand\\logo.svg', 'https://example.com/logo.svg', 'logo.gif', 'logo.svg.html', 'logo', '', 7, null]) {
    assert.match(problemsOf({ logo }).join(), /^dashboard logo .*\.svg/, String(logo));
  }
  for (const themeCss of ['../theme.css', '/theme.css', 'brand/../../theme.css', 'theme.scss', 'theme.css.js', '', ['theme.css'], null]) {
    assert.match(problemsOf({ themeCss }).join(), /^dashboard themeCss .*\.css/, String(themeCss));
  }
  assert.equal(problemsOf({ brandName: '', logo: '../a.svg', themeCss: 'a.txt' }).length, 3);
  assert.deepEqual(problemsOf({}), []);
  for (const extension of ['svg', 'png', 'jpg', 'jpeg', 'webp', 'SVG']) assert.deepEqual(problemsOf({ logo: `.scenario-test/logo.${extension}` }), []);
  assert.deepEqual(problemsOf({ brandName: 'x'.repeat(60), logo: '.scenario-test/logo.svg', themeCss: '.scenario-test/theme.css' }), []);
});

test('skippedSetup preserves profile order and rejects unknown requested names', () => {
  assert.equal(typeof contextExports.skippedSetup, 'function');
  const selectedProfile = { ...profile, optionalSetup: { seed: { provides: 'records' }, catalog: { provides: 'catalog' } } };
  assert.deepEqual(contextExports.skippedSetup(selectedProfile), ['seed', 'catalog']);
  assert.deepEqual(contextExports.skippedSetup(selectedProfile, ['catalog']), ['seed']);
  assert.deepEqual(contextExports.skippedSetup(profile), []);
  assert.throws(() => contextExports.skippedSetup(selectedProfile, ['login']), /Unknown optional setup login\. Known: seed, catalog/);
});

test('readEnvFile reads names and values and tolerates a missing file', () => {
  const root = temporaryDirectory('scenario-test-');
  try {
    const path = join(root, 'values.env');
    writeFileSync(path, 'A=1\nexport B="two words"\n# c\nC=\'x#y\'\nD=\n', 'utf8');
    assert.deepEqual(readEnvFile(path), { A: '1', B: 'two words', C: 'x#y', D: '' });
    assert.deepEqual(readEnvFile(join(root, 'missing.env')), {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('specNameOf keeps the path below testDir and drops .spec.ts', () => {
  assert.equal(specNameOf('e2e/order/PROJ-1234-total.spec.ts', profile), 'order__PROJ-1234-total');
  assert.equal(specNameOf('e2e/job/PROJ-1234-total.spec.ts', profile), 'job__PROJ-1234-total');
  assert.equal(specNameOf('e2e/order/edit.spec.ts', profile), 'order__edit');
  assert.equal(specNameOf('e2e/order/PROJ-101-save-and-add-new-from-edit.spec.ts', profile), 'order__PROJ-101-save-and-add-new-from-edit');
  assert.equal(specNameOf('e2e/direct.spec.ts', profile), 'direct');
  assert.equal(specNameOf('e2e/@.spec.ts', profile), '_');
  assert.equal(specNameOf('e2e/.spec.ts', profile), '_');
  assert.equal(specNameOf('e2e/CON.spec.ts', profile), '_CON');
});

test('specNameOf separates escaped separators and case-only paths', () => {
  assert.notEqual(specNameOf('e2e/cart/total.spec.ts', profile), specNameOf('e2e/cart__total.spec.ts', profile));
  assert.notEqual(specNameOf('e2e/a_/b.spec.ts', profile), specNameOf('e2e/a/_b.spec.ts', profile));
  assert.notEqual(specNameOf('e2e/Cart.spec.ts', profile), specNameOf('e2e/cart.spec.ts', profile));
  assert.equal(specNameOf('e2e/Cart.spec.ts', profile), 'Cart');
});

test('a live evidence lock names its holder and a stale pid can be taken over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-lock-'));
  try {
    const lockPath = join(dir, '.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: '2026-01-01T00:00:00.000Z', specPath: 'tests/cart.spec.ts' }));
    assert.throws(() => withSpecLock(dir, 'tests/cart.spec.ts', async () => {}), /pid .*tests\/cart\.spec\.ts/);
    writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, startedAt: '2026-01-01T00:00:00.000Z', specPath: 'tests/cart.spec.ts' }));
    await withSpecLock(dir, 'tests/cart.spec.ts', async () => assert.equal(existsSync(lockPath), true));
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an empty old lock and an abandoned old takeover can be recovered', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-stale-lock-'));
  try {
    const lockPath = join(dir, '.lock');
    writeFileSync(lockPath, '');
    const old = new Date(Date.now() - 61_000);
    utimesSync(lockPath, old, old);
    await withSpecLock(dir, 'tests/cart.spec.ts', async () => assert.equal(existsSync(lockPath), true));
    writeFileSync(lockPath, JSON.stringify({ pid: 2147483647, startedAt: '2026-01-01T00:00:00.000Z', specPath: 'tests/cart.spec.ts' }));
    const takeover = `${lockPath}.takeover`;
    writeFileSync(takeover, '');
    utimesSync(takeover, old, old);
    await withSpecLock(dir, 'tests/cart.spec.ts', async () => assert.equal(existsSync(lockPath), true));
    assert.equal(existsSync(takeover), false);
    writeFileSync(lockPath, 'not json');
    utimesSync(lockPath, old, old);
    await withSpecLock(dir, 'tests/cart.spec.ts', async () => assert.equal(existsSync(lockPath), true));
    assert.equal(existsSync(lockPath), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('assertSafeRelativePath refuses what a shell would read as more than a path', () => {
  for (const bad of ['../x.spec.ts', '/abs.spec.ts', 'a b.spec.ts', '-x.spec.ts', 'a;rm.spec.ts', 'e2e\\a.spec.ts', 'a$(x).spec.ts', '.', './x.spec.ts', 'e2e/./a.spec.ts', 'e2e//a.spec.ts', '-x', 'e2e/-x.spec.ts'])
    assert.throws(() => assertSafeRelativePath(bad));
  for (const good of ['e2e/order/PROJ-1234-total.spec.ts', '.env.e2e', '.env.fixture', 'e2e/.auth/user.json'])
    assert.equal(assertSafeRelativePath(good), good);
});

test('evidenceDir lies under SCENARIO_TEST_HOME and is created, also when that path holds a space', () => {
  const root = temporaryDirectory('scenario-test-home-');
  try {
    const home = join(root, 'test home');
    const repo = join(root, 'repo');
    mkdirSync(repo);
    git(repo, 'init');
    git(repo, 'remote', 'add', 'origin', 'https://github.com/org/repo.git');
    const path = evidenceDir(repo, 'PROJ-1234-total', { SCENARIO_TEST_HOME: home });
    assert.equal(path, join(home, 'evidence', 'github-com-org-repo', 'PROJ-1234-total'));
    assert.equal(existsSync(path), true);
    assert.equal(homeDir({ SCENARIO_TEST_HOME: home }), home);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('environmentOf returns the named environment and reports known names for an unknown one', () => {
  assert.deepEqual(environmentOf(profile, 'local'), { name: 'local', ...profile.environments.local, startedByPlaywright: true });
  assert.throws(() => environmentOf(profile, 'prod'), /local.*dev/);
});

test('runCommand may not choose a config, and a -c of another tool is left alone', () => {
  const problemsOf = (runCommand) => validateProfile({ ...profile, runCommand });
  for (const runCommand of [
    'npx playwright test --config=e2e/playwright.config.ts {spec}',
    'npx playwright test --config e2e/playwright.config.ts {spec}',
    'npx playwright test {spec} -c e2e/playwright.config.ts',
    'npx playwright test {spec} -c=e2e/playwright.config.ts',
    'npx playwright test -ce2e/playwright.config.ts {spec}',
    'npm run e2e -- -c e2e/playwright.config.ts {spec}',
    'dotenv -c -- npx playwright test -c e2e/playwright.config.ts {spec}',
    'npx playwright test --config e2e/playwright.config.ts -- {spec}',
  ]) assert.match(problemsOf(runCommand).join('; '), /runCommand must not set --config or -c.*configFiles/, runCommand);
  for (const runCommand of [
    'npm run e2e -- {spec}',
    'dotenv -c -- npx playwright test {spec}',
    'npx playwright test {spec} --project=my-chrome',
  ]) assert.deepEqual(problemsOf(runCommand), [], runCommand);
});

test('a dashboard lock that stays taken names the dashboard, not the evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'scenario-test-dashboard-lock-'));
  try {
    const dashboard = join(dir, 'index.html');
    writeFileSync(join(dir, '.lock'), JSON.stringify({ pid: process.pid, startedAt: '2026-01-01T00:00:00.000Z', specPath: dashboard }));
    await assert.rejects(withDashboardLock(dashboard, () => {}, { waitMs: 50 }), (error) => error.message.startsWith('The dashboard is locked by pid ') && !/Evidence/.test(error.message));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workDir accepts a relative subfolder inside the repository and resolves the Playwright working directory', () => {
  assert.deepEqual(validateProfile({ ...profile, workDir: 'ui/web-e2e' }), []);
  assert.equal(playwrightCwd('/repo', profile), '/repo');
  assert.equal(playwrightCwd('/repo', { ...profile, workDir: 'ui/web-e2e' }), resolve('/repo', 'ui/web-e2e'));
  for (const workDir of ['', '.', '../outside', '/abs/path', 'ui\\web-e2e']) {
    assert.match(validateProfile({ ...profile, workDir }).join('; '), /workDir must be a relative path inside the repository/, String(workDir));
  }
  const repo = mkdtempSync(join(tmpdir(), 'scenario-test-wd-repo-'));
  const outside = mkdtempSync(join(tmpdir(), 'scenario-test-wd-out-'));
  try {
    mkdirSync(join(repo, 'web-e2e'));
    symlinkSync(outside, join(repo, 'linked-e2e'), 'junction');
    assert.equal(workDirProblem(repo, { ...profile, workDir: 'web-e2e' }), null);
    assert.match(workDirProblem(repo, { ...profile, workDir: 'missing-e2e' }), /is not a directory/);
    assert.match(workDirProblem(repo, { ...profile, workDir: 'linked-e2e' }), /outside the repository/);
    mkdirSync(join(repo, '..e2e'));
    assert.equal(workDirProblem(repo, { ...profile, workDir: '..e2e' }), null);
    symlinkSync(repo, join(repo, 'root-link'), 'junction');
    assert.match(workDirProblem(repo, { ...profile, workDir: 'root-link' }), /is the repository root/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('a relative SCENARIO_TEST_HOME resolves to an absolute folder, so evidence paths survive a workDir change', () => {
  assert.equal(homeDir({ SCENARIO_TEST_HOME: 'relative-home' }), resolve('relative-home'));
});
