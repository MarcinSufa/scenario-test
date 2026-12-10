import { spawnSync } from 'node:child_process';
import { renameSync, rmSync, statSync } from 'node:fs';

// Playwright records in real time at fast settings; a screen recording barely moves, so a slower
// encode at 10 fps keeps the text readable at about a tenth of the size (one 4768 KB recording became 427 KB).
const ARGS = ['-r', '10', '-c:v', 'libvpx-vp9', '-crf', '40', '-b:v', '0', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-an'];

export function shrinkVideo(file, { ffmpeg = process.env.SCENARIO_TEST_FFMPEG || 'ffmpeg', timeoutMs = 120_000 } = {}) {
  const before = statSync(file).size;
  const temp = file.replace(/(\.\w+)?$/, '.shrinking.webm');
  const r = spawnSync(ffmpeg, ['-v', 'error', '-y', '-i', file, ...ARGS, temp], { timeout: timeoutMs });
  if (r.error?.code === 'ETIMEDOUT') {
    rmSync(temp, { force: true });
    return { shrunk: false, before, stopped: true, reason: `ffmpeg took longer than ${timeoutMs / 1000} s and was stopped` };
  }
  if (r.error) {
    rmSync(temp, { force: true });
    return { shrunk: false, before, stopped: true, reason: `ffmpeg could not start (${r.error.code ?? r.error.message})` };
  }
  if (r.status !== 0) {
    rmSync(temp, { force: true });
    return { shrunk: false, before, reason: `ffmpeg exited ${r.status ?? r.signal}: ${String(r.stderr).trim().split('\n').at(-1)}` };
  }
  const after = statSync(temp).size;
  if (after >= before) {
    rmSync(temp, { force: true });
    return { shrunk: false, before, reason: 'the re-encoded file was not smaller' };
  }
  renameSync(temp, file);
  return { shrunk: true, before, after };
}

// A missing or too slow ffmpeg would cost every later video the same wait, so one such failure ends the tries.
export function videoShrinker(options) {
  let failed;
  return (file) => {
    if (failed) return { shrunk: false, before: statSync(file).size, reason: `not tried: an earlier video failed (${failed})` };
    const r = shrinkVideo(file, options);
    if (r.stopped) failed = r.reason;
    return r;
  };
}
