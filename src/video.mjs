// @ts-check
/**
 * CLI of the video task.
 *   node src/video.mjs prs                 lists PRs with the video label and no video for their head SHA
 *   node src/video.mjs record <run.json>   records, encodes, writes result.json next to it in outDir
 *   node src/video.mjs publish <result.json>   uploads GIF and MP4, posts one comment
 * VQA_DRY_RUN=1 on publish writes out/<runId>/video-comment.md and calls nothing.
 * VQA_FORCE=1 on publish posts even if a video report for this head SHA exists.
 * Token: BROWSERHAND_TOKEN or BROWSERHAND_TOKEN_FILE.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient, loadToken } from './browserhand.mjs';
import { loadConfig } from './config.mjs';
import { assertTargetRepo, assetUrl, ensureAssetBranch, ghApi, listLabeledPrs, postComment, putAsset } from './github.mjs';
import { runRecording } from './video-record.mjs';
import { hasVideoMarker, planVideoPrs, renderVideoComment } from './video-report.mjs';
import { validateVideoInput } from './video-spec.mjs';

/** @typedef {import('../types/video.d.ts').VideoResult} VideoResult */

async function prs() {
  const config = await loadConfig();
  const label = config.videoLabel ?? 'visual-qa-video';
  /** @type {any[]} */
  const todo = [];
  /** @type {any[]} */
  const skipped = [];
  for (const repo of config.repos) {
    const listed = await listLabeledPrs(repo, label);
    const plan = await planVideoPrs(listed, async (pr) => {
      /** @type {any[]} */
      const comments = await ghApi(`/repos/${repo}/issues/${pr.number}/comments?per_page=100`, { paginate: true });
      return hasVideoMarker(comments, pr.headSha);
    });
    for (const p of listed) if (plan.todo.some((t) => t.number === p.number)) todo.push({ repo, ...p });
    for (const s of plan.skipped) skipped.push({ repo, ...s });
  }
  console.log(JSON.stringify({ todo: todo.slice(0, config.maxPrsPerRun), deferred: Math.max(0, todo.length - config.maxPrsPerRun), skipped }, null, 2));
}

/** @param {string} file */
async function record(file) {
  const config = await loadConfig();
  const input = validateVideoInput(JSON.parse(await readFile(file, 'utf8')));
  const client = createClient({ baseUrl: input.browserhandUrl, token: await loadToken() });
  const result = await runRecording(input, { client, config });
  const out = path.join(input.outDir, 'result.json');
  await writeFile(out, JSON.stringify(result, null, 2));
  console.log(`record ${result.status}: ${result.captured} captured, ${result.frames} unique frames, ${result.captureFps.toFixed(1)} captures per second (${result.overlap ? 'two overlapping requests' : 'one request at a time'}, one loop alone about ${result.singleLoopFps.toFixed(1)})`);
  console.log(`latency avg ${result.latencyAvgS.toFixed(2)} s, duration ${result.durationS.toFixed(1)} s, gif ${result.sizesMb.gif} MB, mp4 ${result.sizesMb.mp4} MB`);
  console.log(result.burnedIn ? 'captions burned in' : 'captions not burned in (ffmpeg build lacks drawtext)');
  console.log(`Wrote ${out}`);
}

/** @param {string} file */
async function publish(file) {
  const config = await loadConfig();
  /** @type {VideoResult} */
  const result = JSON.parse(await readFile(file, 'utf8'));
  const { repo, prNumber, runId, headSha } = result.input;
  const dir = `video/pr-${prNumber}/${runId}`;
  const gifPath = `${dir}/flow.gif`;
  const mp4Path = `${dir}/flow.mp4`;
  result.assetUrls = {
    gif: assetUrl(repo, config.assetBranch, gifPath),
    mp4: assetUrl(repo, config.assetBranch, mp4Path),
  };
  result.publishedAt = new Date().toISOString();

  if (process.env.VQA_DRY_RUN === '1') {
    const d = path.join('out', runId);
    await mkdir(d, { recursive: true });
    const out = path.join(d, 'video-comment.md');
    await writeFile(out, renderVideoComment(result));
    console.log(`dry run: wrote ${out}`);
    return;
  }

  assertTargetRepo(repo, config);
  if (process.env.VQA_FORCE !== '1') {
    /** @type {any[]} */
    const comments = await ghApi(`/repos/${repo}/issues/${prNumber}/comments?per_page=100`, { paginate: true });
    if (hasVideoMarker(comments, headSha)) {
      console.log(`a video for ${headSha.slice(0, 7)} already exists on #${prNumber}, nothing posted`);
      return;
    }
  }
  if (result.status !== 'failed') {
    await ensureAssetBranch(repo, config.assetBranch);
    // one file at a time, parallel PUTs to one branch conflict
    await putAsset(repo, config.assetBranch, gifPath, await readFile(result.files.gif), `visualqa: ${runId} flow.gif`);
    await putAsset(repo, config.assetBranch, mp4Path, await readFile(result.files.mp4), `visualqa: ${runId} flow.mp4`);
  } else {
    result.assetUrls = undefined;
  }
  const url = await postComment(repo, prNumber, renderVideoComment(result));
  console.log(`posted ${url || `comment on #${prNumber}`}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, file] = process.argv.slice(2);
  const job = cmd === 'prs' ? prs() : cmd === 'record' && file ? record(file) : cmd === 'publish' && file ? publish(file) : null;
  if (!job) {
    console.error('usage: node src/video.mjs prs | record <run.json> | publish <result.json>');
    process.exit(1);
  }
  job.catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
