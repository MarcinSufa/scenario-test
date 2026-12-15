import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withDashboardLock } from './lib/context.mjs';
import { listSteps, validateNotes, withNotes } from './lib/notes.mjs';

const USAGE = 'Usage: node scripts/describe.mjs list --dashboard <index.html>\n       node scripts/describe.mjs write --dashboard <index.html> < notes.json';

function dashboardFile(argv) {
  if (argv.length !== 3 || !['list', 'write'].includes(argv[0]) || argv[1] !== '--dashboard' || !argv[2]) throw new Error(USAGE);
  const file = resolve(argv[2]);
  if (basename(file) !== 'index.html' || !existsSync(file) || !statSync(file).isFile()) throw new Error(`${argv[2]} is not a dashboard index.html`);
  return file;
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const file = dashboardFile(argv);
    if (argv[0] === 'list') {
      process.stdout.write(`${JSON.stringify(listSteps(readFileSync(file, 'utf8')), null, 2)}\n`);
      return;
    }
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const notes = await withDashboardLock(file, () => {
      const html = readFileSync(file, 'utf8');
      const valid = validateNotes(input, html);
      writeFileSync(file, withNotes(html, valid), 'utf8');
      return valid;
    });
    process.stdout.write(`${JSON.stringify({ dashboard: file, tests: notes.length, steps: notes.reduce((sum, n) => sum + n.steps.length, 0), failures: notes.reduce((sum, n) => sum + n.failures.length, 0) })}\n`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) await main();
