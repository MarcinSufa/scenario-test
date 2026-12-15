import { cardIndex, esc, fill, text } from './cause.mjs';

const FIELDS = ['id', 'test', 'project', 'steps', 'failure'];
const NO_INDEX = 'The dashboard has no step list; it was rendered before step notes existed';

export function listSteps(html) {
  return cardIndex(html, NO_INDEX).map(({ id, title, project, steps }) => {
    if (!steps) throw new Error(NO_INDEX);
    return { id, test: title, project, steps: steps.map(({ hasError: _hasError, errorGroup: _errorGroup, ...step }) => step) };
  });
}

function oneLine(value, name, max) {
  const clean = text(value, name, max);
  if (/[\r\n]/.test(clean)) throw new Error(`${name} must be one line`);
  return clean;
}

function projectLabel(project) {
  return project ?? 'default';
}

function matchCard(cards, item) {
  if (item.id !== undefined) {
    const card = cards.find((c) => c.id === item.id);
    if (!card) throw new Error(`Unknown card id ${item.id}. Known ids: ${cards.map((c) => c.id).join(', ')}`);
    if (item.test !== undefined && card.title !== item.test) throw new Error(`Card ${item.id} is "${card.title}", not "${item.test}"`);
    if (item.project !== undefined && card.project !== item.project) throw new Error(`Card ${item.id} is in project ${projectLabel(card.project)}, not ${projectLabel(item.project)}`);
    return card;
  }
  const matches = cards.filter((card) => card.title === item.test);
  if (!matches.length) throw new Error(`Unknown test title. Known titles: ${cards.map((card) => card.title).join(', ')}`);
  const byProject = item.project === undefined ? matches : matches.filter((c) => c.project === item.project);
  if (!byProject.length) throw new Error(`Unknown project ${projectLabel(item.project)}. Projects: ${[...new Set(matches.map((c) => projectLabel(c.project)))].join(', ')}`);
  if (byProject.length > 1) {
    const projects = [...new Set(byProject.map((c) => c.project))];
    if (item.project === undefined && projects.length > 1) {
      throw new Error(`Test title is ambiguous; add project. Projects: ${projects.map(projectLabel).join(', ')}`);
    }
    throw new Error(`Test title is ambiguous; add id. Ids: ${byProject.map((c) => c.id).join(', ')}`);
  }
  return byProject[0];
}

function parseFailures(card, raw) {
  if (raw === undefined) return [];
  const failedSteps = card.steps.filter((s) => !s.passed && (s.error || s.hasError));
  if (!failedSteps.length) throw new Error(`${card.title} has no failed step to explain`);
  if (typeof raw === 'string') {
    const sentence = oneLine(raw, 'failure', 300);
    const distinctErrors = new Set(failedSteps.map((s) => s.error ?? (s.errorGroup === undefined ? `step ${s.n}` : `group ${s.errorGroup}`)));
    if (failedSteps.length > 1 && distinctErrors.size > 1) {
      throw new Error(`${card.title} has several failed steps (${failedSteps.map((s) => s.n).join(', ')}); pass failure as a map of step number to sentence`);
    }
    return failedSteps.map((s) => ({ n: s.n, text: sentence }));
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('failure must be a non-empty string or map of failed step numbers');
  const entries = Object.entries(raw);
  if (!entries.length) throw new Error('failure must be a non-empty string or map of failed step numbers');
  return entries.map(([n, value]) => {
    const step = failedSteps.find((s) => String(s.n) === n);
    if (!step) throw new Error(`${card.title} has no failed step ${n}; failed steps: ${failedSteps.map((s) => s.n).join(', ')}`);
    return { n: step.n, text: oneLine(value, `failure for step ${n}`, 300) };
  });
}

export function validateNotes(input, html) {
  const cards = cardIndex(html, NO_INDEX);
  const items = Array.isArray(input) ? input : [input];
  if (!items.length) throw new Error('Give at least one test');
  return items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each test is one JSON object');
    const unknown = Object.keys(item).filter((key) => !FIELDS.includes(key));
    if (unknown.length) throw new Error(`Unknown field: ${unknown.join(', ')}`);
    const card = matchCard(cards, item);
    if (!card.steps) throw new Error(NO_INDEX);
    if (item.steps !== undefined && (!item.steps || typeof item.steps !== 'object' || Array.isArray(item.steps))) throw new Error('steps maps a step number to its note');
    const steps = Object.entries(item.steps ?? {}).map(([n, note]) => {
      const step = card.steps.find((s) => String(s.n) === n);
      if (!step) throw new Error(card.steps.length ? `${card.title} has no step ${n}; it has steps 1 to ${card.steps.length}` : `${card.title} has no steps`);
      return { n: step.n, title: step.title, note: oneLine(note, `note for step ${n}`, 120) };
    });
    const failures = parseFailures(card, item.failure);
    if (!steps.length && !failures.length) throw new Error(`Give steps or failure for ${card.title}`);
    return { id: card.id, steps, failures };
  });
}

export function withNotes(html, notes) {
  let out = html;
  for (const { id, steps, failures } of notes) {
    for (const { n, title, note } of steps) {
      out = fill(out, `note ${id} ${n}`, `<details class="cp__more"><summary class="cp__say">${esc(note)}</summary><span class="cp__code">${esc(title)}</span></details>`, `The dashboard card ${id} has no place for a note on step ${n}`);
    }
    for (const { n, text: failureText } of failures) {
      out = fill(out, `failure ${id} ${n}`, `<span class="cp-err__say">${esc(failureText)}</span>`, `The dashboard card ${id} has no place to explain step ${n}`);
    }
  }
  return out;
}
