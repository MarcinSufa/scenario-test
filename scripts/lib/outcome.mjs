import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const DECIDING = ['profile', 'preflight', 'probe', 'red', 'verify'];
const COMPLETE = ['red-first', 'defect-found', 'holds'];
const GREEN = ['green', 'green-with-gaps', 'green-on-changed-test-code'];
const EXIT_CODES = { complete: 0, error: 1, 'needs-person': 3, blocked: 4 };

export function recordStage(stage, result, env = process.env) {
  if (!env.SCENARIO_TEST_RUN_DIR) return;
  try {
    appendFileSync(join(env.SCENARIO_TEST_RUN_DIR, 'stages.jsonl'), `${JSON.stringify({ stage, at: new Date().toISOString(), result })}\n`, 'utf8');
  } catch {}
}

export function exitCodeOf(status) {
  return EXIT_CODES[status] ?? 1;
}

function budgetSpent(record) {
  return Boolean(record?.result.problem?.startsWith('Repair budget spent'));
}

function stopped(record) {
  return Boolean(record) && (record.result.ok === false || Boolean(record.result.problem) && !budgetSpent(record));
}

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

function openConfirmationsOf(evidence, brief, specFile) {
  return (evidence?.red?.tests ?? []).filter((fact) => fact.outcome === 'red-unconfirmed').map((fact) => {
    const command = `node "\${CLAUDE_PLUGIN_ROOT}/scripts/evidence.mjs" confirm --spec ${shellQuote(specFile)} --test ${shellQuote(fact.title)} --project ${shellQuote(fact.project || 'default')} --answer`;
    return {
      requirement: fact.requirement,
      text: brief?.requirements.find((item) => item.id === fact.requirement)?.text ?? null,
      test: fact.title,
      project: fact.project,
      step: fact.stepTitle,
      ...Object.fromEntries(['assertion', 'message', 'derivedActual'].filter((key) => fact[key]).map((key) => [key, fact[key]])),
      commands: Object.fromEntries(['bug', 'test-wrong', 'unsure'].map((answer) => [answer, `${command} ${answer}`])),
    };
  });
}

function nextStep({ status, stage, failure, verdict, questions, openConfirmations, red, verify }) {
  if (status === 'blocked') {
    if (stage === 'profile') return 'Commit a valid .scenario-test/profile.json to the repository, then run again.';
    if (failure.project) return `Fix the setup project "${failure.project}", then run again.`;
    return `Fix the problem the ${stage} stage reported, then run again.`;
  }
  if (status === 'needs-person') {
    if (verify?.result.result === 'failed') return 'Check the tests that still fail after the fix.';
    if (verify?.result.result === 'needs-acceptance') return 'Review the changed test code and decide whether to accept it.';
    if (budgetSpent(red)) return 'Review the spec, because its repair budget is spent.';
    if (openConfirmations.length) return `Answer the open confirmations${questions.length ? ' and the open questions' : ''}; each confirmation lists the command for every answer.`;
    if (questions.length) return 'Answer the open questions, then run again.';
    return 'Review the requirements that are not proved, and confirm or correct each one.';
  }
  if (status === 'complete') {
    if (verify) return 'Review and commit the verified spec.';
    if (verdict === 'holds') return 'Keep the spec as a regression guard.';
    return 'Fix the bug, then verify it with the same spec.';
  }
  return 'Read the session log to see why the run did not finish, then run again.';
}

export function outcomeOf({ stages, brief = null, evidence = null, sessionOk = true }) {
  const last = (...names) => stages.findLast((record) => names.includes(record.stage));
  const red = last('red');
  const verify = last('verify');
  const deciding = last(...DECIDING);
  const suspect = red?.result.tests?.find((item) => item.outcome === 'environment-suspect');
  const verifyNeedsPerson = ['failed', 'needs-acceptance'].includes(verify?.result.result);
  const verifiedGreen = deciding?.stage === 'verify' && GREEN.includes(deciding.result.result);
  const verdict = evidence?.verdict ?? null;
  const questions = [
    ...brief?.questions ?? [],
    ...(brief?.requirements ?? []).filter(({ dispute }) => dispute).map(({ id, dispute }) => `${id}: ${dispute.question} (${dispute.sources.join('; ')})`),
  ];

  let status = 'error';
  let decidedBy = last('red', 'verify') ?? deciding ?? stages.findLast((record) => record.stage !== 'disputes');
  if (sessionOk && stages.length) {
    if (stopped(deciding) || suspect) {
      status = 'blocked';
      decidedBy = stopped(deciding) ? deciding : red;
    } else if (verifiedGreen && !questions.length) {
      status = 'complete';
      decidedBy = verify;
    } else if (evidence?.red && !COMPLETE.includes(verdict) || budgetSpent(red) || questions.length || verifyNeedsPerson) {
      status = 'needs-person';
      if (verifyNeedsPerson) decidedBy = verify;
    } else if (COMPLETE.includes(verdict) && !stopped(decidedBy)) status = 'complete';
  }

  const specFile = evidence?.specFile ?? brief?.specFile ?? null;
  const openConfirmations = openConfirmationsOf(evidence, brief, specFile);
  const stage = decidedBy?.stage ?? null;
  const result = decidedBy?.result ?? {};
  const failure = result.failure
    ?? (status === 'blocked' ? { message: result.problem ?? result.kind ?? suspect?.outcome ?? `${stage} did not pass` } : null);
  return {
    status,
    verdict,
    stage,
    failure,
    specFile,
    requirements: (brief?.requirements ?? []).map((requirement) => {
      const outcome = evidence?.requirements?.find((item) => item.id === requirement.id)?.outcome;
      return outcome ? { ...requirement, outcome } : requirement;
    }),
    assumptions: brief?.assumptions ?? [],
    questions,
    requirementsChecked: last('disputes')?.result.ok === true,
    openConfirmations,
    next: nextStep({ status, stage, failure, verdict, questions, openConfirmations, red, verify }),
  };
}
