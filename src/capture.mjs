// @ts-check
/**
 * CLI: node src/capture.mjs <run.json>
 * Drives real Chromium sessions on Browserhand, writes PNGs and result.json to outDir.
 * Token: BROWSERHAND_TOKEN or BROWSERHAND_TOKEN_FILE (see browserhand.mjs).
 * Keeps going after a failed step. status is 'failed' only if a side could not open at all.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserhandError, createClient, loadToken } from './browserhand.mjs';
import { loadConfig } from './config.mjs';
import { pickTarget, resolveTarget } from './resolve.mjs';

/** @typedef {import('../types/index.d.ts').RunInput} RunInput */
/** @typedef {import('../types/index.d.ts').RunResult} RunResult */
/** @typedef {import('../types/index.d.ts').CaptureStep} CaptureStep */
/** @typedef {import('../types/index.d.ts').CaptureSpec} CaptureSpec */
/** @typedef {import('../types/index.d.ts').Shot} Shot */
/** @typedef {import('../types/index.d.ts').Side} Side */
/** @typedef {import('../types/index.d.ts').Config} Config */
/** @typedef {import('./browserhand.mjs').BrowserhandClient} BrowserhandClient */

const SETTLE_MS = 400;
const ACTIONS = ['open', 'click', 'type', 'check', 'press', 'wait', 'shot'];

/** @param {number} ms */
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Check run.json shape and fill the default viewport. Throws a plain Error naming the problem.
 * @param {any} input
 * @param {Config} config
 * @returns {RunInput}
 */
export function validateRunInput(input, config) {
  const fail = (/** @type {string} */ m) => {
    throw new Error(`run.json: ${m}`);
  };
  if (!input || typeof input !== 'object') fail('not an object');
  for (const k of ['runId', 'repo', 'baseRef', 'headRef', 'baseSha', 'headSha', 'beforeUrl', 'afterUrl', 'browserhandUrl', 'outDir']) {
    if (typeof input[k] !== 'string' || !input[k]) fail(`${k} must be a non-empty string`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(input.runId)) fail('runId may only hold letters, digits, dot, dash, underscore');
  if (!Number.isInteger(input.prNumber)) fail('prNumber must be a whole number');
  for (const k of ['beforeUrl', 'afterUrl', 'browserhandUrl']) {
    if (!/^https?:\/\//.test(input[k])) fail(`${k} must be an http(s) URL`);
  }
  const spec = input.spec;
  if (!spec || typeof spec !== 'object') fail('spec is missing');
  if (!['before-after', 'walkthrough', 'both'].includes(spec.mode)) fail('spec.mode must be before-after, walkthrough or both');
  spec.version = 1;
  spec.viewport = spec.viewport ?? config.defaultViewport;
  for (const sec of ['setup', 'compare', 'walkthrough']) {
    spec[sec] = spec[sec] ?? [];
    if (!Array.isArray(spec[sec])) fail(`spec.${sec} must be a list`);
    for (const s of spec[sec]) {
      if (!s || typeof s.id !== 'string' || !s.id) fail(`a step in ${sec} has no id`);
      if (!ACTIONS.includes(s.action)) fail(`step ${s.id}: unknown action "${s.action}"`);
      if (s.shot && !s.caption) fail(`step ${s.id}: a step with shot needs a caption`);
      if (s.shot === 'element' && !s.target) fail(`step ${s.id}: shot element needs a target`);
    }
  }
  return input;
}

/**
 * Decide which shots fit under the cap. A compare shot costs a pair when both sides run.
 * @param {CaptureSpec} spec
 * @param {number} max
 * @returns {{ allowed: Set<string>, dropped: number }}
 */
export function planShots(spec, max) {
  const allowed = new Set();
  let used = 0;
  let dropped = 0;
  /** @type {Array<['compare' | 'walkthrough', number]>} */
  const sections = [];
  if (spec.mode !== 'walkthrough') sections.push(['compare', 2]);
  if (spec.mode !== 'before-after') sections.push(['walkthrough', 1]);
  for (const [sec, cost] of sections) {
    for (const s of spec[sec]) {
      if (!(s.shot || s.action === 'shot')) continue;
      if (used + cost <= max) {
        allowed.add(`${sec}:${s.id}`);
        used += cost;
      } else dropped += 1;
    }
  }
  return { allowed, dropped };
}

/** @param {unknown} e */
function errText(e) {
  if (e instanceof BrowserhandError) return `${e.code}: ${e.message}`;
  if (e instanceof Error) return e.message.slice(0, 300);
  return String(e).slice(0, 300);
}

/** @param {string} id */
const safeId = (id) => id.replace(/[^A-Za-z0-9_-]/g, '_');

/**
 * Run the capture. The client is injected so tests need no network.
 * @param {RunInput} input
 * @param {{ client: BrowserhandClient, config: Config, sleep?: (ms: number) => Promise<void> }} deps
 * @returns {Promise<RunResult>}
 */
export async function runCapture(input, deps) {
  const { client, config } = deps;
  const sleep = deps.sleep ?? realSleep;
  const startedAt = new Date().toISOString();
  const spec = input.spec;
  const { allowed, dropped } = planShots(spec, config.maxShotsPerPr ?? 12);
  /** @type {Shot[]} */
  const shots = [];
  /** @type {{ side: Side, text: string }[]} */
  const consoleErrors = [];
  /** @type {string[]} */
  const notes = [];
  if (dropped > 0) notes.push(`Capture limit reached: ${dropped} shot(s) in the spec were dropped.`);
  let sideFailed = false;

  await mkdir(input.outDir, { recursive: true });

  /**
   * @param {Side} side
   * @param {string} baseUrl
   * @param {Array<'setup' | 'compare' | 'walkthrough'>} sections
   */
  async function runSide(side, baseUrl, sections) {
    /** @type {string | undefined} */
    let sessionId;
    let opened = false;
    try {
      try {
        sessionId = (await client.createSession(spec.viewport)).sessionId;
      } catch (e) {
        notes.push(`Could not start a browser session for the ${side} side (${errText(e)}).`);
        sideFailed = true;
        return;
      }
      const sid = sessionId;
      /** @type {Record<string, number>} */
      const order = { compare: 0, walkthrough: 0 };

      /** @param {CaptureStep} step @param {'compare' | 'walkthrough'} section */
      async function takeShot(step, section, /** @type {string | undefined} */ priorError) {
        const kind = step.shot ?? 'viewport';
        order[section] += 1;
        const file = path.join(input.outDir, `${section}-${safeId(step.id)}-${side}.png`);
        /** @type {Shot} */
        const shot = { stepId: step.id, side, section, order: order[section], file, caption: step.caption ?? step.id, ok: true };
        try {
          await sleep(SETTLE_MS);
          /** @type {{ fullPage?: boolean, ref?: string }} */
          const o = {};
          if (priorError) {
            // step failed: fall back to a plain viewport shot so there is something to look at
          } else if (kind === 'fullPage') o.fullPage = true;
          else if (kind === 'element') {
            const snap = await client.snapshot(sid);
            o.ref = resolveTarget(pickTarget(step.target, side), snap.nodes).ref;
          }
          await writeFile(file, await client.screenshot(sid, o));
          if (priorError) {
            shot.ok = false;
            shot.error = priorError;
          }
        } catch (e) {
          shot.ok = false;
          shot.error = priorError ?? errText(e);
        }
        shots.push(shot);
      }

      /** @param {CaptureStep} step */
      async function act(step) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            if (step.action === 'open') {
              await client.navigate(sid, new URL(step.path ?? '/', baseUrl).toString());
              opened = true;
            } else if (step.action === 'click' || step.action === 'check' || step.action === 'type') {
              const snap = await client.snapshot(sid);
              const { ref } = resolveTarget(pickTarget(step.target, side), snap.nodes);
              if (step.action === 'type') await client.type(sid, ref, step.text ?? '', step.submit);
              else await client.click(sid, ref);
            } else if (step.action === 'press') {
              await client.press(sid, step.key ?? 'Enter');
            } else if (step.action === 'wait') {
              if (typeof step.waitMs === 'number') await sleep(step.waitMs);
            }
            if (step.waitForText) await client.wait(sid, step.waitForText);
            return;
          } catch (e) {
            const stale = e instanceof BrowserhandError && e.code === 'stale_ref';
            if (stale && attempt === 0) continue;
            throw e;
          }
        }
      }

      for (const section of sections) {
        for (const step of spec[section]) {
          const wantsShot = allowed.has(`${section}:${step.id}`);
          /** @type {string | undefined} */
          let error;
          try {
            await act(step);
          } catch (e) {
            error = errText(e);
          }
          if (section !== 'setup' && wantsShot) await takeShot(step, section, error);
          else if (error) notes.push(`Step ${step.id} failed on the ${side} side (${error}).`);
        }
      }

      if (!opened) {
        sideFailed = true;
        notes.push(`The ${side} app never opened in the browser.`);
      }
      try {
        const logs = await client.logs(sid);
        const entries = Array.isArray(logs) ? logs : (logs?.entries ?? logs?.logs ?? []);
        const seen = new Set();
        for (const l of entries) {
          const level = String(l?.level ?? l?.type ?? '').toLowerCase();
          if (level !== 'error') continue;
          const text = String(l?.text ?? l?.message ?? '').slice(0, 300);
          if (text && !seen.has(text)) {
            seen.add(text);
            consoleErrors.push({ side, text });
          }
        }
      } catch {
        // console logs are a bonus, not a reason to fail the run
      }
    } finally {
      if (sessionId) {
        try {
          await client.closeSession(sessionId);
        } catch {
          // the idle timeout frees the slot anyway
        }
      }
    }
  }

  if (spec.mode !== 'walkthrough') await runSide('before', input.beforeUrl, ['setup', 'compare']);
  await runSide('after', input.afterUrl, [
    'setup',
    ...(spec.mode === 'walkthrough' ? [] : /** @type {const} */ (['compare'])),
    ...(spec.mode === 'before-after' ? [] : /** @type {const} */ (['walkthrough'])),
  ]);

  const { browserhandUrl: _drop, ...safeInput } = input;
  const anyBad = shots.some((s) => !s.ok) || shots.length === 0;
  return {
    input: safeInput,
    startedAt,
    finishedAt: new Date().toISOString(),
    shots,
    consoleErrors,
    agentNotes: notes,
    status: sideFailed ? 'failed' : anyBad ? 'partial' : 'ok',
  };
}

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node src/capture.mjs <run.json>');
    process.exit(1);
  }
  const config = await loadConfig();
  const input = validateRunInput(JSON.parse(await readFile(file, 'utf8')), config);
  const token = await loadToken();
  const client = createClient({ baseUrl: input.browserhandUrl, token });
  const result = await runCapture(input, { client, config });
  const out = path.join(input.outDir, 'result.json');
  await writeFile(out, JSON.stringify(result, null, 2));
  const bad = result.shots.filter((s) => !s.ok).length;
  console.log(`capture ${result.status}: ${result.shots.length} shot(s), ${bad} failed. Wrote ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    // BrowserhandError messages are already token-free
    console.error(errText(e));
    process.exit(1);
  });
}
