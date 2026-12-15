import { existsSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { maskCredentials } from './privacy.mjs';

const PROVED = ['red-matches-ticket', 'proved-red-person'];
const CONFIDENCE = ['low', 'medium', 'high'];
const FIELDS = ['test', 'project', 'summary', 'confidence', 'locations', 'basis', 'check'];

export function text(value, name, max) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} must be a non-empty string`);
  if (value.length > max) throw new Error(`${name} is longer than ${max} characters`);
  return maskCredentials(value.trim()).text;
}

function list(value, name, max) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) throw new Error(`${name} must list 1 to ${max} items`);
  return value;
}

function location(value, cwd) {
  const keys = value && typeof value === 'object' ? Object.keys(value) : [];
  if (!keys.length || keys.some((key) => !['file', 'line'].includes(key))) throw new Error('Each location has only file and line');
  const { file, line } = value;
  if (typeof file !== 'string' || !file.trim() || isAbsolute(file)) throw new Error(`location ${file} must be a path relative to the repository`);
  const full = resolve(cwd, file);
  const inside = relative(cwd, full);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error(`location ${file} is outside the repository`);
  if (!existsSync(full) || !statSync(full).isFile()) throw new Error(`location ${file} is not a file in the repository`);
  if (!Number.isInteger(line) || line < 1) throw new Error(`location ${file} needs a line number from 1`);
  return { file: inside.split(sep).join('/'), line };
}

export function causesMissing(red) {
  return red.tests.filter((fact) => PROVED.includes(fact.outcome) && !(red.causes ?? []).some((cause) => cause.test === fact.title && cause.project === (fact.project || null))).map((fact) => fact.title);
}

export function validateCause(input, { tests, cwd }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The cause must be one JSON object');
  const unknown = Object.keys(input).filter((key) => !FIELDS.includes(key));
  if (unknown.length) throw new Error(`Unknown field: ${unknown.join(', ')}`);
  const matches = tests.filter((fact) => fact.title === input.test);
  if (!matches.length) throw new Error(`Unknown test title. Known titles: ${tests.map((fact) => fact.title).join(', ')}`);
  const projects = [...new Set(matches.map((fact) => fact.project || 'default'))];
  if (projects.length > 1 && input.project === undefined) throw new Error(`Test title is ambiguous; add project. Projects: ${projects.join(', ')}`);
  const fact = matches.find((item) => (item.project || 'default') === (input.project ?? projects[0]));
  if (!fact) throw new Error(`Unknown project ${input.project}. Projects: ${projects.join(', ')}`);
  if (!PROVED.includes(fact.outcome)) throw new Error(`Test ${fact.title} is ${fact.outcome}; a likely cause is written only for a proved red test (${PROVED.join(' or ')})`);
  if (!CONFIDENCE.includes(input.confidence)) throw new Error(`confidence must be one of ${CONFIDENCE.join(', ')}`);
  return {
    test: fact.title,
    project: fact.project || null,
    summary: text(input.summary, 'summary', 1500),
    confidence: input.confidence,
    locations: list(input.locations, 'locations', 5).map((item) => location(item, cwd)),
    basis: list(input.basis, 'basis', 5).map((item) => text(item, 'basis item', 500)),
    check: text(input.check, 'check', 500),
  };
}

export function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function causeTab(id, cause) {
  return `<button type="button" role="tab" class="tab" id="${id}-tab-cause" aria-controls="${id}-cause" aria-selected="false" tabindex="-1">Likely cause<span class="tab__meta">Hypothesis, ${esc(cause.confidence)} confidence${cause.writtenAfterFix ? ', not independent' : ''}</span></button>`;
}

function causeLead(cause) {
  if (cause.writtenAfterFix) return 'A hypothesis that is not independent: the app code had already changed when it was written.';
  const commit = cause.commit ? ` at commit <code>${esc(cause.commit.slice(0, 10))}</code>` : '';
  return `A hypothesis written after the red run from the failing step and the app code${commit}.`;
}

function causePanel(id, cause) {
  return `
    <div class="tabs__panel cause" role="tabpanel" id="${id}-cause" aria-labelledby="${id}-tab-cause">
      <h3 class="h3 tabs__ph">Likely cause</h3>
      <p class="fix__lead">${causeLead(cause)} Nobody has checked it yet.</p>
      <p>${esc(cause.summary)}</p>
      <h4>Where to look</h4>
      <ul>${cause.locations.map((item) => `<li><code>${esc(item.file)}:${item.line}</code></li>`).join('')}</ul>
      <h4>Based on</h4>
      <ul>${cause.basis.map((item) => `<li>${esc(item)}</li>`).join('')}</ul>
      <h4>How to check it</h4>
      <p>${esc(cause.check)}</p>
    </div>`;
}

export function fill(html, marker, content, missing) {
  const open = `<!--scenario-test:${marker}-->`;
  const close = `<!--/scenario-test:${marker}-->`;
  const start = html.indexOf(open);
  const end = html.indexOf(close, start);
  if (start === -1 || end === -1) throw new Error(missing);
  return html.slice(0, start + open.length) + content + html.slice(end);
}

export function cardIndex(html, missing) {
  const index = html.match(/<script type="application\/json" id="scenario-test-cards">([\s\S]*?)<\/script>/);
  if (!index) throw new Error(missing);
  return JSON.parse(index[1]);
}

export function withCause(html, cause) {
  const card = cardIndex(html, 'The dashboard has no card index; it was rendered before likely causes existed').find((item) => item.title === cause.test && (item.project || null) === (cause.project || null));
  if (!card) throw new Error(`The dashboard has no card for ${cause.test}`);
  const missing = `The dashboard card ${card.id} has no place for a likely cause`;
  return fill(fill(html, `cause-tab ${card.id}`, causeTab(card.id, cause), missing), `cause-panel ${card.id}`, causePanel(card.id, cause), missing);
}
