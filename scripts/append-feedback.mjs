import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homeDir, repoSlug } from './lib/context.mjs';

const PLUGIN_JSON = fileURLToPath(new URL('../.claude-plugin/plugin.json', import.meta.url));
const PLUGIN_VERSION = JSON.parse(readFileSync(PLUGIN_JSON, 'utf8')).version;
const SOURCES = ['jira', 'slack', 'github', 'prompt'];
const VERDICTS = ['red-first', 'partial', 'holds', 'defect-found', 'inconclusive'];
const REPAIR_BUDGET = 2;
const FIELDS = {
  source: (value) => SOURCES.includes(value) || SOURCES.join(' | '),
  reference: (value) => value === null || typeof value === 'string' || 'a string or null',
  specFile: (value) => typeof value === 'string' && /\.spec\.(?:ts|js)$/.test(value) || 'a path ending in .spec.ts or .spec.js',
  exactMatch: (value) => value === null || typeof value === 'boolean' || 'a boolean or null',
  rating: (value) => value === null || (Number.isInteger(value) && value >= 1 && value <= 10) || 'an integer 1 to 10, or null',
  corrections: (value) => Number.isInteger(value) && value >= 0 || 'an integer of 0 or more',
  repairRuns: (value) => Number.isInteger(value) && value >= 0 || 'an integer of 0 or more',
  verdict: (value) => VERDICTS.includes(value) || VERDICTS.join(' | '),
};

export function buildLine(input, { now = new Date(), pluginVersion, repository }) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('feedback must be one JSON object');
  const problems = Object.keys(input).filter((key) => !Object.hasOwn(FIELDS, key)).map((key) => `unknown field "${key}"`);
  for (const [key, validate] of Object.entries(FIELDS)) {
    const result = validate(input[key]);
    if (result !== true) problems.push(`${key} must be ${result}`);
  }
  if (problems.length) throw new Error(problems.join('; '));
  return JSON.stringify({ date: now.toISOString(), pluginVersion, repository, ...input, overBudget: input.repairRuns > REPAIR_BUDGET });
}

async function main() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try {
    const line = buildLine(JSON.parse(raw), { pluginVersion: PLUGIN_VERSION, repository: repoSlug(process.cwd()) });
    const target = join(homeDir(), 'feedback.jsonl');
    mkdirSync(dirname(target), { recursive: true });
    appendFileSync(target, `${line}\n`, 'utf8');
    process.stdout.write(`appended to ${target}\n`);
  } catch (error) {
    process.stderr.write(`feedback not written: ${error.message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
