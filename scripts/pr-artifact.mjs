import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cardIndex } from './lib/cause.mjs';
import { mediaFile, mediaType, singleFile } from './single-file.mjs';

const USAGE = 'Usage: node scripts/pr-artifact.mjs <dashboard dir> --out <report.md>\n       node scripts/pr-artifact.mjs <dashboard dir> --repo <owner/name> --pr <number> [--name <prefix>]';
const WORD = { failed: 'Failed', inconclusive: 'Inconclusive', flaky: 'Flaky (passed on retry)', passed: 'Passed', skipped: 'Skipped' };
const ORDER = ['failed', 'inconclusive', 'flaky', 'passed', 'skipped'];
// Measured on github.com: a 12 MiB body was accepted, 16 MiB was refused as over the size limit.
const HTML_LIMIT = 12 * 1024 * 1024;

const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const md = (s) => String(s).replace(/\s+/g, ' ').trim().replace(/[\\`*_{}[\]<>()#+!|~@]/g, '\\$&');
const code = (s) => (String(s).includes('`') ? md(s) : `\`${String(s).replace(/\s+/g, ' ')}\``);

function slotContent(html, marker) {
  const open = `<!--scenario-test:${marker}-->`;
  const start = html.indexOf(open);
  const end = html.indexOf(`<!--/scenario-test:${marker}-->`, start);
  return start < 0 || end < 0 ? '' : html.slice(start + open.length, end);
}

function slotText(html, marker, cls) {
  const m = new RegExp(`class="${cls}">([^<]*)<`).exec(slotContent(html, marker));
  return m ? unescape(m[1]) : undefined;
}

function causeMarkdown(panel) {
  const out = [];
  for (const [, tag, attrs, inner] of panel.matchAll(/<(p|h4|li)([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const text = md(unescape(inner.replace(/<code>([\s\S]*?)<\/code>/g, '\u0000$1\u0001').replace(/<[^>]+>/g, ''))).replace(/\u0000([\s\S]*?)\u0001/g, (_, c) => `\`${c.replace(/\\(.)/g, '$1')}\``);
    if (tag === 'h4') out.push(`**${text}**`);
    else if (tag === 'li') out.push(`- ${text}`);
    else out.push(attrs.includes('fix__lead') ? `> ${text}` : text);
  }
  return out.join('\n\n').replace(/(- .*)\n\n(?=- )/g, '$1\n');
}

function media(ref, name, link, video) {
  const url = link(ref);
  if (video) return /^https:\/\//.test(url) ? url : `[${md(name)}](${url})`;
  return `![${md(name)}](${url})`;
}

function cardMarkdown(html, card, link) {
  if (card.outcome === undefined) throw new Error('The dashboard was rendered before the Markdown report existed; run the test again');
  const lines = [`## ${WORD[card.outcome]}: ${md(card.title)}${card.project ? ` (project ${md(card.project)})` : ''}`, code(card.spec)];
  if (card.requirement) lines.push(`**Requirement ${md(card.requirement.id)}:** ${md(card.requirement.text)}`);
  const failures = card.checkpoints.length
    ? card.checkpoints.filter((cp) => !cp.passed).flatMap((cp) => cp.differences)
    : card.steps.filter((s) => !s.passed).map((s) => slotText(html, `failure ${card.id} ${s.n}`, 'cp-err__say')).filter(Boolean);
  if (failures.length) lines.push(`**What happened:** ${failures.map(md).join(' ')}`);
  if (card.expected !== null || card.received !== null) lines.push([card.expected !== null && `**Expected:** ${md(card.expected)}`, card.received !== null && `**Received:** ${md(card.received)}`].filter(Boolean).join('  \n'));
  if (card.steps.length) {
    lines.push('### Steps', ['| # | Step | Result |', '| --- | --- | --- |', ...card.steps.map((s) => `| ${s.n} | ${md(slotText(html, `note ${card.id} ${s.n}`, 'cp__say') ?? s.title)} | ${s.passed ? 'Passed' : '**Failed**'} |`), ...(card.notReached ?? []).map((u) => `| ${u.n} | ${md(u.action)} | Not reached |`)].join('\n'));
  }
  if (card.checkpoints.length) {
    lines.push('### Checkpoints', ['| # | Action | Expected | Displayed | Result |', '| --- | --- | --- | --- | --- |', ...card.checkpoints.map((cp) => `| ${cp.n ?? ''} | ${md(cp.action)} | ${md(cp.expected)} | ${md(cp.displayed)} | ${cp.passed ? 'Match' : '**Mismatch**'} |`)].join('\n'));
  }
  if (card.videos.length) lines.push('### Recording', ...card.videos.map((ref, i) => media(ref, i ? `Recording ${i + 1}` : 'Recording', link, true)));
  if (card.images.length) lines.push('### Screenshots', ...card.images.map((img) => media(img.href, img.name, link, false)));
  const cause = slotContent(html, `cause-panel ${card.id}`);
  if (cause.trim()) lines.push('### Likely cause', causeMarkdown(cause));
  return lines.join('\n\n');
}

export function markdownReport(html, link = (ref) => ref) {
  const cards = cardIndex(html, 'The dashboard has no card index; it was rendered before the Markdown report existed');
  const counts = ORDER.map((o) => [o, cards.filter((c) => c.outcome === o).length]).filter(([, n]) => n);
  const head = ['# Scenario test report', counts.length ? counts.map(([o, n]) => `${n} ${o}`).join(', ') : 'No test ran.'];
  return `${[...head, ...cards.map((card) => cardMarkdown(html, card, link))].join('\n\n')}\n`;
}

function mediaRefs(html) {
  return [...new Set(cardIndex(html, 'The dashboard has no card index').flatMap((c) => [...(c.videos ?? []), ...(c.images ?? []).map((i) => i.href)]))];
}

async function answer(response, what) {
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { message: text.slice(0, 200) };
  }
  if (!response.ok) throw new Error(`${what} failed: ${response.status} ${body.message ?? ''}`.trim());
  return body;
}

export async function publish({ dashboardDir, repo, pr, name = 'scenario-test', token, fetch = globalThis.fetch, api = 'https://api.github.com', uploads = 'https://uploads.github.com', htmlLimit = HTML_LIMIT }) {
  const dir = resolve(dashboardDir);
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const files = mediaRefs(html).map((ref) => ({ ref, file: mediaFile(dir, ref) }));
  const missing = files.filter((f) => !existsSync(f.file)).map((f) => f.ref);
  if (missing.length) throw new Error(`missing media, nothing published: ${missing.join(', ')}`);
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  const gh = async (method, path, body) =>
    answer(await fetch(`${api}${path}`, method === 'GET' ? { headers } : { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), `${method} ${path}`);

  const { id: repositoryId } = await gh('GET', `/repos/${repo}`);
  const urls = {};
  for (const { ref, file } of files) {
    const bytes = readFileSync(file);
    const type = mediaType(file);
    const what = `upload of ${ref}`;
    const query = new URLSearchParams({ name: basename(file), content_type: type, repository_id: String(repositoryId) });
    // A GitHub Actions token uploads only with a token reserved for the pull request; a person's token gets 404 there and uploads without one.
    const reserved = await fetch(`${api}/repositories/${repositoryId}/pulls/${pr}/artifacts/attachment-uploads`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: basename(file), size: bytes.length, content_type: type }) });
    if (reserved.status !== 404) query.set('upload_token', (await answer(reserved, `reservation for ${ref}`)).upload_token);
    const { url } = await answer(await fetch(`${uploads}/user-attachments/assets?${query}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes }), what);
    if (typeof url !== 'string' || !/^https:\/\/[^\s()<>]+$/.test(url)) throw new Error(`${what} returned ${String(url).slice(0, 80)}, not an https address`);
    urls[ref] = url;
  }

  const artifact = (suffix, type, body) => gh('PUT', `/repos/${repo}/pulls/${pr}/artifacts/${name}-${suffix}`, { type, body });
  await artifact('report', 'generic', markdownReport(html, (ref) => urls[ref]));
  const page = singleFile(dir);
  const size = Buffer.byteLength(page);
  const skipped = [];
  if (size > htmlLimit) skipped.push(`${name}-dashboard is ${Math.round(size / 1024)} KB, over the ${Math.round(htmlLimit / 1024)} KB limit; the report has the same videos and screenshots`);
  else await artifact('dashboard', 'embedded_html', page);
  return { published: [`${name}-report`, ...(skipped.length ? [] : [`${name}-dashboard`])], skipped };
}

function githubToken() {
  const env = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (env) return env;
  const r = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8' });
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  throw new Error('No GitHub token: set GH_TOKEN or sign in with gh auth login');
}

function parseArgs(argv) {
  const [dir, ...rest] = argv;
  if (!dir || dir.startsWith('--') || rest.length % 2) return undefined;
  const opts = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!['--out', '--repo', '--pr', '--name'].includes(rest[i]) || opts[rest[i]] !== undefined) return undefined;
    opts[rest[i]] = rest[i + 1];
  }
  if (opts['--out'] !== undefined) return Object.keys(opts).length === 1 ? { dir, out: opts['--out'] } : undefined;
  const { '--repo': repo, '--pr': pr, '--name': name = 'scenario-test' } = opts;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !/^[1-9]\d*$/.test(pr ?? '') || !/^[a-z0-9][a-z0-9-]{0,60}$/i.test(name)) return undefined;
  return { dir, repo, pr: Number(pr), name };
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!args) {
    console.error(USAGE);
    return 2;
  }
  try {
    if (args.out) {
      writeFileSync(resolve(args.out), markdownReport(readFileSync(join(resolve(args.dir), 'index.html'), 'utf8')));
      console.log(resolve(args.out));
      return 0;
    }
    const { published, skipped } = await publish({ dashboardDir: args.dir, repo: args.repo, pr: args.pr, name: args.name, token: githubToken() });
    for (const line of skipped) console.warn(line);
    console.log(`Published ${published.join(', ')} on https://github.com/${args.repo}/pull/${args.pr}`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main();
