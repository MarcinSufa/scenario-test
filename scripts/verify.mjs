import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { disputeProblem } from './check-spec.mjs';
import { classifyReport, splitUncommitted } from './lib/classify.mjs';
import { assertEvidenceSpec, readEvidence, readRequirements, writeEvidence, expectedStepChanges } from './lib/evidence.mjs';
import { evidenceDir, environmentOf, homeDir, loadProfile, repoSlug, requiredSecrets, specNameOf, assertSafeRelativePath, withSpecLock } from './lib/context.mjs';
import { recordStage } from './lib/outcome.mjs';
import { commitOf, nextRunDate, playwrightProblem, runPlaywright } from './lib/playwright-run.mjs';
import { changedByFix, changedFiles, changedSinceCommit, diffOf, hasCommit, restoreRedTree, takeSnapshot, uncommittedFiles, updateSnapshotRef } from './lib/snapshot.mjs';
import { expectedSteps } from './lib/spec-parse.mjs';
import { readLastProbe } from './probe.mjs';

function argsOf(argv) {
  let spec;
  let accept = false;
  let fix;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--spec' && argv[index + 1]) spec = argv[++index];
    else if (argv[index] === '--accept') accept = true;
    else if (argv[index] === '--fix' && argv[index + 1]) fix = argv[++index];
    else throw new Error(`Unknown argument: ${argv[index]}`);
  }
  if (!spec) throw new Error('Usage: node scripts/verify.mjs --spec <path or reference> [--accept] [--fix <commit or A..B>]');
  return { spec, accept, fix };
}

function resolvedSpec(cwd, value, env) {
  const candidate = resolve(cwd, value);
  if (existsSync(candidate)) return assertSafeRelativePath(relative(cwd, candidate).replaceAll('\\', '/'));
  const root = join(homeDir(env), 'evidence', repoSlug(cwd));
  let entries = [];
  try {
    entries = readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {}
  const found = [];
  for (const entry of entries) {
    try {
      const evidence = readEvidence(join(root, entry.name));
      if (typeof evidence?.reference === 'string' && evidence.reference.toLowerCase() === value.toLowerCase()) found.push({ dir: entry.name, evidence });
    } catch {}
  }
  if (found.length === 0) throw new Error(`No evidence reference found for ${value}`);
  if (found.length > 1) throw new Error(`Several evidence references found for ${value}: ${found.map((item) => item.evidence.specFile || item.dir).join(', ')}`);
  const spec = found[0].evidence.specFile;
  if (typeof spec !== 'string') throw new Error(`Evidence reference ${value} has no spec path`);
  return assertSafeRelativePath(spec.replaceAll('\\', '/'));
}

function identity(fact) {
  return `${String(fact.file || '').replaceAll('\\', '/')}\0${fact.title}\0${fact.project || ''}`;
}

function comparison(redTests, greenTests) {
  const counts = (tests) => {
    const result = new Map();
    for (const fact of tests) result.set(identity(fact), (result.get(identity(fact)) || 0) + 1);
    return result;
  };
  const red = counts(redTests);
  const green = counts(greenTests);
  const missing = [];
  const added = [];
  for (const fact of redTests) {
    const key = identity(fact);
    if ((green.get(key) || 0) > 0) green.set(key, green.get(key) - 1);
    else missing.push(fact);
  }
  for (const fact of greenTests) {
    const key = identity(fact);
    if ((red.get(key) || 0) > 0) red.set(key, red.get(key) - 1);
    else added.push(fact);
  }
  const details = [];
  if (missing.length) details.push(`missing tests: ${missing.map((fact) => `${fact.title} (${fact.file}, ${fact.project || 'default project'})`).join(', ')}`);
  if (added.length) details.push(`added tests: ${added.map((fact) => `${fact.title} (${fact.file}, ${fact.project || 'default project'})`).join(', ')}`);
  return { ok: missing.length === 0 && added.length === 0, details, missing, added };
}

function empty(result, problem = null, logFile = null, dashboard = null) {
  return { result, problem, gaps: [], failures: [], changedFiles: [], expectedStepsChanged: [], specDiff: '', causeCheck: null, logFile, dashboard };
}

function missingRedSnapshot(cwd, specName, specFile, red) {
  const shallow = red.commit && !hasCommit({ cwd, commit: red.commit }) ? ` The red commit ${red.commit.slice(0, 7)} is missing too; fetch the full history (fetch-depth: 0 in actions/checkout) and try again first.` : '';
  return `The test code differs from the red run, and its red snapshot refs/scenario-test/${specName}/red is not in this clone, so the change cannot be shown.${shallow} To bring the snapshot over, run "evidence.mjs export --spec ${specFile} --out <folder>" in the clone that made the red run, then "evidence.mjs import <folder> --replace" here. Nothing was run`;
}

function causeCheck(cwd, red, fix, fixChanged) {
  if (!red.causes?.length || !red.commit) return null;
  const comparable = Boolean(fix) || hasCommit({ cwd, commit: red.commit });
  const changed = fix ? fixChanged : comparable ? changedSinceCommit({ cwd, commit: red.commit }) : [];
  const against = fix ? (fix.includes('..') ? `commits ${fix}` : `commit ${fix.slice(0, 7)}`) : `everything since the red commit ${red.commit.slice(0, 7)}`;
  return red.causes.map((cause) => {
    const named = [...new Set(cause.locations.map((item) => item.file))];
    return { test: cause.test, project: cause.project, named, changed: named.filter((file) => changed.includes(file)), against, ...(cause.writtenAfterFix ? { check: 'not independent' } : comparable ? {} : { check: 'red commit not available' }) };
  });
}

function safeFailure(fact) {
  const { message, errorLine, ...safe } = fact;
  return safe;
}

async function verifyUnlocked({ cwd = process.cwd(), spec, accept = false, fix, env = process.env, extraEnv = {} }) {
  let safeSpec;
  try {
    safeSpec = resolvedSpec(cwd, spec, env);
  } catch (error) {
    return empty('inconclusive', error.message);
  }
  const { profile } = loadProfile(cwd, env);
  const specName = specNameOf(safeSpec, profile);
  const dir = evidenceDir(cwd, specName, env);
  try { assertEvidenceSpec(dir, safeSpec); } catch (error) { return empty('inconclusive', error.message); }
  const evidence = readEvidence(dir);
  if (evidence?.specFile && evidence.specFile !== safeSpec) return empty('inconclusive', `Evidence belongs to ${evidence.specFile}, not ${safeSpec}`);
  if (!evidence?.red) return empty('inconclusive', 'A red run is required before verification');
  let fixChanged;
  try { if (fix) fixChanged = changedByFix({ cwd, fix }); } catch (error) { return empty('inconclusive', error.message); }
  let brief;
  try {
    brief = readRequirements(dir);
  } catch {
    return empty('inconclusive', 'Requirements evidence could not be read');
  }
  let selectedEnvironment;
  try {
    selectedEnvironment = environmentOf(profile, profile.greenEnvironment);
  } catch (error) {
    return empty('inconclusive', error.message);
  }
  const probe = readLastProbe(cwd, selectedEnvironment.name, env);
  if (!probe) return empty('inconclusive', `No recorded probe for environment ${selectedEnvironment.name}`);
  if (probe.effectiveBaseUrl.replace(/\/$/, '') !== selectedEnvironment.baseUrl.replace(/\/$/, '')) {
    return empty('inconclusive', `Recorded probe used ${probe.effectiveBaseUrl}, profile expects ${selectedEnvironment.baseUrl}`);
  }
  let initialSnapshot;
  try {
    initialSnapshot = takeSnapshot({ cwd, profile, specName, label: 'green', updateRef: false });
  } catch {
    return empty('inconclusive', 'Could not snapshot the test code');
  }
  const sameTestCode = initialSnapshot.tree === evidence.red.snapshot;
  if (!sameTestCode && !restoreRedTree({ cwd, profile, specFile: safeSpec, red: evidence.red })) return empty('inconclusive', missingRedSnapshot(cwd, specName, safeSpec, evidence.red));
  const disputed = disputeProblem(resolve(cwd, safeSpec), brief.requirements);
  if (disputed) return empty('inconclusive', disputed);
  const run = await runPlaywright({ cwd, profile, environment: selectedEnvironment.name, spec: safeSpec, outDir: dir, label: 'green', extraEnv, env, now: nextRunDate(dir, 'green'), skipSetup: evidence.red.skippedSetup ?? [] });
  if (run.problem || !run.started || !run.reportFile) return empty('inconclusive', run.problem || 'Playwright did not start', run.logFile, run.dashboardFile);
  let report;
  try {
    report = JSON.parse(readFileSync(run.reportFile, 'utf8'));
  } catch {
    return empty('inconclusive', 'Playwright report could not be read', run.logFile, run.dashboardFile);
  }
  let snapshot;
  try {
    snapshot = takeSnapshot({ cwd, profile, specName, label: 'green', updateRef: false });
  } catch {
    return empty('inconclusive', 'Could not snapshot the test code', run.logFile, run.dashboardFile);
  }
  if (snapshot.tree !== initialSnapshot.tree) return empty('inconclusive', 'Test code changed during the run', run.logFile, run.dashboardFile);
  const classified = classifyReport(report, { cwd, specFile: safeSpec, requirements: brief.requirements, testDataOnly: selectedEnvironment.testDataOnly, secrets: requiredSecrets(cwd, profile, env) });
  if (run.exitCode !== 0 && !classified.kind && !classified.tests.some((fact) => fact.status === 'failed' || fact.status === 'timedOut')) {
    return empty('inconclusive', `Playwright exited with code ${run.exitCode}`, run.logFile, run.dashboardFile);
  }
  const reportProblem = playwrightProblem(run, report, classified, { allowNonZero: true });
  if (reportProblem) return { ...empty('inconclusive', reportProblem, run.logFile, run.dashboardFile), kind: classified.kind, failure: classified.failure };
  const matched = comparison(evidence.red.tests || [], classified.tests);
  if (!matched.ok) return empty('inconclusive', `Verification must use the same tests: ${matched.details.join('; ')}`, run.logFile, run.dashboardFile);
  const gaps = [...new Set(classified.tests.filter((fact) => fact.outcome === 'gap').map((fact) => fact.requirement).filter(Boolean))];
  if (classified.tests.some((fact) => fact.outcome === 'gap' && !['passed', 'skipped'].includes(fact.status))) {
    return empty('inconclusive', 'A gap test has no conclusive result', run.logFile, run.dashboardFile);
  }
  const commit = commitOf(cwd);
  const uncommitted = splitUncommitted(uncommittedFiles({ cwd, tree: snapshot.tree, commit, profile, specFile: safeSpec }), report, { cwd, specFile: safeSpec });
  const failures = classified.tests.filter((fact) => fact.status !== 'passed' && !(fact.outcome === 'gap' && fact.status === 'skipped')).map(safeFailure);
  if (failures.length) return { ...empty('failed', null, run.logFile, run.dashboardFile), ...uncommitted, gaps, failures };
  const files = sameTestCode ? [] : changedFiles({ cwd, from: evidence.red.snapshot, to: snapshot.tree });
  const source = readFileSync(resolve(cwd, safeSpec), 'utf8');
  const expectedChanged = expectedStepChanges(evidence.red.expectedSteps || [], expectedSteps(source));
  const specDiff = files.includes(safeSpec) ? diffOf({ cwd, from: evidence.red.snapshot, to: snapshot.tree, path: safeSpec }) : '';
  if (files.length && !accept) return { ...empty('needs-acceptance', null, run.logFile, run.dashboardFile), ...uncommitted, gaps, changedFiles: files, expectedStepsChanged: expectedChanged, specDiff };
  const result = files.length ? 'green-on-changed-test-code' : gaps.length ? 'green-with-gaps' : 'green';
  const green = {
    environment: selectedEnvironment.name,
    effectiveBaseUrl: probe.effectiveBaseUrl,
    date: new Date().toISOString(),
    commit,
    build: selectedEnvironment.startedByPlaywright ? commit || 'unknown' : 'unknown',
    snapshot: snapshot.tree,
    ...uncommitted,
    result,
    gaps,
    changedFiles: files,
    acceptedBy: files.length ? 'person' : null,
    causeCheck: causeCheck(cwd, evidence.red, fix, fixChanged),
  };
  updateSnapshotRef({ cwd, snapshot });
  evidence.green = green;
  writeEvidence(dir, evidence);
  return { ...empty(result, null, run.logFile, run.dashboardFile), ...uncommitted, gaps, changedFiles: files, expectedStepsChanged: expectedChanged, specDiff, causeCheck: green.causeCheck };
}

export async function verify(args) {
  const cwd = args.cwd || process.cwd();
  const env = args.env || process.env;
  const { profile } = loadProfile(cwd, env);
  const safeSpec = resolvedSpec(cwd, args.spec, env);
  const dir = evidenceDir(cwd, specNameOf(safeSpec, profile), env);
  try { return await withSpecLock(dir, safeSpec, () => verifyUnlocked(args)); }
  catch (error) { return empty('inconclusive', error.message); }
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const parsed = argsOf(argv);
    const result = await verify(parsed);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    recordStage('verify', { ...result, specFile: resolvedSpec(process.cwd(), parsed.spec, process.env) });
    if (!['green', 'green-with-gaps', 'green-on-changed-test-code'].includes(result.result)) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(`${JSON.stringify(empty('inconclusive', error.message))}\n`);
    recordStage('verify', { problem: error.message });
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
