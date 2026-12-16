import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadProfile, requiredSecrets } from './lib/context.mjs';
import { maskCode, simulatedAnnotations, stepsOf, testCalls } from './lib/spec-parse.mjs';

function lineOf(source, offset) {
  return source.slice(0, offset).split('\n').length;
}

function offsetOfLine(source, line) {
  let offset = 0;
  for (let current = 1; current < line; current += 1) offset = source.indexOf('\n', offset) + 1;
  return offset;
}

export function checkSpec(source, { requirements = [], secrets = {}, disputed = [] } = {}) {
  const violations = [];
  const warnings = [];
  const masked = maskCode(source);
  const add = (rule, offset, message) => violations.push({ rule, line: lineOf(source, offset), message });
  const calls = testCalls(source);
  const snapshot = masked.match(/\.(toHaveScreenshot|toMatchSnapshot)\s*\(/);
  if (snapshot) add('snapshot-assertion', snapshot.index, `${snapshot[1]} is not allowed in a generated spec`);
  const requirementsSet = new Set(requirements);
  const coverage = new Map(requirements.map((id) => [id, { tests: 0, gaps: 0 }]));

  for (const match of masked.matchAll(/\btest\.describe\.(only|skip)\s*\(/g)) {
    add(match[1], match.index, `test.${match[1]} is not allowed in a generated spec`);
  }

  for (const { index, described } of simulatedAnnotations(source)) {
    if (!described) add('simulated-description', index, 'A simulated annotation needs a description of what is patched and why');
  }

  for (const call of calls) {
    if (!call.simulated && /\b(?:page|context)\s*(?:\(\s*\)\s*)?\.\s*route\s*\(/.test(maskCode(call.body))) {
      warnings.push({ rule: 'route-without-simulated', line: call.line, message: 'A test that patches a response needs a simulated annotation' });
    }
    const gap = call.form === 'fixme' && Boolean(call.requirement) && Boolean(call.gapReason);
    const callOffset = offsetOfLine(source, call.line) + source.slice(offsetOfLine(source, call.line)).search(/\btest\b/);
    if (call.form === 'only' || call.form === 'skip') {
      add(call.form, Math.max(0, callOffset), `test.${call.form} is not allowed in a generated spec`);
      const namedRequirement = call.requirement ?? call.title?.match(/^(R[1-9]\d*)\b/)?.[1];
      if (namedRequirement && coverage.has(namedRequirement)) coverage.get(namedRequirement).tests += 1;
      continue;
    }
    if (call.form === 'fixme' && (!gap || !call.bodyIsEmpty)) {
      add('fixme-form', Math.max(0, callOffset), 'test.fixme must be an empty gap test with requirement and gap annotations');
      if (call.requirement && coverage.has(call.requirement)) coverage.get(call.requirement).gaps += 1;
      continue;
    }
    if (!call.requirement) {
      add('test-without-requirement', Math.max(0, callOffset), 'Every test needs a requirement annotation');
      const titleRequirement = call.title?.match(/^(R[1-9]\d*)\b/)?.[1];
      if (titleRequirement && coverage.has(titleRequirement)) coverage.get(titleRequirement).tests += 1;
      continue;
    }
    if (!requirementsSet.has(call.requirement)) {
      add('requirement-unknown', source.indexOf(call.requirement), `Unknown requirement ${call.requirement}`);
      continue;
    }
    const record = coverage.get(call.requirement);
    if (gap) record.gaps += 1;
    else record.tests += 1;
    if (call.form !== 'fixme') {
      const expected = stepsOf(call.body).filter((step) => step.kind === 'expected');
      if (expected.length === 0) {
        const titleOffset = call.title ? source.indexOf(call.title) : 0;
        add('no-expected-step', Math.max(0, titleOffset), 'Each test needs an expected: step');
      }
      for (const step of expected) {
        const stepCode = maskCode(step.body);
        const stepOffset = source.indexOf(step.title);
        if (!/\bexpect(?:\s*\.\s*(?:soft|poll))?\s*\(/.test(stepCode)) {
          add('expected-step-without-expect', Math.max(0, stepOffset), 'An expected: step must contain an expect assertion');
        }
      }
    }
  }

  for (const [id, record] of coverage) {
    const offset = Math.max(0, source.indexOf(id));
    if (record.tests === 0 && record.gaps === 0) add('requirement-uncovered', offset, `Requirement ${id} has no test or gap`);
    if (record.tests > 0 && record.gaps > 0) add('requirement-test-and-gap', offset, `Requirement ${id} has both a test and a gap`);
    if (record.tests > 0 && disputed.includes(id)) add('requirement-disputed', offset, `Requirement ${id} is disputed; make it a gap until its question is answered`);
  }

  for (const [name, value] of Object.entries(secrets)) {
    if (typeof value !== 'string' || value.length === 0) continue;
    const offset = source.indexOf(value);
    if (offset !== -1) add('secret-literal', offset, `A literal matches the value of ${name}`);
  }

  for (const match of source.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    warnings.push({ rule: 'email', line: lineOf(source, match.index) });
  }
  return { violations, warnings };
}

export function disputeProblem(specFile, requirements) {
  const disputed = requirements.filter((item) => item.dispute).map((item) => item.id);
  if (disputed.length && disputed.length === requirements.length) return `Every requirement is disputed (${disputed.join(', ')}); answer the open questions before a red run`;
  if (!disputed.length || !existsSync(specFile)) return null;
  const { violations } = checkSpec(readFileSync(specFile, 'utf8'), { requirements: requirements.map((item) => item.id), disputed });
  const tested = disputed.filter((id) => violations.some((item) => item.rule === 'requirement-disputed' && item.message.startsWith(`Requirement ${id} `)));
  return tested.length ? `These disputed requirements have a test: ${tested.join(', ')}; make each a gap until its question is answered` : null;
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const specPath = argv[0];
    const requirementsIndex = argv.indexOf('--requirements');
    if (!specPath || requirementsIndex < 0 || !argv[requirementsIndex + 1]) throw new Error('Usage: node scripts/check-spec.mjs <spec> --requirements <requirements.json>');
    const cwd = process.cwd();
    const { profile } = loadProfile(cwd, env);
    const requirementsFile = resolve(cwd, argv[requirementsIndex + 1]);
    const requirementsData = JSON.parse(readFileSync(requirementsFile, 'utf8'));
    const requirements = Array.isArray(requirementsData) ? requirementsData : requirementsData.requirements;
    if (!Array.isArray(requirements) || requirements.some((item) => !item || typeof item.id !== 'string')) throw new Error('Requirements file must contain requirement ids');
    const secrets = requiredSecrets(cwd, profile, env);
    const result = checkSpec(readFileSync(resolve(cwd, specPath), 'utf8'), { requirements: requirements.map((item) => item.id), secrets, disputed: requirements.filter((item) => item.dispute).map((item) => item.id) });
    process.stdout.write(`${JSON.stringify({ ok: result.violations.length === 0, ...result })}\n`);
    if (result.violations.length) process.exitCode = 1;
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, violations: [{ rule: 'input', line: 0, message: error.message }], warnings: [] })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
