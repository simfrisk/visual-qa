// @ts-check
/**
 * Turn a Target (or a per-side Target) plus the nodes of a Browserhand snapshot
 * into a ref. Match order: exact role + exact name, then exact role +
 * case-insensitive contains, then fail with a list of the closest candidates.
 */

/** @typedef {import('../types/index.d.ts').Target} Target */
/** @typedef {import('../types/index.d.ts').SidedTarget} SidedTarget */
/** @typedef {import('../types/index.d.ts').SnapshotNode} SnapshotNode */
/** @typedef {import('../types/index.d.ts').Side} Side */

export class ResolveError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ResolveError';
  }
}

/**
 * Pick the Target for a side. A plain Target (has a role) applies to both sides.
 * @param {Target | SidedTarget | undefined} target
 * @param {Side} side
 * @returns {Target}
 */
export function pickTarget(target, side) {
  if (!target) throw new ResolveError('step has no target');
  if ('role' in target && typeof target.role === 'string') return target;
  const sided = /** @type {SidedTarget} */ (target)[side];
  if (!sided) throw new ResolveError(`no target given for the ${side} side`);
  return sided;
}

/** @param {SnapshotNode} n */
function label(n) {
  return `${n.role} "${n.name ?? ''}"`;
}

/**
 * @param {Target} target
 * @param {SnapshotNode[]} nodes
 * @returns {string}
 */
function describeMiss(target, nodes) {
  const role = target.role.toLowerCase();
  const name = (target.name ?? '').toLowerCase();
  const words = name.split(/\s+/).filter(Boolean);
  const scored = nodes
    .filter((n) => n.ref)
    .map((n, i) => {
      const nn = (n.name ?? '').toLowerCase();
      let score = 0;
      if (n.role.toLowerCase() === role) score += 2;
      if (name && nn && (nn.includes(name) || name.includes(nn))) score += 2;
      for (const w of words) if (nn.includes(w)) score += 1;
      return { n, i, score };
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 10);
  const wanted = `${target.role} "${target.name ?? ''}"`;
  if (scored.length === 0) return `no element matches ${wanted}. The page has no usable elements.`;
  return `no element matches ${wanted}. Closest on the page: ${scored.map((s) => label(s.n)).join(', ')}`;
}

/**
 * @param {Target} target
 * @param {SnapshotNode[]} nodes
 * @returns {{ ref: string, node: SnapshotNode }}
 */
export function resolveTarget(target, nodes) {
  if (!target || typeof target.role !== 'string' || !target.role) {
    throw new ResolveError('target needs a role');
  }
  const role = target.role.toLowerCase();
  const name = target.name ?? '';
  const withRef = nodes.filter((n) => n.ref);
  const sameRole = withRef.filter((n) => n.role.toLowerCase() === role);

  /** @type {SnapshotNode[]} */
  let pool;
  if (name === '') {
    pool = sameRole;
  } else {
    pool = sameRole.filter((n) => (n.name ?? '') === name);
    if (pool.length === 0) {
      const lower = name.toLowerCase();
      pool = sameRole.filter((n) => (n.name ?? '').toLowerCase().includes(lower));
    }
  }
  if (pool.length === 0) throw new ResolveError(describeMiss(target, nodes));

  const nth = target.nth ?? 0;
  if (!Number.isInteger(nth) || nth < 0) throw new ResolveError(`nth must be a whole number from 0, got ${nth}`);

  if (target.near) {
    const needle = target.near.toLowerCase();
    const anchorIdx = withRef.findIndex((n) => (n.name ?? '').toLowerCase().includes(needle) && !pool.includes(n));
    if (anchorIdx === -1) {
      throw new ResolveError(`near "${target.near}": no element with that text. ${describeMiss(target, nodes)}`);
    }
    const ranked = pool
      .map((n) => ({ n, idx: withRef.indexOf(n) }))
      .sort((a, b) => {
        const da = Math.abs(a.idx - anchorIdx);
        const db = Math.abs(b.idx - anchorIdx);
        if (da !== db) return da - db;
        // a tie goes to the element before the text (a checkbox sits before its label)
        return (a.idx < anchorIdx ? 0 : 1) - (b.idx < anchorIdx ? 0 : 1);
      })
      .map((r) => r.n);
    const hit = ranked[nth];
    if (!hit) throw new ResolveError(`near "${target.near}": only ${ranked.length} match(es), nth ${nth} is out of range`);
    return { ref: hit.ref, node: hit };
  }

  const hit = pool[nth];
  if (!hit) {
    throw new ResolveError(
      `found ${pool.length} match(es) for ${target.role} "${name}", nth ${nth} is out of range`,
    );
  }
  return { ref: hit.ref, node: hit };
}
