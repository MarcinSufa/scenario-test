// Builds the README dashboard demo from a real red run: a small invoice app whose CSV export drops the last row,
// run through run.mjs and the dashboard reporter, then given step notes (describe.mjs) and a likely cause (cause.mjs).
// Run: node docs/assets/src/dashboard-demo.mjs. Needs Chromium (npx playwright install chromium) and ffmpeg on PATH.
// Writes docs/assets/dashboard-light.png, dashboard-dark.png and dashboard-demo.gif; the MP4 goes to docs/assets/src/.demo/.
import { chromium } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = resolve(here, '../../../scripts');
const spec = 'tests/INV-42-csv-export-rows.spec.ts';

const requirements = {
  reference: 'INV-42',
  kind: 'bug',
  requirements: [
    { id: 'R1', text: 'The CSV export holds every invoice in the list', actual: '24' },
    { id: 'R2', text: 'The CSV export starts with the column names' },
    { id: 'R3', text: 'The export is e-mailed to the account owner' },
  ],
};

const notes = [
  {
    test: 'R1 the CSV holds every invoice in the list',
    steps: { 1: 'Open Invoices; the list shows 25 invoices', 2: 'Click Export CSV and read the downloaded file', 3: 'Count the invoice rows in the CSV' },
    failure: 'The CSV has 24 invoice rows instead of 25: the last invoice is missing.',
  },
  {
    test: 'R2 the CSV starts with the column names',
    steps: { 1: 'Open Invoices', 2: 'Click Export CSV and read the downloaded file', 3: 'Check the first line: Number, Client, Due date, Amount' },
  },
];

const cause = {
  test: 'R1 the CSV holds every invoice in the list',
  summary: 'toCsv stops one row early: the loop runs while i < rows.length - 1, so the last invoice is never written.',
  confidence: 'high',
  locations: [{ file: 'app/export.js', line: 10 }],
  basis: ['The list shows 25 invoices and the CSV has 24 rows.', 'The header line is right, so the rows are dropped at the end, not the start.'],
  check: 'Export a list of 3 invoices; the CSV should have 3 rows, and today it will have 2.',
};

export function buildDashboard() {
  const work = join(here, '.demo');
  mkdirSync(work, { recursive: true });
  const project = mkdtempSync(join(work, 'project-'));
  const home = mkdtempSync(join(tmpdir(), 'scenario-test-demo-home-'));
  cpSync(join(here, 'dashboard-demo'), project, { recursive: true });
  const env = { ...process.env, SCENARIO_TEST_HOME: home, GIT_AUTHOR_NAME: 'Demo', GIT_AUTHOR_EMAIL: 'demo@example.invalid', GIT_COMMITTER_NAME: 'Demo', GIT_COMMITTER_EMAIL: 'demo@example.invalid' };
  const run = (command, args, input, ok = [0]) => {
    const result = spawnSync(command, args, { cwd: project, env, input, encoding: 'utf8' });
    if (!ok.includes(result.status)) throw new Error(`${command} ${args.join(' ')} exited ${result.status}\n${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  const script = (name, args, input) => run(process.execPath, [join(scripts, name), ...args], input);
  const lastJson = (text) => JSON.parse(text.trim().split(/\r?\n/).at(-1));

  run('git', ['init', '-q']);
  writeFileSync(join(project, '.gitignore'), 'test-results/\n');
  run('git', ['add', '-A']);
  run('git', ['commit', '-qm', 'Invoice list with CSV export']);

  script('preflight.mjs', ['--env', 'local']);
  script('probe.mjs', ['--env', 'local']);
  const requirementsFile = script('evidence.mjs', ['requirements', '--spec', spec], JSON.stringify(requirements)).trim().split(/\r?\n/).at(-1);
  script('check-spec.mjs', [spec, '--requirements', requirementsFile]);
  const red = lastJson(script('run.mjs', ['--spec', spec]));
  const dashboard = red.dashboard;
  script('describe.mjs', ['write', '--dashboard', dashboard], JSON.stringify(notes));
  script('cause.mjs', ['--spec', spec], JSON.stringify(cause));
  return { project, home, dashboard, cleanup: () => [project, home].forEach((dir) => rmSync(dir, { recursive: true, force: true })) };
}

const CURSOR = `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-3 1.4-3.4-6.9L4 20z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

async function openDashboard(browser, dashboard, theme, viewport) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2, colorScheme: theme });
  await page.goto(`${pathToFileURL(dashboard).href}?theme=${theme}`);
  const video = page.locator('video').first();
  // The dashboard ships its videos with preload="none"; load the first one so its last frame shows instead of a blank poster.
  await video.evaluate((element) => new Promise((done, fail) => {
    setTimeout(() => fail(new Error(`video did not load: ${element.currentSrc}`)), 15000);
    element.addEventListener('loadedmetadata', () => { element.currentTime = Math.max(0, element.duration - 0.4); }, { once: true });
    element.addEventListener('seeked', done, { once: true });
    element.preload = 'auto';
    element.load();
  }));
  await page.waitForFunction(() => document.querySelector('video').readyState >= 2);
  await page.mouse.move(0, viewport.height - 1);
  await page.waitForTimeout(1200);
  return page;
}

async function overlay(page, { caption, target }) {
  const box = target ? await target.boundingBox() : null;
  await page.evaluate(({ caption, box, cursor }) => {
    document.querySelectorAll('.demo-overlay').forEach((node) => node.remove());
    const add = (html, style) => {
      const node = document.createElement('div');
      node.className = 'demo-overlay';
      node.innerHTML = html;
      Object.assign(node.style, { position: 'fixed', zIndex: 9999, pointerEvents: 'none' }, style);
      document.body.append(node);
    };
    if (caption) add(caption, { left: '50%', bottom: '18px', transform: 'translateX(-50%)', padding: '9px 18px', borderRadius: '999px', background: 'rgba(17,17,17,.88)', color: '#fff', font: '600 15px/1.2 system-ui, sans-serif', whiteSpace: 'nowrap', boxShadow: '0 4px 18px rgba(0,0,0,.25)' });
    if (box) {
      const x = box.x + Math.min(box.width / 2, 40);
      const y = box.y + box.height / 2;
      add('', { left: `${x - 16}px`, top: `${y - 16}px`, width: '32px', height: '32px', borderRadius: '50%', background: 'rgba(250,204,21,.45)', border: '2px solid rgba(202,138,4,.9)' });
      add(cursor, { left: `${x - 4}px`, top: `${y - 2}px` });
    }
  }, { caption, box, cursor: CURSOR });
}

export async function capture(dashboard, out) {
  const scratch = join(here, '.demo', 'frames');
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const theme of ['light', 'dark']) {
      const page = await openDashboard(browser, dashboard, theme, { width: 1440, height: 900 });
      await page.screenshot({ path: join(out, `dashboard-${theme}.png`) });
      await page.close();
    }

    const page = await openDashboard(browser, dashboard, 'light', { width: 1200, height: 760 });
    const frames = [];
    const frame = async (seconds, options) => {
      await overlay(page, options);
      const path = join(scratch, `${String(frames.length).padStart(2, '0')}.png`);
      await page.screenshot({ path });
      frames.push({ path, seconds });
    };
    const card = page.locator('article.scn').first();
    const failedStep = card.locator('.cp__more').last();
    const details = card.locator('.cp-err__more').first();
    const causeTab = card.getByRole('tab', { name: /Likely cause/ });
    const toggle = page.getByRole('button', { name: 'Dark mode' });

    await frame(3.2, { caption: 'Each step in plain words, the failure in one sentence' });
    await frame(1.1, { caption: 'Click a step to see its Playwright code', target: failedStep.locator('summary') });
    await failedStep.locator('summary').click();
    await frame(2.6, { caption: 'Click a step to see its Playwright code', target: failedStep.locator('summary') });
    await frame(1.1, { caption: 'Show details opens the full error', target: details });
    await details.click();
    await frame(2.8, { caption: 'Show details opens the full error', target: details });
    await causeTab.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.querySelector('article.scn .tabs')?.scrollIntoView({ block: 'start' }));
    await frame(1.1, { caption: 'Likely cause: a hypothesis with file, line and one check', target: causeTab });
    await causeTab.click();
    await frame(3.4, { caption: 'Likely cause: a hypothesis with file, line and one check', target: causeTab });
    await page.evaluate(() => document.querySelector('article.scn')?.scrollIntoView({ block: 'start' }));
    await frame(1.1, { caption: "Light and dark mode, in your team's colours", target: toggle });
    await toggle.click();
    await page.waitForTimeout(200);
    await frame(3.4, { caption: "Light and dark mode, in your team's colours", target: toggle });
    await page.close();

    const list = join(scratch, 'frames.txt');
    writeFileSync(list, `${frames.map(({ path, seconds }) => `file '${path.replaceAll('\\', '/')}'\nduration ${seconds}`).join('\n')}\nfile '${frames.at(-1).path.replaceAll('\\', '/')}'\n`);
    const ffmpeg = (...args) => {
      const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...args], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr || result.error?.message}`);
    };
    ffmpeg('-vf', 'fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=none:diff_mode=rectangle', join(out, 'dashboard-demo.gif'));
    ffmpeg('-vf', 'fps=30,scale=1600:-2:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-tune', 'stillimage', join(here, '.demo', 'dashboard-demo.mp4'));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  rmSync(join(here, '.demo'), { recursive: true, force: true });
  const built = buildDashboard();
  try {
    await capture(built.dashboard, resolve(here, '..'));
  } finally {
    built.cleanup();
  }
  console.log('Wrote docs/assets/dashboard-light.png, dashboard-dark.png, dashboard-demo.gif and docs/assets/src/.demo/dashboard-demo.mp4');
}
