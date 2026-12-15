import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';
import { maskCredentials } from './privacy.mjs';

const ANSI_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/g;

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function receivedValueOf(message) {
  const clean = message.replace(ANSI_ESCAPE, '');
  const match = clean.match(/^\s*Received(?: string| value)?:\s*(.+)$/m);
  if (!match) return null;
  const value = match[1].trim();
  if (!value || value.startsWith('<')) return null;
  return unquote(value);
}

export function matchesActual(received, stated) {
  if (received === null || received === undefined || stated === undefined) return false;
  return unquote(received) === unquote(stated);
}

function normalizeFile(file) {
  return String(file || '').replaceAll('\\', '/');
}

function collectSpecs(suites, result = []) {
  for (const suite of suites || []) {
    result.push(...(suite.specs || []).map((spec) => ({ ...spec, file: spec.file || suite.file })));
    collectSpecs(suite.suites, result);
  }
  return result;
}

function projectsOf(specs) {
  return specs.flatMap((spec) => (spec.tests || []).map((testCase) => testCase.projectName));
}

function partitionSpecs(report, { cwd, specFile }) {
  const rootDir = report.config?.rootDir || process.cwd();
  const wanted = resolve(cwd, specFile);
  const specs = collectSpecs(report.suites).map((spec) => ({ ...spec, path: resolve(rootDir, normalizeFile(spec.file)) }));
  const own = specs.filter((spec) => spec.path === wanted);
  return { own, others: specs.filter((spec) => spec.path !== wanted), ownProjects: new Set(projectsOf(own)) };
}

export function setupFailure(report, { cwd, specFile, testDataOnly = false, secrets = {} }) {
  const { others, ownProjects } = partitionSpecs(report, { cwd, specFile });
  const fromCwd = (path) => normalizeFile(relative(cwd, path));
  for (const spec of others) {
    for (const testCase of spec.tests || []) {
      const result = testCase.results?.at(-1);
      if (!['failed', 'timedOut'].includes(result?.status) || ownProjects.has(testCase.projectName)) continue;
      const { message, location } = result.error || {};
      const errorFile = location ? fromCwd(location.file) : null;
      const firstLine = testDataOnly && message
        ? maskCredentials(message.replace(ANSI_ESCAPE, ''), secrets).text.split(/[\r\n]+/).find((line) => line.trim())
        : null;
      return {
        project: testCase.projectName,
        file: fromCwd(spec.path),
        title: maskCredentials(spec.title, secrets).text,
        status: result.status,
        location: errorFile && !isAbsolute(errorFile) && !/^\.\.(?:\/|$)/.test(errorFile) ? `${errorFile}:${location.line}` : null,
        ...(firstLine ? { message: firstLine } : {}),
      };
    }
  }
  return null;
}

export function stoppedBySetup(report, options) {
  const ownTests = partitionSpecs(report, options).own.flatMap((spec) => spec.tests || []);
  return ownTests.length > 0 && ownTests.every((testCase) => !testCase.results?.length) && setupFailure(report, options) !== null;
}

export function splitUncommitted(files, report, { cwd, specFile }) {
  const { others, ownProjects } = partitionSpecs(report, { cwd, specFile });
  const ran = (testCase) => testCase.results?.some((result) => result.status !== 'skipped');
  const setup = new Set(others
    .filter((spec) => spec.tests?.some((testCase) => !ownProjects.has(testCase.projectName) && ran(testCase)))
    .map((spec) => normalizeFile(relative(cwd, spec.path))));
  return { modifiedSetup: files.filter((file) => setup.has(file)), uncommittedTestFiles: files.filter((file) => !setup.has(file)) };
}

function annotationValue(annotations, type) {
  return (annotations || []).find((annotation) => annotation.type === type)?.description ?? null;
}

function sameError(stepError, resultError) {
  const at = (error) => error.location && `${error.location.file}:${error.location.line}:${error.location.column}`;
  if (at(stepError) && at(resultError)) return at(stepError) === at(resultError);
  return Boolean(stepError.message && resultError.message?.startsWith(stepError.message));
}

function failingStep(steps, resultErrors) {
  for (const step of steps || []) {
    const child = failingStep(step.steps, resultErrors);
    if (child) return { ...child, path: [step.title, ...child.path] };
    if (!step.error) continue;
    if (resultErrors.length && !resultErrors.some((error) => sameError(step.error, error))) continue;
    return { title: step.title, path: [step.title], error: step.error };
  }
  return null;
}

const ENVIRONMENT_FAILURE = /net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|page\.(?:goto|reload|waitForNavigation|waitForURL|waitForResponse|waitForRequest)|Test timeout of \d+ms exceeded/i;
// Playwright appends the spec source around the failing line and a stack; a page.waitForResponse there is test code, not the failure.
const SOURCE_OR_STACK_LINE = /^\s*(?:>?\s*\d+\s*\||\|\s|at\s)/;
const isEnvironmentFailure = (message) => ENVIRONMENT_FAILURE.test(message.split('\n').filter((line) => !SOURCE_OR_STACK_LINE.test(line)).join('\n'));

function kindOfStep(path) {
  for (const title of [...path].reverse()) {
    if (title.startsWith('expected:')) return 'expected';
    if (title.startsWith('new:')) return 'new';
  }
  return 'other';
}

function factFor(spec, testCase, requirementById, secrets) {
  const requirement = annotationValue(testCase.annotations, 'requirement');
  const isGap = (testCase.annotations || []).some((annotation) => annotation.type === 'gap');
  const simulated = (testCase.annotations || []).filter((annotation) => annotation.type === 'simulated' && annotation.description).map((annotation) => maskCredentials(annotation.description, secrets).text);
  const results = testCase.results || [];
  const result = results.at(-1);
  const base = {
    file: spec.file,
    title: spec.title,
    project: testCase.projectName,
    requirement,
    status: result?.status ?? testCase.status ?? 'none',
    outcome: 'test-bug',
    stepTitle: null,
    stepKind: null,
    message: null,
    ...(simulated.length ? { simulated } : {}),
  };
  if (isGap) return { ...base, outcome: 'gap' };

  const status = result?.status ?? testCase.status;
  const resultErrors = result?.errors?.length ? result.errors : result?.error ? [result.error] : [];
  const failure = failingStep(result?.steps, resultErrors);
  const errors = [];
  const collectErrors = (steps) => {
    for (const step of steps || []) {
      if (step.error?.message) errors.push(step.error.message);
      collectErrors(step.steps);
    }
  };
  collectErrors(result?.steps);
  if (result?.errors?.length) errors.push(...result.errors.map((error) => error.message).filter(Boolean));
  else if (result?.error?.message) errors.push(result.error.message);
  const specific = errors.filter((message) => !/^(?:Error: )?Test timeout of \d+ms exceeded/.test(message));
  const rawMessage = failure?.error?.message || (failure ? null : specific.length === 1 ? specific[0] : errors.length === 1 ? errors[0] : null);
  const message = rawMessage?.replace(ANSI_ESCAPE, '').replace(/\r\n/g, '\n').trim() ?? null;
  const stepTitle = failure?.title ?? null;
  const stepKind = failure ? kindOfStep(failure.path) : null;
  const fact = { ...base, stepTitle, stepKind, message, errorHash: confirmationErrorHash({ message: rawMessage }) };
  if (status === 'passed') return { ...fact, outcome: 'already-holds', message: null };
  if (status !== 'failed' && status !== 'timedOut') return { ...fact, outcome: 'test-bug' };
  const decidingError = failure?.error ?? { message: rawMessage };
  const location = decidingError.location ?? resultErrors.find((error) => sameError(decidingError, error))?.location;
  if (location && resolve(location.file) === spec.path) fact.errorLine = location.line;
  const stated = requirementById.get(requirement);
  if (status === 'failed' && stepKind === 'expected' && matchesActual(receivedValueOf(message || ''), stated?.actual)) {
    if (stated.actualSource === 'derived') return { ...fact, outcome: 'red-unconfirmed', derivedActual: { value: stated.actual, reasoning: stated.actualReasoning } };
    return { ...fact, outcome: 'red-matches-ticket' };
  }
  if ((status === 'failed' || status === 'timedOut') && stepKind !== 'expected' && stepKind !== 'new' && isEnvironmentFailure(message || '')) {
    return { ...fact, outcome: 'environment-suspect' };
  }
  if (stepKind === 'expected' || stepKind === 'new') return { ...fact, outcome: 'red-unconfirmed' };
  return { ...fact, outcome: 'test-bug' };
}

export function classifyReport(report, { cwd = process.cwd(), specFile, requirements, testDataOnly = false, secrets = {} }) {
  const runErrors = report.errors || [];
  const runProblem = runErrors.length ? `Run level error: ${runErrors.map((error) => error.message || String(error)).join('; ')}` : null;
  const requirementById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const { own: specs, others, ownProjects } = partitionSpecs(report, { cwd, specFile });
  const otherFiles = [...new Set(others.filter((spec) => spec.file && projectsOf([spec]).some((name) => name && ownProjects.has(name))).map((spec) => normalizeFile(spec.file)))];
  const tests = [];
  let missingResult = null;
  for (const spec of specs) {
    for (const testCase of spec.tests || []) {
      const fact = factFor(spec, testCase, requirementById, secrets);
      tests.push(fact);
      if (fact.outcome !== 'gap' && (!testCase.results?.length || fact.status === 'skipped' || fact.status === 'interrupted')) {
        missingResult ??= spec.title;
      }
    }
  }
  const blockingProblem = runProblem || (otherFiles.length ? `Playwright ran other spec files: ${otherFiles.join(', ')}` : null);
  const failure = !blockingProblem && missingResult ? setupFailure(report, { cwd, specFile, testDataOnly, secrets }) : null;
  return {
    problem: blockingProblem
      || (failure ? `Setup project "${failure.project}" failed at "${failure.title}"` : null)
      || (missingResult ? `Test has no conclusive result: ${missingResult}` : null),
    kind: failure ? 'dependency-failed' : null,
    failure,
    tests,
  };
}

export function confirmationStep(fact) {
  return fact.stepTitle || `sha256:${createHash('sha256').update(fact.message || '').digest('hex')}`;
}

export function confirmationErrorHash(fact) {
  const normalized = String(fact.message || '').replace(ANSI_ESCAPE, '').replace(/\r\n/g, '\n').trim();
  return createHash('sha256').update(normalized).digest('hex');
}

function resolvedOutcome(fact, confirmations) {
  if (fact.outcome !== 'red-unconfirmed') return fact.outcome;
  const answer = confirmations.find((confirmation) => confirmation.title === fact.title && confirmation.project === fact.project && confirmation.step === confirmationStep(fact) && confirmation.errorHash === (fact.errorHash ?? confirmationErrorHash(fact)))?.answer;
  if (answer === 'bug') return 'proved-red-person';
  if (answer === 'test-wrong') return 'test-bug';
  return 'red-unconfirmed';
}

function requirementOutcome(facts, confirmations) {
  if (!facts.length) return { outcome: 'unconfirmed', confirmedBy: null };
  if (facts.some((fact) => fact.outcome === 'environment-suspect')) return { outcome: 'unconfirmed', confirmedBy: null };
  const outcomes = facts.map((fact) => resolvedOutcome(fact, confirmations));
  if (outcomes.includes('red-unconfirmed')) return { outcome: 'unconfirmed', confirmedBy: null };
  if (outcomes.includes('test-bug')) return { outcome: 'test-bug', confirmedBy: null };
  const hasTicketRed = outcomes.includes('red-matches-ticket');
  const hasPersonRed = outcomes.includes('proved-red-person');
  if (hasTicketRed || hasPersonRed) return { outcome: 'proved-red', confirmedBy: hasTicketRed ? 'ticket' : 'person' };
  if (outcomes.every((outcome) => outcome === 'already-holds')) return { outcome: 'already-holds', confirmedBy: null };
  if (outcomes.includes('gap') && outcomes.every((outcome) => outcome === 'already-holds' || outcome === 'gap')) return { outcome: 'gap', confirmedBy: null };
  return { outcome: 'unconfirmed', confirmedBy: null };
}

export function summarise({ tests, requirements, kind, confirmations }) {
  const grouped = new Map();
  for (const fact of tests) {
    if (!fact.requirement) continue;
    const group = grouped.get(fact.requirement) || [];
    group.push(fact);
    grouped.set(fact.requirement, group);
  }
  const resultRequirements = requirements.map((requirement) => ({
    id: requirement.id,
    ...requirementOutcome(grouped.get(requirement.id) || [], confirmations),
  }));
  const counts = { provedRed: 0, alreadyHolds: 0, gaps: 0, unconfirmed: 0, testBugs: 0 };
  for (const requirement of resultRequirements) {
    if (requirement.outcome === 'proved-red') counts.provedRed += 1;
    else if (requirement.outcome === 'already-holds') counts.alreadyHolds += 1;
    else if (requirement.outcome === 'gap') counts.gaps += 1;
    else if (requirement.outcome === 'test-bug') counts.testBugs += 1;
    else counts.unconfirmed += 1;
  }
  const all = resultRequirements;
  let verdict = 'partial';
  if (kind === 'scenario') {
    if (all.every((requirement) => requirement.outcome === 'already-holds')) verdict = 'holds';
    else if (all.some((requirement) => requirement.outcome === 'proved-red') && all.every((requirement) => requirement.outcome === 'proved-red' || requirement.outcome === 'already-holds')) verdict = 'defect-found';
  } else if (all.some((requirement) => requirement.outcome === 'proved-red') && all.every((requirement) => requirement.outcome === 'proved-red' || requirement.outcome === 'already-holds')) {
    verdict = 'red-first';
  }
  return { requirements: resultRequirements, counts, verdict };
}
