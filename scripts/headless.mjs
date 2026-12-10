import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = 'Usage: node scripts/headless.mjs <Jira key or link | scenario sentence> | --slack-file <file with the pasted post>';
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

function parse(argv) {
  const at = argv.indexOf('--slack-file');
  if (at === -1) return { source: argv.join(' ') };
  if (!argv[at + 1]) throw new Error(USAGE);
  return { slackText: readFileSync(argv[at + 1], 'utf8') };
}

async function main(argv) {
  const prompt = promptFor(parse(argv));
  const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const logDir = join(homedir(), '.scenario-test', 'headless');
  mkdirSync(logDir, { recursive: true });
  const logFile = join(logDir, `${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
  const log = createWriteStream(logFile);
  console.log(`Running headless in ${process.cwd()}, log: ${logFile}`);
  const child = spawn('claude', claudeArgs(prompt, pluginRoot), { stdio: ['ignore', 'pipe', 'inherit'], shell: false });
  let last = '';
  child.stdout.on('data', (chunk) => {
    log.write(chunk);
    last = (last + chunk).split('\n').slice(-2).join('\n');
  });
  const code = await new Promise((done) => child.on('close', done));
  log.end();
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
  return result?.subtype === 'success' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(error.message);
    process.exit(2);
  });
}
