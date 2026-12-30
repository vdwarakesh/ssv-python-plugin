/**
 * FILE: complexity-generators/tree.js
 * PURPOSE:
 *   Tree CP & LeetCode parameter generator covering general, k-ary, binary,
 *   complete, full, perfect, BST, and balanced BST (AVL) trees with multiple
 *   representations, iterative builders/traversals, and config-aware exports.
 */

import { genResult, pyTuple } from './rng.js';
import { Types, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

const BINARY_TYPES = new Set([
  'binary',
  'complete_binary',
  'full_binary',
  'perfect_binary',
  'bst',
  'avl',
]);

const BST_TYPES = new Set(['bst', 'avl']);

function isBinaryFamily(cfg) {
  return BINARY_TYPES.has(cfg?.treeType);
}

function isBstFamily(cfg) {
  return BST_TYPES.has(cfg?.treeType);
}

function effectiveFormat(cfg) {
  const f = cfg?.format || 'edge_list';
  if (!isBinaryFamily(cfg) && (f === 'level_order' || f === 'nested_dict')) {
    return 'edge_list';
  }
  return f;
}

function isIndexOnlyFormat(cfg) {
  const f = effectiveFormat(cfg);
  return f === 'parent_array' || f === 'adj_list';
}

function isWeightedFormat(cfg) {
  const f = effectiveFormat(cfg);
  return f === 'edge_list' || f === 'adj_dict' || f === 'adj_list';
}

function isWeighted(cfg) {
  return Boolean(cfg?.weighted && isWeightedFormat(cfg));
}

function usesRandomIntValues(cfg) {
  if (isIndexOnlyFormat(cfg)) return false;
  if (isBstFamily(cfg)) return cfg?.labelType !== 'int_0' && cfg?.labelType !== 'int_1';
  return cfg?.labelType === 'random_int';
}

function resolveNodeType(cfg) {
  if (isIndexOnlyFormat(cfg) || isBstFamily(cfg)) return Types.INT;
  return cfg?.labelType === 'char' ? Types.STR : Types.INT;
}

function emptyNodeFallback(cfg) {
  if (isIndexOnlyFormat(cfg)) return 0;
  if (isBstFamily(cfg)) return cfg?.labelType === 'int_0' ? 0 : cfg?.labelType === 'int_1' ? 1 : Number(cfg?.minVal) || 0;
  if (cfg?.labelType === 'char') return 'A';
  if (cfg?.labelType === 'random_int') return Number(cfg?.minVal) || 1;
  return cfg?.labelType === 'int_1' ? 1 : 0;
}

function supportsShape(cfg) {
  const t = cfg?.treeType || 'general';
  return t !== 'complete_binary' && t !== 'perfect_binary' && t !== 'avl';
}

function getEffectiveShape(cfg) {
  const t = cfg?.treeType || 'general';
  const raw = cfg?.shape || 'random';
  if (t === 'complete_binary' || t === 'perfect_binary' || t === 'avl') return 'balanced';
  if (t === 'full_binary') return raw === 'balanced' ? 'balanced' : 'random';
  if (t === 'binary' || t === 'bst') {
    if (raw === 'star' || raw === 'caterpillar' || raw === 'line') return 'skewed_right';
    return raw;
  }
  if (raw === 'skewed_left' || raw === 'skewed_right' || raw === 'zigzag') return 'line';
  return raw;
}

function makeLabels(cfg, N, rng) {
  if (N <= 0) return [];
  if (isIndexOnlyFormat(cfg)) {
    return Array.from({ length: N }, (_, i) => i);
  }
  if (usesRandomIntValues(cfg)) {
    const lo = Math.min(Number(cfg?.minVal ?? 1), Number(cfg?.maxVal ?? 100));
    const hiRaw = Math.max(Number(cfg?.minVal ?? 1), Number(cfg?.maxVal ?? 100));
    const f = effectiveFormat(cfg);
    const mustBeUnique = isBstFamily(cfg) || f === 'adj_dict' || !cfg?.allowDuplicates;
    if (mustBeUnique) {
      const hi = Math.max(hiRaw, lo + N - 1);
      return rng.sampleIntRange(lo, hi, N, { unique: true });
    }
    return rng.sampleIntRange(lo, hiRaw, N, { unique: false });
  }
  if (cfg?.labelType === 'char' && !isBstFamily(cfg)) {
    return Array.from({ length: N }, (_, i) => (i < 26 ? String.fromCharCode(65 + i) : `N${i}`));
  }
  const start = cfg?.labelType === 'int_0' ? 0 : 1;
  return Array.from({ length: N }, (_, i) => start + i);
}

// --- Iterative Tree Builders (returns index-based structure) ---

function makeEmptyTreeArrays(N) {
  return {
    parentIdx: Array(N).fill(-1),
    leftIdx: Array(N).fill(-1),
    rightIdx: Array(N).fill(-1),
    childrenIdx: Array.from({ length: N }, () => []),
    depth: Array(N).fill(0),
    vals: Array(N).fill(0),
  };
}

function attachBinaryChild(tr, p, c, side) {
  tr.parentIdx[c] = p;
  tr.depth[c] = tr.depth[p] + 1;
  if (side === 'left') tr.leftIdx[p] = c;
  else tr.rightIdx[p] = c;
  tr.childrenIdx[p].push(c);
}

function buildGeneralTree(N, shape, kMax, rng) {
  const tr = makeEmptyTreeArrays(N);
  if (N <= 1) return tr;

  if (shape === 'line') {
    for (let v = 1; v < N; v++) {
      tr.parentIdx[v] = v - 1;
      tr.depth[v] = tr.depth[v - 1] + 1;
      tr.childrenIdx[v - 1].push(v);
    }
    return tr;
  }

  if (shape === 'star' && kMax === Infinity) {
    for (let v = 1; v < N; v++) {
      tr.parentIdx[v] = 0;
      tr.depth[v] = 1;
      tr.childrenIdx[0].push(v);
    }
    return tr;
  }

  if (shape === 'caterpillar') {
    const spine = Math.max(1, Math.floor(N / 2));
    for (let v = 1; v < spine; v++) {
      tr.parentIdx[v] = v - 1;
      tr.depth[v] = tr.depth[v - 1] + 1;
      tr.childrenIdx[v - 1].push(v);
    }
    const candidates = Array.from({ length: spine }, (_, i) => i).filter(
      (u) => tr.childrenIdx[u].length < kMax
    );
    for (let v = spine; v < N; v++) {
      if (!candidates.length) {
        const p = Math.floor((v - 1) / Math.max(2, kMax));
        tr.parentIdx[v] = p;
        tr.depth[v] = tr.depth[p] + 1;
        tr.childrenIdx[p].push(v);
        continue;
      }
      const pos = rng.int(0, candidates.length - 1);
      const p = candidates[pos];
      tr.parentIdx[v] = p;
      tr.depth[v] = tr.depth[p] + 1;
      tr.childrenIdx[p].push(v);
      if (tr.childrenIdx[p].length >= kMax) {
        candidates[pos] = candidates[candidates.length - 1];
        candidates.pop();
      }
    }
    return tr;
  }

  if (shape === 'balanced') {
    const width = kMax === Infinity ? Math.max(2, Math.min(4, Math.ceil(Math.sqrt(N)))) : Math.max(2, kMax);
    for (let v = 1; v < N; v++) {
      const p = Math.floor((v - 1) / width);
      tr.parentIdx[v] = p;
      tr.depth[v] = tr.depth[p] + 1;
      tr.childrenIdx[p].push(v);
    }
    return tr;
  }

  // Random general or k-ary tree in O(N)
  if (kMax === Infinity) {
    for (let v = 1; v < N; v++) {
      const p = rng.int(0, v - 1);
      tr.parentIdx[v] = p;
      tr.depth[v] = tr.depth[p] + 1;
      tr.childrenIdx[p].push(v);
    }
  } else {
    const open = [0];
    for (let v = 1; v < N; v++) {
      const pos = rng.int(0, open.length - 1);
      const p = open[pos];
      tr.parentIdx[v] = p;
      tr.depth[v] = tr.depth[p] + 1;
      tr.childrenIdx[p].push(v);
      if (tr.childrenIdx[p].length >= kMax) {
        open[pos] = open[open.length - 1];
        open.pop();
      }
      open.push(v);
    }
  }
  return tr;
}

function buildBinaryTree(treeType, N, shape, rng) {
  let actualN = N;
  if (treeType === 'full_binary' && N >= 2) {
    actualN = N % 2 === 0 ? N - 1 : N;
  } else if (treeType === 'perfect_binary' && N >= 1) {
    actualN = 1;
    while (actualN * 2 + 1 <= N) actualN = actualN * 2 + 1;
  }

  const tr = makeEmptyTreeArrays(actualN);
  if (actualN <= 1) return tr;

  if (treeType === 'complete_binary' || treeType === 'perfect_binary' || shape === 'balanced') {
    for (let v = 1; v < actualN; v++) {
      const p = Math.floor((v - 1) / 2);
      attachBinaryChild(tr, p, v, v % 2 === 1 ? 'left' : 'right');
    }
    return tr;
  }

  if (treeType === 'full_binary') {
    const leaves = [0];
    let head = 0;
    let nextId = 1;
    while (nextId < actualN) {
      let p;
      if (shape === 'balanced') {
        p = leaves[head++];
      } else {
        const pos = rng.int(0, leaves.length - 1);
        p = leaves[pos];
        leaves[pos] = leaves[leaves.length - 1];
        leaves.pop();
      }
      const l = nextId++;
      const r = nextId++;
      attachBinaryChild(tr, p, l, 'left');
      attachBinaryChild(tr, p, r, 'right');
      leaves.push(l, r);
    }
    return tr;
  }

  if (shape === 'skewed_left') {
    for (let v = 1; v < actualN; v++) attachBinaryChild(tr, v - 1, v, 'left');
    return tr;
  }
  if (shape === 'skewed_right') {
    for (let v = 1; v < actualN; v++) attachBinaryChild(tr, v - 1, v, 'right');
    return tr;
  }
  if (shape === 'zigzag') {
    for (let v = 1; v < actualN; v++) {
      attachBinaryChild(tr, v - 1, v, v % 2 === 1 ? 'right' : 'left');
    }
    return tr;
  }

  // Random binary tree using O(1) open-slot swap-pop
  const slots = [
    { nodeIdx: 0, side: 'left' },
    { nodeIdx: 0, side: 'right' },
  ];
  for (let v = 1; v < actualN; v++) {
    const pos = rng.int(0, slots.length - 1);
    const slot = slots[pos];
    slots[pos] = slots[slots.length - 1];
    slots.pop();
    attachBinaryChild(tr, slot.nodeIdx, v, slot.side);
    slots.push({ nodeIdx: v, side: 'left' }, { nodeIdx: v, side: 'right' });
  }
  return tr;
}

function buildBstTree(labels, shape, rng) {
  const N = labels.length;
  const tr = makeEmptyTreeArrays(N);
  if (N === 0) return tr;

  const sorted = labels.slice().sort((a, b) => a - b);

  if (shape === 'balanced') {
    // Iterative mid-split construction to avoid recursion overflow
    let nextId = 0;
    tr.vals[nextId] = sorted[(N - 1) >> 1];
    const mid0 = (N - 1) >> 1;
    nextId = 1;
    const stack = [
      { lo: mid0 + 1, hi: N - 1, parent: 0, side: 'right' },
      { lo: 0, hi: mid0 - 1, parent: 0, side: 'left' },
    ];
    while (stack.length > 0) {
      const task = stack.pop();
      if (task.lo > task.hi) continue;
      const mid = (task.lo + task.hi) >> 1;
      const id = nextId++;
      tr.vals[id] = sorted[mid];
      attachBinaryChild(tr, task.parent, id, task.side);
      stack.push({ lo: mid + 1, hi: task.hi, parent: id, side: 'right' });
      stack.push({ lo: task.lo, hi: mid - 1, parent: id, side: 'left' });
    }
    return tr;
  }

  if (shape === 'skewed_left') {
    tr.vals[0] = sorted[N - 1];
    for (let i = 1; i < N; i++) {
      tr.vals[i] = sorted[N - 1 - i];
      attachBinaryChild(tr, i - 1, i, 'left');
    }
    return tr;
  }

  if (shape === 'skewed_right') {
    tr.vals[0] = sorted[0];
    for (let i = 1; i < N; i++) {
      tr.vals[i] = sorted[i];
      attachBinaryChild(tr, i - 1, i, 'right');
    }
    return tr;
  }

  if (shape === 'zigzag') {
    let lo = 0;
    let hi = N - 1;
    tr.vals[0] = sorted[lo++];
    for (let i = 1; i < N; i++) {
      if (i % 2 === 1) {
        tr.vals[i] = sorted[hi--];
        attachBinaryChild(tr, i - 1, i, 'right');
      } else {
        tr.vals[i] = sorted[lo++];
        attachBinaryChild(tr, i - 1, i, 'left');
      }
    }
    return tr;
  }

  // Random insertion order (iterative BST insert)
  const insertOrder = rng.shuffle(sorted.slice());
  tr.vals[0] = insertOrder[0];
  for (let i = 1; i < N; i++) {
    const val = insertOrder[i];
    tr.vals[i] = val;
    let cur = 0;
    while (true) {
      if (val < tr.vals[cur]) {
        if (tr.leftIdx[cur] === -1) {
          attachBinaryChild(tr, cur, i, 'left');
          break;
        }
        cur = tr.leftIdx[cur];
      } else {
        if (tr.rightIdx[cur] === -1) {
          attachBinaryChild(tr, cur, i, 'right');
          break;
        }
        cur = tr.rightIdx[cur];
      }
    }
  }
  return tr;
}

// --- Iterative Traversal & Graph Metric Helpers ---

function computePreorder(meta) {
  const N = meta?.N || 0;
  if (!N) return [];
  const out = [];
  const stack = [0];
  while (stack.length > 0) {
    const u = stack.pop();
    out.push(meta.vals[u]);
    const ch = meta.childrenIdx[u];
    for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
  }
  return out;
}

function computeInorder(meta) {
  const N = meta?.N || 0;
  if (!N) return [];
  const out = [];
  const stack = [];
  let cur = 0;
  while (cur !== -1 || stack.length > 0) {
    while (cur !== -1) {
      stack.push(cur);
      cur = meta.leftIdx[cur];
    }
    cur = stack.pop();
    out.push(meta.vals[cur]);
    cur = meta.rightIdx[cur];
  }
  return out;
}

function computePostorder(meta) {
  const N = meta?.N || 0;
  if (!N) return [];
  const out = [];
  const stack = [0];
  while (stack.length > 0) {
    const u = stack.pop();
    out.push(meta.vals[u]);
    const ch = meta.childrenIdx[u];
    for (let i = 0; i < ch.length; i++) stack.push(ch[i]);
  }
  out.reverse();
  return out;
}

function computeBfsValues(meta) {
  const N = meta?.N || 0;
  if (!N) return [];
  const q = [0];
  const out = [];
  for (let head = 0; head < q.length; head++) {
    const u = q[head];
    out.push(meta.vals[u]);
    for (const c of meta.childrenIdx[u]) q.push(c);
  }
  return out;
}

function computeDiameterPath(meta) {
  const N = meta?.N || 0;
  if (N === 0) return [];
  if (N === 1) return [meta.vals[0]];

  const bfsFarthest = (start) => {
    const prev = Array(N).fill(-1);
    const seen = new Uint8Array(N);
    const q = [start];
    seen[start] = 1;
    let far = start;
    for (let head = 0; head < q.length; head++) {
      const u = q[head];
      far = u;
      const p = meta.parentIdx[u];
      if (p !== -1 && !seen[p]) {
        seen[p] = 1;
        prev[p] = u;
        q.push(p);
      }
      for (const c of meta.childrenIdx[u]) {
        if (!seen[c]) {
          seen[c] = 1;
          prev[c] = u;
          q.push(c);
        }
      }
    }
    return { far, prev };
  };

  const first = bfsFarthest(0);
  const second = bfsFarthest(first.far);
  const path = [];
  let cur = second.far;
  while (cur !== -1) {
    path.push(meta.vals[cur]);
    cur = second.prev[cur];
  }
  path.reverse();
  return path;
}

function buildLevelOrderArray(tr) {
  const N = tr.vals.length;
  if (N === 0) return [];
  const q = [0];
  const out = [];
  for (let head = 0; head < q.length; head++) {
    const u = q[head];
    if (u === -1) {
      out.push(null);
      continue;
    }
    out.push(tr.vals[u]);
    q.push(tr.leftIdx[u], tr.rightIdx[u]);
  }
  while (out.length > 0 && out[out.length - 1] === null) out.pop();
  return out;
}

function buildNestedDict(tr) {
  const N = tr.vals.length;
  if (N === 0) return null;
  const order = [0];
  for (let head = 0; head < order.length; head++) {
    const u = order[head];
    if (tr.leftIdx[u] !== -1) order.push(tr.leftIdx[u]);
    if (tr.rightIdx[u] !== -1) order.push(tr.rightIdx[u]);
  }
  const nodes = new Array(N);
  for (let i = order.length - 1; i >= 0; i--) {
    const u = order[i];
    nodes[u] = {
      val: tr.vals[u],
      left: tr.leftIdx[u] !== -1 ? nodes[tr.leftIdx[u]] : null,
      right: tr.rightIdx[u] !== -1 ? nodes[tr.rightIdx[u]] : null,
    };
  }
  return nodes[0];
}

export default {
  id: 'tree',
  name: 'Tree',
  proxyCategory: 'tree',
  entityTypes: [
    'tree',
    'binary tree',
    'binary search tree',
    'bst',
    'avl tree',
    'complete binary tree',
    'n-ary tree',
  ],
  dimensions: { n: 'sim.dimNodes' },
  cpHint: 'Typical CP / LeetCode limits: n ≤ 2×10^5 for DFS/BFS/LCA/HLD, n ≤ 5,000 for O(n^2) tree DP.',

  resolveType(cfg) {
    const node = resolveNodeType(cfg);
    const f = effectiveFormat(cfg);
    if (f === 'parent_array') return Types.list(Types.INT);
    if (f === 'level_order') return Types.list(Types.ANY);
    if (f === 'nested_dict') return Types.dict(Types.STR, Types.ANY);
    if (f === 'edge_list') {
      return Types.list(isWeighted(cfg) ? Types.tuple(node, node, Types.INT) : Types.tuple(node, node));
    }
    const nbr = isWeighted(cfg) ? Types.tuple(node, Types.INT) : node;
    if (f === 'adj_list') return Types.list(Types.list(nbr));
    return Types.dict(node, Types.list(nbr));
  },

  getFormatHint(cfg) {
    const node = formatTypeHint(resolveNodeType(cfg));
    const f = effectiveFormat(cfg);
    if (f === 'level_order') return `list[${node} | None]`;
    if (f === 'nested_dict') return 'dict[str, Any] | None';
    return formatTypeHint(this.resolveType(cfg));
  },

  extractDims(_val, _cfg, meta) {
    return { n: meta?.N ?? 0 };
  },

  extractDsMeta(_val, cfg, meta) {
    if (!meta?.N) return {};
    const f = effectiveFormat(cfg);
    const labels =
      f === 'adj_list' || f === 'parent_array'
        ? Object.fromEntries(meta.vals.map((v, i) => [String(i), String(v)]))
        : Object.fromEntries(meta.vals.map((v) => [String(v), String(v)]));
    return {
      rootId: String(meta.vals[0]),
      nodeLabels: labels,
    };
  },

  exports: [
    {
      id: 'N',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Node Count (N)',
      description: 'Actual number of nodes in the tree (respects full/perfect rounding).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.N ?? 0,
    },
    {
      id: 'E',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Edge Count (E = N - 1)',
      description: 'Number of edges in the tree.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => Math.max(0, (srcEntry.meta?.N ?? 0) - 1),
    },
    {
      id: 'height',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Tree Height',
      description: 'Maximum edge depth from root to leaf (useful for k-th ancestor queries).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.height ?? 0,
    },
    {
      id: 'root',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Root Node',
      description: 'The root node value/label.',
      valueType: (cfg) => resolveNodeType(cfg),
      sampleOne: (srcEntry) =>
        srcEntry.meta?.N > 0 ? srcEntry.meta.vals[0] : emptyNodeFallback(srcEntry.config),
    },
    {
      id: 'nodes',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Tree Nodes',
      singularLabel: 'Random Tree Node',
      pluralLabel: 'Random Tree Nodes',
      description: 'Samples one or more nodes matching the tree label/value type.',
      valueType: (cfg) => resolveNodeType(cfg),
      getItems: (srcEntry) => srcEntry.meta?.vals || [],
      emptyFallback: (cfg) => emptyNodeFallback(cfg),
    },
    {
      id: 'leaves',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Leaf Nodes',
      singularLabel: 'Random Leaf Node',
      pluralLabel: 'Leaf Nodes',
      description: 'Samples leaf nodes (nodes with no children).',
      valueType: (cfg) => resolveNodeType(cfg),
      getItems: (srcEntry) => (srcEntry.meta?.leafIndices || []).map((i) => srcEntry.meta.vals[i]),
      emptyFallback: (cfg) => emptyNodeFallback(cfg),
    },
    {
      id: 'internal_nodes',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Internal Nodes',
      singularLabel: 'Random Internal Node',
      pluralLabel: 'Internal Nodes',
      description: 'Samples non-leaf nodes (nodes with at least one child).',
      valueType: (cfg) => resolveNodeType(cfg),
      getItems: (srcEntry) => {
        const meta = srcEntry.meta;
        if (!meta?.N) return [];
        const out = [];
        for (let i = 0; i < meta.N; i++) {
          if (meta.childrenIdx[i].length > 0) out.push(meta.vals[i]);
        }
        return out;
      },
      emptyFallback: (cfg) => emptyNodeFallback(cfg),
    },
    {
      id: 'target_not_in_tree',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Value NOT in Tree',
      description: 'Generates a value of the same type guaranteed absent from the tree.',
      valueType: (cfg) => resolveNodeType(cfg),
      sampleOne: (srcEntry, { rng }) => {
        const vals = srcEntry.meta?.vals || [];
        const nt = resolveNodeType(srcEntry.config);
        if (nt.kind === 'str') {
          const used = new Set(vals);
          let s = 'ZZ';
          while (used.has(s)) s += 'Z';
          return s;
        }
        if (!vals.length) return 1;
        const maxV = vals.reduce((m, v) => (v > m ? v : m), vals[0]);
        return Math.floor(Number(maxV)) + rng.int(1, 10);
      },
    },
    {
      id: 'edge_weights',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Edge Weights',
      singularLabel: 'Random Edge Weight',
      pluralLabel: 'Edge Weights',
      description: 'Samples edge weights from the weighted tree.',
      available: (cfg) => isWeighted(cfg),
      valueType: () => Types.INT,
      getItems: (srcEntry) => (srcEntry.meta?.edges || []).map((e) => e.w),
      emptyFallback: (cfg) => Number(cfg?.minWeight) || 1,
    },
    {
      id: 'subtree_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Random Subtree Sum',
      description: 'Sum of node values in a randomly chosen subtree.',
      available: (cfg) => resolveNodeType(cfg).kind === 'int',
      valueType: () => Types.INT,
      sampleOne: (srcEntry, { rng }) => {
        const meta = srcEntry.meta;
        if (!meta?.N) return 0;
        const pick = rng.int(0, meta.N - 1);
        let sum = 0;
        const stack = [pick];
        while (stack.length > 0) {
          const u = stack.pop();
          sum += Number(meta.vals[u]);
          for (const c of meta.childrenIdx[u]) stack.push(c);
        }
        return sum;
      },
    },
    {
      id: 'root_to_leaf_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Root-to-Leaf Path Sum',
      description: 'Sum along a random root-to-leaf path (guaranteed solvable Path Sum target).',
      available: (cfg) => resolveNodeType(cfg).kind === 'int',
      valueType: () => Types.INT,
      sampleOne: (srcEntry, { rng }) => {
        const meta = srcEntry.meta;
        if (!meta?.leafIndices?.length) return 0;
        let cur = rng.pick(meta.leafIndices);
        let sum = 0;
        while (cur !== -1) {
          sum += Number(meta.vals[cur]);
          cur = meta.parentIdx[cur];
        }
        return sum;
      },
    },
    {
      id: 'node_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Node Pairs (u, v) for LCA / Path Queries',
      pluralLabel: 'LCA / Path Query Pairs (u, v)',
      description: 'Generates distinct node pairs (u, v) for LCA, distance, or path queries.',
      valueType: (cfg) => {
        const nt = resolveNodeType(cfg);
        return Types.tuple(nt, nt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const meta = srcEntry.meta;
        const N = meta?.N || 0;
        if (N < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        const maxPairs = N * (N - 1);
        const target = unique ? Math.min(count, maxPairs) : count;
        let guard = target * 12 + 48;
        while (pairs.length < target && guard-- > 0) {
          const i = rng.int(0, N - 1);
          const j = rng.int(0, N - 1);
          if (i === j) continue;
          const key = `${i}:${j}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([meta.vals[i], meta.vals[j]]);
        }
        return pairs;
      },
    },
    {
      id: 'ancestor_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Ancestor–Descendant Pairs (anc, desc)',
      pluralLabel: 'Ancestor–Descendant Pairs (anc, desc)',
      description: 'Generates pairs where the first node is a strict ancestor of the second.',
      valueType: (cfg) => {
        const nt = resolveNodeType(cfg);
        return Types.tuple(nt, nt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const meta = srcEntry.meta;
        const N = meta?.N || 0;
        if (N < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 16 + 48;
        while (pairs.length < count && guard-- > 0) {
          const descIdx = rng.int(1, N - 1);
          const stepsUp = rng.int(1, Math.max(1, meta.depth[descIdx]));
          let ancIdx = descIdx;
          for (let s = 0; s < stepsUp && meta.parentIdx[ancIdx] !== -1; s++) {
            ancIdx = meta.parentIdx[ancIdx];
          }
          if (ancIdx === descIdx) continue;
          const key = `${ancIdx}:${descIdx}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([meta.vals[ancIdx], meta.vals[descIdx]]);
        }
        return pairs;
      },
    },
    {
      id: 'existing_edges',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Tree Edges (parent, child)',
      pluralLabel: 'Tree Edges (parent, child)',
      description: 'Samples (parent, child) pairs from the actual edges in the tree.',
      valueType: (cfg) => {
        const nt = resolveNodeType(cfg);
        return Types.tuple(nt, nt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const edges = (srcEntry.meta?.edges || []).map((e) => [e.u, e.v]);
        return rng.sample(edges, count, { unique });
      },
    },
    {
      id: 'inorder',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Inorder Traversal',
      description: 'Iterative inorder node list (strictly sorted for BST / AVL).',
      available: (cfg) => isBinaryFamily(cfg),
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry) => computeInorder(srcEntry.meta),
    },
    {
      id: 'preorder',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Preorder Traversal',
      description: 'Iterative preorder node list (pairs with Inorder to reconstruct trees).',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry) => computePreorder(srcEntry.meta),
    },
    {
      id: 'postorder',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Postorder Traversal',
      description: 'Iterative postorder node list.',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry) => computePostorder(srcEntry.meta),
    },
    {
      id: 'bfs_order',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Level-Order Values (No Nulls)',
      description: 'BFS order of node values without None placeholders.',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry) => computeBfsValues(srcEntry.meta),
    },
    {
      id: 'root_to_leaf_path',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Root-to-Leaf Path',
      description: 'Ordered sequence of nodes from the root down to a random leaf.',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry, { rng }) => {
        const meta = srcEntry.meta;
        if (!meta?.leafIndices?.length) return [];
        const path = [];
        let cur = rng.pick(meta.leafIndices);
        while (cur !== -1) {
          path.push(meta.vals[cur]);
          cur = meta.parentIdx[cur];
        }
        return path.reverse();
      },
    },
    {
      id: 'diameter_path',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Diameter Path (Longest Simple Path)',
      description: 'Returns a longest path in the tree found via two-pass BFS.',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry) => computeDiameterPath(srcEntry.meta),
    },
  ],

  schema: [
    { key: 'nodes', label: 'Nodes (N)', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 7 } },
    {
      key: 'treeType',
      label: 'Tree Type',
      type: 'select',
      options: [
        'general',
        'k_ary',
        'binary',
        'complete_binary',
        'full_binary',
        'perfect_binary',
        'bst',
        'avl',
      ],
      optionLabels: {
        general: 'General / N-ary Tree',
        k_ary: 'K-ary Tree (Max K Children)',
        binary: 'Binary Tree',
        complete_binary: 'Complete Binary Tree',
        full_binary: 'Full / Proper Binary Tree (0 or 2)',
        perfect_binary: 'Perfect Binary Tree (2ʰ - 1)',
        bst: 'Binary Search Tree (BST)',
        avl: 'Balanced BST (AVL)',
      },
      optionDescriptions: {
        general: 'Arbitrary branching factor (standard CP trees).',
        k_ary: 'Limits every node to at most K children.',
        binary: 'Each node has optional left and/or right children.',
        complete_binary: 'Filled level-by-level left to right (heap layout).',
        full_binary: 'Every node has 0 or 2 children (even N rounds down to odd).',
        perfect_binary: 'All leaves share the same depth (N rounds down to 2ʰ - 1).',
        bst: 'Satisfies strict left < node < right ordering on distinct integers.',
        avl: 'Height-balanced BST constructed via median splits.',
      },
      default: 'binary',
    },
    {
      key: 'kBranch',
      label: 'Max Children (K)',
      type: 'number',
      min: 2,
      max: 32,
      default: 3,
      allowGlobalRef: false,
      description: 'Maximum number of children per node when Tree Type is K-ary.',
      when: (cfg) => cfg.treeType === 'k_ary',
    },
    {
      key: 'shape',
      label: 'Shape',
      type: 'select',
      options: ['random', 'balanced', 'skewed_left', 'skewed_right', 'zigzag', 'line', 'star', 'caterpillar'],
      optionLabels: {
        random: 'Random',
        balanced: 'Balanced (Low Height)',
        skewed_left: 'Skewed Left (Worst Case)',
        skewed_right: 'Skewed Right (Worst Case)',
        zigzag: 'Zigzag Chain',
        line: 'Chain / Bamboo',
        star: 'Star Tree',
        caterpillar: 'Caterpillar',
      },
      optionDescriptions: {
        random: 'Randomized valid tree structure.',
        balanced: 'Minimizes tree height.',
        skewed_left: 'Degenerate chain leaning left (binary/BST worst case).',
        skewed_right: 'Degenerate chain leaning right (binary/BST worst case).',
        zigzag: 'Alternates left and right down a single path.',
        line: 'Single path of length N - 1 (general/k-ary worst case).',
        star: 'Root connects directly to all other nodes (general tree).',
        caterpillar: 'Central spine with leaves attached along it.',
      },
      default: 'random',
      when: (cfg) => supportsShape(cfg),
    },
    {
      key: 'format',
      label: 'Format',
      type: 'select',
      options: ['level_order', 'nested_dict', 'edge_list', 'adj_dict', 'adj_list', 'parent_array'],
      optionLabels: {
        level_order: 'Level-Order Array (LeetCode)',
        nested_dict: 'Nested Dict (val/left/right)',
        edge_list: 'Edge List',
        adj_dict: 'Adjacency Dictionary',
        adj_list: 'Adjacency List (0-indexed)',
        parent_array: 'Parent Array (parent[root] = -1)',
      },
      optionDescriptions: {
        level_order: 'BFS array with None placeholders (binary trees only).',
        nested_dict: "Recursive dict {'val', 'left', 'right'} (binary trees only).",
        edge_list: 'List of (u, v) or (u, v, weight) edge tuples.',
        adj_dict: 'Dict mapping each node label to its neighbor list.',
        adj_list: '0-indexed list where adj[u] lists neighbors of u.',
        parent_array: '0-indexed array where parent[root] = -1.',
      },
      default: 'edge_list',
    },
    {
      key: 'labelType',
      label: 'Node Labels / Values',
      type: 'select',
      options: ['int_0', 'int_1', 'random_int', 'char'],
      optionLabels: {
        int_0: '0-Indexed Integers (0..N-1)',
        int_1: '1-Indexed Integers (1..N)',
        random_int: 'Random Integers (Min/Max)',
        char: 'Letters (A, B, ...)',
      },
      optionDescriptions: {
        int_0: 'Sequential integers starting from 0.',
        int_1: 'Sequential integers starting from 1.',
        random_int: 'Samples integers in [Min Value, Max Value].',
        char: 'Letter labels A..Z (then N26, ...); non-BST only.',
      },
      default: 'int_1',
      when: (cfg) => !isIndexOnlyFormat(cfg),
    },
    {
      key: 'minVal',
      label: 'Min Value',
      type: 'number',
      default: 1,
      description: 'Lower bound for random integer node values.',
      when: (cfg) => usesRandomIntValues(cfg),
    },
    {
      key: 'maxVal',
      label: 'Max Value',
      type: 'number',
      default: 100,
      description: 'Upper bound for random integer node values.',
      when: (cfg) => usesRandomIntValues(cfg),
    },
    {
      key: 'allowDuplicates',
      label: 'Allow Duplicate Values',
      type: 'boolean',
      default: false,
      onDescription: 'Allows repeated values across different nodes.',
      offDescription: 'Forces all node values to be distinct.',
      when: (cfg) =>
        usesRandomIntValues(cfg) &&
        !isBstFamily(cfg) &&
        (effectiveFormat(cfg) === 'level_order' || effectiveFormat(cfg) === 'nested_dict'),
    },
    {
      key: 'directed',
      label: 'Directed (Parent → Child)',
      type: 'boolean',
      default: false,
      onDescription: 'Edges point one way from parent to child.',
      offDescription: 'Undirected tree edges (bidirectional in adjacency representations).',
      when: (cfg) => isWeightedFormat(cfg),
    },
    {
      key: 'weighted',
      label: 'Weighted Edges',
      type: 'boolean',
      default: false,
      onDescription: 'Attaches a random integer weight to every edge.',
      offDescription: 'Unweighted tree edges.',
      when: (cfg) => isWeightedFormat(cfg),
    },
    {
      key: 'minWeight',
      label: 'Min Weight',
      type: 'number',
      default: 1,
      description: 'Minimum edge weight when Weighted is enabled.',
      when: (cfg) => isWeighted(cfg),
    },
    {
      key: 'maxWeight',
      label: 'Max Weight',
      type: 'number',
      default: 10,
      description: 'Maximum edge weight when Weighted is enabled.',
      when: (cfg) => isWeighted(cfg),
    },
    {
      key: 'shuffleEdges',
      label: 'Shuffle Edge List',
      type: 'boolean',
      default: false,
      onDescription: 'Shuffles edge order (and randomizes endpoint order when undirected) to stress-test solvers.',
      offDescription: 'Keeps edges ordered from root downward.',
      when: (cfg) => effectiveFormat(cfg) === 'edge_list',
    },
  ],

  generate(cfg, { rng, resolveBound }) {
    const requestedN = Math.max(0, resolveBound(cfg.nodes));
    const treeType = cfg?.treeType || 'general';
    const format = effectiveFormat(cfg);
    const shape = getEffectiveShape(cfg);
    const weighted = isWeighted(cfg);

    if (requestedN === 0) {
      const emptyOut =
        format === 'adj_dict' ? new Map() : format === 'nested_dict' ? null : [];
      return genResult(emptyOut, {
        N: 0,
        height: 0,
        vals: [],
        parentIdx: [],
        leftIdx: [],
        rightIdx: [],
        childrenIdx: [],
        depth: [],
        leafIndices: [],
        edges: [],
      });
    }

    let tr;
    if (isBstFamily(cfg)) {
      const labels = makeLabels(cfg, requestedN, rng);
      tr = buildBstTree(labels, shape, rng);
    } else if (isBinaryFamily(cfg)) {
      tr = buildBinaryTree(treeType, requestedN, shape, rng);
      tr.vals = makeLabels(cfg, tr.vals.length, rng);
    } else {
      const kMax = treeType === 'k_ary' ? Math.max(2, Math.floor(Number(cfg?.kBranch) || 3)) : Infinity;
      tr = buildGeneralTree(requestedN, shape, kMax, rng);
      tr.vals = makeLabels(cfg, tr.vals.length, rng);
    }

    const N = tr.vals.length;
    const leafIndices = [];
    let height = 0;
    for (let i = 0; i < N; i++) {
      if (tr.depth[i] > height) height = tr.depth[i];
      if (tr.childrenIdx[i].length === 0) leafIndices.push(i);
    }

    const edgesMeta = [];
    const edgeList = format === 'edge_list' ? [] : null;
    const adjDict = format === 'adj_dict' ? new Map(tr.vals.map((v) => [v, []])) : null;
    const adjList = format === 'adj_list' ? Array.from({ length: N }, () => []) : null;

    for (let v = 1; v < N; v++) {
      const u = tr.parentIdx[v];
      const w = weighted ? rng.int(cfg.minWeight, cfg.maxWeight) : 1;
      const lu = tr.vals[u];
      const lv = tr.vals[v];
      edgesMeta.push(weighted ? { u: lu, v: lv, w } : { u: lu, v: lv });

      if (format === 'edge_list') {
        const flip = !cfg.directed && cfg.shuffleEdges && rng.bool(0.5);
        const a = flip ? lv : lu;
        const b = flip ? lu : lv;
        edgeList.push(weighted ? pyTuple(a, b, w) : pyTuple(a, b));
      } else if (format === 'adj_dict') {
        adjDict.get(lu).push(weighted ? pyTuple(lv, w) : lv);
        if (!cfg.directed) adjDict.get(lv).push(weighted ? pyTuple(lu, w) : lu);
      } else if (format === 'adj_list') {
        adjList[u].push(weighted ? pyTuple(v, w) : v);
        if (!cfg.directed) adjList[v].push(weighted ? pyTuple(u, w) : u);
      }
    }

    if (format === 'edge_list' && cfg.shuffleEdges) {
      rng.shuffle(edgeList);
    }

    const output =
      format === 'parent_array'
        ? tr.parentIdx
        : format === 'level_order'
          ? buildLevelOrderArray(tr)
          : format === 'nested_dict'
            ? buildNestedDict(tr)
            : format === 'adj_dict'
              ? adjDict
              : format === 'adj_list'
                ? adjList
                : edgeList;

    return genResult(output, {
      N,
      height,
      vals: tr.vals,
      parentIdx: tr.parentIdx,
      leftIdx: tr.leftIdx,
      rightIdx: tr.rightIdx,
      childrenIdx: tr.childrenIdx,
      depth: tr.depth,
      leafIndices,
      edges: edgesMeta,
    });
  },
};
