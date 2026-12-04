// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markerFor } from '../src/github.mjs';
import { BrowserhandError } from '../src/browserhand.mjs';
import { collectFrames, encode } from '../src/video-record.mjs';
import { hasVideoMarker, planVideoPrs, renderVideoComment, videoMarkerFor } from '../src/video-report.mjs';
import { buildSpans, cleanFrames, describeStep, frameDurations, paceFor, timelineLines, validateVideoInput, videoSteps } from '../src/video-spec.mjs';

const step = (/** @type {any} */ o) => ({ id: 's', ...o });

test('describeStep gives plain captions', () => {
  assert.equal(describeStep(step({ action: 'open', path: '/' })), 'Open /');
  assert.equal(describeStep(step({ action: 'click', target: { role: 'button', name: 'Settings' } })), 'Click Settings');
  assert.equal(describeStep(step({ action: 'check', target: { role: 'checkbox', name: '' } })), 'Tick checkbox');
  assert.equal(describeStep(step({ action: 'type', text: 'Milk', target: { role: 'textbox', name: 'Add' } })), 'Type "Milk" into Add');
  assert.equal(describeStep(step({ action: 'wait', waitForText: 'Export ready' })), 'Wait for "Export ready"');
  assert.equal(describeStep(step({ action: 'wait', waitMs: 1500 })), 'Wait 1.5 s');
  assert.equal(describeStep(step({ action: 'press', key: 'Enter' })), 'Press Enter');
});

test('videoSteps prefers the walkthrough, falls back to compare, takes the after target', () => {
  const walk = videoSteps(/** @type {any} */ ({
    setup: [step({ id: 'u', action: 'open', path: '/' })],
    compare: [step({ id: 'c', action: 'click', target: { role: 'button', name: 'X' } })],
    walkthrough: [step({ id: 'w', action: 'click', caption: 'My caption', target: { role: 'button', name: 'Y' } })],
  }));
  assert.equal(walk.section, 'walkthrough');
  assert.equal(walk.setup.length, 1);
  assert.deepEqual(walk.steps.map((s) => s.caption), ['My caption']);

  const cmp = videoSteps(/** @type {any} */ ({
    setup: [],
    compare: [step({ id: 'c', action: 'click', target: { before: { role: 'button', name: 'Add' }, after: { role: 'button', name: 'New' } } })],
    walkthrough: [],
  }));
  assert.equal(cmp.section, 'compare');
  assert.equal(cmp.steps[0].caption, 'Click New');
});

test('frame durations hold the first and last frame and use real gaps', () => {
  const d = frameDurations([{ t: 0 }, { t: 0.5 }, { t: 0.7 }], 1.5, 2.5);
  assert.deepEqual(d.map((x) => +x.toFixed(2)), [2, 0.2, 2.5]);
  assert.deepEqual(frameDurations([]), []);
});

test('caption spans merge repeats and the timeline is numbered', () => {
  const frames = [{ caption: 'A' }, { caption: 'A' }, { caption: 'B' }, { caption: 'A' }];
  const spans = buildSpans(frames, [1, 1, 2, 3]);
  assert.deepEqual(spans.map((s) => [s.n, s.text, s.start, s.end]), [[1, 'A', 0, 2], [2, 'B', 2, 4], [3, 'A', 4, 7]]);
  assert.deepEqual(timelineLines(spans), ['1. 0.0 s to 2.0 s: A', '2. 2.0 s to 4.0 s: B', '3. 4.0 s to 7.0 s: A']);
});

test('paceFor reads config and scales with videoPace', () => {
  const cfg = /** @type {any} */ ({ videoPauseBeforeMs: 500, videoPauseAfterMs: 1000, videoEndHoldMs: 2000 });
  assert.deepEqual(paceFor(cfg, {}), { beforeMs: 500, afterMs: 1000, endHoldS: 2 });
  assert.equal(paceFor(cfg, { videoPace: 'slow' }).afterMs, 1600);
  assert.equal(paceFor(cfg, { videoPace: 'fast' }).beforeMs, 250);
  assert.deepEqual(paceFor(/** @type {any} */ ({}), {}), { beforeMs: 500, afterMs: 1000, endHoldS: 2 });
});

test('cleanFrames orders by time, caps the rate, drops identical frames, keeps the last', () => {
  const a = Buffer.from('a');
  const b = Buffer.from('b');
  const frames = [
    { t: 0.5, buf: b },
    { t: 0, buf: a },
    { t: 0.03, buf: a },
    { t: 0.2, buf: a },
    { t: 0.52, buf: Buffer.from('c') },
  ];
  const out = cleanFrames(frames, 10);
  assert.deepEqual(out.map((f) => f.t), [0, 0.5, 0.52].filter((t) => t !== 0.5));
  assert.equal(out[out.length - 1].t, 0.52);
});

test('markers: the two tasks never see each other', () => {
  assert.equal(videoMarkerFor('abc'), '[visualqa-video]: # "run sha=abc"');
  const shotComment = { body: `${markerFor('abc')}\n\nreport` };
  const videoComment = { body: `${videoMarkerFor('abc')}\n\nreport` };
  assert.equal(hasVideoMarker([shotComment], 'abc'), false);
  assert.equal(hasVideoMarker([videoComment], 'abc'), true);
  assert.equal(hasVideoMarker([videoComment], 'other'), false);
  assert.ok(!videoComment.body.includes(markerFor('abc')));
});

test('planVideoPrs splits todo and skipped', async () => {
  const prs = [
    { number: 1, headSha: 'a', fork: false },
    { number: 2, headSha: 'b', fork: false },
    { number: 3, headSha: 'c', fork: true },
  ];
  const plan = await planVideoPrs(prs, async (pr) => pr.number === 2);
  assert.deepEqual(plan.todo.map((p) => p.number), [1]);
  assert.deepEqual(plan.skipped.map((p) => p.number), [2, 3]);
});

/** @returns {any} */
function sampleResult() {
  return {
    input: { runId: 'pr4-abcdef1', repo: 'simfrisk/simple-todo-app', prNumber: 4, headRef: 'demo/x', headSha: 'abcdef1234567890', appName: 'vqav4', appUrl: 'https://secret-app.example.test', spec: { source: 'agent-written' }, outDir: '/tmp/x' },
    status: 'ok', frames: 14, fps: 1.2, captured: 40, captureFps: 4.5, singleLoopFps: 2.4, overlap: true, latencyAvgS: 0.3, durationS: 21.5, burnedIn: false,
    sizesMb: { gif: 1.2, mp4: 0.3 },
    assetUrls: { gif: 'https://github.com/simfrisk/simple-todo-app/raw/visualqa-assets/video/pr-4/pr4-abcdef1/flow.gif', mp4: 'https://github.com/simfrisk/simple-todo-app/raw/visualqa-assets/video/pr-4/pr4-abcdef1/flow.mp4' },
    captions: [{ n: 1, text: 'Open /', start: 0, end: 2.5 }, { n: 2, text: 'Click Settings', start: 2.5, end: 5 }],
    agentNotes: ['Frame 3 shows the progress bar half full.'], notes: ['Step w2 failed (no element).'],
  };
}

test('renderVideoComment: marker first, gif inline, timeline, honest notes, no app URL', () => {
  const out = renderVideoComment(sampleResult());
  assert.equal(out.split('\n')[0], '[visualqa-video]: # "run sha=abcdef1234567890"');
  assert.match(out, /### Visual QA video for #4 at abcdef1/);
  assert.match(out, /<img src="https:\/\/github\.com\/simfrisk\/simple-todo-app\/raw\/visualqa-assets\/video\/pr-4\/pr4-abcdef1\/flow\.gif" alt="Recorded UI flow" width="800">/);
  assert.match(out, /\[MP4 version\]\(https:\/\/github\.com\/[^)]+flow\.mp4\)/);
  assert.match(out, /^1\. 0\.0 s to 2\.5 s: Open \/$/m);
  assert.match(out, /No visualqa block in this PR, the agent wrote the steps from the diff\./);
  assert.match(out, /Captions not burned in \(ffmpeg build lacks drawtext\)\./);
  assert.match(out, /- Frame 3 shows the progress bar half full\./);
  assert.match(out, /- Step w2 failed/);
  assert.match(out, /App: vqav4, branch `demo\/x`/);
  assert.match(out, /Frames: 40 captured \(14 unique\), about 4\.5 captures per second \(two overlapping requests, one loop alone would give about 2\.4, overlap raised the rate\)/);
  assert.match(out, /Real Chromium screenshots via Browserhand, stitched into a flipbook\. Unchanged frames are held, not repeated\./);
  assert.doesNotMatch(out, /not a screen capture/);
  assert.doesNotMatch(out, /secret-app/);
});

test('renderVideoComment: pr-description source and burned captions drop those lines; failed run has no image', () => {
  const r = sampleResult();
  r.input.spec.source = 'pr-description';
  r.burnedIn = true;
  const out = renderVideoComment(r);
  assert.doesNotMatch(out, /No visualqa block/);
  assert.doesNotMatch(out, /not burned in/);
  assert.match(out, /^1\. /m);
  const f = sampleResult();
  f.status = 'failed';
  f.assetUrls = undefined;
  assert.doesNotMatch(renderVideoComment(f), /<img/);
});

test('validateVideoInput checks the shape and fills the viewport', () => {
  const good = { runId: 'pr4-abc', repo: 'a/b', prNumber: 4, headRef: 'h', headSha: 'abc', appName: 'vqav4', appUrl: 'https://x.test', browserhandUrl: 'https://y.test', outDir: '/tmp/o', spec: { walkthrough: [step({ action: 'open', path: '/' })] } };
  const v = validateVideoInput(structuredClone(good));
  assert.deepEqual(v.spec.viewport, { width: 1280, height: 800 });
  assert.throws(() => validateVideoInput({ ...good, spec: { walkthrough: [] } }), /no walkthrough or compare/);
  assert.throws(() => validateVideoInput({ ...good, appUrl: 'nope' }), /appUrl/);
  assert.throws(() => validateVideoInput({ ...good, spec: { walkthrough: [{ id: 'a', action: 'fly' }] } }), /unknown action/);
});

/** @param {{ failSecond?: boolean }} [o] */
function fakeClient(o = {}) {
  let inFlight = 0;
  let n = 0;
  const calls = /** @type {string[]} */ ([]);
  return {
    calls,
    createSession: async () => ({ sessionId: 'sid' }),
    navigate: async () => { calls.push('navigate'); },
    snapshot: async () => ({ nodes: [{ ref: 'e1', role: 'button', name: 'Go' }] }),
    hover: async () => { calls.push('hover'); },
    click: async () => { calls.push('click'); await new Promise((r) => setTimeout(r, 5)); },
    type: async () => {},
    press: async () => {},
    wait: async () => { calls.push('wait'); await new Promise((r) => setTimeout(r, 20)); },
    screenshot: async () => {
      inFlight += 1;
      try {
        if (o.failSecond && inFlight > 1) throw new BrowserhandError('http_500', 'busy', 500);
        await new Promise((r) => setTimeout(r, 25));
        return Buffer.from(`frame${n++}`);
      } finally {
        inFlight -= 1;
      }
    },
    logs: async () => [],
    closeSession: async () => { calls.push('close'); },
  };
}

const runInput = /** @type {any} */ ({
  appUrl: 'https://x.test',
  spec: { viewport: { width: 1280, height: 800 }, setup: [step({ id: 'u', action: 'open', path: '/' })], compare: [], walkthrough: [
    step({ id: 'w1', action: 'open', path: '/' }),
    step({ id: 'w2', action: 'click', target: { role: 'button', name: 'Go' } }),
    step({ id: 'w3', action: 'wait', waitForText: 'done' }),
    step({ id: 'w4', action: 'shot', shot: 'viewport', caption: 'Done' }),
  ] },
});

test('collectFrames records frames with captions in step order and closes the session', async () => {
  const client = fakeClient();
  const r = await collectFrames(runInput, { client: /** @type {any} */ (client), pace: { beforeMs: 150, afterMs: 250 }, overlap: true });
  assert.ok(r.frames.length >= 6, `got ${r.frames.length}`);
  const order = [...new Set(r.frames.map((f) => f.caption))];
  assert.deepEqual(order, ['Open /', 'Click Go', 'Wait for "done"', 'Done']);
  for (let i = 1; i < r.frames.length; i++) assert.ok(r.frames[i].t >= r.frames[i - 1].t);
  assert.equal(client.calls.at(-1), 'close');
  const click = client.calls.indexOf('click');
  assert.equal(client.calls[click - 1], 'hover', 'a click is preceded by a hover');
  assert.ok(r.captured >= r.frames.length);
  assert.ok(r.captureSpanS > 0);
  assert.equal(r.failedSteps, 0);
});

test('collectFrames falls back to one loop when overlapping requests fail', async () => {
  const client = fakeClient({ failSecond: true });
  const r = await collectFrames(runInput, { client: /** @type {any} */ (client), pace: { beforeMs: 150, afterMs: 250 }, overlap: true });
  assert.equal(r.overlapUsed, false);
  assert.ok(r.notes.some((n) => /fell back to one loop/.test(n)));
  assert.ok(r.frames.length >= 4);
});

test('collectFrames notes a failed step and keeps going', async () => {
  const client = fakeClient();
  const bad = structuredClone(runInput);
  bad.spec.walkthrough[1].target = { role: 'button', name: 'Nope' };
  const r = await collectFrames(bad, { client: /** @type {any} */ (client), pace: { beforeMs: 10, afterMs: 10 }, overlap: false });
  assert.equal(r.failedSteps, 1);
  assert.ok(r.notes.some((n) => /Step w2 failed/.test(n)));
  assert.equal(r.overlapUsed, false);
});

test('encode makes mp4 and gif, with or without drawtext', async () => {
  const ffmpeg = String(/** @type {any} */ (await import('ffmpeg-static')).default);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vqv-'));
  const png = path.join(dir, 'src.png');
  execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=640x400', '-frames:v', '1', png]);
  const buf = readFileSync(png);
  for (const drawtext of [false, true]) {
    const out = path.join(dir, `out-${drawtext}`);
    const frames = [0, 0.3, 0.6, 0.9].map((t, i) => ({ file: '', t, caption: i < 2 ? 'First' : 'Second', buf }));
    const enc = await encode(frames, out, { ffmpeg, drawtext, endHoldS: 1 });
    assert.ok(existsSync(enc.mp4) && existsSync(enc.gif));
    assert.equal(readFileSync(enc.mp4).subarray(4, 8).toString(), 'ftyp');
    assert.equal(readFileSync(enc.gif).subarray(0, 3).toString(), 'GIF');
    assert.equal(enc.burnedIn, drawtext);
    assert.deepEqual(enc.spans.map((s) => s.text), ['First', 'Second']);
    assert.ok(readdirSync(path.join(out, 'frames')).includes('list.txt'));
  }
});

test('a failed hover is noted once and the click still happens', async () => {
  const client = fakeClient();
  client.hover = async () => { throw new BrowserhandError('http_500', 'no hover', 500); };
  const r = await collectFrames(runInput, { client: /** @type {any} */ (client), pace: { beforeMs: 50, afterMs: 50 }, overlap: false });
  assert.ok(client.calls.includes('click'));
  assert.equal(r.notes.filter((n) => /Hover before w2 failed/.test(n)).length, 1);
  assert.equal(r.failedSteps, 0);
});

test('overlap verdict says when it did not help', () => {
  const r = sampleResult();
  r.captureFps = 2.4;
  assert.match(renderVideoComment(r), /overlap did not raise the rate/);
});
