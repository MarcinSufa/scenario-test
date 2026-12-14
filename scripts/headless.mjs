import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evidenceDir, homeDir, loadProfile, specNameOf } from './lib/context.mjs';
import { assertEvidenceSpec, readEvidence, readRequirements } from './lib/evidence.mjs';
import { exitCodeOf, outcomeOf } from './lib/outcome.mjs';

const USAGE = 'Usage: node scripts/headless.mjs <Jira key or link | scenario sentence> | --slack-file <file with the pasted post>';
const EVIDENCE_STAGES = ['red', 'confirm', 'verify'];
const DENIED = ['commit', 'push', 'checkout', 'switch', 'reset', 'stash', 'restore', 'clean'].map((command) => `Bash(git ${command}:*)`);

export function promptFor({ source, slackText }) {
  if (slackText !== undefined) {
    const post = slackText.trim();
    if (!post) throw new Error('The Slack post file is empty');
    return `/scenario-test:scenario-test Slack post: ${post}`;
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
    '--allowedTools', 'Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep', 'Skill',
    '--disallowedTools', ...DENIED,
    '--output-format', 'stream-json', '--verbose',
    prompt,
  ];
}

function parse(argv, cwd) {
  const at = argv.indexOf('--slack-file');
  if (at === -1) return { source: argv.join(' ') };
  if (!argv[at + 1]) throw new Error(USAGE);
  return { slackText: readFileSync(resolve(cwd, argv[at + 1]), 'utf8') };
}

function startClaude(args, { cwd, env }) {
  return spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'], shell: false });
}

async function runSession({ prompt, cwd, env, runDir, spawnClaude }) {
  const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const logFile = `${runDir}.jsonl`;
  const log = createWriteStream(logFile);
  console.log(`Running headless in ${cwd}, log: ${logFile}`);
  const child = spawnClaude(claudeArgs(prompt, pluginRoot), { cwd, env: { ...env, SCENARIO_TEST_RUN_DIR: runDir } });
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
  return result?.subtype === 'success';
}

function readSpecEvidence(specFile, cwd, env) {
  try {
    const dir = evidenceDir(cwd, specNameOf(specFile, loadProfile(cwd, env).profile), env);
    assertEvidenceSpec(dir, specFile);
    return { brief: readRequirements(dir), evidence: readEvidence(dir) };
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
  return { stages, brief: readRequirements(dir), evidence: touched ? readEvidence(dir) : null };
}

export async function runHeadless({ argv, cwd = process.cwd(), env = process.env, spawnClaude = startClaude }) {
  const prompt = promptFor(parse(argv, cwd));
  let result = null;
  try {
    const logDir = resolve(cwd, homeDir(env), 'headless');
    mkdirSync(logDir, { recursive: true });
    const runDir = mkdtempSync(join(logDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-`));
    let profileProblem = null;
    try {
      loadProfile(cwd, env);
    } catch (error) {
      profileProblem = error.message;
    }
    if (profileProblem) {
      console.error(profileProblem);
      result = outcomeOf({ stages: [{ stage: 'profile', result: { problem: profileProblem } }] });
    } else {
      try {
        const sessionOk = await runSession({ prompt, cwd, env, runDir, spawnClaude });
        result = outcomeOf({ ...readRun(runDir, cwd, env), sessionOk });
      } catch (error) {
        console.error(error.message);
        result = outcomeOf({ stages: [], sessionOk: false });
      }
    }
    const resultFile = join(runDir, 'result.json');
    writeFileSync(resultFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    return { exitCode: exitCodeOf(result.status), resultFile, result };
  } catch (error) {
    console.error(`result.json could not be written: ${error.message}`);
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
