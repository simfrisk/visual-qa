// @ts-check
/**
 * Records the steps of a spec as a flipbook through Browserhand: a screenshot loop
 * runs while the steps run, every frame gets a time stamp, then ffmpeg stitches the
 * frames with their real durations into an MP4 and a GIF.
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserhandError } from './browserhand.mjs';
import { pickTarget, resolveTarget } from './resolve.mjs';
import { buildSpans, cleanFrames, frameDurations, HOLD_S, paceFor, videoSteps } from './video-spec.mjs';

/** @typedef {import('../types/video.d.ts').VideoRunInput} VideoRunInput */
/** @typedef {import('../types/video.d.ts').FrameMeta} FrameMeta */
/** @typedef {import('../types/video.d.ts').VideoResult} VideoResult */
/** @typedef {import('../types/index.d.ts').CaptureStep} CaptureStep */
/** @typedef {import('./browserhand.mjs').BrowserhandClient} BrowserhandClient */

const FONT = fileURLToPath(new URL('../fonts/DejaVuSans-Bold.ttf', import.meta.url));
const MAX_GIF_BYTES = 8 * 1024 * 1024;
/** Stop running steps after this many seconds, well inside the Browserhand session limit. */
export const MAX_RECORD_S = 100;
/** An action slower than this with a second screenshot loop running makes the loop stand down. */
const SLOW_ACTION_S = 4;

/** @param {number} ms */
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {unknown} e */
function errText(e) {
  if (e instanceof BrowserhandError) return `${e.code}: ${e.message}`;
  if (e instanceof Error) return e.message.slice(0, 300);
  return String(e).slice(0, 300);
}

/**
 * Drive the spec and collect frames. The client is injected so tests need no network.
 * @param {VideoRunInput} input
 * @param {{ client: BrowserhandClient, sleep?: (ms: number) => Promise<void>, now?: () => number,
 *   pace?: { beforeMs: number, afterMs: number }, overlap?: boolean }} deps
 * @returns {Promise<{ frames: Array<FrameMeta & { buf: Buffer }>, latencies: number[], notes: string[], section: 'walkthrough' | 'compare', failedSteps: number, opened: boolean, overlapUsed: boolean, captured: number, captureSpanS: number }>}
 */
export async function collectFrames(input, deps) {
  const { client } = deps;
  const sleep = deps.sleep ?? realSleep;
  const clock = deps.now ?? (() => Date.now() / 1000);
  const t0 = clock();
  const now = () => clock() - t0;
  const { section, setup, steps } = videoSteps(input.spec);
  const pace = deps.pace ?? { beforeMs: 500, afterMs: 1000 };

  /** @type {Array<FrameMeta & { buf: Buffer }>} */
  const frames = [];
  /** @type {number[]} */
  const latencies = [];
  /** @type {string[]} */
  const notes = [];
  let failedSteps = 0;
  let opened = false;
  let caption = steps[0]?.caption ?? '';
  let looping = false;
  let overlapUsed = false;
  let secondStandDown = false;

  const { sessionId } = await client.createSession(input.spec.viewport);
  const sid = sessionId;

  async function shot() {
    const a = now();
    const buf = await client.screenshot(sid);
    const b = now();
    latencies.push(b - a);
    frames.push({ file: '', t: (a + b) / 2, caption, buf });
  }

  /** @param {boolean} second the staggered second loop, which stands down on trouble */
  async function loop(second) {
    while (looping && !(second && secondStandDown)) {
      try {
        await shot();
      } catch (e) {
        if (!looping) break;
        if (second) {
          secondStandDown = true;
          notes.push(`Overlapping screenshot requests failed (${errText(e)}), fell back to one loop.`);
          break;
        }
        if (e instanceof BrowserhandError && (e.code === 'unauthorized' || e.status === 404)) break;
        await sleep(300);
      }
    }
  }

  /**
   * Run one step. When recorded, a click, check or type first hovers the target and then
   * pauses, so the hover style is on screen before the press. A failed hover is only noted.
   * @param {CaptureStep} step
   * @param {boolean} [recorded]
   */
  async function act(step, recorded = false) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (step.action === 'open') {
          await client.navigate(sid, new URL(step.path ?? '/', input.appUrl).toString());
          opened = true;
        } else if (step.action === 'click' || step.action === 'check' || step.action === 'type') {
          const snap = await client.snapshot(sid);
          const { ref } = resolveTarget(pickTarget(step.target, 'after'), snap.nodes);
          if (recorded) {
            try {
              await client.hover(sid, ref);
            } catch (e) {
              const note = `Hover before ${step.id} failed (${errText(e)}), clicked without it.`;
              if (!notes.includes(note)) notes.push(note);
            }
            await sleep(pace.beforeMs);
          }
          if (step.action === 'type') await client.type(sid, ref, step.text ?? '', step.submit);
          else await client.click(sid, ref);
        } else if (step.action === 'press') {
          await client.press(sid, step.key ?? 'Enter');
        } else if (step.action === 'wait') {
          if (typeof step.waitMs === 'number') await sleep(step.waitMs);
        }
        if (step.waitForText) await client.wait(sid, step.waitForText, 30000);
        return;
      } catch (e) {
        const stale = e instanceof BrowserhandError && e.code === 'stale_ref';
        if (stale && attempt === 0) continue;
        throw e;
      }
    }
  }

  try {
    // setup runs first and is not recorded
    for (const step of setup) {
      try {
        await act(step);
      } catch (e) {
        notes.push(`Setup step ${step.id} failed (${errText(e)}).`);
      }
    }

    // leading open steps run before the loop so the first frame is not a blank page
    let from = 0;
    while (from < steps.length && steps[from].step.action === 'open') {
      caption = steps[from].caption;
      try {
        await act(steps[from].step);
      } catch (e) {
        failedSteps += 1;
        notes.push(`Step ${steps[from].step.id} failed (${errText(e)}).`);
      }
      from += 1;
    }
    if (!opened && !setup.some((s) => s.action === 'open')) {
      notes.push('The app never opened in the browser.');
    }

    caption = steps[from > 0 ? from - 1 : 0]?.caption ?? caption;
    await shot();
    looping = true;
    const firstLatency = latencies[0] ?? 0.4;
    const loops = [loop(false)];
    if (deps.overlap !== false) {
      overlapUsed = true;
      // start the second loop half a request later so the two are staggered
      loops.push((async () => { await sleep(Math.round((firstLatency * 1000) / 2)); await loop(true); })());
    }

    for (let i = from; i < steps.length; i++) {
      if (now() > MAX_RECORD_S) {
        notes.push(`Recording stopped after ${MAX_RECORD_S} s, ${steps.length - i} step(s) were not run.`);
        break;
      }
      const { step, caption: c } = steps[i];
      caption = c;
      const plain = step.action === 'wait' || step.action === 'shot';
      const targeted = step.action === 'click' || step.action === 'check' || step.action === 'type';
      const started = now();
      try {
        // the caption covers the step including its pauses, a shot step is only a caption marker
        if (!plain && !targeted) await sleep(pace.beforeMs);
        await act(step, true);
        await sleep(pace.afterMs);
        if (overlapUsed && !secondStandDown && !plain && !step.waitForText && now() - started - (pace.beforeMs + pace.afterMs) / 1000 > SLOW_ACTION_S) {
          secondStandDown = true;
          notes.push('An action was slow with overlapping screenshot requests, fell back to one loop.');
        }
      } catch (e) {
        failedSteps += 1;
        notes.push(`Step ${step.id} failed (${errText(e)}).`);
      }
    }
    await sleep(500);
    looping = false;
    await Promise.all(loops);
    await shot();
  } finally {
    looping = false;
    try {
      await client.closeSession(sid);
    } catch {
      // the idle timeout frees the slot anyway
    }
  }
  frames.sort((a, b) => a.t - b.t);
  const captured = frames.length;
  const captureSpanS = captured > 1 ? frames[captured - 1].t - frames[0].t : 0;
  const kept = cleanFrames(frames);
  return { frames: kept, latencies, notes, section, failedSteps, opened, overlapUsed: overlapUsed && !secondStandDown, captured, captureSpanS };
}

/**
 * Does this ffmpeg build have a filter?
 * @param {string} ffmpeg @param {string} name
 */
function hasFilter(ffmpeg, name) {
  const out = spawnSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout ?? '';
  return new RegExp(`\\b${name}\\b`).test(out);
}

/**
 * Stitch frames into flow.mp4 and flow.gif in outDir. Writes captions only when the
 * ffmpeg build has drawtext, and says which.
 * @param {Array<FrameMeta & { buf: Buffer }>} frames
 * @param {string} outDir
 * @param {{ ffmpeg?: string, drawtext?: boolean, endHoldS?: number }} [opts]
 */
export async function encode(frames, outDir, opts = {}) {
  const ffmpeg = opts.ffmpeg ?? String(/** @type {any} */ (await import('ffmpeg-static')).default);
  const framesDir = path.join(outDir, 'frames');
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });

  const endHoldS = opts.endHoldS ?? 2.5;
  const durs = frameDurations(frames, HOLD_S, endHoldS);
  const spans = buildSpans(frames, durs);
  const lines = [];
  frames.forEach((f, i) => {
    const name = `f${String(i).padStart(4, '0')}.png`;
    f.file = name;
    writeFileSync(path.join(framesDir, name), f.buf);
    lines.push(`file '${name}'`, `duration ${durs[i].toFixed(3)}`);
  });
  lines.push(`file 'f${String(frames.length - 1).padStart(4, '0')}.png'`);
  writeFileSync(path.join(framesDir, 'list.txt'), lines.join('\n') + '\n');

  const burnedIn = opts.drawtext ?? (!process.env.VQA_NO_DRAWTEXT && hasFilter(ffmpeg, 'drawtext'));
  const filters = ['scale=1280:-2'];
  if (burnedIn) {
    spans.forEach((s) => {
      const tf = path.join(framesDir, `cap${s.n}.txt`);
      writeFileSync(tf, s.text);
      filters.push(
        `drawtext=fontfile=${FONT}:textfile=${tf}:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.8:boxborderw=14:x=(w-text_w)/2:y=h-text_h-30:enable='between(t,${s.start.toFixed(3)},${s.end.toFixed(3)})'`,
      );
    });
  }
  const run = (/** @type {string[]} */ a) => execFileSync(ffmpeg, ['-y', '-loglevel', 'error', ...a]);
  const input = ['-f', 'concat', '-safe', '0', '-i', path.join(framesDir, 'list.txt')];
  const mp4 = path.join(outDir, 'flow.mp4');
  const gif = path.join(outDir, 'flow.gif');
  run([...input, '-vf', `${filters.join(',')},fps=25,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p`, '-c:v', 'libx264', '-movflags', '+faststart', mp4]);

  const total = durs.reduce((a, b) => a + b, 0);
  const recSeconds = Math.max(0.1, total - HOLD_S - endHoldS);
  const fps = Math.max(2, Math.min(12, Math.round(frames.length / recSeconds)));
  for (const [f, w] of [[fps, 800], [fps, 640], [Math.max(2, fps - 2), 560], [3, 480]]) {
    run([...input, '-vf', `${filters.join(',')},fps=${f},scale=${w}:-1:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, '-loop', '0', gif]);
    if (statSync(gif).size <= MAX_GIF_BYTES) break;
  }
  const toMb = (/** @type {string} */ f) => Math.round((statSync(f).size / 1024 / 1024) * 100) / 100;
  return { mp4, gif, burnedIn, spans, durationS: total, recSeconds, sizesMb: { mp4: toMb(mp4), gif: toMb(gif) } };
}

/**
 * Record, encode and describe a run. Writes result.json (never holding the Browserhand URL).
 * @param {VideoRunInput} input
 * @param {{ client: BrowserhandClient, config: import('../types/index.d.ts').Config, sleep?: (ms: number) => Promise<void>, now?: () => number }} deps
 * @returns {Promise<VideoResult>}
 */
export async function runRecording(input, deps) {
  const startedAt = new Date().toISOString();
  mkdirSync(input.outDir, { recursive: true });
  const pace = paceFor(deps.config, input.spec);
  const col = await collectFrames(input, { ...deps, pace, overlap: deps.config.videoOverlap !== false });
  const { browserhandUrl: _drop, ...safeInput } = input;
  const base = {
    input: safeInput,
    startedAt,
    section: col.section,
    notes: col.notes,
    agentNotes: [],
  };
  if (col.frames.length < 2 || !col.opened && col.failedSteps > 0) {
    return { ...base, finishedAt: new Date().toISOString(), frames: col.frames.length, fps: 0, captured: col.captured, captureFps: 0, singleLoopFps: 0, overlap: false, latencyAvgS: 0, durationS: 0, burnedIn: false, files: { gif: '', mp4: '' }, sizesMb: { gif: 0, mp4: 0 }, captions: [], status: 'failed' };
  }
  const enc = await encode(col.frames, input.outDir, { endHoldS: pace.endHoldS });
  const recSeconds = enc.recSeconds;
  const fps = col.frames.length / recSeconds;
  const lat = col.latencies.length ? col.latencies.reduce((a, b) => a + b, 0) / col.latencies.length : 0;
  return {
    ...base,
    finishedAt: new Date().toISOString(),
    frames: col.frames.length,
    fps,
    captured: col.captured,
    captureFps: col.captureSpanS > 0 ? col.captured / col.captureSpanS : 0,
    singleLoopFps: lat > 0 ? 1 / lat : 0,
    overlap: col.overlapUsed,
    latencyAvgS: lat,
    durationS: enc.durationS,
    burnedIn: enc.burnedIn,
    files: { gif: enc.gif, mp4: enc.mp4 },
    sizesMb: enc.sizesMb,
    captions: enc.spans,
    status: col.failedSteps > 0 ? 'partial' : 'ok',
  };
}
