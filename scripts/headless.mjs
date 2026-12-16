import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evidenceDir, homeDir, loadProfile, requiredSecrets, specNameOf } from './lib/context.mjs';
import { assertEvidenceSpec, prBlock, readEvidence, readRequirements } from './lib/evidence.mjs';
import { formatComments } from './lib/comments.mjs';
import { exitCodeOf, outcomeOf } from './lib/outcome.mjs';
import { maskCredentials, maskDeep } from './lib/privacy.mjs';
import { uncommittedIn, takeSnapshot } from './lib/snapshot.mjs';

const USAGE = 'Usage: node scripts/headless.mjs <Jira key or link | scenario sentence> | --slack-file <file with the pasted post> | --github-issue-file <gh issue view JSON or text> [--github-issue-number <n>]; add --summary-file <path> for a JSON summary';
const EVIDENCE_STAGES = ['red', 'confirm', 'verify'];
const DENIED = ['commit', 'push', 'checkout', 'switch', 'reset', 'stash', 'restore', 'clean'].map((command) => `Bash(git ${command}:*)`);

function githubIssueText(dump, issueNumber, secrets = {}) {
  let issue;
  try { issue = JSON.parse(dump); } catch {}
  if (!issue || typeof issue !== 'object') issue = { body: dump };
  const number = String(issueNumber ?? issue.number ?? '').replace(/^#/, '');
  if (!/^[1-9]\d*$/.test(number)) throw new Error('The GitHub issue has no number; pass it with --github-issue-number <n>');
  const comments = (Array.isArray(issue.comments) ? issue.comments : []).map((comment) => ({ author: comment?.author?.login ?? 'unknown', created: comment?.createdAt, body: comment?.body ?? '' }));
  const text = [issue.title, issue.body, formatComments(comments)].map((part) => (part ?? '').trim()).filter(Boolean).join('\n\n');
  if (!text) throw new Error('The GitHub issue file is empty');
  const { text: safe, masked } = maskCredentials(text, secrets);
  return `GitHub issue GH-${number}: ${safe}\n\nmasked: ${masked}`;
}

export function promptFor({ source, slackText, githubIssue, issueNumber, secrets = {} }) {
  if (githubIssue !== undefined) return `/scenario-test:scenario-test ${githubIssueText(githubIssue, issueNumber, secrets)}`;
  if (slackText !== undefined) {
    const post = slackText.trim();
    if (!post) throw new Error('The Slack post file is empty');
    const { text: safe, masked } = maskCredentials(post, secrets);
    return `/scenario-test:scenario-test Slack post: ${safe}${masked ? `\n\nmasked: ${masked}` : ''}`;
  }
  const value = (source ?? '').trim();
  if (!value) throw new Error(USAGE);
  if (/^https?:\/\/[^/]*slack\.com\//i.test(value)) throw new Error('A headless run cannot read a Slack thread. Paste the post and its replies into a file and pass it with --slack-file.');
  return `/scenario-test:scenario-test ${value}`;
}

export function claudeArgs(prompt, pluginRoot) {
  return [
    '-p', '--plugin-dir', pluginRoot,
    '--append-system-prompt', 'This run is non-interactive: nobody will answer a question. Follow the skill\'s rules for a non-interactive run and finish with the report.',
    '--allowedTools', 'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill', 'Agent',
    '--disallowedTools', ...DENIED,
    '--output-format', 'stream-json', '--verbose',
    prompt,
  ];
}

function parse(argv, cwd) {
  const rest = [...argv];
  const take = (name) => {
    const at = rest.indexOf(name);
    if (at === -1) return undefined;
    const [, value] = rest.splice(at, 2);
    if (!value || value.startsWith('--')) throw new Error(USAGE);
    return value;
  };
  const read = (path) => path && readFileSync(resolve(cwd, path), 'utf8');
  const summaryFile = take('--summary-file');
  return {
    summaryFile: summaryFile && resolve(cwd, summaryFile),
    slackText: read(take('--slack-file')),
    githubIssue: read(take('--github-issue-file')),
    issueNumber: take('--github-issue-number'),
    source: rest.join(' '),
  };
}

function startClaude(args, { cwd, env }) {
  return spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], shell: false });
}

async function runSession({ prompt, cwd, env, runDir, spawnClaude }) {
  const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const logFile = `${runDir}.jsonl`;
  const child = spawnClaude(claudeArgs(prompt, pluginRoot), { cwd, env: { ...env, SCENARIO_TEST_RUN_DIR: runDir } });
  const log = createWriteStream(logFile);
  console.log(`Running headless in ${cwd}, log: ${logFile}`);
  let last = '';
  child.stdout.on('data', (chunk) => {
    log.write(chunk);
    last = (last + chunk).split('\n').slice(-2).join('\n');
  });
  const code = await new Promise((done) => {
    child.on('error', (error) => {
      console.error(error.message);
      done(null);
    });
    child.on('close', done);
  });
  await new Promise((done) => log.end(done));
  let result;
  try {
    result = JSON.parse(last.trim().split('\n').at(-1));
  } catch {
    result = null;
  }
  if (result?.type === 'result') {
    console.log(result.result ?? '');
    console.log(`\n${result.subtype}, ${result.num_turns} turns, $${Number(result.total_cost_usd ?? 0).toFixed(2)}`);
  } else {
    console.log(`claude ended with exit ${code} and no result line; see ${logFile}`);
  }
  return { logFile, ...(result?.type === 'result' ? result : {}) };
}

function readSpecEvidence(specFile, cwd, env) {
  try {
    const dir = evidenceDir(cwd, specNameOf(specFile, loadProfile(cwd, env).profile), env);
    assertEvidenceSpec(dir, specFile);
    return { dir, brief: readRequirements(dir), evidence: readEvidence(dir) };
  } catch {
    return {};
  }
}

function readRun(runDir, cwd, env) {
  const stagesFile = join(runDir, 'stages.jsonl');
  const stages = existsSync(stagesFile) ? readFileSync(stagesFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  const saved = stages.findLast(({ stage, result }) => stage === 'requirements' && result.requirementsFile);
  if (!saved) {
    const specFile = stages.findLast(({ stage, result }) => EVIDENCE_STAGES.includes(stage) && result.specFile)?.result.specFile;
    return { stages, ...(specFile ? readSpecEvidence(specFile, cwd, env) : {}) };
  }
  const dir = dirname(resolve(cwd, saved.result.requirementsFile));
  const touched = stages.some(({ stage }) => EVIDENCE_STAGES.includes(stage));
  return { stages, dir, brief: readRequirements(dir), evidence: touched ? readEvidence(dir) : null };
}

function orElse(read, fallback) {
  try { return read(); } catch { return fallback; }
}

function summaryOf({ cwd, env, profile, session, run: { dir, brief, evidence }, result, exitCode }) {
  const red = evidence?.red;
  const secrets = profile ? requiredSecrets(cwd, profile, env) : {};
  const mask = (value) => maskDeep(value, secrets);
  return {
    ok: exitCode === 0,
    exitCode,
    status: result.status,
    subtype: session.subtype ?? null,
    numTurns: session.num_turns ?? null,
    totalCostUsd: session.total_cost_usd ?? null,
    logFile: session.logFile ?? null,
    changedSpecs: profile ? orElse(() => uncommittedIn({ cwd, path: profile.testDir }), []) : [],
    specFile: result.specFile,
    reference: mask(evidence?.reference ?? brief?.reference ?? null),
    verdict: result.verdict ?? 'inconclusive',
    counts: evidence?.counts ?? null,
    evidenceDir: dir ?? null,
    dashboardDir: red?.dashboard && existsSync(red.dashboard) ? dirname(red.dashboard) : null,
    prBlock: red ? mask(prBlock(evidence)) : null,
    testDataOnly: Boolean(red) && profile.environments[red.environment]?.testDataOnly === true,
    testCodeMatchesRed: red ? orElse(() => takeSnapshot({ cwd, profile, specName: specNameOf(result.specFile, profile), label: 'red', updateRef: false }).tree === red.snapshot, null) : null,
    openConfirmations: mask(result.openConfirmations),
    failure: mask(result.failure),
    next: mask(result.next),
    assumptions: mask(result.assumptions),
    questions: mask(result.questions),
  };
}

export async function runHeadless({ argv, cwd = process.cwd(), env = process.env, spawnClaude = startClaude }) {
  const { summaryFile, ...source } = parse(argv, cwd);
  promptFor(source);
  let result = null;
  try {
    const logDir = resolve(cwd, homeDir(env), 'headless');
    mkdirSync(logDir, { recursive: true });
    const runDir = mkdtempSync(join(logDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
    let profile = null;
    let profileProblem = null;
    let session = {};
    let run = {};
    try {
      ({ profile } = loadProfile(cwd, env));
    } catch (error) {
      profileProblem = error.message;
    }
    if (profileProblem) {
      console.error(profileProblem);
      result = outcomeOf({ stages: [{ stage: 'profile', result: { problem: profileProblem } }] });
    } else {
      try {
        const prompt = promptFor({ ...source, secrets: requiredSecrets(cwd, profile, env) });
        session = await runSession({ prompt, cwd, env, runDir, spawnClaude });
        run = readRun(runDir, cwd, env);
        result = outcomeOf({ ...run, sessionOk: session.subtype === 'success' });
      } catch (error) {
        console.error(error.message);
        run = {};
        result = outcomeOf({ stages: [], sessionOk: false });
      }
    }
    const resultFile = join(runDir, 'result.json');
    writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    const exitCode = exitCodeOf(result.status);
    if (summaryFile) {
      mkdirSync(dirname(summaryFile), { recursive: true });
      writeFileSync(summaryFile, `${JSON.stringify(summaryOf({ cwd, env, profile, session, run, result, exitCode }), null, 2)}\n`, 'utf8');
    }
    return { exitCode, resultFile, result };
  } catch (error) {
    console.error(`The result could not be written: ${error.message}`);
    return { exitCode: 1, resultFile: null, result };
  }
}

async function main(argv) {
  const { exitCode, resultFile } = await runHeadless({ argv });
  if (resultFile) console.log(resultFile);
  return exitCode;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exit(2);
  });
}
