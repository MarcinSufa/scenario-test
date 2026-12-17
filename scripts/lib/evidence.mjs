import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { skippedSetup } from './context.mjs';

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;

export const isReasoning = (value) => typeof value === 'string' && Boolean(value.trim()) && value.length <= 300 && !/[\r\n]/.test(value) && !EMAIL.test(value);

function disputeProblems(dispute) {
  if (!dispute || typeof dispute !== 'object' || Array.isArray(dispute)) return ['must be an object with question and sources'];
  const problems = [];
  if (!isReasoning(dispute.question)) problems.push('question must be one non-empty line of at most 300 characters without an e-mail address');
  const { sources } = dispute;
  if (!Array.isArray(sources) || sources.length < 1 || sources.length > 4
    || sources.some((source) => typeof source !== 'string' || !source.trim() || source.length > 200 || /[\r\n]/.test(source) || EMAIL.test(source))) {
    problems.push('sources must be 1 to 4 one-line non-empty strings of at most 200 characters without an e-mail address');
  }
  return problems;
}

export function validateBrief(value) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['brief must be an object'];
  if (value.reference !== null && typeof value.reference !== 'string') problems.push('reference must be a string or null');
  if (!['bug', 'feature', 'scenario'].includes(value.kind)) problems.push('kind must be bug, feature or scenario');
  const { needsSetup = [] } = value;
  if (!Array.isArray(needsSetup) || needsSetup.some((name) => typeof name !== 'string' || !name) || new Set(needsSetup).size !== needsSetup.length) problems.push('needsSetup must be an array of unique non-empty strings');
  for (const field of ['assumptions', 'questions']) {
    const items = value[field];
    if (items === undefined) continue;
    if (!Array.isArray(items) || items.some((item) => typeof item !== 'string' || !item.trim() || item.length > 300)) problems.push(`${field} must be an array of non-empty strings of at most 300 characters`);
    else if (items.some((item) => EMAIL.test(item))) problems.push(`${field} must not contain an e-mail address`);
  }
  if (!Array.isArray(value.requirements)) return [...problems, 'requirements must be an array'];
  const ids = new Set();
  value.requirements.forEach((requirement, index) => {
    const prefix = `requirements[${index}]`;
    if (!requirement || typeof requirement !== 'object' || Array.isArray(requirement)) {
      problems.push(`${prefix} must be an object`);
      return;
    }
    if (typeof requirement.id !== 'string' || !/^R[1-9]\d*$/.test(requirement.id)) problems.push(`${prefix} id must match R1, R2 and so on`);
    else if (ids.has(requirement.id)) problems.push(`${prefix} id must be unique`);
    else ids.add(requirement.id);
    if (typeof requirement.text !== 'string' || requirement.text.length > 200 || /[\r\n]/.test(requirement.text)) problems.push(`${prefix} text must be one line of at most 200 characters`);
    if (requirement.actual !== undefined && typeof requirement.actual !== 'string') problems.push(`${prefix} actual must be a string when provided`);
    if (EMAIL.test(requirement.text || '') || (typeof requirement.actual === 'string' && EMAIL.test(requirement.actual))) problems.push(`${prefix} text and actual must not contain an e-mail address`);
    const { actual, actualSource, actualReasoning } = requirement;
    if (actualSource !== undefined && !['ticket', 'derived'].includes(actualSource)) problems.push(`${prefix} actualSource must be ticket or derived`);
    if (actualSource === 'derived') {
      if (typeof actual !== 'string') problems.push(`${prefix} a derived actual must be a string`);
      if (!isReasoning(actualReasoning)) problems.push(`${prefix} actualReasoning must be one non-empty line of at most 300 characters without an e-mail address`);
    } else if (actualReasoning !== undefined) problems.push(`${prefix} actualReasoning needs actualSource "derived"`);
    if ('dispute' in requirement) problems.push(...disputeProblems(requirement.dispute).map((problem) => `${prefix} dispute ${problem}`));
  });
  return problems;
}

export function readRequirements(dir) {
  const brief = JSON.parse(readFileSync(join(dir, 'requirements.json'), 'utf8'));
  const problems = validateBrief(brief);
  if (problems.length) throw new Error(problems.join('; '));
  return brief;
}

export function assertEvidenceSpec(dir, spec) {
  const requested = spec.replaceAll('\\', '/');
  for (const file of ['requirements.json', 'evidence.json']) {
    try {
      const stored = JSON.parse(readFileSync(join(dir, file), 'utf8')).specFile;
      if (typeof stored === 'string' && stored !== requested) throw new Error(`Evidence belongs to ${stored}, not ${requested}`);
    } catch (error) {
      if (error instanceof SyntaxError || error.code === 'ENOENT') continue;
      throw error;
    }
  }
}

export function writeRequirements(dir, brief, { replace = false, profile = {} } = {}) {
  const problems = validateBrief(brief);
  if (problems.length) throw new Error(problems.join('; '));
  skippedSetup(profile, brief.needsSetup);
  const evidence = readEvidence(dir);
  if (evidence?.red && !replace) throw new Error('Requirements cannot be changed after a red run without --replace');
  if (evidence?.red && replace) {
    writeEvidence(dir, {
      ...evidence,
      reference: brief.reference,
      kind: brief.kind,
      red: null,
      confirmations: [],
      requirements: [],
      counts: { provedRed: 0, alreadyHolds: 0, gaps: 0, unconfirmed: 0, testBugs: 0 },
      verdict: 'partial',
      green: null,
    });
  }
  const path = join(dir, 'requirements.json');
  writeFileSync(path, `${JSON.stringify(brief, null, 2)}\n`, 'utf8');
  return path;
}

export function readEvidence(dir) {
  const path = join(dir, 'evidence.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function writeEvidence(dir, evidence) {
  const path = join(dir, 'evidence.json');
  writeFileSync(path, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  return path;
}

export function expectedStepChanges(before, after) {
  const current = new Map(after.map((step) => [`${step.test}\0${step.title}`, step.hash]));
  return before.filter((step) => current.get(`${step.test}\0${step.title}`) !== step.hash).map((step) => `${step.test} > ${step.title}`);
}

function redFactFor(requirement, tests) {
  const facts = tests?.filter((item) => item.requirement === requirement.id) || [];
  if (requirement.outcome === 'proved-red') return facts.find((item) => item.outcome === 'red-matches-ticket' || item.outcome === 'proved-red-person' || item.outcome === 'red-unconfirmed' && requirement.confirmedBy === 'person');
  if (requirement.outcome === 'unconfirmed') return facts.find((item) => item.outcome === 'red-unconfirmed');
  return facts[0];
}

function redLine(fact, requirement, kind) {
  let confirm = 'confirmed by a person';
  if (requirement.confirmedBy === 'ticket') confirm = kind === 'scenario' ? 'matches the stated actual result' : "matches the ticket's actual result";
  return `- ${requirement.id} proved red at "${fact?.stepTitle || fact?.title || 'unknown step'}" (${confirm})`;
}

function derivedNote(fact) {
  return fact?.derivedActual ? `; derived actual "${fact.derivedActual.value}": ${fact.derivedActual.reasoning}` : '';
}

function uncommittedLines(run, label) {
  return [
    ...(run?.modifiedSetup?.length ? [`Uncommitted setup files in the ${label} run: ${run.modifiedSetup.join(', ')}`] : []),
    ...(run?.uncommittedTestFiles?.length ? [`Other uncommitted test files in the ${label} run: ${run.uncommittedTestFiles.join(', ')}`] : []),
  ];
}

function causeLine(cause, tests) {
  const fact = tests.find((item) => item.title === cause.test && (item.project || null) === cause.project);
  const independence = cause.writtenAfterFix ? ', not independent' : '';
  const places = cause.locations.map(({ file, line }) => `${file}:${line}`).join(', ');
  return `Likely cause of ${fact?.requirement || cause.test} (hypothesis, ${cause.confidence} confidence${independence}): ${cause.summary} See ${places}`;
}

export function prBlock(evidence) {
  const red = evidence.red;
  const lines = [
    '### Test first evidence (scenario-test)',
    `Reference: ${evidence.reference || 'none'}`,
    `Spec: ${evidence.specFile}`,
    `Red run: ${red ? `${red.date.slice(0, 10)}, environment ${red.environment}, commit ${red.commit ? red.commit.slice(0, 7) : 'unknown'}` : 'not yet'}`,
  ];
  if (red?.skippedSetup?.length) lines.push(`Optional setup left out: ${red.skippedSetup.join(', ')}`);
  for (const requirement of evidence.requirements || []) {
    const fact = redFactFor(requirement, red?.tests);
    if (requirement.outcome === 'proved-red') lines.push(redLine(fact, requirement, evidence.kind) + derivedNote(fact));
    else if (requirement.outcome === 'already-holds') lines.push(`- ${requirement.id} already holds`);
    else if (requirement.outcome === 'gap') lines.push(`- ${requirement.id} not covered${fact?.gapReason ? `: ${fact.gapReason}` : ''}`);
    else if (requirement.outcome === 'test-bug') lines.push(`- ${requirement.id} has a test bug`);
    else lines.push(`- ${requirement.id} unconfirmed${fact?.stepTitle ? ` at "${fact.stepTitle}"` : ''}${derivedNote(fact)}`);
  }
  lines.push(...(red?.causes || []).map((cause) => causeLine(cause, red.tests)));
  lines.push(...uncommittedLines(red, 'red'));
  lines.push(...new Set((red?.tests || []).flatMap((fact) => (fact.simulated || []).map((description) => `Simulated input in ${fact.requirement || fact.title}: ${description}`))));
  if (!evidence.green) lines.push('Green run: not yet');
  else {
    const green = evidence.green;
    const result = green.result === 'green-with-gaps' ? 'green with gaps: ' + (green.gaps || []).join(', ')
      : green.result === 'green-on-changed-test-code' ? 'green on changed test code'
        : 'green';
    lines.push('Green run: ' + green.date.slice(0, 10) + ', environment ' + green.environment + ', commit ' + (green.commit ? green.commit.slice(0, 7) : 'unknown') + ', ' + result);
    lines.push(...uncommittedLines(green, 'green'));
  }
  return lines.map((line) => line.replace(/\s*[\r\n]\s*/g, ' ')).join('\n');
}
