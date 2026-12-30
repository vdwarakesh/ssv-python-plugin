/**
 * FILE: complexity-generators/primitives.js
 * PURPOSE:
 *   Primitive CP parameter generators: Integer, Float, Boolean, and String.
 *   Declares config-aware types, conditional schema visibility, and typed exports.
 */

import { genResult } from './rng.js';
import { Types } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

const ALPHABET_PRESETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  alpha: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
  alnum: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  digits: '0123456789',
  binary: '01',
  dna: 'ACGT',
  brackets: '()[]{}',
};

function generateBalancedParens(len, rng) {
  const n = Math.floor(Math.max(0, len) / 2);
  if (n === 0) return '';
  let out = '';
  let open = 0;
  let close = 0;
  while (open < n || close < n) {
    if (open === n) {
      out += ')';
      close++;
    } else if (open === close) {
      out += '(';
      open++;
    } else if (rng.bool(0.5)) {
      out += '(';
      open++;
    } else {
      out += ')';
      close++;
    }
  }
  return out;
}

export const intPlugin = {
  id: 'int',
  name: 'Integer (int)',
  consumerRole: 'primitive',
  acceptedType: Types.INT,
  cpHint: 'Typical CP / LeetCode limits: -10^9 to 10^9 for values, or 1 to 10^5 when used as a size/index.',
  resolveType: () => Types.INT,
  getFormatHint: () => 'int',
  exports: [
    {
      id: 'value',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Integer Value',
      description: 'Uses this integer value as a size/count or derived integer.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => Math.max(0, Math.floor(Number(srcEntry.value) || 0)),
    },
    {
      id: 'range_0_to_val',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Ints in [0, val - 1]',
      singularLabel: 'Random Int in [0, val - 1]',
      pluralLabel: 'Ints in [0, val - 1]',
      description: 'Samples 0-based integers strictly less than this value.',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const hi = Math.max(0, Math.floor(Number(srcEntry.value) || 0) - 1);
        return rng.sampleIntRange(0, hi, count, { unique });
      },
      emptyFallback: () => 0,
    },
    {
      id: 'range_1_to_val',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Ints in [1, val]',
      singularLabel: 'Random Int in [1, val]',
      pluralLabel: 'Ints in [1, val]',
      description: 'Samples 1-based integers up to this value.',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const hi = Math.max(1, Math.floor(Number(srcEntry.value) || 1));
        return rng.sampleIntRange(1, hi, count, { unique });
      },
      emptyFallback: () => 1,
    },
    {
      id: 'greater_than',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Integer > Value',
      description: 'Generates an integer strictly greater than this value.',
      valueType: () => Types.INT,
      sampleOne: (srcEntry, { rng }) => Math.floor(Number(srcEntry.value) || 0) + rng.int(1, 20),
    },
    {
      id: 'less_than',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Integer < Value',
      description: 'Generates an integer strictly less than this value.',
      valueType: () => Types.INT,
      sampleOne: (srcEntry, { rng }) => Math.floor(Number(srcEntry.value) || 0) - rng.int(1, 20),
    },
  ],
  schema: [
    {
      key: 'mode',
      label: 'Mode',
      type: 'select',
      options: ['range', 'bound_var'],
      optionLabels: { range: 'Min / Max Range', bound_var: 'Bound Variable' },
      optionDescriptions: {
        range: 'Generates a random integer between Min and Max.',
        bound_var: 'Derives the integer from a Global Variable, fixed constant, or upstream size.',
      },
      default: 'range',
    },
    {
      key: 'bound',
      label: 'Bound Var',
      type: 'bound',
      default: { mode: 'exact', ref: 'n', fixed: 10 },
      when: (cfg) => cfg.mode === 'bound_var',
    },
    {
      key: 'min',
      label: 'Min',
      type: 'number',
      default: -100,
      description: 'Minimum integer value when Mode is Min / Max Range.',
      when: (cfg) => cfg.mode === 'range',
    },
    {
      key: 'max',
      label: 'Max',
      type: 'number',
      default: 100,
      description: 'Maximum integer value when Mode is Min / Max Range.',
      when: (cfg) => cfg.mode === 'range',
    },
    {
      key: 'parity',
      label: 'Parity',
      type: 'select',
      options: ['any', 'even', 'odd'],
      optionLabels: { any: 'Any', even: 'Even Only', odd: 'Odd Only' },
      optionDescriptions: {
        any: 'Allows both even and odd integers.',
        even: 'Forces the generated integer to be even.',
        odd: 'Forces the generated integer to be odd.',
      },
      default: 'any',
      when: (cfg) => cfg.mode === 'range',
    },
  ],
  generate(cfg, { rng, resolveBound }) {
    if (cfg.mode === 'bound_var') {
      const val = resolveBound(cfg.bound);
      return genResult(val, { value: val });
    }
    const lo = Math.min(cfg.min, cfg.max);
    const hi = Math.max(cfg.min, cfg.max);
    let val = rng.int(lo, hi);
    if (cfg.parity === 'even' && Math.abs(val) % 2 !== 0) {
      val += val < hi ? 1 : (val > lo ? -1 : 0);
    }
    if (cfg.parity === 'odd' && Math.abs(val) % 2 === 0) {
      val += val < hi ? 1 : (val > lo ? -1 : 0);
    }
    return genResult(val, { value: val });
  },
};

export const floatPlugin = {
  id: 'float',
  name: 'Float (float)',
  consumerRole: 'primitive',
  acceptedType: Types.FLOAT,
  cpHint: 'Typical CP / LeetCode limits: -10^5 to 10^5 with 2–6 decimal places.',
  resolveType: () => Types.FLOAT,
  getFormatHint: () => 'float',
  exports: [
    {
      id: 'same',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Same Float',
      description: 'Copies this floating-point value.',
      valueType: () => Types.FLOAT,
      sampleOne: (srcEntry) => Number(srcEntry.value) || 0,
    },
    {
      id: 'greater_than',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Float > Value',
      description: 'Generates a float strictly greater than this value.',
      valueType: () => Types.FLOAT,
      sampleOne: (srcEntry, { rng }) => {
        const dec = Math.max(0, Math.min(6, Math.round(Number(srcEntry.config?.decimals) || 2)));
        return Number(((Number(srcEntry.value) || 0) + rng.float(0.1, 10, dec)).toFixed(dec));
      },
    },
    {
      id: 'less_than',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Float < Value',
      description: 'Generates a float strictly less than this value.',
      valueType: () => Types.FLOAT,
      sampleOne: (srcEntry, { rng }) => {
        const dec = Math.max(0, Math.min(6, Math.round(Number(srcEntry.config?.decimals) || 2)));
        return Number(((Number(srcEntry.value) || 0) - rng.float(0.1, 10, dec)).toFixed(dec));
      },
    },
  ],
  schema: [
    { key: 'min', label: 'Min', type: 'number', default: 0, description: 'Minimum floating-point value.' },
    { key: 'max', label: 'Max', type: 'number', default: 100, description: 'Maximum floating-point value.' },
    {
      key: 'decimals',
      label: 'Decimals',
      type: 'number',
      min: 0,
      max: 6,
      default: 2,
      allowGlobalRef: false,
      description: 'Number of decimal places to round to (0–6).',
    },
  ],
  generate(cfg, { rng }) {
    const decimals = Math.max(0, Math.min(6, Math.round(Number(cfg.decimals) || 0)));
    const val = rng.float(cfg.min, cfg.max, decimals);
    return genResult(val, { value: val });
  },
};

export const boolPlugin = {
  id: 'bool',
  name: 'Boolean (bool)',
  consumerRole: 'primitive',
  acceptedType: Types.BOOL,
  cpHint: 'Probability of True is between 0 and 1 (0.5 = balanced).',
  resolveType: () => Types.BOOL,
  getFormatHint: () => 'bool',
  exports: [
    {
      id: 'same',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Same Boolean',
      description: 'Matches this boolean value.',
      valueType: () => Types.BOOL,
      sampleOne: (srcEntry) => Boolean(srcEntry.value),
    },
    {
      id: 'negated',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Negated Boolean',
      description: 'Logical NOT of this boolean value.',
      valueType: () => Types.BOOL,
      sampleOne: (srcEntry) => !srcEntry.value,
    },
  ],
  schema: [
    {
      key: 'prob',
      label: 'Probability of True',
      type: 'number',
      min: 0,
      max: 1,
      step: 0.1,
      default: 0.5,
      allowGlobalRef: false,
      description: 'Chance (0 to 1) that the generated boolean is True.',
    },
  ],
  generate(cfg, { rng }) {
    const val = rng.bool(Math.max(0, Math.min(1, Number(cfg.prob) ?? 0.5)));
    return genResult(val, { value: val });
  },
};

export const strPlugin = {
  id: 'str',
  name: 'String (str)',
  proxyCategory: 'array',
  consumerRole: 'primitive',
  acceptedType: Types.STR,
  dimensions: { n: 'sim.dimStringLen' },
  cpHint: 'Typical CP / LeetCode limits: n ≤ 10^5 for linear/KMP/Z/hashing, n ≤ 2,000 for O(n^2) DP (LCS, edit distance).',
  resolveType: () => Types.STR,
  getFormatHint: () => 'str',
  extractDims: (val, _cfg, meta) => ({ n: meta?.length ?? String(val ?? '').length }),
  exports: [
    {
      id: 'length',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'String Length (n)',
      description: 'Number of characters in this string.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.length ?? String(srcEntry.value ?? '').length,
    },
    {
      id: 'chars',
      kind: CAPABILITY_KINDS.POOL,
      isCharPool: true,
      label: 'Characters in String',
      singularLabel: 'Character in String',
      pluralLabel: 'Characters from String',
      description: 'Samples single characters present in this string.',
      valueType: () => Types.STR,
      getItems: (srcEntry) => srcEntry.meta?.chars ?? [...String(srcEntry.value ?? '')],
      emptyFallback: () => 'a',
    },
    {
      id: 'char_not_in',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Character NOT in String',
      description: 'Picks a character guaranteed not to occur in this string.',
      valueType: () => Types.STR,
      sampleOne: (srcEntry) => {
        const s = String(srcEntry.value ?? '');
        const used = new Set(s);
        const candidates = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$@';
        for (const ch of candidates) {
          if (!used.has(ch)) return ch;
        }
        return '~';
      },
    },
    {
      id: 'valid_indices',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Valid Indices (0..n-1)',
      singularLabel: 'Valid Index (0..n-1)',
      pluralLabel: 'Valid Indices (0..n-1)',
      description: 'Valid 0-based character indices in this string.',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const n = srcEntry.meta?.length ?? String(srcEntry.value ?? '').length;
        if (n <= 0) return [];
        return rng.sampleIntRange(0, n - 1, count, { unique });
      },
      emptyFallback: () => 0,
    },
    {
      id: 'index_ranges',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Substring Ranges (l, r)',
      pluralLabel: 'Substring Ranges (l, r)',
      description: 'Generates inclusive substring index pairs (l, r) with 0 ≤ l ≤ r < n.',
      valueType: () => Types.tuple(Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const n = srcEntry.meta?.length ?? String(srcEntry.value ?? '').length;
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
      id: 'substring',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Contiguous Substring',
      description: 'Extracts a contiguous substring (great for KMP / Rabin-Karp / pattern matching).',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }, opts) => {
        const s = String(srcEntry.value ?? '');
        if (!s.length) return '';
        const targetLen = opts?.length > 0
          ? Math.min(s.length, opts.length)
          : rng.int(1, Math.max(1, Math.ceil(s.length / 3)));
        const start = rng.int(0, s.length - targetLen);
        return s.slice(start, start + targetLen);
      },
    },
    {
      id: 'subsequence',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Subsequence',
      description: 'Extracts a character subsequence preserving relative order (great for LCS / DP).',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }, opts) => {
        const s = String(srcEntry.value ?? '');
        if (!s.length) return '';
        const targetLen = opts?.length > 0
          ? Math.min(s.length, opts.length)
          : rng.int(1, Math.max(1, Math.ceil(s.length / 2)));
        const indices = rng.sampleIntRange(0, s.length - 1, targetLen, { unique: true }).sort((a, b) => a - b);
        return indices.map((i) => s[i]).join('');
      },
    },
    {
      id: 'anagram',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Anagram (Shuffled Copy)',
      description: 'Returns a shuffled permutation of the string characters.',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }) => rng.shuffle([...String(srcEntry.value ?? '')]).join(''),
    },
    {
      id: 'prefix',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Prefix',
      description: 'Returns a prefix of this string.',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }, opts) => {
        const s = String(srcEntry.value ?? '');
        if (!s.length) return '';
        const len = opts?.length > 0 ? Math.min(s.length, opts.length) : rng.int(1, s.length);
        return s.slice(0, len);
      },
    },
    {
      id: 'suffix',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Suffix',
      description: 'Returns a suffix of this string.',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }, opts) => {
        const s = String(srcEntry.value ?? '');
        if (!s.length) return '';
        const len = opts?.length > 0 ? Math.min(s.length, opts.length) : rng.int(1, s.length);
        return s.slice(s.length - len);
      },
    },
  ],
  schema: [
    { key: 'length', label: 'Length', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 8 } },
    {
      key: 'pattern',
      label: 'Pattern',
      type: 'select',
      options: ['random', 'palindrome', 'repeating', 'sorted', 'balanced_parens', 'no_adjacent_same'],
      optionLabels: {
        random: 'Random',
        palindrome: 'Palindrome',
        repeating: 'Periodic / Repeating',
        sorted: 'Lexicographically Sorted',
        balanced_parens: 'Balanced Parentheses',
        no_adjacent_same: 'No Adjacent Duplicates',
      },
      optionDescriptions: {
        random: 'Randomly picks characters from the selected alphabet.',
        palindrome: 'Generates a string that reads identically forward and backward.',
        repeating: 'Repeats a short random seed block (worst-case for naive string matching).',
        sorted: 'Sorts the generated characters in non-decreasing order.',
        balanced_parens: 'Generates a valid balanced parentheses sequence of even length.',
        no_adjacent_same: 'Ensures no two neighboring characters are identical (when the alphabet has ≥ 2 distinct characters).',
      },
      default: 'random',
    },
    {
      key: 'alphabet',
      label: 'Alphabet',
      type: 'select',
      options: ['lower', 'upper', 'alpha', 'alnum', 'digits', 'binary', 'dna', 'brackets', 'custom'],
      optionLabels: {
        lower: 'Lowercase (a–z)',
        upper: 'Uppercase (A–Z)',
        alpha: 'Letters (a–z, A–Z)',
        alnum: 'Alphanumeric',
        digits: 'Digits (0–9)',
        binary: 'Binary (0, 1)',
        dna: 'DNA (A, C, G, T)',
        brackets: 'Brackets ()[]{}',
        custom: 'Custom Charset',
      },
      optionDescriptions: {
        lower: 'Lowercase English letters a through z.',
        upper: 'Uppercase English letters A through Z.',
        alpha: 'Both lowercase and uppercase English letters.',
        alnum: 'Letters and digits 0 through 9.',
        digits: 'Numeric characters 0 through 9.',
        binary: 'Binary characters 0 and 1.',
        dna: 'Nucleotide symbols A, C, G, T.',
        brackets: 'Random bracket characters ()[]{}.',
        custom: 'Uses the exact characters typed in Custom Charset.',
      },
      default: 'lower',
      when: (cfg) => cfg.pattern !== 'balanced_parens',
    },
    {
      key: 'customChars',
      label: 'Custom Charset',
      type: 'text',
      default: 'abc',
      description: 'Characters to sample from when Alphabet is Custom Charset.',
      when: (cfg) => cfg.pattern !== 'balanced_parens' && cfg.alphabet === 'custom',
    },
    {
      key: 'repeatPeriod',
      label: 'Period Length',
      type: 'number',
      min: 1,
      max: 64,
      default: 3,
      allowGlobalRef: false,
      description: 'Length of the repeating block when Pattern is Periodic / Repeating.',
      when: (cfg) => cfg.pattern === 'repeating',
    },
  ],
  generate(cfg, { rng, resolveBound }) {
    const len = Math.max(0, resolveBound(cfg.length));
    if (len === 0) return genResult('', { text: '', length: 0, chars: [] });

    if (cfg.pattern === 'balanced_parens') {
      const s = generateBalancedParens(len, rng);
      return genResult(s, { text: s, length: s.length, chars: [...s] });
    }

    const charset =
      cfg.alphabet === 'custom'
        ? (String(cfg.customChars || '').length > 0 ? String(cfg.customChars) : 'abc')
        : (ALPHABET_PRESETS[cfg.alphabet] || ALPHABET_PRESETS.lower);
    const pool = [...charset];

    let chars;
    if (cfg.pattern === 'palindrome') {
      const half = Math.ceil(len / 2);
      const left = Array.from({ length: half }, () => rng.pick(pool));
      const right = left.slice(0, Math.floor(len / 2)).reverse();
      chars = [...left, ...right];
    } else if (cfg.pattern === 'repeating') {
      const period = Math.max(1, Math.min(len, Math.floor(Number(cfg.repeatPeriod) || 3)));
      const block = Array.from({ length: period }, () => rng.pick(pool));
      chars = Array.from({ length: len }, (_, i) => block[i % period]);
    } else if (cfg.pattern === 'no_adjacent_same') {
      const uniquePool = [...new Set(pool)];
      chars = [rng.pick(uniquePool)];
      for (let i = 1; i < len; i++) {
        if (uniquePool.length <= 1) {
          chars.push(uniquePool[0]);
        } else {
          const prev = chars[i - 1];
          const pick = uniquePool[rng.int(0, uniquePool.length - 2)];
          chars.push(pick === prev ? uniquePool[uniquePool.length - 1] : pick);
        }
      }
    } else {
      chars = Array.from({ length: len }, () => rng.pick(pool));
      if (cfg.pattern === 'sorted') chars.sort((a, b) => a.localeCompare(b));
    }

    const text = chars.join('');
    return genResult(text, { text, length: text.length, chars });
  },
};
