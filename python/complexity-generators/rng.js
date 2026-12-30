/**
 * FILE: complexity-generators/rng.js
 * PURPOSE:
 *   Shared seeded PRNG, Python literal serializer, JSON-safe payload converter,
 *   and representation-independent generator result wrapper.
 */

export function createRNG(seed) {
  let s = (Number(seed) >>> 0) || 1;
  const next = () => {
    s |= 0;
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (min, max) => {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Math.floor(next() * (hi - lo + 1)) + lo;
  };

  const float = (min, max, decimals = 2) => {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Number((next() * (hi - lo) + lo).toFixed(decimals));
  };

  const bool = (p = 0.5) => next() < p;

  const pick = (arr) => {
    if (!arr || arr.length === 0) return undefined;
    return arr[Math.floor(next() * arr.length)];
  };

  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  /**
   * Samples `k` items from `arr` without mutating `arr`.
   * Uses partial Fisher-Yates when `unique` is true.
   */
  const sample = (arr, k, { unique = true } = {}) => {
    const target = Math.max(0, Math.floor(Number(k) || 0));
    if (!arr || arr.length === 0 || target === 0) return [];
    if (!unique) {
      const out = new Array(target);
      for (let i = 0; i < target; i++) out[i] = arr[Math.floor(next() * arr.length)];
      return out;
    }
    const count = Math.min(target, arr.length);
    const copy = arr.slice();
    for (let i = 0; i < count; i++) {
      const j = i + Math.floor(next() * (copy.length - i));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy.slice(0, count);
  };

  /**
   * Samples `k` integers from inclusive [lo, hi] in O(k) time/space using
   * Floyd's algorithm when `unique` is true (avoids materializing huge ranges).
   */
  const sampleIntRange = (lo, hi, k, { unique = true } = {}) => {
    const a = Math.min(lo, hi);
    const b = Math.max(lo, hi);
    const span = b - a + 1;
    const target = Math.max(0, Math.floor(Number(k) || 0));
    if (span <= 0 || target === 0) return [];
    if (!unique) {
      const out = new Array(target);
      for (let i = 0; i < target; i++) out[i] = a + Math.floor(next() * span);
      return out;
    }
    const count = Math.min(target, span);
    const chosen = new Set();
    for (let j = span - count; j < span; j++) {
      const t = Math.floor(next() * (j + 1));
      chosen.add(chosen.has(t) ? j : t);
    }
    const out = Array.from(chosen, (offset) => a + offset);
    return shuffle(out);
  };

  return { next, int, float, bool, pick, shuffle, sample, sampleIntRange };
}

export function pyTuple(...items) {
  return { __pyTuple: true, items };
}

export function isPyTuple(val) {
  return Boolean(val && typeof val === 'object' && val.__pyTuple);
}

/**
 * Wraps a plugin's generated value together with representation-independent
 * metadata (`meta`) so downstream bindings never have to re-parse formats.
 */
export function genResult(value, meta = {}) {
  return { __genResult: true, value, meta: meta || {} };
}

export function unwrapGenResult(raw) {
  if (raw && typeof raw === 'object' && raw.__genResult === true) {
    return { value: raw.value, meta: raw.meta || {} };
  }
  return { value: raw, meta: {} };
}

export function toPython(val) {
  if (val === null || val === undefined) return 'None';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return `'${val.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (isPyTuple(val)) {
    const inner = val.items.map(toPython).join(', ');
    return val.items.length === 1 ? `(${inner},)` : `(${inner})`;
  }
  if (Array.isArray(val)) return `[${val.map(toPython).join(', ')}]`;
  if (val instanceof Map) {
    return `{${[...val.entries()].map(([k, v]) => `${toPython(k)}: ${toPython(v)}`).join(', ')}}`;
  }
  if (typeof val === 'object') {
    return `{${Object.entries(val).map(([k, v]) => `${toPython(k)}: ${toPython(v)}`).join(', ')}}`;
  }
  return String(val);
}

/**
 * Converts Map / pyTuple structures into plain JSON-safe values for Pyodide
 * payloads and JSON testcase exports.
 */
export function toPlainPayload(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (isPyTuple(val)) return val.items.map(toPlainPayload);
  if (Array.isArray(val)) return val.map(toPlainPayload);
  if (val instanceof Map) {
    const obj = {};
    for (const [k, v] of val.entries()) obj[String(k)] = toPlainPayload(v);
    return obj;
  }
  const obj = {};
  for (const [k, v] of Object.entries(val)) obj[k] = toPlainPayload(v);
  return obj;
}
