import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const TYPES = { '.webm': 'video/webm', '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.zip': 'application/zip' };
const REFERENCE = /\b(src|href|data-src)="(media\/[^"]+)"/g;

export function mediaType(file) {
  return TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
}

export function mediaFile(dashboardDir, ref) {
  const dir = resolve(dashboardDir);
  const file = resolve(dir, ref);
  if (!file.startsWith(join(dir, 'media') + sep)) throw new Error(`${ref} points outside the dashboard media folder`);
  return file;
}

// Runs before the page's own script, so the dashboard only ever sees blob: URLs. A file:// page cannot
// open a blob: link as a page, so links to an embedded file download it under its own name.
const RESTORE = `<script>(function(){
  window.scenarioTestScriptsRan=true;
  var files=JSON.parse(document.getElementById('scenario-test-media').textContent), urls={};
  function url(ref){
    if(!urls[ref]){var b=atob(files[ref].data),a=new Uint8Array(b.length);for(var i=0;i<b.length;i++)a[i]=b.charCodeAt(i);urls[ref]=URL.createObjectURL(new Blob([a],{type:files[ref].type}))}
    return urls[ref];
  }
  ['src','href','data-src'].forEach(function(attr){
    document.querySelectorAll('[data-embedded-'+attr+']').forEach(function(el){
      var ref=el.getAttribute('data-embedded-'+attr);
      el.setAttribute(attr,url(ref));
      if(attr==='href')el.setAttribute('download',ref.split('/').pop());
    });
  });
})()</script>`;

const PLAYER = `<script>${readFileSync(new URL('./lib/canvas-video.js', import.meta.url), 'utf8')}</script>`;

// GitHub's pull request artifact viewer inserts the page as markup, so no <script> tag in it runs, but inline
// event handlers do. When the image fails to load, this re-creates the scripts in page order, unless they ran.
const BOOT = `<img hidden alt="" src="data:," onerror="if(!window.scenarioTestScriptsRan){window.scenarioTestScriptsRan=true;Array.prototype.forEach.call(document.querySelectorAll('script'),function(old){if(old.type&&old.type!=='text/javascript')return;var s=document.createElement('script');s.textContent=old.textContent;old.replaceWith(s)});document.dispatchEvent(new Event('DOMContentLoaded'))}">`;

export function singleFile(dashboardDir) {
  const dir = resolve(dashboardDir);
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  const files = {};
  const missing = [];
  let lastReference = -1;
  const page = html.replace(REFERENCE, (match, attr, ref, offset) => {
    const file = mediaFile(dir, ref);
    if (!existsSync(file)) missing.push(ref);
    else files[ref] ??= { type: mediaType(file), data: readFileSync(file).toString('base64') };
    lastReference = offset;
    return `data-embedded-${attr}="${ref}"`;
  });
  if (missing.length) throw new Error(`missing media, no report written: ${missing.join(', ')}`);
  const payload = `<script type="application/json" id="scenario-test-media">${JSON.stringify(files)}</script>\n${RESTORE}\n${PLAYER}\n`;
  const at = [page.indexOf('<script', lastReference), page.lastIndexOf('</body>')].find((i) => i > lastReference) ?? page.length;
  const withMedia = page.slice(0, at) + payload + page.slice(at);
  const bodyEnd = withMedia.lastIndexOf('</body>');
  return bodyEnd < 0 ? withMedia + BOOT : withMedia.slice(0, bodyEnd) + BOOT + withMedia.slice(bodyEnd);
}

export function main(argv = process.argv.slice(2)) {
  const [dir, flag, target] = argv;
  if (!dir || (flag !== undefined && (flag !== '--out' || !target))) {
    console.error('Usage: node scripts/single-file.mjs <dashboard dir> [--out <file.html>]');
    return 2;
  }
  try {
    const html = singleFile(dir);
    const out = resolve(target ?? join(dir, 'report.html'));
    writeFileSync(out, html);
    console.log(`${out} (${Math.round(statSync(out).size / 1024)} KB)`);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
