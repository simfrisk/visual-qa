// @ts-check
// Renders a RunResult into the markdown PR comment. Pure function, no I/O,
// zero runtime dependencies. Layout is fixed by the blueprint (section 7).

/** @typedef {import('../types/index.d.ts').RunResult} RunResult */
/** @typedef {import('../types/index.d.ts').Shot} Shot */

const PAIR_WIDTH = 400;
const WALKTHROUGH_WIDTH = 600;
const MAX_CONSOLE_LINES = 5;

/**
 * Remove anything that must never reach a public comment: app URLs,
 * Browserhand URLs, bearer tokens and JWTs. Applied to all free text.
 * @param {unknown} value
 * @param {string[]} secrets exact strings to remove (for example the app URLs of this run)
 * @returns {string}
 */
function scrub(value, secrets) {
  let text = String(value ?? '');
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join('redacted');
  }
  return text
    .replace(/https?:\/\/[^\s"'<>)]*(?:osaas\.io|liivo\.io)[^\s"'<>)]*/gi, 'redacted')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'redacted')
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, 'redacted');
}

/**
 * Make author-controlled text safe as plain text in markdown: no HTML, no
 * links, no table breaks, one line.
 * @param {unknown} value
 * @returns {string}
 */
function escapeText(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/[\\`*_[\]()|~!]/g, (c) => `\\${c}`);
}

/**
 * Escape for use inside a double quoted HTML attribute. A pipe is written as
 * an entity because a raw pipe would split a markdown table cell even inside
 * an attribute.
 * @param {unknown} value
 * @returns {string}
 */
function escapeAttr(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\|/g, '&#124;');
}

/**
 * @param {string} url
 * @returns {boolean}
 */
function isSafeImageUrl(url) {
  return /^https:\/\/[^\s"'<>]+$/.test(url);
}

/**
 * First word of an error such as "navigation_failed: page did not load".
 * @param {string | undefined} error
 * @param {string[]} secrets
 * @returns {string}
 */
function errorCode(error, secrets) {
  const match = scrub(error, secrets).match(/[A-Za-z][A-Za-z0-9_.-]*/);
  return match ? match[0] : 'unknown';
}

/**
 * @param {Shot | undefined} shot
 * @param {string} caption
 * @param {number} width
 * @param {string[]} secrets
 * @returns {string}
 */
function renderImage(shot, caption, width, secrets) {
  if (!shot) return 'screenshot failed: missing';
  const url = shot.assetUrl ?? '';
  if (!shot.ok) return `screenshot failed: ${escapeText(errorCode(shot.error, secrets))}`;
  if (!isSafeImageUrl(url)) return 'screenshot failed: not_uploaded';
  return `<img src="${url}" width="${width}" alt="${escapeAttr(scrub(caption, secrets))}">`;
}

/**
 * @param {string} startedAt
 * @param {string} finishedAt
 * @returns {string}
 */
function formatDuration(startedAt, finishedAt) {
  const ms = Date.parse(finishedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return 'unknown';
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/**
 * @param {RunResult} result
 * @param {string[]} secrets
 * @returns {string}
 */
function statusLine(result, secrets) {
  const shots = result.shots ?? [];
  const failed = shots.filter((s) => !s.ok);
  if (result.status === 'ok') return 'ok';
  if (result.status === 'partial') {
    return `partial (${failed.length} of ${shots.length} shots failed)`;
  }
  const reason = failed.length > 0
    ? errorCode(failed[0].error, secrets)
    : shots.length === 0
      ? 'no screenshots were captured'
      : 'run did not complete';
  return `failed: ${escapeText(reason)}`;
}

/**
 * Group compare shots by step into before/after pairs, in step order.
 * @param {Shot[]} shots
 */
function pairs(shots) {
  /** @type {Map<string, {order: number, before?: Shot, after?: Shot}>} */
  const byStep = new Map();
  for (const shot of shots) {
    if (shot.section !== 'compare') continue;
    const entry = byStep.get(shot.stepId) ?? { order: shot.order };
    entry.order = Math.min(entry.order, shot.order);
    entry[shot.side] = shot;
    byStep.set(shot.stepId, entry);
  }
  return [...byStep.values()].sort((a, b) => a.order - b.order);
}

/**
 * Render the PR comment for one run.
 * @param {RunResult} result
 * @returns {string}
 */
export function renderComment(result) {
  const input = result.input;
  const secrets = [
    /** @type {any} */ (input).beforeUrl,
    /** @type {any} */ (input).afterUrl,
    /** @type {any} */ (input).browserhandUrl,
  ].filter((v) => typeof v === 'string' && v.length > 0);

  const shots = result.shots ?? [];
  const sha = String(input.headSha ?? '');
  const sha7 = escapeText(sha.slice(0, 7));
  const markerSha = sha.replace(/[^0-9a-fA-F]/g, '');
  const lines = [];

  lines.push(`[visualqa]: # "run sha=${markerSha}"`);
  lines.push('');
  lines.push(`### Visual QA for #${Number(input.prNumber)} at ${sha7}`);
  lines.push('');
  lines.push(`Status: ${statusLine(result, secrets)}`);
  lines.push('');
  lines.push('_Automated visual QA report, posted by liivo-cloud[bot]._');
  lines.push('');

  if (input.spec?.source === 'agent-written') {
    lines.push('> No visualqa block in this PR. The agent chose what to show. Check that it covered what matters.');
    lines.push('');
  }

  const compare = pairs(shots);
  if (compare.length > 0) {
    lines.push('#### Before and after');
    lines.push('');
    lines.push('| Step | Before | After |');
    lines.push('| --- | --- | --- |');
    for (const pair of compare) {
      const caption = pair.before?.caption ?? pair.after?.caption ?? '';
      lines.push(
        `| ${escapeText(scrub(caption, secrets))} | ${renderImage(pair.before, caption, PAIR_WIDTH, secrets)} | ${renderImage(pair.after, caption, PAIR_WIDTH, secrets)} |`,
      );
    }
    lines.push('');
  }

  const walkthrough = shots
    .filter((s) => s.section === 'walkthrough')
    .sort((a, b) => a.order - b.order);
  if (walkthrough.length > 0) {
    lines.push('#### Walkthrough');
    lines.push('');
    for (const shot of walkthrough) {
      const n = Number(shot.order);
      const indent = ' '.repeat(String(n).length + 2);
      // Captions often start with their own "1. "; the list number replaces it.
      const caption = scrub(shot.caption, secrets).replace(/^\s*\d+[.)]\s+/, '');
      lines.push(`${n}. ${escapeText(caption)}`);
      lines.push('');
      lines.push(`${indent}${renderImage(shot, caption, WALKTHROUGH_WIDTH, secrets)}`);
      lines.push('');
    }
  }

  if (shots.length === 0) {
    lines.push('No screenshots were captured.');
    lines.push('');
  }

  const notes = (result.agentNotes ?? []).filter((n) => String(n).trim() !== '');
  if (notes.length > 0) {
    lines.push('#### Agent check');
    lines.push('');
    for (const note of notes) lines.push(`- ${escapeText(scrub(note, secrets))}`);
    lines.push('');
  }

  const errors = result.consoleErrors ?? [];
  if (errors.length > 0) {
    lines.push('#### Console errors');
    lines.push('');
    for (const e of errors.slice(0, MAX_CONSOLE_LINES)) {
      lines.push(`- ${escapeText(e.side)}: ${escapeText(scrub(e.text, secrets))}`);
    }
    if (errors.length > MAX_CONSOLE_LINES) {
      lines.push(`- and ${errors.length - MAX_CONSOLE_LINES} more`);
    }
    lines.push('');
  }

  const pr = Number(input.prNumber);
  lines.push('<details>');
  lines.push('<summary>Run details</summary>');
  lines.push('');
  lines.push(`- Before app: vqab${pr} (${escapeText(input.baseRef)} at ${escapeText(String(input.baseSha ?? '').slice(0, 7))})`);
  lines.push(`- After app: vqaa${pr} (${escapeText(input.headRef)} at ${sha7})`);
  lines.push(`- Spec source: ${escapeText(input.spec?.source ?? 'unknown')}`);
  if (input.runStartedAt && result.publishedAt) {
    lines.push(`- Run time: ${formatDuration(input.runStartedAt, result.publishedAt)}`);
  }
  lines.push(`- Capture time: ${formatDuration(result.startedAt, result.finishedAt)}`);
  lines.push('- Screenshots are real Chromium renders via Browserhand, not mock-ups.');
  lines.push('');
  lines.push('</details>');
  lines.push('');

  return lines.join('\n');
}
