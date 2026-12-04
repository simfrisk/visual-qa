// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickTarget, resolveTarget, ResolveError } from '../src/resolve.mjs';

/** Mirrors the todo app after adding two todos. */
const nodes = [
  { ref: 'e1', role: 'heading', name: 'Todo List' },
  { ref: 'e2', role: 'textbox', name: 'Add a new task...' },
  { ref: 'e3', role: 'button', name: 'Add' },
  { ref: 'e4', role: 'checkbox', name: '' },
  { ref: 'e5', role: 'text', name: 'Buy milk' },
  { ref: 'e6', role: 'button', name: 'Delete' },
  { ref: 'e7', role: 'checkbox', name: '' },
  { ref: 'e8', role: 'text', name: 'Call mum' },
  { ref: 'e9', role: 'button', name: 'Delete' },
];

test('exact role and name', () => {
  assert.equal(resolveTarget({ role: 'button', name: 'Add' }, nodes).ref, 'e3');
});

test('falls back to case-insensitive contains', () => {
  assert.equal(resolveTarget({ role: 'textbox', name: 'new task' }, nodes).ref, 'e2');
});

test('exact beats contains', () => {
  const n = [
    { ref: 'a', role: 'button', name: 'Add item' },
    { ref: 'b', role: 'button', name: 'Add' },
  ];
  assert.equal(resolveTarget({ role: 'button', name: 'Add' }, n).ref, 'b');
});

test('nth picks among several matches in page order', () => {
  assert.equal(resolveTarget({ role: 'button', name: 'Delete', nth: 1 }, nodes).ref, 'e9');
});

test('empty name with nth reaches unlabeled checkboxes', () => {
  assert.equal(resolveTarget({ role: 'checkbox', name: '', nth: 0 }, nodes).ref, 'e4');
  assert.equal(resolveTarget({ role: 'checkbox', name: '', nth: 1 }, nodes).ref, 'e7');
});

test('near picks the checkbox beside a todo text', () => {
  assert.equal(resolveTarget({ role: 'checkbox', name: '', near: 'Call mum' }, nodes).ref, 'e7');
  assert.equal(resolveTarget({ role: 'checkbox', name: '', near: 'Buy milk' }, nodes).ref, 'e4');
});

test('sided targets pick the right side, plain targets serve both', () => {
  const t = { before: { role: 'button', name: 'Add' }, after: { role: 'button', name: 'New' } };
  assert.equal(pickTarget(t, 'before').name, 'Add');
  assert.equal(pickTarget(t, 'after').name, 'New');
  assert.equal(pickTarget({ role: 'button', name: 'Add' }, 'after').name, 'Add');
  assert.throws(() => pickTarget({ before: { role: 'button', name: 'Add' } }, 'after'), /after side/);
});

test('no match lists the closest candidates, at most ten', () => {
  const many = Array.from({ length: 30 }, (_, i) => ({ ref: `r${i}`, role: 'button', name: `Item ${i}` }));
  try {
    resolveTarget({ role: 'button', name: 'Submit' }, many);
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof ResolveError);
    assert.match(e.message, /no element matches button "Submit"/);
    assert.equal((e.message.match(/button "Item/g) ?? []).length, 10);
  }
  assert.throws(() => resolveTarget({ role: 'button', name: 'Sbumit' }, nodes), /Closest on the page: .*button "Add"/);
});

test('nth out of range is a clear error', () => {
  assert.throws(() => resolveTarget({ role: 'checkbox', name: '', nth: 5 }, nodes), /nth 5 is out of range/);
});

test('near works when the after side has aria-label names and the before side has none', () => {
  const labeled = [
    { ref: 'a1', role: 'checkbox', name: 'Mark "Buy milk" done' },
    { ref: 'a2', role: 'text', name: 'Buy milk' },
    { ref: 'a3', role: 'checkbox', name: 'Mark "Call mum" done' },
    { ref: 'a4', role: 'text', name: 'Call mum' },
  ];
  assert.equal(resolveTarget({ role: 'checkbox', name: 'Buy milk' }, labeled).ref, 'a1');
  // order independent: swap the two todos and the same targets still hit the same todo
  const swapped = [labeled[2], labeled[3], labeled[0], labeled[1]];
  assert.equal(resolveTarget({ role: 'checkbox', name: 'Buy milk' }, swapped).ref, 'a1');
  assert.equal(resolveTarget({ role: 'checkbox', name: '', near: 'Buy milk' }, swapped).ref, 'a1');
});

test('near with no anchor text fails with candidates', () => {
  assert.throws(() => resolveTarget({ role: 'checkbox', name: '', near: 'Nonexistent' }, nodes), /near "Nonexistent": no element with that text/);
});
