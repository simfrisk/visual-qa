// @ts-check
/**
 * The marker and the PR comment of the video task. The marker differs from the
 * screenshot task's, so neither task treats the other's comment as its own report.
 */
import { timelineLines } from './video-spec.mjs';

/** @typedef {import('../types/video.d.ts').VideoResult} VideoResult */

/** The hidden marker line the video report starts with. @param {string} headSha */
export const videoMarkerFor = (headSha) => `[visualqa-video]: # "run sha=${headSha}"`;

/**
 * True when a video report for this head SHA exists among the comments.
 * @param {Array<{ body?: string | null }>} comments
 * @param {string} headSha
 */
export function hasVideoMarker(comments, headSha) {
  const marker = videoMarkerFor(headSha);
  return comments.some((c) => String(c.body ?? '').includes(marker));
}

/**
 * Split labeled PRs into todo and skipped for the video task.
 * @param {Array<{ number: number, headSha: string, fork: boolean }>} prs
 * @param {(pr: { number: number, headSha: string }) => Promise<boolean>} hasReport
 */
export async function planVideoPrs(prs, hasReport) {
  const todo = [];
  const skipped = [];
  for (const pr of prs) {
    if (pr.fork) skipped.push({ number: pr.number, reason: 'fork PR, My Apps can only deploy a branch of the repo itself' });
    else if (await hasReport(pr)) skipped.push({ number: pr.number, reason: 'already has a video for this head SHA' });
    else todo.push(pr);
  }
  return { todo, skipped };
}

/** @param {number} n */
const mb = (n) => `${n.toFixed(2)} MB`;

/**
 * Render the whole comment. result.assetUrls must be set by publish.
 * @param {VideoResult} result
 * @returns {string}
 */
export function renderVideoComment(result) {
  const i = result.input;
  const sha7 = i.headSha.slice(0, 7);
  const urls = result.assetUrls;
  /** @type {string[]} */
  const out = [videoMarkerFor(i.headSha), '', `### Visual QA video for #${i.prNumber} at ${sha7}`, ''];

  if (result.status === 'failed' || !urls) {
    out.push(`Status: ${result.status}. No video was produced.`, '');
  } else {
    out.push(`<img src="${urls.gif}" alt="Recorded UI flow" width="800">`, '', `[MP4 version](${urls.mp4})`, '');
  }

  if (i.spec.source === 'agent-written') {
    out.push('No visualqa block in this PR, the agent wrote the steps from the diff.', '');
  }

  if (result.captions.length > 0) {
    out.push('#### What happens', '', ...timelineLines(result.captions), '');
    if (!result.burnedIn) out.push('Captions not burned in (ffmpeg build lacks drawtext).', '');
  }

  if (result.agentNotes.length > 0 || result.notes.length > 0) {
    out.push('#### Agent check', '');
    for (const n of [...result.agentNotes, ...result.notes]) out.push(`- ${n}`);
    out.push('');
  }

  out.push(
    '#### Run details',
    '',
    `- App: ${i.appName}, branch \`${i.headRef}\``,
    `- Frames: ${result.frames}, about ${result.fps.toFixed(1)} fps while recording (${result.overlap ? 'two overlapping requests' : 'one request at a time'})`,
    `- Duration: ${result.durationS.toFixed(1)} s`,
    `- GIF ${mb(result.sizesMb.gif)}, MP4 ${mb(result.sizesMb.mp4)}`,
    `- Status: ${result.status}`,
    '',
    'Real Chromium recording via Browserhand, a frame every ~0.2 s, not a screen capture.',
    '',
  );
  return out.join('\n');
}
