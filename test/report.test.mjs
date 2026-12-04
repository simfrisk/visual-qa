// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { renderComment } from '../src/report.mjs';

const fixtures = JSON.parse(
  readFileSync(new URL('./fixtures/result.json', import.meta.url), 'utf8'),
);

/** @returns {any} a fresh deep copy so tests can mutate it */
const clone = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

test('Demo A renders a before/after table and agent notes', () => {
  const out = renderComment(fixtures.demoA);
  const [first] = out.split('\n');
  assert.equal(first, '[visualqa]: # "run sha=ebb46c1d2e3f40516273849a5b6c7d8e9f0a1b2c"');
  assert.match(out, /### Visual QA for #1 at ebb46c1/);
  assert.match(out, /Status: ok/);
  assert.match(out, /Automated visual QA report, posted by liivo-cloud\[bot\]/);
  assert.match(out, /\| Step \| Before \| After \|/);
  assert.equal((out.match(/width="400"/g) ?? []).length, 4);
  assert.doesNotMatch(out, /#### Walkthrough/);
  assert.match(out, /#### Agent check/);
  assert.match(out, /Add one above/);
  assert.match(out, /Screenshots are real Chromium renders via Browserhand, not mock-ups\./);
  assert.doesNotMatch(out, /No visualqa block in this PR/);
});

test('Demo B renders a pair plus a numbered walkthrough at width 600', () => {
  const out = renderComment(fixtures.demoB);
  assert.equal((out.match(/width="400"/g) ?? []).length, 2);
  assert.equal((out.match(/width="600"/g) ?? []).length, 4);
  assert.match(out, /^1\. Add a todo$/m);
  assert.match(out, /^4\. Only the unfinished todos are left$/m);
  assert.doesNotMatch(out, /1\. 1\./);
});

test('images point at the visualqa-assets branch on raw GitHub', () => {
  const out = renderComment(fixtures.demoB);
  const srcs = [...out.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(srcs.length > 0);
  for (const src of srcs) {
    assert.match(src, /^https:\/\/raw\.githubusercontent\.com\/simfrisk\/simple-todo-app\/visualqa-assets\//);
  }
});

test('never leaks app URLs, the Browserhand URL or tokens', () => {
  const r = clone(fixtures.demoB);
  r.input.browserhandUrl = 'https://example-instance.browserhand.example.test';
  r.agentNotes.push(
    `Opened ${r.input.afterUrl} and https://x-vqab2.apps.liivo.io/ fine`,
    'Authorization: Bearer abc.def-123_xyz',
    'token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig123',
  );
  r.consoleErrors.push({ side: 'after', text: `fetch ${r.input.beforeUrl}/api failed` });
  const out = renderComment(r);
  assert.doesNotMatch(out, /osaas\.io/);
  assert.doesNotMatch(out, /liivo\.io/);
  assert.doesNotMatch(out, /browserhand\.example\.test/);
  assert.doesNotMatch(out, /Bearer/);
  assert.doesNotMatch(out, /eyJ/);
  assert.match(out, /redacted/);
});

test('captions from PR authors cannot inject HTML, links or table breaks', () => {
  const r = clone(fixtures.demoA);
  const evil = '<script>alert(1)</script> | [click](http://evil.example) <img src=x onerror=y> "q"\nnext';
  for (const s of r.shots) s.caption = evil;
  const out = renderComment(r);
  assert.doesNotMatch(out, /<script/);
  assert.doesNotMatch(out, /<img src=x/);
  // Alt text sits inside an attribute and is never parsed as markdown.
  assert.doesNotMatch(out.replace(/<img [^>]*>/g, ''), /\[click\]\(/);
  assert.match(out, /&lt;script&gt;/);
  // Every table row must keep exactly four unescaped pipes.
  const rows = out.split('\n').filter((l) => l.startsWith('| ') && l.includes('<img'));
  assert.ok(rows.length > 0);
  for (const row of rows) {
    const pipes = row.replace(/\\\|/g, '').match(/\|/g) ?? [];
    assert.equal(pipes.length, 4);
  }
  // alt text must not break out of its attribute.
  for (const m of out.matchAll(/<img [^>]*>/g)) {
    assert.equal((m[0].match(/"/g) ?? []).length, 6);
  }
});

test('agent notes and console errors are escaped too', () => {
  const r = clone(fixtures.demoA);
  r.agentNotes = ['<b>bold</b> note'];
  r.consoleErrors = [{ side: 'before', text: '<iframe src=x>' }];
  const out = renderComment(r);
  assert.doesNotMatch(out, /<b>|<iframe/);
  assert.match(out, /#### Console errors/);
  assert.match(out, /- before: /);
});

test('console errors are capped at five lines', () => {
  const r = clone(fixtures.demoA);
  r.consoleErrors = Array.from({ length: 8 }, (_, i) => ({ side: 'after', text: `err ${i}` }));
  const out = renderComment(r);
  assert.equal((out.match(/^- after: /gm) ?? []).length, 5);
  assert.match(out, /and 3 more/);
});

test('a failed shot renders as text, never a broken image', () => {
  const r = clone(fixtures.demoA);
  r.status = 'partial';
  const bad = r.shots[1];
  bad.ok = false;
  bad.error = 'element_not_found: no button named New';
  delete bad.assetUrl;
  const out = renderComment(r);
  assert.match(out, /Status: partial \(1 of 4 shots failed\)/);
  assert.match(out, /screenshot failed: element\\_not\\_found/);
  assert.equal((out.match(/<img /g) ?? []).length, 3);
});

test('a missing side of a pair is reported, not dropped', () => {
  const r = clone(fixtures.demoA);
  r.shots = r.shots.filter((/** @type {any} */ s) => !(s.stepId === 'c2' && s.side === 'after'));
  const out = renderComment(r);
  assert.match(out, /screenshot failed: missing/);
});

test('failed run with no shots says so', () => {
  const r = clone(fixtures.demoA);
  r.status = 'failed';
  r.shots = [];
  const out = renderComment(r);
  assert.match(out, /Status: failed: no screenshots were captured/);
  assert.match(out, /No screenshots were captured\./);
});

test('agent-written spec gets the notice line', () => {
  const r = clone(fixtures.demoA);
  r.input.spec.source = 'agent-written';
  const out = renderComment(r);
  assert.match(
    out,
    /> No visualqa block in this PR\. The agent chose what to show\. Check that it covered what matters\./,
  );
});

test('an unsafe asset URL is not turned into an image', () => {
  const r = clone(fixtures.demoA);
  r.shots[0].assetUrl = 'javascript:alert(1)';
  const out = renderComment(r);
  assert.doesNotMatch(out, /javascript:/);
  assert.match(out, /screenshot failed: not_uploaded/);
});

test('footer names the apps but not their URLs, and shows the duration', () => {
  const out = renderComment(fixtures.demoB);
  assert.match(out, /<details>/);
  assert.match(out, /vqab2/);
  assert.match(out, /vqaa2/);
  assert.match(out, /Capture time: 1m 42s/);
  assert.doesNotMatch(out, /Run time:/);
});

test('footer shows whole run time when the run start is known', () => {
  const r = clone(fixtures.demoB);
  r.input.runStartedAt = '2026-12-04T18:00:00.000Z';
  r.publishedAt = '2026-12-04T18:03:05.000Z';
  const out = renderComment(r);
  assert.match(out, /Run time: 3m 5s/);
  assert.match(out, /Capture time: 1m 42s/);
});
