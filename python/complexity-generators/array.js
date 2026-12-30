/**
 * FILE: complexity-generators/array.js
 * PURPOSE:
 *   Array / List CP parameter generator with pattern presets, conditional schema,
 *   representation-independent artifacts, and typed capability exports.
 */

import { genResult } from './rng.js';
import { Types, normalizeType, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS, applyArrayOrder, buildArrayMeta } from './bindings.js';

function resolveArrayElemType(cfg, resolvedType = null) {
  if (resolvedType && resolvedType.kind === 'list') {
    return normalizeType(resolvedType.elem);
  }
  if (cfg?.preset && cfg.preset !== 'standard') return Types.INT;
  return normalizeType(cfg?.dataType || 'int');
}

function isNumericElem(cfg, resolvedType = null) {
  const t = resolveArrayElemType(cfg, resolvedType);
  return t.kind === 'int' || t.kind === 'float';
}

function isPrimitiveElem(cfg, resolvedType = null) {
  const t = resolveArrayElemType(cfg, resolvedType);
  return t.kind === 'int' || t.kind === 'float' || t.kind === 'str' || t.kind === 'bool';
}

export default {
  id: 'array',
  name: 'Array (list)',
  proxyCategory: 'array',
  consumerRole: 'array',
  entityTypes: ['array', 'list', 'stack', 'queue', 'deque', 'heap', 'priority queue'],
  cpHint: 'Typical CP / LeetCode limits: n ≤ 10^5 for O(n) or O(n log n), n ≤ 2,000 for O(n^2); values usually -10^9 to 10^9.',
  dimensions: { n: 'sim.dimElements' },

  resolveType(cfg) {
    return Types.list(resolveArrayElemType(cfg));
  },

  getFormatHint(cfg) {
    return formatTypeHint(this.resolveType(cfg));
  },

  extractDims(val, _cfg, meta) {
    return { n: meta?.length ?? (Array.isArray(val) ? val.length : 0) };
  },

  exports: [
    {
      id: 'length',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Array Length (n)',
      description: 'Length of this array (great for parallel arrays like weights[] & values[], or index bounds).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.length ?? (Array.isArray(srcEntry.value) ? srcEntry.value.length : 0),
    },
    {
      id: 'elements',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Elements in Array',
      singularLabel: 'Element in Array',
      pluralLabel: 'Elements from Array',
      description: 'Samples one or more elements present in this array.',
      valueType: (cfg, rt) => resolveArrayElemType(cfg, rt),
      getItems: (srcEntry) => srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []),
    },
    {
      id: 'not_in_array',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Element NOT in Array',
      description: 'Generates a value of the same type guaranteed not to appear in this array.',
      available: (cfg, rt) => {
        const t = resolveArrayElemType(cfg, rt);
        return t.kind === 'int' || t.kind === 'float' || t.kind === 'str';
      },
      valueType: (cfg, rt) => resolveArrayElemType(cfg, rt),
      sampleOne: (srcEntry, { rng }) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        const elemType = resolveArrayElemType(srcEntry.config, srcEntry.resolvedType);
        if (elemType.kind === 'str') {
          const set = new Set(arr);
          let s = 'zzz';
          while (set.has(s)) s += 'z';
          return s;
        }
        if (!arr.length) return elemType.kind === 'float' ? 1.5 : 1;
        const maxV = srcEntry.meta?.max ?? arr.reduce((m, x) => (x > m ? x : m), arr[0]);
        if (elemType.kind === 'float') {
          return Number((Number(maxV) + rng.float(0.5, 10, 2)).toFixed(2));
        }
        return Math.floor(Number(maxV)) + rng.int(1, 10);
      },
    },
    {
      id: 'valid_indices',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Valid Indices (0..n-1)',
      singularLabel: 'Valid Index (0..n-1)',
      pluralLabel: 'Valid Indices (0..n-1)',
      description: 'Valid 0-based indices into this array.',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const n = srcEntry.meta?.length ?? (Array.isArray(srcEntry.value) ? srcEntry.value.length : 0);
        if (n <= 0) return [];
        return rng.sampleIntRange(0, n - 1, count, { unique });
      },
      emptyFallback: () => 0,
    },
    {
      id: 'valid_indices_1',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Valid Indices (1..n)',
      singularLabel: 'Valid Index (1..n)',
      pluralLabel: 'Valid Indices (1..n)',
      description: 'Valid 1-based indices into this array.',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const n = srcEntry.meta?.length ?? (Array.isArray(srcEntry.value) ? srcEntry.value.length : 0);
        if (n <= 0) return [];
        return rng.sampleIntRange(1, n, count, { unique });
      },
      emptyFallback: () => 1,
    },
    {
      id: 'two_sum_target',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Two-Sum Target (a[i] + a[j])',
      description: 'Sum of two distinct positions in the array (guaranteed solvable Two-Sum target).',
      available: (cfg, rt) => isNumericElem(cfg, rt),
      valueType: (cfg, rt) => resolveArrayElemType(cfg, rt),
      sampleOne: (srcEntry, { rng }) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        const elemType = resolveArrayElemType(srcEntry.config, srcEntry.resolvedType);
        if (arr.length === 0) return 0;
        if (arr.length === 1) return arr[0];
        const [i, j] = rng.sampleIntRange(0, arr.length - 1, 2, { unique: true });
        const sum = Number(arr[i]) + Number(arr[j]);
        return elemType.kind === 'float' ? Number(sum.toFixed(2)) : sum;
      },
    },
    {
      id: 'subarray_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Contiguous Subarray Sum',
      description: 'Sum of a random non-empty contiguous subarray (great for prefix-sum / sliding-window targets).',
      available: (cfg, rt) => isNumericElem(cfg, rt),
      valueType: (cfg, rt) => resolveArrayElemType(cfg, rt),
      sampleOne: (srcEntry, { rng }) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        const elemType = resolveArrayElemType(srcEntry.config, srcEntry.resolvedType);
        if (!arr.length) return 0;
        const a = rng.int(0, arr.length - 1);
        const b = rng.int(0, arr.length - 1);
        const l = Math.min(a, b);
        const r = Math.max(a, b);
        let sum = 0;
        for (let i = l; i <= r; i++) sum += Number(arr[i]);
        return elemType.kind === 'float' ? Number(sum.toFixed(2)) : sum;
      },
    },
    {
      id: 'total_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Total Sum of Array',
      description: 'Sum of all elements in the array.',
      available: (cfg, rt) => isNumericElem(cfg, rt),
      valueType: (cfg, rt) => resolveArrayElemType(cfg, rt),
      sampleOne: (srcEntry) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        const elemType = resolveArrayElemType(srcEntry.config, srcEntry.resolvedType);
        const sum = srcEntry.meta?.sum ?? arr.reduce((acc, v) => acc + Number(v), 0);
        return elemType.kind === 'float' ? Number(sum.toFixed(2)) : sum;
      },
    },
    {
      id: 'index_ranges',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Range Queries (l, r)',
      pluralLabel: 'Range Queries (l, r)',
      description: 'Generates inclusive index intervals (l, r) with 0 ≤ l ≤ r < n (Segment Tree / Prefix Sum queries).',
      valueType: () => Types.tuple(Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const n = srcEntry.meta?.length ?? (Array.isArray(srcEntry.value) ? srcEntry.value.length : 0);
        if (n <= 0 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        const maxPairs = (n * (n + 1)) / 2;
        const target = unique ? Math.min(count, maxPairs) : count;
        let guard = target * 12 + 32;
        while (pairs.length < target && guard-- > 0) {
          const a = rng.int(0, n - 1);
          const b = rng.int(0, n - 1);
          const l = Math.min(a, b);
          const r = Math.max(a, b);
          const key = `${l}:${r}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([l, r]);
        }
        return pairs;
      },
    },
    {
      id: 'value_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Element Pairs (a, b)',
      pluralLabel: 'Element Pairs (a, b)',
      description: 'Generates pairs of elements sampled from this array.',
      available: (cfg, rt) => isPrimitiveElem(cfg, rt),
      valueType: (cfg, rt) => {
        const t = resolveArrayElemType(cfg, rt);
        return Types.tuple(t, t);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        if (arr.length === 0 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 12 + 32;
        while (pairs.length < count && guard-- > 0) {
          const a = rng.pick(arr);
          const b = rng.pick(arr);
          const key = `${String(a)}\0${String(b)}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([a, b]);
        }
        return pairs;
      },
    },
    {
      id: 'subarray',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Contiguous Subarray',
      description: 'Extracts a contiguous slice of this array.',
      valueType: (cfg, rt) => Types.list(resolveArrayElemType(cfg, rt)),
      derive: (srcEntry, { rng }, opts) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        if (!arr.length) return [];
        const targetLen = opts?.length > 0
          ? Math.min(arr.length, opts.length)
          : rng.int(1, Math.max(1, Math.ceil(arr.length / 3)));
        const l = rng.int(0, arr.length - targetLen);
        return arr.slice(l, l + targetLen);
      },
    },
    {
      id: 'subsequence',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Subsequence',
      description: 'Extracts an order-preserving subsequence of this array.',
      valueType: (cfg, rt) => Types.list(resolveArrayElemType(cfg, rt)),
      derive: (srcEntry, { rng }, opts) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        if (!arr.length) return [];
        const targetLen = opts?.length > 0
          ? Math.min(arr.length, opts.length)
          : rng.int(1, Math.max(1, Math.ceil(arr.length / 2)));
        const indices = rng.sampleIntRange(0, arr.length - 1, targetLen, { unique: true }).sort((a, b) => a - b);
        return indices.map((i) => arr[i]);
      },
    },
    {
      id: 'shuffled_copy',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Shuffled Copy (Permutation)',
      description: 'Returns a randomly shuffled permutation of the same elements.',
      valueType: (cfg, rt) => Types.list(resolveArrayElemType(cfg, rt)),
      derive: (srcEntry, { rng }) => {
        const arr = srcEntry.meta?.elements ?? (Array.isArray(srcEntry.value) ? srcEntry.value : []);
        return rng.shuffle(arr.slice());
      },
    },
  ],

  schema: [
    { key: 'size', label: 'Length', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 6 } },
    {
      key: 'preset',
      label: 'Pattern',
      type: 'select',
      options: ['standard', 'binary_0_1', 'perm_1_to_n', 'perm_0_to_n-1', 'all_equal', 'fixed_sum', 'k_distinct'],
      optionLabels: {
        standard: 'Standard Random',
        binary_0_1: 'Binary (0 and 1)',
        perm_1_to_n: 'Permutation (1 to N)',
        'perm_0_to_n-1': 'Permutation (0 to N - 1)',
        all_equal: 'All Equal Values',
        fixed_sum: 'Fixed Sum (Non-Negative)',
        k_distinct: 'K Distinct Values',
      },
      optionDescriptions: {
        standard: 'Generates random values using Data Type, Min/Max Value, and Ordering.',
        binary_0_1: 'Fills the array with only 0s and 1s.',
        perm_1_to_n: 'Generates a permutation of integers from 1 to length.',
        'perm_0_to_n-1': 'Generates a permutation of integers from 0 to length - 1.',
        all_equal: 'Fills every position with the same single random integer.',
        fixed_sum: 'Generates non-negative integers that sum exactly to Target Sum.',
        k_distinct: 'Fills the array using at most K distinct integers (great for sliding-window / frequency tests).',
      },
      default: 'standard',
    },
    {
      key: 'dataType',
      label: 'Data Type',
      type: 'select',
      options: ['int', 'float', 'str'],
      optionLabels: { int: 'Integer', float: 'Float', str: 'String' },
      optionDescriptions: {
        int: 'Generates whole integers between Min Value and Max Value.',
        float: 'Generates decimal numbers (2 decimal places) between Min and Max.',
        str: 'Generates random lowercase strings of length 2 to 5.',
      },
      default: 'int',
      when: (cfg) => cfg.preset === 'standard',
    },
    {
      key: 'minVal',
      label: 'Min Value',
      type: 'number',
      default: 1,
      description: 'Lower bound for generated numeric values.',
      when: (cfg) =>
        (cfg.preset === 'standard' && cfg.dataType !== 'str') ||
        cfg.preset === 'all_equal' ||
        cfg.preset === 'k_distinct',
    },
    {
      key: 'maxVal',
      label: 'Max Value',
      type: 'number',
      default: 50,
      description: 'Upper bound for generated numeric values.',
      when: (cfg) =>
        (cfg.preset === 'standard' && cfg.dataType !== 'str') ||
        cfg.preset === 'all_equal' ||
        cfg.preset === 'k_distinct',
    },
    {
      key: 'targetSum',
      label: 'Target Sum',
      type: 'number',
      min: 0,
      default: 50,
      description: 'Exact sum of all non-negative elements in the array.',
      when: (cfg) => cfg.preset === 'fixed_sum',
    },
    {
      key: 'kDistinct',
      label: 'Distinct Count (K)',
      type: 'number',
      min: 1,
      default: 3,
      description: 'Number of distinct values to populate the array with.',
      when: (cfg) => cfg.preset === 'k_distinct',
    },
    {
      key: 'unique',
      label: 'Distinct Elements',
      type: 'boolean',
      default: false,
      onDescription: 'Every element in the array will be unique (no duplicates).',
      offDescription: 'Duplicate values are allowed in the array.',
      when: (cfg) => cfg.preset === 'standard',
    },
    {
      key: 'order',
      label: 'Ordering',
      type: 'select',
      options: ['random', 'asc', 'desc', 'nearly_sorted', 'mountain'],
      optionLabels: {
        random: 'Random',
        asc: 'Ascending (Sorted)',
        desc: 'Descending (Reverse)',
        nearly_sorted: 'Nearly Sorted',
        mountain: 'Mountain (Bitonic)',
      },
      optionDescriptions: {
        random: 'Leaves elements in unsorted random order.',
        asc: 'Sorts elements from smallest to largest.',
        desc: 'Sorts elements from largest to smallest.',
        nearly_sorted: 'Sorts ascending, then performs a few adjacent swaps (~15%).',
        mountain: 'Increases up to a peak in the middle, then decreases.',
      },
      default: 'random',
      when: (cfg) => cfg.preset !== 'all_equal',
    },
  ],

  generate(cfg, { rng, resolveBound }) {
    const len = Math.max(0, resolveBound(cfg.size));
    const elemType = resolveArrayElemType(cfg);
    if (len === 0) return genResult([], buildArrayMeta([], elemType));

    let arr;
    if (cfg.preset === 'binary_0_1') {
      arr = Array.from({ length: len }, () => rng.int(0, 1));
    } else if (cfg.preset === 'perm_1_to_n') {
      arr = rng.shuffle(Array.from({ length: len }, (_, i) => i + 1));
    } else if (cfg.preset === 'perm_0_to_n-1') {
      arr = rng.shuffle(Array.from({ length: len }, (_, i) => i));
    } else if (cfg.preset === 'all_equal') {
      const v = rng.int(cfg.minVal, cfg.maxVal);
      arr = Array(len).fill(v);
      return genResult(arr, buildArrayMeta(arr, Types.INT));
    } else if (cfg.preset === 'fixed_sum') {
      const total = Math.max(0, Math.floor(Number(cfg.targetSum) || 0));
      if (len === 1) {
        arr = [total];
      } else {
        const cuts = Array.from({ length: len - 1 }, () => rng.int(0, total)).sort((a, b) => a - b);
        arr = new Array(len);
        arr[0] = cuts[0];
        for (let i = 1; i < len - 1; i++) arr[i] = cuts[i] - cuts[i - 1];
        arr[len - 1] = total - cuts[len - 2];
      }
    } else if (cfg.preset === 'k_distinct') {
      const k = Math.max(1, Math.min(len, Math.floor(Number(cfg.kDistinct) || 3)));
      const palette = rng.sampleIntRange(cfg.minVal, cfg.maxVal, k, { unique: true });
      arr = palette.slice();
      while (arr.length < len) arr.push(rng.pick(palette));
      rng.shuffle(arr);
    } else if (cfg.dataType === 'int' && cfg.unique) {
      arr = rng.sampleIntRange(cfg.minVal, cfg.maxVal, len, { unique: true });
    } else {
      const makeVal = () => {
        if (cfg.dataType === 'int') return rng.int(cfg.minVal, cfg.maxVal);
        if (cfg.dataType === 'float') return rng.float(cfg.minVal, cfg.maxVal, 2);
        const chars = 'abcdefghijklmnopqrstuvwxyz';
        return Array.from({ length: rng.int(2, 5) }, () => rng.pick(chars)).join('');
      };

      arr = [];
      const seen = new Set();
      let attempts = 0;
      const maxAttempts = len * 20 + 64;
      while (arr.length < len && attempts < maxAttempts) {
        attempts++;
        const v = makeVal();
        if (cfg.unique && seen.has(v)) continue;
        seen.add(v);
        arr.push(v);
      }
    }

    const ordered = applyArrayOrder(arr, cfg.order, elemType, rng);
    return genResult(ordered, buildArrayMeta(ordered, elemType));
  },
};
