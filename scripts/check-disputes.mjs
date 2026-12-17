import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadProfile, requiredSecrets } from './lib/context.mjs';
import { isReasoning } from './lib/evidence.mjs';
import { recordStage } from './lib/outcome.mjs';
import { maskCredentials, maskDeep } from './lib/privacy.mjs';
import { issueSections, loadCredentials, readIssue } from './fetch-jira.mjs';

const USAGE = 'Usage: node scripts/check-disputes.mjs [--jira <key or URL>] < findings.json';
const KINDS = ['opposite', 'unmeasurable'];
const MIN_QUOTE = 8;
const STRAIGHT = { '“': '"', '”': '"', '„': '"', '‟': '"', '‘': "'", '’': "'", '‚': "'", '‛': "'" };

function normalized(text) {
  let value = '';
  const at = [];
  for (let index = 0; index < text.length; index += 1) {
    const space = /\s/.test(text[index]);
    if (space && value.endsWith(' ')) continue;
    value += space ? ' ' : STRAIGHT[text[index]] ?? text[index];
    at.push(index);
  }
  return { value, at };
}

const absolute = (path) => /^(?:[a-z]:|[\\/])/i.test(path);
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length;

function occurrences(place, quote) {
  const found = [];
  for (let start = place.value.indexOf(quote); start !== -1; start = place.value.indexOf(quote, start + 1)) {
    const line = lineAt(place.text, place.at[start]);
    found.push({ key: place.key, start, end: start + quote.length, locator: place.locate(line) });
  }
  return found;
}

const apart = (a, b) => a.key !== b.key || a.end <= b.start || b.end <= a.start;

function oppositePair(found) {
  for (let i = 0; i < found.length; i += 1) {
    for (let j = i + 1; j < found.length; j += 1) {
      for (const a of found[i]) for (const b of found[j]) if (apart(a, b)) return [i, a, j, b];
    }
  }
  return null;
}

export function checkDisputes({ findings, ticket, readFile }) {
  const sections = ticket.map(({ label, text, lines }, index) => ({
    ...normalized(text), text, key: `ticket ${index}`, locate: (line) => (lines ? `${label}, line ${line}` : label),
  }));
  const files = new Map();
  const fileOf = (path) => {
    if (!files.has(path)) {
      try {
        const text = readFile(path);
        files.set(path, { place: { ...normalized(text), text, key: `file ${path}`, locate: (line) => `${path}:${line}` } });
      } catch (error) {
        files.set(path, { error: error.message });
      }
    }
    return files.get(path);
  };

  const disputes = [];
  const dropped = [];
  for (const { requirement, kind, question, evidence } of findings) {
    const drop = (reason) => dropped.push({ requirement, reason });
    const found = [];
    let reason = evidence.length ? null : 'no quote given';
    for (const { source, quote } of evidence) {
      const wanted = normalized(quote).value.trim();
      if (wanted.length < MIN_QUOTE) { reason = 'quote too short'; break; }
      let places;
      const path = source === 'ticket' ? null : absolute(source) ? source : posix.normalize(source.replace(/\\/g, '/'));
      if (!path) places = sections;
      else {
        const file = fileOf(path);
        if (file.error) { reason = file.error; break; }
        places = [file.place];
      }
      const matches = places.flatMap((place) => occurrences(place, wanted));
      if (!matches.length) { reason = `quote not found in ${path ?? 'ticket'}`; break; }
      found.push(matches);
    }
    if (reason) { drop(reason); continue; }
    const chosen = found.map((matches) => matches[0]);
    if (kind === 'opposite') {
      const pair = oppositePair(found);
      if (!pair) { drop('both quotes are the same place'); continue; }
      const [i, a, j, b] = pair;
      chosen[i] = a;
      chosen[j] = b;
    }
    disputes.push({ requirement, question, sources: [...new Set(chosen.map(({ locator }) => locator))] });
  }
  return { disputes, dropped };
}

function findingProblem(finding, index) {
  const at = `findings[${index}]`;
  if (!finding || typeof finding !== 'object' || Array.isArray(finding)) return `${at} must be an object`;
  if (typeof finding.requirement !== 'string' || !/^R[1-9]\d*$/.test(finding.requirement)) return `${at} requirement must match R1, R2 and so on`;
  if (!KINDS.includes(finding.kind)) return `${at} kind must be ${KINDS.join(' or ')}`;
  if (!isReasoning(finding.question)) return `${at} question must be one non-empty line of at most 300 characters without an e-mail address`;
  const { evidence } = finding;
  if (!Array.isArray(evidence) || !evidence.length
    || evidence.some((item) => !item || typeof item.source !== 'string' || !item.source.trim() || typeof item.quote !== 'string')) {
    return `${at} evidence must be a non-empty array of { source, quote } strings`;
  }
  return null;
}

function parseInput(raw, jira) {
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    throw new Error('stdin is not JSON');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('stdin must be a JSON object');
  if (!Array.isArray(input.findings)) throw new Error('findings must be an array');
  const problem = input.findings.map(findingProblem).find(Boolean);
  if (problem) throw new Error(problem);
  const hasText = input.text !== undefined;
  if (hasText && jira) throw new Error('Give either text or --jira, not both');
  if (!hasText && !jira) throw new Error('Give the source as text or with --jira');
  if (hasText && typeof input.text !== 'string') throw new Error('text must be a string');
  return input;
}

function repositoryReader(cwd, env) {
  const refused = (path) => new Error(`${path} is not a tracked file of this repository`);
  let tracked = new Set();
  try {
    tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean));
  } catch {}
  let envFile = null;
  try {
    envFile = loadProfile(cwd, env).profile.envFile ?? null;
  } catch {}
  const root = realpathSync.native(cwd);
  const realOf = (path) => {
    try { return realpathSync.native(join(cwd, path)); } catch { return null; }
  };
  const envReal = envFile && realOf(envFile);
  return (path) => {
    if (absolute(path)) throw refused(path);
    const clean = posix.normalize(path);
    if (!tracked.has(clean) || (envFile && clean === posix.normalize(envFile))) throw refused(path);
    const real = realOf(clean);
    const inside = real && relative(root, real);
    if (!real || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !tracked.has(inside.replaceAll(sep, '/')) || (envReal && real === envReal)) throw refused(path);
    try {
      return readFileSync(real, 'utf8');
    } catch {
      throw new Error(`${path} could not be read`);
    }
  };
}

async function ticketOf(input, jira, env) {
  if (!jira) return [{ label: 'ticket text', text: input.text, lines: true }];
  const issue = await readIssue(jira, env);
  const { token } = loadCredentials(env);
  return issueSections(issue).map(({ label, text }) => ({ label, text: maskCredentials(text, { token }).text }));
}

function secretsOf(argv, env) {
  const secrets = {};
  try { Object.assign(secrets, requiredSecrets(process.cwd(), loadProfile(process.cwd(), env).profile, env)); } catch {}
  if (argv.includes('--jira')) try { secrets['Jira token'] = loadCredentials(env)?.token; } catch {}
  return secrets;
}

async function main(argv, env, secrets) {
  let jira = null;
  if (argv.length === 2 && argv[0] === '--jira' && argv[1]) jira = argv[1];
  else if (argv.length) throw new Error(USAGE);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = parseInput(Buffer.concat(chunks).toString('utf8'), jira);
  const cwd = process.cwd();
  const ticket = await ticketOf(input, jira, env);
  const { disputes, dropped } = checkDisputes({ findings: input.findings, ticket, readFile: repositoryReader(cwd, env) });
  const maskLocator = (locator) => locator.replace(/^([\s\S]*?)(:\d+)?$/, (_, place, line = '') => maskCredentials(place, secrets).text + line);
  const result = { ok: true, disputes: disputes.map(({ sources, ...rest }) => ({ ...maskDeep(rest, secrets), sources: sources.map(maskLocator) })), dropped: maskDeep(dropped, secrets) };
  process.stdout.write(`${JSON.stringify(result)}\n`);
  recordStage('disputes', result, env);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const secrets = secretsOf(process.argv.slice(2), process.env);
  try {
    await main(process.argv.slice(2), process.env, secrets);
  } catch (error) {
    const problem = maskCredentials((error instanceof Error ? error.message : 'check-disputes failed').replace(/[\r\n]+/g, ' '), secrets).text;
    process.stderr.write(`${JSON.stringify({ problem })}\n`);
    recordStage('disputes', { problem });
    process.exitCode = 1;
  }
}
