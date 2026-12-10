import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { formatIssue, keyOf, loadCredentials, maskCredentials } from './fetch-jira.mjs';

const scriptPath = fileURLToPath(new URL('./fetch-jira.mjs', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'fetch jira tests '));
after(() => rmSync(temp, { recursive: true, force: true }));

function runCli(args, jiraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('JIRA_'))), ...jiraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

test('keyOf reads a key, a browse link and a board link', () => {
  assert.equal(keyOf('proj-1234'), 'PROJ-1234');
  assert.equal(keyOf('https://example.atlassian.net/browse/PROJ-1234?focusedCommentId=1'), 'PROJ-1234');
  assert.equal(keyOf('https://example.atlassian.net/jira/software/c/projects/PROJ/boards/1?selectedIssue=PROJ-1234'), 'PROJ-1234');
  assert.equal(keyOf('the customer picks this product'), null);
});

test('credentials come from the three variables, or from a file in either naming', () => {
  const direct = loadCredentials({ JIRA_BASE_URL: 'http://127.0.0.1:9000', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'tok-123' });
  assert.deepEqual(direct, { baseUrl: 'http://127.0.0.1:9000', email: 'me@example.com', token: 'tok-123' });
  const firstPath = join(temp, 'credentials-named.json');
  writeFileSync(firstPath, JSON.stringify({ JIRA_BASE_URL: 'http://127.0.0.1:9001', JIRA_EMAIL: 'file@example.com', JIRA_API_TOKEN: 'file-token' }));
  assert.deepEqual(loadCredentials({ JIRA_CREDENTIALS_FILE: firstPath }), { baseUrl: 'http://127.0.0.1:9001', email: 'file@example.com', token: 'file-token' });
  const secondPath = join(temp, 'credentials-site.json');
  writeFileSync(secondPath, JSON.stringify({ site: 'example.atlassian.net', email: 'site@example.com', token: 'site-token' }));
  assert.deepEqual(loadCredentials({ JIRA_CREDENTIALS_FILE: secondPath }), { baseUrl: 'https://example.atlassian.net', email: 'site@example.com', token: 'site-token' });
});

test('half configured credentials name what is missing and no value', () => {
  assert.throws(() => loadCredentials({ JIRA_BASE_URL: 'http://127.0.0.1:9', JIRA_EMAIL: 'person@example.com' }), (error) => {
    assert.match(error.message, /JIRA_API_TOKEN/);
    assert.doesNotMatch(error.message, /person@example.com|http:\/\/127/);
    return true;
  });
});

test('each credential shape is masked', () => {
  const shapes = [
    'Authorization: Bearer abc.def-123', 'Authorization: Basic dXNlcjpwYXNz', 'password: hunter2', 'Password=hunter2', 'pwd : hunter2',
    'api_key=AbC123xyz', 'client-secret: s3cr3t', 'token: 9f8e7d', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV',
    'AKIAIOSFODNN7EXAMPLE', 'ghp_' + 'a'.repeat(36), 'xoxb-1234567890-abcdefghij', 'ATATT3xFfGF0' + 'a'.repeat(24), 'sk-' + 'a'.repeat(24),
    'https://admin:hunter2@host.example/app', 'postgres://admin:hunter2@db.local/app', 'ssh://git:hunter2@host/x',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----',
  ];
  for (const shape of shapes) {
    const out = maskCredentials(`before ${shape} after`);
    assert.equal(out.masked, 1, shape);
    assert.match(out.text, /^before .*\[masked\].* after$/s);
  }
  assert.doesNotMatch(maskCredentials('password: hunter2').text, /hunter2/);
  assert.match(maskCredentials('https://admin:hunter2@host.example/app').text, /host\.example\/app/);
});

test('prose about a password is left alone', () => {
  assert.deepEqual(maskCredentials('The password field shows no error when the token expires'), { text: 'The password field shows no error when the token expires', masked: 0 });
});

test('credentials are masked in JSON properties and ADF text nodes', () => {
  assert.doesNotMatch(maskCredentials('{"password":"json-secret"}').text, /json-secret/);
  assert.doesNotMatch(maskCredentials(JSON.stringify({ type: 'text', text: 'password: "two words"' })).text, /two words/);
  assert.equal(maskCredentials('assertion password: "first\\"second" context remains').text, 'assertion password: [masked] context remains');
});

test('formatIssue prints summary, type, description, acceptance criteria, last five comments and attachment names', () => {
  const comments = Array.from({ length: 7 }, (_, index) => ({ author: { displayName: `User ${index + 1}` }, body: `Comment ${index + 1}` }));
  const result = formatIssue({
    fields: {
      summary: 'Checkout total is wrong', issuetype: { name: 'Bug' }, description: 'Actual total differs.', customfield_10000: 'Verify discounts.',
      comment: { comments }, attachment: [{ filename: 'screen.png', content: 'https://private/file' }],
    },
    names: { customfield_10000: 'Acceptance Criteria' },
  });
  assert.match(result, /Summary: Checkout total is wrong/);
  assert.match(result, /Type: Bug/);
  assert.match(result, /Description:\nActual total differs\./);
  assert.match(result, /Acceptance criteria:\nVerify discounts\./);
  assert.doesNotMatch(result, /Comment 1\b|Comment 2\b/);
  assert.match(result, /Comment 3/);
  assert.match(result, /Comment 7/);
  assert.match(result, /Attachments \(not read\):\nscreen\.png/);
  assert.doesNotMatch(result, /private\/file/);
});

test('the CLI asks the stub server with basic auth and never prints the token', async () => {
  let receivedPath;
  let receivedAuthorization;
  const server = createServer((request, response) => {
    receivedPath = request.url;
    receivedAuthorization = request.headers.authorization;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ fields: { summary: 'Checkout total is wrong', issuetype: { name: 'Bug' }, description: 'password: hunter2' }, names: {} }));
  });
  const address = await listen(server);
  try {
    const token = 'tok-123';
    const cli = await runCli(['PROJ-1234'], { JIRA_BASE_URL: `http://127.0.0.1:${address.port}`, JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: token });
    assert.equal(cli.status, 0, cli.stderr);
    assert.equal(receivedPath, '/rest/api/2/issue/PROJ-1234?expand=names');
    assert.equal(receivedAuthorization, `Basic ${Buffer.from('me@example.com:tok-123').toString('base64')}`);
    assert.match(cli.stdout, /Summary: Checkout total is wrong/);
    assert.match(cli.stdout, /masked: 1\n$/);
    assert.doesNotMatch(`${cli.stdout}${cli.stderr}`, /tok-123/);
  } finally {
    await close(server);
  }
});

test('a ticket that is missing or not visible, and refused credentials, are named without the token', async () => {
  const token = 'private-token-value';
  for (const [statusCode, expected] of [[404, 'ticket PROJ-1234 not found or not visible to this account'], [401, 'Jira refused the credentials']]) {
    const server = createServer((_request, response) => response.writeHead(statusCode).end());
    const address = await listen(server);
    try {
      const cli = await runCli(['PROJ-1234'], { JIRA_BASE_URL: `http://127.0.0.1:${address.port}`, JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: token });
      assert.equal(cli.status, 1);
      assert.match(cli.stderr, new RegExp(expected));
      assert.doesNotMatch(`${cli.stdout}${cli.stderr}`, /private-token-value/);
    } finally {
      await close(server);
    }
  }
});

test('--check says whether a token is configured', async () => {
  const missing = await runCli(['--check']);
  assert.equal(missing.stdout.trim(), 'not configured');
  assert.equal(missing.status, 1);
  const configured = await runCli(['--check'], { JIRA_BASE_URL: 'https://example.atlassian.net', JIRA_EMAIL: 'me@example.com', JIRA_API_TOKEN: 'secret-value' });
  assert.equal(configured.stdout.trim(), 'configured');
  assert.equal(configured.status, 0);
});
