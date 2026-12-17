import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { commentSections, formatComments } from './lib/comments.mjs';
import { JIRA_ENV_NAMES, maskCredentials } from './lib/privacy.mjs';
export { maskCredentials } from './lib/privacy.mjs';

const KEY_PATTERN = /^[A-Z][A-Z0-9]+-\d+$/i;
const CREDENTIAL_NAMES = JIRA_ENV_NAMES.slice(0, 3);

export function keyOf(argument) {
  const value = String(argument).trim();
  if (KEY_PATTERN.test(value)) return value.toUpperCase();
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const browse = url.pathname.match(/\/browse\/([A-Z][A-Z0-9]+-\d+)(?:\/|$)/i);
  if (browse) return browse[1].toUpperCase();
  const selected = url.searchParams.get('selectedIssue');
  return selected && KEY_PATTERN.test(selected) ? selected.toUpperCase() : null;
}

function validateCredentials(credentials) {
  const missing = CREDENTIAL_NAMES.filter((name) => typeof credentials[name] !== 'string' || credentials[name].trim() === '');
  if (missing.length) throw new Error(`Missing Jira configuration: ${missing.join(', ')}`);
  let url;
  try {
    url = new URL(credentials.JIRA_BASE_URL);
  } catch {
    throw new Error('Invalid JIRA_BASE_URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid JIRA_BASE_URL');
  return { baseUrl: url.toString().replace(/\/$/, ''), email: credentials.JIRA_EMAIL, token: credentials.JIRA_API_TOKEN };
}

export function loadCredentials(env = process.env) {
  const directNames = CREDENTIAL_NAMES.filter((name) => env[name] !== undefined && env[name] !== '');
  if (directNames.length) {
    return validateCredentials({
      JIRA_BASE_URL: env.JIRA_BASE_URL,
      JIRA_EMAIL: env.JIRA_EMAIL,
      JIRA_API_TOKEN: env.JIRA_API_TOKEN,
    });
  }
  const filePath = env.JIRA_CREDENTIALS_FILE;
  if (!filePath) return null;
  let data;
  try {
    data = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('Could not read JIRA_CREDENTIALS_FILE');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid JIRA_CREDENTIALS_FILE');
  let values;
  if ('JIRA_BASE_URL' in data || 'JIRA_EMAIL' in data || 'JIRA_API_TOKEN' in data) {
    values = { JIRA_BASE_URL: data.JIRA_BASE_URL, JIRA_EMAIL: data.JIRA_EMAIL, JIRA_API_TOKEN: data.JIRA_API_TOKEN };
  } else {
    let baseUrl = data.site;
    if (typeof baseUrl === 'string' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(baseUrl)) baseUrl = `https://${baseUrl}`;
    values = { JIRA_BASE_URL: baseUrl, JIRA_EMAIL: data.email, JIRA_API_TOKEN: data.token };
  }
  return validateCredentials(values);
}

function plainText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function issueParts(issue) {
  const fields = issue?.fields && typeof issue.fields === 'object' ? issue.fields : {};
  const names = issue?.names && typeof issue.names === 'object' ? issue.names : {};
  const criteria = Object.entries(names).filter(([, displayName]) => /acceptance criteria/i.test(String(displayName))).map(([fieldId]) => plainText(fields[fieldId])).filter(Boolean);
  const received = Array.isArray(fields.comment?.comments) ? fields.comment.comments : [];
  const comments = received.map((comment) => ({ author: plainText(comment?.author?.displayName), created: comment?.created, body: plainText(comment?.body) }));
  const total = Number.isInteger(fields.comment?.total) ? fields.comment.total : undefined;
  return { fields, criteria, comments, total };
}

export function issueSections(issue) {
  const { fields, criteria, comments, total } = issueParts(issue);
  return [
    { label: 'Summary', text: plainText(fields.summary) },
    { label: 'Description', text: plainText(fields.description) },
    ...criteria.map((text) => ({ label: 'Acceptance criteria', text })),
    ...(comments.length ? commentSections(comments, total).sections : []).map(({ label, text }) => ({ label, text })),
  ].filter(({ text }) => text);
}

export function formatIssue(issue) {
  const { fields, criteria, comments, total } = issueParts(issue);
  const created = typeof fields.created === 'string' && fields.created ? [`Created: ${fields.created.slice(0, 10)}`] : [];
  const lines = [
    `Summary: ${plainText(fields.summary)}`,
    `Type: ${plainText(fields.issuetype?.name)}`,
    ...created,
    `Description:\n${plainText(fields.description)}`,
    ...criteria.map((value) => `Acceptance criteria:\n${value}`),
  ];
  const commentText = formatComments(comments, total);
  if (commentText) lines.push(commentText);
  const attachments = Array.isArray(fields.attachment) ? fields.attachment : [];
  if (attachments.length) lines.push(`Attachments (not read):\n${attachments.map((attachment) => plainText(attachment?.filename)).filter(Boolean).join('\n')}`);
  return lines.join('\n\n');
}

function requestIssue(credentials, key) {
  return new Promise((resolveResult, reject) => {
    const base = new URL(credentials.baseUrl);
    const request = (base.protocol === 'https:' ? httpsRequest : httpRequest)({
      protocol: base.protocol,
      hostname: base.hostname,
      port: base.port || undefined,
      path: `${base.pathname.replace(/\/$/, '')}/rest/api/2/issue/${encodeURIComponent(key)}?expand=names`,
      method: 'GET',
      headers: { Authorization: `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`, Accept: 'application/json' },
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolveResult({ status: response.statusCode ?? 0, body }));
    });
    request.setTimeout(15_000, () => request.destroy(new Error('timeout')));
    request.once('error', () => reject(new Error('Jira request failed')));
    request.end();
  });
}

async function fetchIssue(credentials, key) {
  const response = await requestIssue(credentials, key);
  if (response.status === 401) throw new Error('Jira refused the credentials');
  if (response.status === 404) throw new Error(`ticket ${key} not found or not visible to this account`);
  if (response.status < 200 || response.status >= 300) throw new Error(`Jira request failed with status ${response.status}`);
  try {
    return JSON.parse(response.body);
  } catch {
    throw new Error('Jira returned invalid JSON');
  }
}

export async function readIssue(argument, env = process.env) {
  const key = keyOf(argument);
  if (!key) throw new Error('Expected a Jira key or issue URL');
  const credentials = loadCredentials(env);
  if (!credentials) throw new Error(`Not configured: set ${CREDENTIAL_NAMES.join(', ')} or JIRA_CREDENTIALS_FILE`);
  return fetchIssue(credentials, key);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check') {
    const credentials = loadCredentials();
    process.stdout.write(`${credentials ? 'configured' : 'not configured'}\n`);
    if (!credentials) process.exitCode = 1;
    return;
  }
  if (args.length !== 1) throw new Error('Usage: node scripts/fetch-jira.mjs <key or URL>');
  const issue = await readIssue(args[0]);
  const { token } = loadCredentials();
  const result = maskCredentials(formatIssue(issue));
  const tokenMatches = result.text.split(token).length - 1;
  const output = result.text.split(token).join('[masked]');
  process.stdout.write(`${output}\nmasked: ${result.masked + tokenMatches}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await main();
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Jira request failed';
    process.stderr.write(`${message.replace(/[\r\n]+/g, ' ')}\n`);
    process.exitCode = 1;
  }
}
