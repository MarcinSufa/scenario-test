import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLine } from './append-feedback.mjs';

const temp = mkdtempSync(join(tmpdir(), 'scenario feedback tests '));
after(() => rmSync(temp, { recursive: true, force: true }));

const input = {
  source: 'jira',
  reference: 'PROJ-1234',
  specFile: 'tests/PROJ-1234-total.spec.ts',
  exactMatch: true,
  rating: 8,
  corrections: 1,
  repairRuns: 0,
  verdict: 'red-first',
};

test('a valid answer becomes one line with date, plugin version and repository', () => {
  const now = new Date('2026-11-30T12:34:56.000Z');
  const line = buildLine(input, { now, pluginVersion: '0.1.0', repository: 'github-com-org-repo' });
  assert.equal(line, JSON.stringify({ date: now.toISOString(), pluginVersion: '0.1.0', repository: 'github-com-org-repo', ...input, overBudget: false }));
  assert.equal(line.includes('\n'), false);
});

test('each bad field is named, all in one message', () => {
  assert.throws(() => buildLine({ ...input, rating: 11, repairRuns: -1, source: 'email', request: 'private sentence' }, { pluginVersion: '0.1.0', repository: 'repo' }), (error) => {
    for (const field of ['rating', 'repairRuns', 'source', 'request']) assert.match(error.message, new RegExp(field));
    assert.equal(error.message.split('; ').length, 4);
    return true;
  });
});

test('a GitHub issue is a source', () => {
  assert.equal(JSON.parse(buildLine({ ...input, source: 'github', reference: 'GH-123' }, { pluginVersion: '0.1.0', repository: 'repo' })).source, 'github');
});

test('a repair count above the budget of two is recorded as it was and marked over budget', () => {
  const record = JSON.parse(buildLine({ ...input, repairRuns: 5 }, { pluginVersion: '0.1.0', repository: 'repo' }));
  assert.equal(record.repairRuns, 5);
  assert.equal(record.overBudget, true);
  assert.equal(JSON.parse(buildLine({ ...input, repairRuns: 2 }, { pluginVersion: '0.1.0', repository: 'repo' })).overBudget, false);
});

test('overBudget is computed, not taken from the input', () => {
  assert.throws(() => buildLine({ ...input, overBudget: false }, { pluginVersion: '0.1.0', repository: 'repo' }), /unknown field "overBudget"/);
});

test('null answers are accepted for a run with no person', () => {
  const line = buildLine({ ...input, exactMatch: null, rating: null }, { pluginVersion: '0.1.0', repository: 'repo' });
  const record = JSON.parse(line);
  assert.equal(record.exactMatch, null);
  assert.equal(record.rating, null);
});

test('the CLI appends to feedback.jsonl under SCENARIO_TEST_HOME and keeps earlier lines', () => {
  const home = join(temp, 'scenario test home');
  const repo = join(temp, 'repo');
  const feedbackPath = join(home, 'feedback.jsonl');
  const script = fileURLToPath(new URL('./append-feedback.mjs', import.meta.url));
  mkdirSync(repo, { recursive: true });
  const init = spawnSync('git', ['init', '-q'], { cwd: repo, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const remote = spawnSync('git', ['remote', 'add', 'origin', 'https://private-user:private-password@github.com/Org/Repo.git'], { cwd: repo, encoding: 'utf8' });
  assert.equal(remote.status, 0, remote.stderr);
  mkdirSync(home, { recursive: true });
  const previous = JSON.stringify({ earlier: true });
  writeFileSync(feedbackPath, `${previous}\n`, 'utf8');
  const cli = spawnSync(process.execPath, [script], {
    cwd: repo,
    env: { ...process.env, SCENARIO_TEST_HOME: home },
    input: JSON.stringify(input),
    encoding: 'utf8',
  });
  assert.equal(cli.status, 0, cli.stderr);
  const lines = readFileSync(feedbackPath, 'utf8').trimEnd().split('\n');
  assert.equal(lines[0], previous);
  assert.equal(lines.length, 2);
  const record = JSON.parse(lines[1]);
  assert.equal(record.repository, 'github-com-org-repo');
  assert.equal(record.pluginVersion, JSON.parse(readFileSync(new URL('../.claude-plugin/plugin.json', import.meta.url), 'utf8')).version);
  assert.doesNotMatch(lines[1], /private-user|private-password/);
  assert.equal(existsSync(join(repo, 'feedback.jsonl')), false);
});
