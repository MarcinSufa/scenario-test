import { chromium } from '@playwright/test';
import { pathToFileURL } from 'node:url';
const [src, outBase, sel = '#frame'] = process.argv.slice(2);
const b = await chromium.launch();
for (const theme of ['light', 'dark']) {
  const p = await b.newPage({ viewport: { width: 2100, height: 1500 }, deviceScaleFactor: 1 });
  await p.goto(pathToFileURL(src).href + '?theme=' + theme);
  await p.waitForTimeout(300);
  await p.locator(sel).screenshot({ path: `${outBase}-${theme}.png`, omitBackground: true });
  await p.close();
}
await b.close();
