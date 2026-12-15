import { cardIndex, esc, fill, text } from './cause.mjs';

const FIELDS = ['test', 'project', 'steps', 'failure'];
const NO_INDEX = 'The dashboard has no step list; it was rendered before step notes existed';

export function listSteps(html) {
  return cardIndex(html, NO_INDEX).map(({ title, project, steps }) => {
    if (!steps) throw new Error(NO_INDEX);
    return { test: title, project, steps };
  });
}

function oneLine(value, name, max) {
  const clean = text(value, name, max);
  if (/\n/.test(clean)) throw new Error(`${name} must be one line`);
  return clean;
}

export function validateNotes(input, html) {
  const cards = cardIndex(html, NO_INDEX);
  const items = Array.isArray(input) ? input : [input];
  if (!items.length) throw new Error('Give at least one test');
  return items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Each test is one JSON object');
    const unknown = Object.keys(item).filter((key) => !FIELDS.includes(key));
    if (unknown.length) throw new Error(`Unknown field: ${unknown.join(', ')}`);
    const matches = cards.filter((card) => card.title === item.test);
    if (!matches.length) throw new Error(`Unknown test title. Known titles: ${cards.map((card) => card.title).join(', ')}`);
    if (matches.length > 1 && item.project === undefined) throw new Error(`Test title is ambiguous; add project. Projects: ${matches.map((card) => card.project).join(', ')}`);
    const card = matches.find((c) => item.project === undefined || c.project === item.project);
    if (!card?.steps) throw new Error(card ? NO_INDEX : `Unknown project ${item.project}`);
    if (item.steps !== undefined && (!item.steps || typeof item.steps !== 'object' || Array.isArray(item.steps))) throw new Error('steps maps a step number to its note');
    const steps = Object.entries(item.steps ?? {}).map(([n, note]) => {
      const step = card.steps.find((s) => String(s.n) === n);
      if (!step) throw new Error(`${card.title} has no step ${n}; it has steps 1 to ${card.steps.length}`);
      return { n: step.n, title: step.title, note: oneLine(note, `note for step ${n}`, 120) };
    });
    const failed = card.steps.find((s) => !s.passed && s.error);
    if (item.failure !== undefined && !failed) throw new Error(`${card.title} has no failed step to explain`);
    const failure = item.failure === undefined ? undefined : { n: failed.n, text: oneLine(item.failure, 'failure', 300) };
    if (!steps.length && !failure) throw new Error(`Give steps or failure for ${card.title}`);
    return { id: card.id, steps, failure };
  });
}

export function withNotes(html, notes) {
  let out = html;
  for (const { id, steps, failure } of notes) {
    for (const { n, title, note } of steps) {
      out = fill(out, `note ${id} ${n}`, `<details class="cp__more"><summary class="cp__say">${esc(note)}</summary><span class="cp__code">${esc(title)}</span></details>`, `The dashboard card ${id} has no place for a note on step ${n}`);
    }
    if (failure) out = fill(out, `failure ${id} ${failure.n}`, `<span class="cp-err__say">${esc(failure.text)}</span>`, `The dashboard card ${id} has no place to explain step ${failure.n}`);
  }
  return out;
}
