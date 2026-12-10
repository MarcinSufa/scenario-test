import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceDir, loadProfile, specNameOf, withSpecLock } from './lib/context.mjs';
import { confirmationStep, summarise } from './lib/classify.mjs';
import { assertEvidenceSpec, prBlock, readEvidence, readRequirements, writeEvidence, writeRequirements } from './lib/evidence.mjs';

function parseArgs(args) {
  const [action, ...rest] = args;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];
    if (key === '--replace' && action === 'requirements') {
      options.replace = true;
      continue;
    }
    if (!['--spec', '--test', '--answer', '--project'].includes(key) || !rest[index + 1]) throw new Error(`Invalid argument: ${key}`);
    options[key.slice(2)] = rest[++index];
  }
  if (!['requirements', 'confirm', 'block'].includes(action)) throw new Error('Usage: node scripts/evidence.mjs requirements|confirm|block --spec <path>');
  if (!options.spec) throw new Error('Missing --spec');
  return { action, options };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const { action, options } = parseArgs(argv);
    const cwd = process.cwd();
    const { profile } = loadProfile(cwd, env);
    const dir = evidenceDir(cwd, specNameOf(options.spec, profile), env);
    assertEvidenceSpec(dir, options.spec);
    await withSpecLock(dir, options.spec, async () => {
    if (action === 'requirements') {
      const chunks = [];
      for await (const chunk of process.stdin) chunks.push(chunk);
      const brief = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      brief.specFile = options.spec.replaceAll('\\', '/');
      process.stdout.write(`${writeRequirements(dir, brief, { replace: options.replace })}\n`);
      return;
    }
    const evidence = readEvidence(dir);
    if (!evidence?.red) throw new Error('A red run is required before confirming or printing the block');
    if (evidence.specFile && evidence.specFile !== options.spec.replaceAll('\\', '/')) throw new Error(`Evidence belongs to ${evidence.specFile}, not ${options.spec}`);
    if (action === 'block') {
      process.stdout.write(`${prBlock(evidence)}\n`);
      return;
    }
    if (!options.test || !['bug', 'test-wrong', 'unsure'].includes(options.answer)) throw new Error('Confirm requires --test <title>, --project <name> when ambiguous, and --answer bug|test-wrong|unsure');
    const matches = evidence.red.tests.filter((item) => item.title === options.test);
    const projects = [...new Set(matches.map((item) => item.project || 'default'))];
    if (projects.length > 1 && !options.project) throw new Error(`Test title is ambiguous; use --project. Projects: ${projects.join(', ')}`);
    const fact = matches.find((item) => (item.project || 'default') === (options.project || projects[0]));
    if (!fact) throw new Error(options.project ? `Unknown project ${options.project} for ${options.test}. Projects: ${projects.join(', ')}` : `Unknown test title. Known titles: ${evidence.red.tests.map((item) => item.title).join(', ')}`);
    if (fact.outcome !== 'red-unconfirmed') throw new Error(`Test ${options.test} is not an unconfirmed red`);
    evidence.confirmations = evidence.confirmations.filter((item) => !(item.title === options.test && item.project === fact.project));
    evidence.confirmations.push({ title: options.test, project: fact.project, step: confirmationStep(fact), errorHash: fact.errorHash, answer: options.answer, date: new Date().toISOString() });
    fact.outcome = options.answer === 'bug' ? 'proved-red-person' : options.answer === 'test-wrong' ? 'test-bug' : fact.outcome;
    const requirements = readRequirements(dir);
    const summary = summarise({ tests: evidence.red.tests, requirements: requirements.requirements, kind: requirements.kind, confirmations: evidence.confirmations });
    evidence.requirements = summary.requirements;
    evidence.counts = summary.counts;
    evidence.verdict = summary.verdict;
    const evidenceFile = writeEvidence(dir, evidence);
    process.stdout.write(`${JSON.stringify({ requirements: evidence.requirements, counts: evidence.counts, verdict: evidence.verdict, evidenceFile })}\n`);
    });
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ problem: error.message })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
