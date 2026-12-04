// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClient, loadToken } from '../src/browserhand.mjs';
import { planShots, runCapture, validateRunInput } from '../src/capture.mjs';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const config = { repos: ['o/r'], label: 'visual-qa', assetBranch: 'a', browserhandInstance: 'v', maxShotsPerPr: 12, maxPrsPerRun: 2, defaultViewport: { width: 1280, height: 800 } };

/** Minimal Browserhand double that records the auth header. */
async function mockServer() {
  /** @type {string[]} */
  const auth = [];
  const server = http.createServer((req, res) => {
    auth.push(String(req.headers['x-jwt']));
    if (req.headers['x-jwt'] !== 'Bearer good') {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"code":"unauthorized","message":"no"}}');
      return;
    }
    const json = (/** @type {number} */ c, /** @type {unknown} */ b) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    const u = req.url ?? '';
    if (req.method === 'POST' && u === '/v1/sessions') return json(201, { sessionId: 's1', connectUrl: 'x', status: 'ready' });
    if (u.endsWith('/snapshot')) return json(200, { url: 'u', title: 't', outline: '', nodes: [{ ref: 'e1', role: 'button', name: 'Add' }] });
    if (u.includes('/screenshot')) return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
    if (u.endsWith('/logs?type=console')) return json(200, [{ level: 'error', text: 'boom' }, { level: 'info', text: 'fine' }]);
    if (req.method === 'DELETE') return json(200, {});
    return json(200, { url: 'u', status: 200 });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return { server, auth, url: `http://127.0.0.1:${port}` };
}

test('401 gives the fixed message and never the token', async () => {
  const m = await mockServer();
  try {
    const c = createClient({ baseUrl: m.url, token: 'bad-secret' });
    await assert.rejects(c.createSession({ width: 1, height: 1 }), (e) => {
      assert.equal(/** @type {Error} */ (e).message, 'unauthorized from Browserhand');
      return true;
    });
  } finally {
    m.server.close();
  }
});

test('loadToken accepts bare, Bearer and JSON forms', async () => {
  assert.equal(await loadToken({ BROWSERHAND_TOKEN: ' abc \n' }), 'abc');
  assert.equal(await loadToken({ BROWSERHAND_TOKEN: 'Bearer abc' }), 'abc');
  assert.equal(await loadToken({ BROWSERHAND_TOKEN: '{"token":"abc"}' }), 'abc');
  await assert.rejects(loadToken({}), /BROWSERHAND_TOKEN/);
});

test('planShots caps pairs and walkthrough shots', () => {
  const step = (/** @type {string} */ id) => ({ id, action: /** @type {const} */ ('shot'), shot: /** @type {const} */ ('viewport'), caption: id });
  const spec = /** @type {any} */ ({ mode: 'both', setup: [], compare: [step('a'), step('b')], walkthrough: [step('w1'), step('w2')] });
  assert.equal(planShots(spec, 12).dropped, 0);
  assert.deepEqual([...planShots(spec, 3).allowed], ['compare:a', 'walkthrough:w1']);
});

test('full run against the double: before and after shots, console errors, no token leak', async () => {
  const m = await mockServer();
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'vqa-'));
  try {
    const input = validateRunInput(
      {
        runId: 'pr1-abc', repo: 'o/r', prNumber: 1, baseRef: 'm', headRef: 'h', baseSha: 'b', headSha: 'h',
        beforeUrl: 'http://before.test', afterUrl: 'http://after.test', browserhandUrl: m.url, outDir,
        spec: {
          mode: 'before-after',
          setup: [],
          compare: [
            { id: 'c1', action: 'open', path: '/', shot: 'viewport', caption: 'Start' },
            { id: 'c2', action: 'click', target: { role: 'button', name: 'Nope' }, shot: 'viewport', caption: 'Broken step' },
          ],
          walkthrough: [],
        },
      },
      config,
    );
    const client = createClient({ baseUrl: m.url, token: 'good', retryDelayMs: 1 });
    const r = await runCapture(input, { client, config, sleep: async () => {} });
    assert.equal(r.status, 'partial');
    assert.equal(r.shots.length, 4);
    assert.equal(r.shots.filter((s) => s.ok).length, 2);
    assert.equal(r.shots.find((s) => !s.ok)?.error?.startsWith('no element matches'), true);
    assert.deepEqual(r.consoleErrors.map((c) => c.side), ['before', 'after']);
    assert.equal(JSON.stringify(r).includes(m.url), false);
    assert.equal(JSON.stringify(r).includes('good'), false);
    assert.deepEqual(await readFile(r.shots[0].file), PNG);
  } finally {
    m.server.close();
  }
});

test('a side that never opens makes the run failed', async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'vqa-'));
  const input = validateRunInput(
    { runId: 'x', repo: 'o/r', prNumber: 1, baseRef: 'm', headRef: 'h', baseSha: 'b', headSha: 'h', beforeUrl: 'http://b.test', afterUrl: 'http://a.test', browserhandUrl: 'http://bh.test', outDir,
      spec: { mode: 'before-after', compare: [{ id: 'c1', action: 'open', path: '/', shot: 'viewport', caption: 'x' }] } },
    config,
  );
  const client = /** @type {any} */ ({
    createSession: async () => ({ sessionId: 's' }),
    navigate: async () => { throw new Error('navigation_failed'); },
    screenshot: async () => Buffer.from('p'),
    logs: async () => [],
    closeSession: async () => ({}),
  });
  const r = await runCapture(input, { client, config, sleep: async () => {} });
  assert.equal(r.status, 'failed');
});
