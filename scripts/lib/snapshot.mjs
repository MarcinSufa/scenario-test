import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function gitEnv(extra = {}) {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  return { ...env, ...extra };
}

function git(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    env: gitEnv(options.env),
    encoding: 'utf8',
    input: options.input,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

export function takeSnapshot({ cwd, profile, specName, label, updateRef = true }) {
  const directory = mkdtempSync(join(tmpdir(), 'scenario-test-index-'));
  const indexPath = join(directory, 'index');
  const env = { GIT_INDEX_FILE: indexPath };
  const ref = `refs/scenario-test/${specName}/${label}`;

  try {
    const paths = [profile.testDir, ...(profile.pageObjects ?? []), ...(profile.helpers ?? []), ...profile.configFiles];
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

export function updateSnapshotRef({ cwd, snapshot }) {
  git(cwd, ['update-ref', snapshot.ref, snapshot.tree]);
}

export function changedFiles({ cwd, from, to }) {
  return git(cwd, ['diff', '--name-only', from, to]).trim().split(/\r?\n/).filter(Boolean);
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

export function changedSinceCommit({ cwd, commit }) {
  return git(cwd, ['diff', '--name-only', commit]).trim().split(/\r?\n/).filter(Boolean);
}
