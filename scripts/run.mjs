import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classifyReport, confirmationStep, summarise } from './lib/classify.mjs';
import { assertEvidenceSpec, readEvidence, readRequirements, writeEvidence, expectedStepChanges } from './lib/evidence.mjs';
import { evidenceDir, environmentOf, loadProfile, requiredSecrets, specNameOf, withSpecLock } from './lib/context.mjs';
import { commitOf, nextRunDate, playwrightProblem, runPlaywright } from './lib/playwright-run.mjs';
import { takeSnapshot, updateSnapshotRef } from './lib/snapshot.mjs';
import { expectedSteps, testCalls } from './lib/spec-parse.mjs';
import { foreignServerProblem } from './preflight.mjs';
import { readLastProbe } from './probe.mjs';
import { maskCredentials } from './lib/privacy.mjs';

function argsOf(argv) {
  let spec;
  let environment;
  let replaceRed = false;
  let overBudget = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--spec' && argv[index + 1]) spec = argv[++index];
    else if (argv[index] === '--env' && argv[index + 1]) environment = argv[++index];
    else if (argv[index] === '--replace-red') replaceRed = true;
    else if (argv[index] === '--over-budget') overBudget = true;
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (!spec) throw new Error('Usage: node scripts/run.mjs --spec <path> [--env <name>] [--replace-red] [--over-budget]');
  return { spec, environment, replaceRed, overBudget };
}

const RUN_BUDGET = 3;

function redRunsIn(dir) {
  try { return readdirSync(dir).filter((name) => /^red-.+\.log$/.test(name)).length; } catch { return 0; }
}

function sameBaseUrl(first, second) {
  return first.replace(/\/$/, '') === second.replace(/\/$/, '');
}

function safeFact(fact, testDataOnly, secrets) {
  const { message, ...rest } = fact;
  const masked = { ...rest, stepTitle: rest.stepTitle && maskCredentials(rest.stepTitle, secrets).text };
  return testDataOnly && message ? { ...masked, message: maskCredentials(message, secrets).text } : masked;
}

function inconclusive(problem, logFile = null, dashboard = null) {
  return { problem, logFile, dashboard };
}

async function runUnlocked({ cwd = process.cwd(), spec, environment, replaceRed = false, overBudget = false, env = process.env, extraEnv = {} }) {
  const { profile } = loadProfile(cwd, env);
  const secrets = requiredSecrets(cwd, profile, env);
  const selectedName = environment || profile.redEnvironment;
  const selectedEnvironment = environmentOf(profile, selectedName);
  const dir = evidenceDir(cwd, specNameOf(spec, profile), env);
  const earlierRuns = redRunsIn(dir);
  if (earlierRuns >= RUN_BUDGET && !overBudget) {
    return inconclusive(`Repair budget spent: ${earlierRuns} runs of this spec (the first run and two repair runs); stop and report, or rerun with --over-budget if the person asks for another run`);
  }
  const serverProblem = await foreignServerProblem(cwd, selectedEnvironment.baseUrl);
  if (serverProblem) return inconclusive(serverProblem);
  try { assertEvidenceSpec(dir, spec); } catch (error) { return inconclusive(error.message); }
  let brief;
  try {
    brief = readRequirements(dir);
  } catch (error) {
    return inconclusive(error.message);
  }
  if (brief.specFile && brief.specFile !== spec.replaceAll('\\', '/')) return inconclusive(`Requirements belong to ${brief.specFile}, not ${spec}`);
  const previous = readEvidence(dir);
  const probe = readLastProbe(cwd, selectedName, env);
  if (!probe) return inconclusive(`No recorded probe for environment ${selectedName}`);
  if (!sameBaseUrl(probe.effectiveBaseUrl, selectedEnvironment.baseUrl)) {
    return inconclusive(`Recorded probe used ${probe.effectiveBaseUrl}, profile expects ${selectedEnvironment.baseUrl}`);
  }
  const runNumber = earlierRuns + 1;
  let initialSnapshot;
  try {
    initialSnapshot = takeSnapshot({ cwd, profile, specName: specNameOf(spec, profile), label: 'red', updateRef: false });
  } catch {
    return inconclusive('Could not snapshot the test code');
  }
  const sourceBeforeRun = readFileSync(resolve(cwd, spec), 'utf8');
  const expectedStepsBeforeRun = expectedSteps(sourceBeforeRun);
  const expectedChanges = expectedStepChanges(previous?.red?.expectedSteps || [], expectedStepsBeforeRun);
  if (previous?.red && expectedChanges.length && !replaceRed) {
    return inconclusive(`Expected steps changed (${expectedChanges.join(', ')}); rerun with --replace-red`);
  }
  const result = await runPlaywright({ cwd, profile, environment: selectedName, spec, outDir: dir, label: 'red', extraEnv, env, now: nextRunDate(dir, 'red') });
  const runProblem = playwrightProblem(result);
  if (runProblem) return inconclusive(runProblem, result.logFile, result.dashboardFile);
  let report;
  try {
    report = JSON.parse(readFileSync(result.reportFile, 'utf8'));
  } catch {
    return inconclusive('Playwright report could not be read', result.logFile, result.dashboardFile);
  }
  let snapshot;
  try {
    snapshot = takeSnapshot({ cwd, profile, specName: specNameOf(spec, profile), label: 'red', updateRef: false });
  } catch {
    return inconclusive('Could not snapshot the test code', result.logFile, result.dashboardFile);
  }
  if (snapshot.tree !== initialSnapshot.tree) return inconclusive('Test code changed during the run', result.logFile, result.dashboardFile);
  const classified = classifyReport(report, { cwd, specFile: spec, requirements: brief.requirements });
  const reportProblem = playwrightProblem(result, report, classified, { allowNonZero: true });
  if (reportProblem) return inconclusive(reportProblem, result.logFile, result.dashboardFile);
  const source = readFileSync(resolve(cwd, spec), 'utf8');
  const steps = expectedSteps(source);
  const gaps = new Map(testCalls(source).filter((call) => call.gapReason).map((call) => [call.title, call.gapReason]));
  const tests = classified.tests.map((fact) => fact.outcome === 'gap' && gaps.has(fact.title) ? { ...fact, gapReason: gaps.get(fact.title) } : fact);
  const confirmations = (previous?.confirmations || []).filter((item) => classified.tests.some((fact) => fact.title === item.title && fact.project === item.project && fact.outcome === 'red-unconfirmed' && item.step === confirmationStep(fact) && item.errorHash === fact.errorHash));
  for (const fact of tests) {
    const answer = confirmations.find((item) => item.title === fact.title && item.project === fact.project && item.step === confirmationStep(fact) && item.errorHash === fact.errorHash)?.answer;
    if (fact.outcome === 'red-unconfirmed' && answer === 'bug') fact.outcome = 'proved-red-person';
    else if (fact.outcome === 'red-unconfirmed' && answer === 'test-wrong') fact.outcome = 'test-bug';
  }
  const summary = summarise({ tests, requirements: brief.requirements, kind: brief.kind, confirmations });
  const replacedProvedRed = (previous?.requirements || []).filter((item) => item.outcome === 'proved-red').filter((item) => summary.requirements.find((current) => current.id === item.id)?.outcome !== 'proved-red');
  if (replacedProvedRed.length && !replaceRed) return inconclusive(`This run would replace proved red requirements (${replacedProvedRed.map((item) => item.id).join(', ')}); rerun with --replace-red`, result.logFile, result.dashboardFile);
  updateSnapshotRef({ cwd, snapshot });
  const red = {
    environment: selectedName,
    effectiveBaseUrl: probe.effectiveBaseUrl,
    date: new Date().toISOString(),
    commit: commitOf(cwd),
    build: selectedEnvironment.startedByPlaywright ? commitOf(cwd) || 'unknown' : 'unknown',
    snapshot: snapshot.tree,
    runs: runNumber,
    ...(overBudget || previous?.red?.overBudget ? { overBudget: true } : {}),
    reportFile: result.reportFile,
    logFile: result.logFile,
    dashboard: result.dashboardFile,
    tests: tests.map((fact) => safeFact(fact, selectedEnvironment.testDataOnly, secrets)),
    expectedSteps: replaceRed ? steps : previous?.red?.expectedSteps || steps,
  };
  const evidence = {
    version: 1,
    reference: brief.reference,
    kind: brief.kind,
    specFile: spec,
    red,
    confirmations,
    requirements: summary.requirements,
    counts: summary.counts,
    verdict: summary.verdict,
    green: null,
  };
  const evidenceFile = writeEvidence(dir, evidence);
  return {
    problem: null,
    verdict: summary.verdict,
    counts: summary.counts,
    requirements: summary.requirements,
    tests: tests.map((fact) => safeFact(fact, selectedEnvironment.testDataOnly, secrets)),
    expectedStepsChanged: expectedStepChanges(previous?.red?.expectedSteps || [], steps),
    logFile: result.logFile,
    dashboard: result.dashboardFile,
    evidenceFile,
    runs: runNumber,
  };
}

export async function run(args) {
  const cwd = args.cwd || process.cwd();
  const { profile } = loadProfile(cwd, args.env || process.env);
  const dir = evidenceDir(cwd, specNameOf(args.spec, profile), args.env || process.env);
  try { return await withSpecLock(dir, args.spec, () => runUnlocked(args)); }
  catch (error) { return inconclusive(error.message); }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const parsed = argsOf(argv);
    const result = await run(parsed);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.problem) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(`${JSON.stringify(inconclusive(error.message))}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
