// @ts-check
/**
 * Pure parts of the video task: turn a CaptureSpec into the steps to record,
 * give every frame its real duration, and fold frames into a caption timeline.
 */
import { pickTarget } from './resolve.mjs';

/** @typedef {import('../types/index.d.ts').CaptureSpec} CaptureSpec */
/** @typedef {import('../types/index.d.ts').CaptureStep} CaptureStep */
/** @typedef {import('../types/video.d.ts').VideoStep} VideoStep */
/** @typedef {import('../types/video.d.ts').FrameMeta} FrameMeta */
/** @typedef {import('../types/video.d.ts').CaptionSpan} CaptionSpan */

/** Seconds the first frame is held. */
export const HOLD_S = 1.5;
/** Default seconds the last frame is held. */
export const END_HOLD_S = 2.5;
/** Highest frame rate kept, so two overlapping screenshot loops cannot flood the video. */
export const MAX_FPS = 10;
/** A frame is never shown shorter than this, in seconds. */
export const MIN_FRAME_S = 0.04;

/**
 * A short plain caption for a step that has none, such as "Click Settings".
 * @param {CaptureStep} step
 * @returns {string}
 */
export function describeStep(step) {
  /** @param {string} fallback */
  const label = (fallback) => {
    try {
      const t = pickTarget(step.target, 'after');
      return t.name || t.role;
    } catch {
      return fallback;
    }
  };
  switch (step.action) {
    case 'open':
      return `Open ${step.path ?? '/'}`;
    case 'click':
      return `Click ${label('the element')}`;
    case 'check':
      return `Tick ${label('the checkbox')}`;
    case 'type':
      return step.text ? `Type "${step.text}" into ${label('the field')}` : `Type into ${label('the field')}`;
    case 'press':
      return `Press ${step.key ?? 'Enter'}`;
    case 'wait':
      if (step.waitForText) return `Wait for "${step.waitForText}"`;
      return typeof step.waitMs === 'number' ? `Wait ${step.waitMs / 1000} s` : 'Wait';
    default:
      return step.caption ?? step.id;
  }
}

/**
 * Pick what to record. The walkthrough if there is one, else the compare steps.
 * Setup steps are returned separately and are not recorded. Targets that differ per
 * side resolve to the after side, which is the PR branch.
 * @param {CaptureSpec} spec
 * @returns {{ section: 'walkthrough' | 'compare', setup: CaptureStep[], steps: VideoStep[] }}
 */
export function videoSteps(spec) {
  const section = (spec.walkthrough ?? []).length > 0 ? 'walkthrough' : 'compare';
  const steps = (spec[section] ?? []).map((step) => ({ step, caption: step.caption ?? describeStep(step) }));
  return { section, setup: spec.setup ?? [], steps };
}

/**
 * How long each frame is shown, in seconds: the gap to the next frame, with a hold
 * on the first and the last frame. Frames must be sorted by time.
 * @param {Pick<FrameMeta, 't'>[]} frames
 * @param {number} [hold] seconds the first frame is held
 * @param {number} [endHold] seconds the last frame is held, default the same as hold
 * @returns {number[]}
 */
export function frameDurations(frames, hold = HOLD_S, endHold = hold) {
  if (frames.length === 0) return [];
  const durs = frames.map((f, i) => (i < frames.length - 1 ? Math.max(MIN_FRAME_S, frames[i + 1].t - f.t) : 0));
  durs[0] += hold;
  durs[durs.length - 1] = endHold;
  return durs;
}

/**
 * Fold consecutive frames with the same caption into numbered spans on the video clock.
 * @param {Pick<FrameMeta, 'caption'>[]} frames
 * @param {number[]} durs
 * @returns {CaptionSpan[]}
 */
export function buildSpans(frames, durs) {
  /** @type {CaptionSpan[]} */
  const spans = [];
  let at = 0;
  frames.forEach((f, i) => {
    const last = spans[spans.length - 1];
    if (last && last.text === f.caption) last.end = at + durs[i];
    else spans.push({ n: spans.length + 1, text: f.caption, start: at, end: at + durs[i] });
    at += durs[i];
  });
  return spans.map((s) => ({ ...s, start: round2(s.start), end: round2(s.end) }));
}

/** @param {number} n */
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * The numbered timeline as markdown lines: "1. 0.0 s to 4.8 s: Open /".
 * @param {CaptionSpan[]} spans
 * @returns {string[]}
 */
export function timelineLines(spans) {
  return spans.map((s, i) => `${i + 1}. ${s.start.toFixed(1)} s to ${s.end.toFixed(1)} s: ${s.text}`);
}

/**
 * Check a run input. Throws a plain Error naming the problem.
 * @param {any} input
 * @returns {import('../types/video.d.ts').VideoRunInput}
 */
export function validateVideoInput(input) {
  const fail = (/** @type {string} */ m) => {
    throw new Error(`run.json: ${m}`);
  };
  if (!input || typeof input !== 'object') fail('not an object');
  for (const k of ['runId', 'repo', 'headRef', 'headSha', 'appName', 'appUrl', 'browserhandUrl', 'outDir']) {
    if (typeof input[k] !== 'string' || !input[k]) fail(`${k} must be a non-empty string`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(input.runId)) fail('runId may only hold letters, digits, dot, dash, underscore');
  if (!Number.isInteger(input.prNumber)) fail('prNumber must be a whole number');
  for (const k of ['appUrl', 'browserhandUrl']) if (!/^https?:\/\//.test(input[k])) fail(`${k} must be an http(s) URL`);
  const spec = input.spec;
  if (!spec || typeof spec !== 'object') fail('spec is missing');
  spec.version = 1;
  spec.viewport = spec.viewport ?? { width: 1280, height: 800 };
  const actions = ['open', 'click', 'type', 'check', 'press', 'wait', 'shot'];
  for (const sec of ['setup', 'compare', 'walkthrough']) {
    spec[sec] = spec[sec] ?? [];
    if (!Array.isArray(spec[sec])) fail(`spec.${sec} must be a list`);
    for (const s of spec[sec]) {
      if (!s || typeof s.id !== 'string' || !s.id) fail(`a step in ${sec} has no id`);
      if (!actions.includes(s.action)) fail(`step ${s.id}: unknown action "${s.action}"`);
    }
  }
  if (spec.walkthrough.length === 0 && spec.compare.length === 0) fail('spec has no walkthrough or compare steps to record');
  return input;
}

const PACE_FACTOR = { slow: 1.6, normal: 1, fast: 0.5 };

/**
 * Pauses around each action, from config and the optional spec.videoPace.
 * @param {import('../types/index.d.ts').Config} config
 * @param {Pick<CaptureSpec, 'videoPace'>} spec
 * @returns {{ beforeMs: number, afterMs: number, endHoldS: number }}
 */
export function paceFor(config, spec) {
  const f = PACE_FACTOR[spec.videoPace ?? 'normal'] ?? 1;
  return {
    beforeMs: Math.round((config.videoPauseBeforeMs ?? 800) * f),
    afterMs: Math.round((config.videoPauseAfterMs ?? 1500) * f),
    endHoldS: (config.videoEndHoldMs ?? END_HOLD_S * 1000) / 1000,
  };
}

/**
 * Put frames in midpoint order and drop the ones that add nothing: a frame closer
 * than 1/maxFps to the one before it, or byte-identical to it (the earlier frame
 * then simply stays on screen longer). Overlapping screenshot loops make both common.
 * @template {{ t: number, buf?: Buffer }} F
 * @param {F[]} frames
 * @param {number} [maxFps]
 * @returns {F[]}
 */
export function cleanFrames(frames, maxFps = MAX_FPS) {
  const minGap = 1 / maxFps;
  const sorted = [...frames].sort((a, b) => a.t - b.t);
  /** @type {F[]} */
  const kept = [];
  for (const f of sorted) {
    const prev = kept[kept.length - 1];
    if (prev && f.t - prev.t < minGap) continue;
    if (prev && prev.buf && f.buf && prev.buf.equals(f.buf)) continue;
    kept.push(f);
  }
  const last = sorted[sorted.length - 1];
  if (last && kept[kept.length - 1] !== last) kept[kept.length - 1] = last;
  return kept;
}
