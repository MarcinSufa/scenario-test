import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { changedFiles, diffOf, takeSnapshot } from './snapshot.mjs';

function cleanGitEnv(extra = {}) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  return { ...env, ...extra };
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, env: cleanGitEnv(), encoding: 'utf8' }).trim();
}

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'snapshot test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '-q']);
  git(root, ['config', 'user.name', 'Snapshot Test']);
  git(root, ['config', 'user.email', 'snapshot@example.test']);
  git(root, ['config', 'core.autocrlf', 'false']);
  writeFileSync(join(root, '.gitattributes'), '* text=auto\n');
  writeFileSync(join(root, '.gitignore'), '.env.e2e\ne2e/.auth/\n');
  mkdirSync(join(root, 'e2e', '.auth'), { recursive: true });
  mkdirSync(join(root, 'e2e', 'shared', 'pages'), { recursive: true });
  writeFileSync(join(root, 'e2e', 'old.spec.ts'), 'test("old", () => {});\n');
  writeFileSync(join(root, 'e2e', 'shared', 'pages', 'cart.ts'), 'export const cart = true;\n');
  writeFileSync(join(root, 'playwright.config.ts'), 'export default {};\n');
  writeFileSync(join(root, '.env.e2e'), 'secret=true\n');
  writeFileSync(join(root, 'e2e', '.auth', 'user.json'), '{"token":"secret"}\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-qm', 'initial']);
  return root;
}

function profile(overrides = {}) {
  return {
    testDir: 'e2e',
    pageObjects: ['e2e/*/pages/**'],
    helpers: ['e2e/shared/helpers/**'],
    configFiles: ['playwright.config.ts'],
    ...overrides,
  };
}

function treeFiles(cwd, tree) {
  return git(cwd, ['ls-tree', '-r', '--name-only', tree]).split('\n').filter(Boolean);
}

test('untracked files are in the tree, ignored ones are not', (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, 'e2e', 'new.spec.ts'), 'test("new", () => {});\n');

  const snapshot = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });

  const files = treeFiles(cwd, snapshot.tree);
  assert.ok(files.includes('e2e/new.spec.ts'));
  assert.ok(!files.includes('.env.e2e'));
  assert.ok(!files.includes('e2e/.auth/user.json'));
});

test('a profile without page object or helper lists includes specs and config files', (t) => {
  const cwd = repository(t);

  const snapshot = takeSnapshot({
    cwd,
    profile: { testDir: 'e2e', configFiles: ['playwright.config.ts'] },
    specName: 'demo',
    label: 'red',
  });

  const files = treeFiles(cwd, snapshot.tree);
  assert.ok(files.includes('e2e/old.spec.ts'));
  assert.ok(files.includes('playwright.config.ts'));
});

test('the index, the branch and the working tree are untouched', (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, 'e2e', 'new.spec.ts'), 'test("new", () => {});\n');
  const beforeStatus = git(cwd, ['status', '--porcelain']);
  const beforeHead = git(cwd, ['rev-parse', 'HEAD']);
  const beforeIndex = readFileSync(join(cwd, '.git', 'index'));

  takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });

  assert.equal(git(cwd, ['status', '--porcelain']), beforeStatus);
  assert.equal(git(cwd, ['rev-parse', 'HEAD']), beforeHead);
  assert.deepEqual(readFileSync(join(cwd, '.git', 'index')), beforeIndex);
});

test('the same content with CRLF and with LF gives the same tree', (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, 'e2e', 'new.spec.ts'), 'test("new", () => {});\r\n');
  const crlf = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });
  writeFileSync(join(cwd, 'e2e', 'new.spec.ts'), 'test("new", () => {});\n');
  const lf = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'green' });

  assert.equal(crlf.tree, lf.tree);
});

test('a pattern that matches nothing is not an error', (t) => {
  const cwd = repository(t);

  const snapshot = takeSnapshot({ cwd, profile: profile({ helpers: ['e2e/shared/helpers/**'] }), specName: 'demo', label: 'red' });

  assert.ok(snapshot.tree);
});

test('a tracked file deleted in the working tree is not in the tree', (t) => {
  const cwd = repository(t);
  rmSync(join(cwd, 'e2e', 'old.spec.ts'));

  const snapshot = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });

  assert.ok(!treeFiles(cwd, snapshot.tree).includes('e2e/old.spec.ts'));
});

test('a change in a config file changes the tree and is listed', (t) => {
  const cwd = repository(t);
  const before = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });
  writeFileSync(join(cwd, 'playwright.config.ts'), 'export default { retries: 1 };\n');
  const after = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'green' });

  assert.notEqual(after.tree, before.tree);
  assert.deepEqual(changedFiles({ cwd, from: before.tree, to: after.tree }), ['playwright.config.ts']);
  assert.match(diffOf({ cwd, from: before.tree, to: after.tree, path: 'playwright.config.ts' }), /retries: 1/);
});

test('tracked files remain in snapshots when they match an ignore rule', (t) => {
  const cwd = repository(t);
  writeFileSync(join(cwd, 'e2e', '.gitignore'), 'tracked-helper.ts\n');
  writeFileSync(join(cwd, 'e2e', 'tracked-helper.ts'), 'export const value = 1;\n');
  git(cwd, ['add', '-f', 'e2e/tracked-helper.ts']);
  git(cwd, ['add', 'e2e/.gitignore']);
  git(cwd, ['commit', '-qm', 'track ignored helper']);
  const before = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });
  writeFileSync(join(cwd, 'e2e', 'tracked-helper.ts'), 'export const value = 2;\n');

  const after = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'green' });

  assert.notEqual(after.tree, before.tree);
});

test('the ref keeps the tree and is visible from a linked worktree', (t) => {
  const cwd = repository(t);
  const snapshot = takeSnapshot({ cwd, profile: profile(), specName: 'demo', label: 'red' });
  const worktree = join(tmpdir(), `snapshot worktree ${Date.now()}-${Math.random().toString(16).slice(2)}`);
  t.after(() => {
    try {
      git(cwd, ['worktree', 'remove', '--force', worktree]);
    } catch {}
  });
  git(cwd, ['worktree', 'add', '-q', '--detach', worktree, 'HEAD']);

  assert.equal(git(cwd, ['rev-parse', `${snapshot.ref}^{tree}`]), snapshot.tree);
  assert.equal(git(worktree, ['rev-parse', `${snapshot.ref}^{tree}`]), snapshot.tree);
});

test('a snapshot taken inside a linked worktree reads that worktree', (t) => {
  const cwd = repository(t);
  const worktree = join(tmpdir(), `snapshot worktree ${Date.now()}-${Math.random().toString(16).slice(2)}`);
  t.after(() => {
    try {
      git(cwd, ['worktree', 'remove', '--force', worktree]);
    } catch {}
  });
  git(cwd, ['worktree', 'add', '-q', '--detach', worktree, 'HEAD']);
  writeFileSync(join(worktree, 'e2e', 'worktree.spec.ts'), 'test("worktree", () => {});\n');

  const snapshot = takeSnapshot({ cwd: worktree, profile: profile(), specName: 'demo', label: 'red' });

  assert.ok(treeFiles(worktree, snapshot.tree).includes('e2e/worktree.spec.ts'));
});
