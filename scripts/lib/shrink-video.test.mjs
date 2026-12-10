import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { shrinkVideo, videoShrinker } from './shrink-video.mjs';

const dir = mkdtempSync(join(tmpdir(), 'shrink-video-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

function recordingLike(name) {
  const file = join(dir, name);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=800x450:rate=25:duration=4', '-c:v', 'libvpx', '-b:v', '2M', '-deadline', 'realtime', '-cpu-used', '8', file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

function seconds(file) {
  return Number(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).stdout.toString().trim());
}

test('a recording is re-encoded in place smaller, at the same length, with no temp file left', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  const file = recordingLike('video-1.webm');
  const before = statSync(file).size;
  const length = seconds(file);
  const r = shrinkVideo(file);
  assert.equal(r.shrunk, true, r.reason);
  assert.equal(r.before, before);
  assert.equal(r.after, statSync(file).size);
  assert.ok(r.after < before / 2, `${r.after} is not under half of ${before}`);
  assert.ok(Math.abs(seconds(file) - length) < 0.5);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== 'video-1.webm'), []);
});

test('without ffmpeg the recording stays as it was and the reason names ffmpeg', () => {
  const file = join(dir, 'kept.webm');
  writeFileSync(file, 'not really a video');
  const r = shrinkVideo(file, { ffmpeg: join(dir, 'no-such-ffmpeg') });
  assert.equal(r.shrunk, false);
  assert.match(r.reason, /ffmpeg/);
  assert.equal(statSync(file).size, 'not really a video'.length);
});

test('a file ffmpeg cannot read is kept and leaves no temp file', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  const sub = mkdtempSync(join(dir, 'bad-'));
  const file = join(sub, 'video-1.webm');
  writeFileSync(file, 'not really a video');
  const r = shrinkVideo(file);
  assert.equal(r.shrunk, false);
  assert.equal(statSync(file).size, 'not really a video'.length);
  assert.deepEqual(readdirSync(sub), ['video-1.webm']);
});

test('an encode over the time limit is stopped, kept as it was, and the reason says it took too long', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  const sub = mkdtempSync(join(dir, 'slow-'));
  const file = recordingLike(join(basename(sub), 'video-1.webm'));
  const before = statSync(file).size;
  const r = shrinkVideo(file, { timeoutMs: 1 });
  assert.equal(r.shrunk, false);
  assert.equal(r.stopped, true);
  assert.match(r.reason, /longer than/);
  assert.doesNotMatch(r.reason, /could not start/);
  assert.equal(statSync(file).size, before);
  assert.deepEqual(readdirSync(sub), ['video-1.webm']);
});

test('after ffmpeg is missing or too slow once, later videos are kept without another try', () => {
  const shrink = videoShrinker({ ffmpeg: join(dir, 'no-such-ffmpeg') });
  const first = join(dir, 'first.webm');
  const second = join(dir, 'second.webm');
  writeFileSync(first, 'one');
  writeFileSync(second, 'two');
  assert.match(shrink(first).reason, /could not start/);
  const r = shrink(second);
  assert.equal(r.shrunk, false);
  assert.match(r.reason, /^not tried: an earlier video failed \(ffmpeg could not start/);
});

test('a file ffmpeg cannot read does not stop the next video from being shrunk', { skip: !hasFfmpeg && 'ffmpeg not on PATH' }, () => {
  const sub = mkdtempSync(join(dir, 'mixed-'));
  const bad = join(sub, 'bad.webm');
  writeFileSync(bad, 'not really a video');
  const shrink = videoShrinker();
  assert.equal(shrink(bad).shrunk, false);
  const good = recordingLike(join(basename(sub), 'good.webm'));
  assert.equal(shrink(good).shrunk, true);
});
