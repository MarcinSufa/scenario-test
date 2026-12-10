import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeArgs, promptFor } from './headless.mjs';

const pluginRoot = 'C:/plugins/scenario-test';

test('a Jira key, a Jira link or a sentence goes to the skill unchanged', () => {
  for (const source of ['PROJ-101', 'https://example.atlassian.net/browse/PROJ-101', 'add a product and the total shows 10']) {
    assert.equal(promptFor({ source }), `/scenario-test:scenario-test ${source}`);
  }
});

test('a pasted Slack post is marked as one, so the skill records it as a Slack source', () => {
  assert.equal(promptFor({ slackText: '  The total is wrong\nafter adding a product  ' }), '/scenario-test:scenario-test Slack post: The total is wrong\nafter adding a product');
});

test('a Slack link is refused, because nothing in a headless run can read the thread', () => {
  assert.throws(() => promptFor({ source: 'https://example.slack.com/archives/C01/p1700000000000100' }), /--slack-file/);
});

test('an empty source or an empty Slack post is refused', () => {
  assert.throws(() => promptFor({ source: '  ' }), /Usage/);
  assert.throws(() => promptFor({ slackText: '\n' }), /empty/);
});

test('claude runs headless with the plugin, says nobody answers, and cannot commit, push or move the checkout', () => {
  const args = claudeArgs('/scenario-test:scenario-test PROJ-1', pluginRoot);
  assert.deepEqual(args.slice(0, 3), ['-p', '--plugin-dir', pluginRoot]);
  assert.equal(args.at(-1), '/scenario-test:scenario-test PROJ-1');
  assert.match(args[args.indexOf('--append-system-prompt') + 1], /non-interactive/);
  const denied = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--output-format'));
  for (const command of ['commit', 'push', 'checkout', 'switch', 'reset', 'stash']) {
    assert.ok(denied.includes(`Bash(git ${command}:*)`), `git ${command} is not denied`);
  }
  assert.ok(!args.includes('--dangerously-skip-permissions'));
});
