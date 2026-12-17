import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TICKETS_DIR = join(PLUGIN_ROOT, 'evals', 'requirements', 'tickets');
const AGENT_FILE = join(PLUGIN_ROOT, 'agents', 'requirements-challenger.md');
const CHECK_DISPUTES = join(PLUGIN_ROOT, 'scripts', 'check-disputes.mjs');
const AGENT = 'scenario-test:requirements-challenger';
const INSTRUCTION_FILES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', join('.claude', 'CLAUDE.md'), join('.claude', 'rules')];
const AGENT_TOOLS = 'Glob, Grep, Read';
const CLOSE_WAIT_MS = 5000;
const KEPT = ['ok', 'invalid'];
const USAGE = 'Usage: node evals/requirements/run.mjs [--tickets a,b] [--repeats 3] [--model claude-opus-5-5] [--budget-usd 1] [--out <dir>] [--paid]';

const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const samePath = (a, b) => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const dollars = (value) => `$${value.toFixed(2)}`;

function cleanEnv() {
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, SCENARIO_TEST_RUN_DIR, ...env } = process.env;
  return env;
}

function optionsOf(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        tickets: { type: 'string' },
        repeats: { type: 'string', default: '3' },
        model: { type: 'string', default: 'claude-opus-5-5' },
        'budget-usd': { type: 'string', default: '1' },
        out: { type: 'string' },
        paid: { type: 'boolean', default: false },
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`);
  }
  const known = readdirSync(TICKETS_DIR).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort();
  const names = values.tickets === undefined ? known : [...new Set(values.tickets.split(',').map((name) => name.trim()))];
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length || !names.length) throw new Error(`Unknown ticket: ${unknown.join(', ') || '(none given)'}. Known tickets: ${known.join(', ')}`);
  if (!/^[1-9]\d*$/.test(values.repeats)) throw new Error(`--repeats must be a positive integer, got ${values.repeats}`);
  const budget = Number(values['budget-usd']);
  if (!values['budget-usd'].trim() || !Number.isFinite(budget) || budget <= 0) throw new Error(`--budget-usd must be a positive number, got ${values['budget-usd']}`);
  if (!values.model.trim()) throw new Error('--model must not be empty');
  if (values.paid && !values.out) throw new Error(`--paid needs --out <dir>\n${USAGE}`);
  const tickets = names.map((name) => {
    const file = join(TICKETS_DIR, `${name}.json`);
    return { ...JSON.parse(readFileSync(file, 'utf8')), sha256: sha256(file) };
  });
  return { tickets, repeats: Number(values.repeats), model: values.model, budget, out: values.out && resolve(values.out), paid: values.paid };
}

export function instructionFileAbove(dir, exists = existsSync) {
  for (let current = resolve(dir); ; current = dirname(current)) {
    const found = INSTRUCTION_FILES.map((name) => join(current, name)).find((path) => exists(path));
    if (found) return found;
    if (dirname(current) === current) return null;
  }
}

function storedLines(out) {
  const file = out && join(out, 'results.jsonl');
  if (!file || !existsSync(file)) return [];
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`${file} cannot be read, so nothing was started: ${error.message}`);
  }
  return text.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
}

function assertResumable(lines, { model, agentSha256 }) {
  const ticketHashes = new Map();
  const ticketHash = (name) => {
    if (!ticketHashes.has(name)) {
      const file = join(TICKETS_DIR, `${name}.json`);
      ticketHashes.set(name, existsSync(file) ? sha256(file) : null);
    }
    return ticketHashes.get(name);
  };
  for (const line of lines) {
    const refuse = (what) => { throw new Error(`Refusing to resume: ${line.ticket} #${line.repeat} in results.jsonl was run with another ${what}. Use a new --out folder.`); };
    if (line.model !== model) refuse(`model (${line.model})`);
    if (line.agentSha256 !== agentSha256) refuse('agent file (sha256 differs)');
    if (line.ticketSha256 !== ticketHash(line.ticket)) refuse('ticket file (sha256 differs)');
  }
}

const newestByRun = (lines) => new Map(lines.map((line) => [`${line.ticket}#${line.repeat}`, line]));

const sectionsText = (ticket) => ticket.ticket.map(({ label, text }) => `${label}:\n${text}`).join('\n\n');

export function promptOf(ticket) {
  return [
    sectionsText(ticket),
    `Requirements:\n${ticket.requirements.map(({ id, text }) => `${id}: ${text}`).join('\n')}`,
    'testDir: tests',
  ].join('\n\n');
}

function claudeArgs({ model, budget }) {
  return [
    '-p', '--plugin-dir', PLUGIN_ROOT,
    '--agent', AGENT,
    '--model', model,
    '--setting-sources', 'project,local',
    '--strict-mcp-config', '--no-session-persistence',
    '--max-budget-usd', String(budget),
    '--output-format', 'stream-json', '--verbose',
  ];
}

function startClaude(args, { cwd, env }) {
  return spawn('claude', args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
}

function makeRepository(dir, files) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, env: cleanEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
  git('init', '-q');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, 'utf8');
  }
  git('add', '-A');
  git('-c', 'user.name=requirements eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-q', '--no-verify', '--allow-empty', '-m', 'Ticket files');
}

function session({ spawnClaude, args, prompt, cwd, timeoutMs }) {
  return new Promise((done) => {
    let stdout = '';
    let stderr = '';
    let timer;
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      done({ stdout, stderr, ...outcome });
    };
    let child;
    try {
      child = spawnClaude(args, { cwd, env: cleanEnv() });
    } catch (error) {
      finish({ error: error.message });
      return;
    }
    let timedOut = false;
    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      timer = setTimeout(() => finish({ timedOut }), CLOSE_WAIT_MS);
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ error: error.message }));
    child.on('close', (code, signal) => finish({ code, signal, timedOut }));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

function eventsOf(stdout) {
  return stdout.split('\n').flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

function initProblem(init, model) {
  if (!init) return 'no init event';
  if (!init.plugins?.some(({ name, path }) => name === 'scenario-test' && typeof path === 'string' && samePath(path, PLUGIN_ROOT))) return 'init does not load the plugin scenario-test from this checkout';
  const tools = [...(init.tools ?? [])].sort().join(', ');
  if (tools !== AGENT_TOOLS) return `init tools are ${tools}, expected ${AGENT_TOOLS}`;
  if (init.model !== model) return `init model is ${init.model}, asked ${model}`;
  return null;
}

function checkAnswer(text, ticket, cwd) {
  const fence = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/.exec(text.trim());
  let parsed;
  try {
    parsed = JSON.parse(fence ? fence[1] : text);
  } catch {
    return { status: 'invalid', reason: 'answer is not JSON', fenced: Boolean(fence) };
  }
  const child = spawnSync(process.execPath, [CHECK_DISPUTES], {
    cwd, env: cleanEnv(), encoding: 'utf8', input: JSON.stringify({ text: sectionsText(ticket), findings: parsed?.findings }),
  });
  if (child.status !== 0) {
    let problem;
    try { problem = JSON.parse(child.stderr).problem; } catch { problem = child.stderr.trim() || child.error?.message || `exit ${child.status}`; }
    return { status: 'invalid', reason: `check-disputes refused the answer: ${problem}`, fenced: Boolean(fence) };
  }
  const { disputes, dropped } = JSON.parse(child.stdout);
  const disputed = [...new Set(disputes.map(({ requirement }) => requirement))];
  const expected = ticket.expected.disputed;
  return {
    status: 'ok',
    fenced: Boolean(fence),
    disputed,
    score: {
      missed: expected.filter((id) => !disputed.includes(id)),
      invented: expected.length ? [] : disputed,
      extra: expected.length ? disputed.filter((id) => !expected.includes(id)) : [],
      dropped: dropped.length,
    },
    droppedReasons: dropped.map(({ reason }) => reason),
  };
}

function judge(run, ticket, { model, timeoutMs }, cwd) {
  if (run.error) return { status: 'failed', reason: `claude could not start: ${run.error}` };
  const events = eventsOf(run.stdout);
  const result = events.findLast(({ type }) => type === 'result');
  const spent = result ? { costUsd: result.total_cost_usd ?? null, turns: result.num_turns ?? null } : {};
  if (run.stdout.includes('referenceFindings')) return { status: 'failed', reason: 'the session read the expected answers (referenceFindings in the stream)', ...spent };
  if (run.timedOut) return { status: 'failed', reason: `timeout after ${timeoutMs / 1000} s`, ...spent };
  if (!result) {
    const said = run.stderr.trim().split('\n')[0];
    return { status: 'failed', reason: `no result line, exit ${run.code}${said ? `: ${said}` : ''}` };
  }
  const problem = initProblem(events.find(({ type, subtype }) => type === 'system' && subtype === 'init'), model);
  if (problem) return { status: 'failed', reason: problem, ...spent };
  if (result.is_error || result.subtype !== 'success') {
    return { status: 'failed', reason: `error result: ${result.subtype}${result.is_error ? ', is_error' : ''}: ${String(result.result ?? '').slice(0, 200)}`, ...spent };
  }
  if (run.code !== 0) return { status: 'failed', reason: run.signal ? `exit by signal ${run.signal}` : `exit ${run.code}`, ...spent };
  return { ...checkAnswer(String(result.result ?? ''), ticket, cwd), ...spent };
}

async function runOne({ ticket, repeat, settings, spawnClaude, tmpRoot, timeoutMs, out, log }) {
  const started = Date.now();
  let outcome;
  const dir = mkdtempSync(join(tmpRoot, 'requirements-eval-'));
  try {
    makeRepository(dir, ticket.files);
    const run = await session({ spawnClaude, args: claudeArgs(settings), prompt: promptOf(ticket), cwd: dir, timeoutMs });
    const rawFile = join(out, `${ticket.name}-${repeat}.jsonl`);
    try {
      writeFileSync(rawFile, run.stdout, 'utf8');
    } catch (error) {
      log(`Could not write the raw stream ${rawFile}: ${error.message}`);
    }
    outcome = judge(run, ticket, { model: settings.model, timeoutMs }, dir);
  } catch (error) {
    outcome = { status: 'failed', reason: error.message.split('\n')[0] };
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      log(`Could not remove ${dir}: ${error.message}`);
    }
  }
  return {
    ticket: ticket.name,
    repeat,
    model: settings.model,
    agentSha256: settings.agentSha256,
    ticketSha256: ticket.sha256,
    status: outcome.status,
    reason: outcome.reason ?? null,
    disputed: outcome.disputed ?? [],
    score: outcome.score ?? null,
    droppedReasons: outcome.droppedReasons ?? [],
    fenced: outcome.fenced ?? false,
    costUsd: outcome.costUsd ?? null,
    turns: outcome.turns ?? null,
    durationMs: Date.now() - started,
  };
}

function costCell(lines) {
  const costs = lines.map(({ costUsd }) => costUsd).filter((cost) => typeof cost === 'number');
  if (!costs.length) return 'n/a';
  return `${dollars(costs.reduce((sum, cost) => sum + cost, 0) / costs.length)} (${dollars(Math.min(...costs))} to ${dollars(Math.max(...costs))})`;
}

function row(label, lines, tickets) {
  const ok = lines.filter(({ status }) => status === 'ok');
  const count = (field) => ok.reduce((sum, { score }) => sum + (typeof score[field] === 'number' ? score[field] : score[field].length), 0);
  const possible = ok.reduce((sum, line) => sum + tickets.get(line.ticket).expected.disputed.length, 0);
  const invalid = lines.filter(({ status }) => status === 'invalid').length;
  return `| ${label} | ${ok.length} | ${count('missed')} of ${possible} | ${count('invented')} | ${count('extra')} | ${count('dropped')} | ${invalid} | ${costCell(lines)} |`;
}

function reportOf({ lines, settings, stoppedWith }) {
  const newest = [...newestByRun(lines).values()];
  const tickets = new Map(readdirSync(TICKETS_DIR).filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(readFileSync(join(TICKETS_DIR, file), 'utf8'))).map((ticket) => [ticket.name, ticket]));
  const statusCount = (status) => newest.filter((line) => line.status === status).length;
  const names = [...new Set(newest.map(({ ticket }) => ticket))];
  return [
    '# Requirements check eval',
    '',
    `Model: ${settings.model}`,
    `Agent sha256: ${settings.agentSha256}`,
    `Runs: ${newest.length} (ok ${statusCount('ok')}, invalid ${statusCount('invalid')}, failed ${statusCount('failed')})`,
    `Fenced answers: ${newest.filter(({ fenced }) => fenced).length}`,
    ...(stoppedWith ? [`Stopped after two failed runs in a row; ${stoppedWith} runs not started.`] : []),
    '',
    '| Ticket | ok runs | missed | invented | extra | dropped | invalid | cost mean (min to max) |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...names.map((name) => row(name, newest.filter(({ ticket }) => ticket === name), tickets)),
    row('Total', newest, tickets),
    '',
    `Total cost including failed runs: ${dollars(lines.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0))}`,
    `Attempts with no known cost: ${lines.filter(({ costUsd }) => typeof costUsd !== 'number').length}`,
    '',
    'Assumptions are not measured here: the runner starts the agent alone, and assumptions are recorded by the whole skill.',
    '',
  ].join('\n');
}

export async function runEval({ argv, spawnClaude = startClaude, tmpRoot = tmpdir(), exists = existsSync, timeoutMs = 10 * 60 * 1000, log = console.log }) {
  const options = optionsOf(argv);
  const settings = { model: options.model, budget: options.budget, agentSha256: sha256(AGENT_FILE) };
  const stored = storedLines(options.out);
  assertResumable(stored, settings);
  const newest = newestByRun(stored);
  const planned = options.tickets.flatMap((ticket) => Array.from({ length: options.repeats }, (_, index) => ({ ticket, repeat: index + 1 })));
  const todo = planned.filter(({ ticket, repeat }) => !KEPT.includes(newest.get(`${ticket.name}#${repeat}`)?.status));
  const instructionFile = instructionFileAbove(realpathSync.native(tmpRoot), exists);

  if (!options.paid) {
    log([
      `Tickets: ${options.tickets.map(({ name }) => name).join(', ')}`,
      `${options.repeats} repeats, ${todo.length} runs to do of ${planned.length}, model ${options.model}`,
      `Ceiling: ${todo.length} runs x ${dollars(options.budget)} = ${dollars(todo.length * options.budget)}`,
      ...(instructionFile ? [`Warning: ${instructionFile} is above the temporary folder; a paid run would refuse to start.`] : []),
      'Nothing was started. Add --paid --out <dir> to run it.',
    ].join('\n'));
    return 0;
  }
  if (instructionFile) {
    throw new Error(`${instructionFile} is above the temporary folder ${tmpRoot}; claude would read it and change the result. Point TEMP/TMPDIR elsewhere, to a folder with none of ${INSTRUCTION_FILES.join(', ')} above it.`);
  }

  mkdirSync(options.out, { recursive: true });
  const resultsFile = join(options.out, 'results.jsonl');
  try {
    appendFileSync(resultsFile, '');
  } catch (error) {
    throw new Error(`${resultsFile} cannot be written, so nothing was started: ${error.message}`);
  }
  let failedInRow = 0;
  let done = 0;
  for (const { ticket, repeat } of todo) {
    const line = await runOne({ ticket, repeat, settings, spawnClaude, tmpRoot, timeoutMs, out: options.out, log });
    appendFileSync(resultsFile, `${JSON.stringify(line)}\n`, 'utf8');
    stored.push(line);
    done += 1;
    log(`${ticket.name} #${repeat}: ${line.status}${line.reason ? ` (${line.reason})` : ''}`);
    failedInRow = line.status === 'failed' ? failedInRow + 1 : 0;
    if (failedInRow === 2) break;
  }
  const stoppedWith = failedInRow === 2 ? todo.length - done : 0;
  const report = reportOf({ lines: stored, settings, stoppedWith });
  writeFileSync(join(options.out, 'report.md'), report, 'utf8');
  log(report);
  const latest = newestByRun(stored);
  return planned.every(({ ticket, repeat }) => KEPT.includes(latest.get(`${ticket.name}#${repeat}`)?.status)) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runEval({ argv: process.argv.slice(2) }).then((code) => { process.exitCode = code; }, (error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
