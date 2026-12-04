// @ts-check
/**
 * GitHub wrappers over the `gh` CLI (execFile, no shell, no raw token).
 * Writes only ever go to repos listed in config.json, never to visual-qa itself.
 * CLI: node src/github.mjs prs   (lists PRs that still need a report, as JSON)
 */
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';

/** @typedef {import('../types/index.d.ts').Config} Config */

export class GhError extends Error {
  /** @param {string} message @param {number} [status] */
  constructor(message, status) {
    super(message);
    this.name = 'GhError';
    this.status = status;
  }
}

/**
 * @param {string[]} args
 * @param {string} [input]
 * @returns {Promise<string>}
 */
function defaultRunner(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const text = String(stderr || err.message).slice(0, 400);
        const m = /HTTP (\d{3})/.exec(text);
        reject(new GhError(`gh failed: ${text}`, m ? Number(m[1]) : undefined));
      } else resolve(stdout);
    });
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

/** @type {(args: string[], input?: string) => Promise<string>} */
let runner = defaultRunner;

/** Replace the gh runner, for tests. @param {typeof runner} fn */
export function setRunner(fn) {
  runner = fn;
}

/**
 * @param {string} apiPath
 * @param {{ method?: string, body?: unknown, paginate?: boolean }} [o]
 * @returns {Promise<any>}
 */
export async function ghApi(apiPath, o = {}) {
  const args = ['api', '-H', 'Accept: application/vnd.github+json'];
  if (o.method) args.push('-X', o.method);
  if (o.paginate) args.push('--paginate', '--slurp');
  args.push(apiPath);
  const hasBody = o.body !== undefined;
  if (hasBody) args.push('--input', '-');
  const out = await runner(args, hasBody ? JSON.stringify(o.body) : undefined);
  const parsed = out.trim() ? JSON.parse(out) : {};
  return o.paginate && Array.isArray(parsed) ? parsed.flat() : parsed;
}

/**
 * Refuse to write anywhere that is not a configured target repo.
 * @param {string} repo
 * @param {Config} config
 */
export function assertTargetRepo(repo, config) {
  if (!config.repos.includes(repo)) throw new GhError(`refusing to write to ${repo}: not in config.json repos`);
}

/** The hidden marker line the report starts with. @param {string} headSha */
export const markerFor = (headSha) => `[visualqa]: # "run sha=${headSha}"`;

/**
 * @param {string} repo
 * @param {string} label
 */
export async function listLabeledPrs(repo, label) {
  /** @type {any[]} */
  const prs = await ghApi(`/repos/${repo}/pulls?state=open&per_page=100`, { paginate: true });
  return prs
    .filter((p) => (p.labels ?? []).some((/** @type {{ name: string }} */ l) => l.name === label))
    .map((p) => ({
      number: /** @type {number} */ (p.number),
      title: /** @type {string} */ (p.title),
      body: /** @type {string} */ (p.body ?? ''),
      headRef: /** @type {string} */ (p.head.ref),
      headSha: /** @type {string} */ (p.head.sha),
      baseRef: /** @type {string} */ (p.base.ref),
      baseSha: /** @type {string} */ (p.base.sha),
      fork: p.head.repo?.full_name !== repo,
    }));
}

/** True when a comment for this head SHA already exists.
 * @param {string} repo @param {number} n @param {string} headSha */
export async function hasReport(repo, n, headSha) {
  /** @type {any[]} */
  const comments = await ghApi(`/repos/${repo}/issues/${n}/comments?per_page=100`, { paginate: true });
  const marker = markerFor(headSha);
  return comments.some((c) => String(c.body ?? '').includes(marker));
}

/** Create the orphan asset branch once. @param {string} repo @param {string} branch */
export async function ensureAssetBranch(repo, branch) {
  try {
    await ghApi(`/repos/${repo}/git/ref/heads/${branch}`);
    return;
  } catch (e) {
    if (!(e instanceof GhError) || e.status !== 404) throw e;
  }
  const tree = await ghApi(`/repos/${repo}/git/trees`, {
    method: 'POST',
    body: { tree: [{ path: 'README.md', mode: '100644', type: 'blob', content: 'Screenshots from the visual QA agent. Do not merge.\n' }] },
  });
  const commit = await ghApi(`/repos/${repo}/git/commits`, {
    method: 'POST',
    body: { message: 'visualqa: create asset branch', tree: tree.sha, parents: [] },
  });
  await ghApi(`/repos/${repo}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
}

/** @param {string} p */
const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');

/**
 * Public URL GitHub can fetch the image from.
 * @param {string} repo @param {string} branch @param {string} assetPath
 */
export function assetUrl(repo, branch, assetPath) {
  return `https://github.com/${repo}/raw/${branch}/${encodePath(assetPath)}`;
}

/**
 * Upload one PNG. Sequential by design: parallel PUTs to one branch conflict.
 * @param {string} repo @param {string} branch @param {string} assetPath
 * @param {Buffer} bytes @param {string} message
 */
export async function putAsset(repo, branch, assetPath, bytes, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    /** @type {string | undefined} */
    let sha;
    try {
      const existing = await ghApi(`/repos/${repo}/contents/${encodePath(assetPath)}?ref=${encodeURIComponent(branch)}`);
      sha = existing.sha;
    } catch (e) {
      if (!(e instanceof GhError) || e.status !== 404) throw e;
    }
    try {
      await ghApi(`/repos/${repo}/contents/${encodePath(assetPath)}`, {
        method: 'PUT',
        body: { message, content: bytes.toString('base64'), branch, ...(sha ? { sha } : {}) },
      });
      return;
    } catch (e) {
      const retry = e instanceof GhError && (e.status === 409 || e.status === 422);
      if (!retry || attempt === 1) throw e;
    }
  }
}

/** @param {string} repo @param {number} n @param {string} body @returns {Promise<string>} the comment URL */
export async function postComment(repo, n, body) {
  const res = await ghApi(`/repos/${repo}/issues/${n}/comments`, { method: 'POST', body: { body } });
  return String(res.html_url ?? '');
}

async function cli() {
  const config = await loadConfig();
  const cmd = process.argv[2];
  if (cmd !== 'prs') {
    console.error('usage: node src/github.mjs prs');
    process.exit(1);
  }
  /** @type {any[]} */
  const todo = [];
  /** @type {Array<{ repo: string, number: number, reason: string }>} */
  const skipped = [];
  for (const repo of config.repos) {
    for (const pr of await listLabeledPrs(repo, config.label)) {
      if (pr.fork) skipped.push({ repo, number: pr.number, reason: 'fork PR, My Apps can only deploy a branch of the repo itself' });
      else if (await hasReport(repo, pr.number, pr.headSha)) skipped.push({ repo, number: pr.number, reason: 'already reported for this head SHA' });
      else todo.push({ repo, ...pr });
    }
  }
  console.log(JSON.stringify({ todo: todo.slice(0, config.maxPrsPerRun), deferred: Math.max(0, todo.length - config.maxPrsPerRun), skipped }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli().catch((e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  });
}
