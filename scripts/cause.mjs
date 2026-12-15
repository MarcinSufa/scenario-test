import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceDir, loadProfile, specNameOf, withDashboardLock, withSpecLock } from './lib/context.mjs';
import { validateCause, withCause } from './lib/cause.mjs';
import { assertEvidenceSpec, readEvidence, writeEvidence } from './lib/evidence.mjs';
import { appTree } from './lib/snapshot.mjs';

const USAGE = 'Usage: node scripts/cause.mjs --spec <spec-path> < cause.json';

export async function main(argv = process.argv.slice(2), env = process.env) {
  try {
    if (argv.length !== 2 || argv[0] !== '--spec' || !argv[1]) throw new Error(USAGE);
    const spec = argv[1].replaceAll('\\', '/');
    const cwd = process.cwd();
    const { profile } = loadProfile(cwd, env);
    const dir = evidenceDir(cwd, specNameOf(spec, profile), env);
    assertEvidenceSpec(dir, spec);
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    await withSpecLock(dir, spec, async () => {
      const evidence = readEvidence(dir);
      if (!evidence?.red) throw new Error('A red run is required before writing a likely cause');
      const valid = validateCause(input, { tests: evidence.red.tests, cwd });
      const writtenAfterFix = Boolean(evidence.red.appSnapshot) && appTree({ cwd, profile }) !== evidence.red.appSnapshot;
      const cause = { ...valid, commit: evidence.red.commit ?? null, date: new Date().toISOString(), ...(writtenAfterFix ? { writtenAfterFix } : {}) };
      const dashboard = evidence.red.dashboard && existsSync(evidence.red.dashboard) ? evidence.red.dashboard : null;
      const persist = () => {
        const html = dashboard ? withCause(readFileSync(dashboard, 'utf8'), cause) : null;
        evidence.red.causes = [...(evidence.red.causes ?? []).filter((item) => !(item.test === cause.test && item.project === cause.project)), cause];
        const evidenceFile = writeEvidence(dir, evidence);
        if (html) writeFileSync(dashboard, html, 'utf8');
        return evidenceFile;
      };
      const evidenceFile = dashboard ? await withDashboardLock(dashboard, persist) : persist();
      process.stdout.write(`${JSON.stringify({ evidenceFile, dashboard, writtenAfterFix })}\n`);
    });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(resolve(process.argv[1] ?? '')).href) await main();
