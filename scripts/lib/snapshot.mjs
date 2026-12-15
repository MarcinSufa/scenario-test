import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';

function gitEnv(extra = {}) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  return { ...env, ...extra };
}

export function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    env: gitEnv(options.env),
    encoding: 'utf8',
    input: options.input,
    maxBuffer: Infinity,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function testCodePaths(profile) {
  return [profile.testDir, ...(profile.pageObjects ?? []), ...(profile.helpers ?? []), ...profile.configFiles];
}

export function takeSnapshot({ cwd, profile, specName, label, updateRef = true }) {
  const directory = mkdtempSync(join(tmpdir(), 'scenario-test-index-'));
  const indexPath = join(directory, 'index');
  const env = { GIT_INDEX_FILE: indexPath };
  const ref = `refs/scenario-test/${specName}/${label}`;

  try {
    const paths = testCodePaths(profile);
    const tracked = git(cwd, ['ls-files', '-c', '-z', '--', ...paths]);
    const untracked = git(cwd, ['ls-files', '-o', '--exclude-standard', '-z', '--', ...paths]);
    const listedFiles = [...new Set(`${tracked}${untracked}`.split('\0').filter(Boolean))];
    const files = listedFiles.length ? `${listedFiles.join('\0')}\0` : '';
    git(cwd, ['update-index', '--add', '--remove', '-z', '--stdin'], { env, input: files });
    const tree = git(cwd, ['write-tree'], { env }).trim();
    if (updateRef) git(cwd, ['update-ref', ref, tree]);
    return { tree, ref };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// ponytail: an uncommitted edit inside a submodule is not seen; add each submodule's own tree if a repository needs it.
export function appTree({ cwd, profile }) {
  const directory = mkdtempSync(join(tmpdir(), 'scenario-test-index-'));
  const indexPath = join(directory, 'index');
  const env = { GIT_INDEX_FILE: indexPath };

  try {
    const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
    const prefix = git(cwd, ['rev-parse', '--show-prefix']).trim();
    const realIndex = resolve(top, git(top, ['rev-parse', '--git-path', 'index']).trim());
    if (existsSync(realIndex)) {
      copyFileSync(realIndex, indexPath);
      // A newer index time would make git trust the size and time of a file edited right after the index was written.
      const written = Math.floor(statSync(realIndex).mtimeMs / 1000);
      utimesSync(indexPath, written, written);
    }
    const modified = git(top, ['ls-files', '-m', '-z'], { env });
    const untracked = git(top, ['ls-files', '-o', '--exclude-standard', '-z'], { env });
    git(top, ['update-index', '--add', '--remove', '--info-only', '-z', '--stdin'], { env, input: `${modified}${untracked}` });
    const ownTestCode = [...testCodePaths(profile), '.scenario-test'].map((path) => posix.join(prefix, path));
    const testCode = git(top, ['ls-files', '-c', '-z', '--', ...ownTestCode], { env });
    git(top, ['update-index', '--force-remove', '-z', '--stdin'], { env, input: testCode });
    return git(top, ['write-tree', '--missing-ok'], { env }).trim();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function updateSnapshotRef({ cwd, snapshot }) {
  git(cwd, ['update-ref', snapshot.ref, snapshot.tree]);
}

export function changedFiles({ cwd, from, to }) {
  return git(cwd, ['diff', '--name-only', from, to]).trim().split(/\r?\n/).filter(Boolean);
}

export function uncommittedFiles({ cwd, tree, commit, profile, specFile }) {
  if (!commit) return [];
  const diff = (...options) => git(cwd, ['diff', '-z', '--no-renames', '--no-relative', ...options, commit, tree, '--', ...testCodePaths(profile)]).split('\0').filter(Boolean);
  // The snapshot's fresh index can change line endings and file modes of files nobody edited; those count 0 changed lines.
  const edited = diff('--numstat', '--diff-filter=M', '--ignore-cr-at-eol').filter((entry) => !entry.startsWith('0\t0\t')).map((entry) => entry.replace(/^\S+\t\S+\t/, ''));
  const prefix = git(cwd, ['rev-parse', '--show-prefix']).trim();
  return [...edited, ...diff('--name-only', '--diff-filter=m')]
    .map((file) => posix.relative(prefix, file))
    .filter((file) => file !== specFile)
    .sort();
}

export function uncommittedIn({ cwd, path }) {
  const prefix = git(cwd, ['rev-parse', '--show-prefix']).trim();
  return git(cwd, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', path]).split('\0').filter(Boolean)
    .filter((entry) => !entry.slice(0, 2).includes('D'))
    .map((entry) => posix.relative(prefix, entry.slice(3)));
}

export function diffOf({ cwd, from, to, path }) {
  return git(cwd, ['diff', from, to, '--', path]);
}

export function changedByFix({ cwd, fix }) {
  const range = fix.includes('..') ? fix.split(/\.{2,3}/) : [`${fix}^`, fix];
  const commits = range.map((rev) => {
    if (!rev || rev.startsWith('-')) throw new Error(`--fix must name a commit or a range A..B, not ${fix}`);
    try { return git(cwd, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim(); }
    catch { throw new Error(`--fix names no commit in this repository: ${rev}`); }
  });
  return changedFiles({ cwd, from: commits[0], to: commits[1] });
}

function hasObject(cwd, name) {
  try { git(cwd, ['cat-file', '-e', name]); return true; } catch { return false; }
}

export function hasCommit({ cwd, commit }) {
  return hasObject(cwd, `${commit}^{commit}`);
}

export function restoreRedTree({ cwd, profile, specFile, red }) {
  if (hasObject(cwd, `${red.snapshot}^{tree}`)) return true;
  if (!red.commit || !hasCommit({ cwd, commit: red.commit })) return false;
  const directory = mkdtempSync(join(tmpdir(), 'scenario-test-index-'));
  const committed = { GIT_INDEX_FILE: join(directory, 'committed') };
  const rebuilt = { GIT_INDEX_FILE: join(directory, 'rebuilt') };
  const matches = () => git(cwd, ['write-tree'], { env: rebuilt }).trim() === red.snapshot;

  try {
    git(cwd, ['read-tree', red.commit], { env: committed });
    const testCode = git(cwd, ['ls-files', '-s', '-z', '--full-name', '--', ...testCodePaths(profile)], { env: committed });
    git(cwd, ['update-index', '-z', '--index-info'], { env: rebuilt, input: testCode });
    if (matches()) return true;
    // The spec is usually still uncommitted during its red run.
    if (!existsSync(resolve(cwd, specFile))) return false;
    git(cwd, ['update-index', '--add', '--', specFile], { env: rebuilt });
    return matches();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function changedSinceCommit({ cwd, commit }) {
  return git(cwd, ['diff', '--name-only', commit]).trim().split(/\r?\n/).filter(Boolean);
}
