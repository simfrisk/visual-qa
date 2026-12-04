// @ts-check
/**
 * CLI: node src/publish.mjs <result.json[#key]>
 * Uploads the PNGs to the asset branch, then posts one PR comment.
 * VQA_DRY_RUN=1 writes out/<runId>/comment.md and calls nothing.
 * VQA_FORCE=1 posts even if a report for this head SHA exists.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { assertTargetRepo, assetUrl, ensureAssetBranch, hasReport, postComment, putAsset } from './github.mjs';
import { renderComment } from './report.mjs';

/** @typedef {import('../types/index.d.ts').RunResult} RunResult */

/** @param {string} p */
const base = (p) => path.basename(p);

/** @param {string} file */
async function main(file) {
  const config = await loadConfig();
  // a file may be a bare RunResult or a wrapper of several, picked with `file#key`
  const [filePath, key] = file.split('#');
  /** @type {any} */
  let parsed = JSON.parse(await readFile(filePath, 'utf8'));
  if (!parsed.input) {
    if (!key || !parsed[key]) throw new Error(`${filePath} holds several results, pick one: ${Object.keys(parsed).join(', ')} (use file#key)`);
    parsed = parsed[key];
  }
  /** @type {RunResult} */
  const result = parsed;
  const { repo, prNumber, runId, headSha } = result.input;
  const dry = process.env.VQA_DRY_RUN === '1';

  for (const shot of result.shots) {
    shot.assetPath = `pr-${prNumber}/${runId}/${base(shot.file)}`;
    shot.assetUrl = assetUrl(repo, config.assetBranch, shot.assetPath);
  }

  result.publishedAt = new Date().toISOString();

  if (dry) {
    const dir = path.join('out', runId);
    await mkdir(dir, { recursive: true });
    const out = path.join(dir, 'comment.md');
    await writeFile(out, renderComment(result));
    console.log(`dry run: wrote ${out}`);
    return;
  }

  assertTargetRepo(repo, config);
  if (process.env.VQA_FORCE !== '1' && (await hasReport(repo, prNumber, headSha))) {
    console.log(`a report for ${headSha.slice(0, 7)} already exists on #${prNumber}, nothing posted`);
    return;
  }

  const uploads = result.shots.filter((s) => s.ok);
  if (uploads.length > 0) await ensureAssetBranch(repo, config.assetBranch);
  for (const shot of result.shots) {
    if (!shot.ok) continue;
    try {
      const bytes = await readFile(shot.file);
      await putAsset(repo, config.assetBranch, /** @type {string} */ (shot.assetPath), bytes, `visualqa: ${runId} ${base(shot.file)}`);
    } catch (e) {
      shot.ok = false;
      shot.error = `upload failed: ${e instanceof Error ? e.message.slice(0, 120) : 'unknown'}`;
    }
  }
  if (result.status === 'ok' && result.shots.some((s) => !s.ok)) result.status = 'partial';

  const url = await postComment(repo, prNumber, renderComment(result));
  console.log(`posted ${url || `comment on #${prNumber}`}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node src/publish.mjs <result.json>');
    process.exit(1);
  }
  main(file).catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
