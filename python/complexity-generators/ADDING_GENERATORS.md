# Adding New Parameter Generators & Dependencies

This directory uses a **Provider → Adapter → Consumer** architecture so new CP data structures (like `tree`, `matrix`, `intervals`, or `trie`) plug in cleanly **without touching `tle-workbench.js`, `resolver.js`, or any existing generator**.

---

## Quick 2-Step Checklist

1. Create `complexity-generators/<your_plugin>.js` exporting a plugin object (as `export default` or named exports if bundling multiple plugins in one file).
2. Add `"<your_plugin>.js"` to `complexity-generators/manifest.json`.

Once listed in `manifest.json`, `loadBuiltinGenerators()` automatically discovers it, renders its UI form, exposes its typed dependencies to every downstream parameter (`int`, `str`, `array`, `graph`, etc.), and validates upstream config changes reactively.

---

## How the Architecture Works

| Module | Responsibility |
| :--- | :--- |
| `rng.js` | Deterministic Mulberry32 PRNG (`rng.int`, `rng.float`, `rng.bool`, `rng.pick`, `rng.shuffle`, `rng.sample`, `rng.sampleIntRange`), `pyTuple`, `toPython`, and `genResult(value, meta)`. |
| `types.js` | Value type descriptors (`Types.INT`, `Types.STR`, `Types.list(T)`, `Types.tuple(...)`, `Types.dict(K, V)`, `Types.matrix(T)`) and strict compatibility checks. |
| `bindings.js` | Generic adapters bridging 5 universal capability kinds (`scalar`, `pool`, `size`, `pair_pool`, `sequence`) to compatible consumers (`int`, `float`, `bool`, `str`, `array`). |
| `resolver.js` | Evaluates `when` field visibility, computes live types, finds valid upstream bindings & `size` bounds, diagnoses type/config mismatches, and executes generation in order. |

### Key Design Rule: Always Emit `genResult(value, meta)`
Downstream bindings should **never parse your serialized Python format**. Instead, return `genResult(outputValue, meta)` where `meta` stores canonical, representation-independent data (e.g., `nodes[]`, `root`, `leaves[]`, `edges[]`, `N`, `height`).

That way, switching a `tree` from `edge_list` to `parent_array` or `adj_dict` never breaks a single downstream parameter.

---

## Plugin Contract Reference

```js
import { genResult, pyTuple } from './rng.js';
import { Types, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

export default {
  // --- Identity & Complexity Analyzer Metadata ---
  id: 'my_plugin',                   // Unique stable ID (persisted in saved JSON)
  name: 'My Structure',              // Display label in UI
  proxyCategory: 'tree',                // Or dynamic: getDsCategory(cfg) => 'tree' | 'graph' | 'matrix' | 'array'
  entityTypes: ['tree', 'bst'],      // Optional auto-matching for practice templates
  dimensions: { n: 'nodes' },        // Dimension labels shown in Big-O results
  cpHint: 'Typical CP limits...',    // Optional helper note

  // --- Consumer Role (optional; only needed if THIS plugin consumes upstream exports) ---
  // 'primitive' (uses acceptedType) | 'array' | 'custom'
  consumerRole: 'custom',
  // acceptedType: Types.INT,        // Required if consumerRole === 'primitive'

  // --- Config-Aware Type & Hints ---
  resolveType(cfg) {
    return Types.list(Types.INT);    // Must accurately reflect cfg (e.g., int vs str labels)
  },
  getFormatHint(cfg) {
    return formatTypeHint(this.resolveType(cfg));
  },

  // --- Big-O Probing Metadata ---
  extractDims(val, cfg, meta) {
    return { n: meta.N };            // Read from meta whenever possible
  },
  extractDsMeta(val, cfg, meta) {    // Optional: visualizer metadata (e.g., nodeLabels, rootId)
    return {};
  },

  // --- Typed Capabilities Exposed to Downstream Parameters ---
  exports: [ /* see Capability Kinds below */ ],

  // --- Declarative Config Form ---
  schema: [ /* see Schema Field Types below */ ],

  // --- Deterministic Generator ---
  generate(cfg, { rng, resolveBound }) {
    // NEVER use Math.random() - always use `rng`
    return genResult(value, meta);
  },
};
```

---

## Schema Field Types & Conditional Visibility (`when`)

Every entry in `schema` supports an optional `when(cfg, ctx)` predicate. When `when` returns `false`, the field is automatically hidden in the UI without losing its saved value.

| `type` | Config Shape | Extra Properties | Notes |
| :--- | :--- | :--- | :--- |
| `bound` | `{ mode: 'exact'\|'max'\|'fixed'\|'arg', ref: 'n', fixed: 6 }` | - | Automatically supports Global Variables, Fixed constants, AND any upstream `size` export (e.g. `graph.V`, `tree.N`)! Resolve via `resolveBound(cfg.myField)`. |
| `select` | `'opt_a'` | `options`, `optionLabels`, `optionDescriptions` | Triggers reactive UI re-render on change (updates `when` and downstream binding validity). |
| `boolean` | `true` / `false` | `onDescription`, `offDescription` | Triggers reactive UI re-render on change. |
| `number` | `42` or `{ __varRef: 'n' }` | `min`, `max`, `step`, `allowGlobalRef`, `description` | Set `allowGlobalRef: false` for probabilities/ratios/small fixed counts. |
| `text` | `'abc'` | `description` | Plain string input. |

---

## Capability `exports`: How 1:1 Dependencies Auto-Wire

Declare what your structure can provide in `exports`. Every export supports:
* `available(srcCfg, srcResolvedType)` *(optional)* - return `false` to hide the export when the source config doesn't support it (e.g. `edge_weights` when `!cfg.weighted`). If a downstream argument was bound to it and the user disables `weighted`, the UI immediately shows an incompatibility warning.
* `valueType(srcCfg, srcResolvedType)` - dynamically returns a `Types.*` descriptor (e.g. `cfg.labelType === 'char' ? Types.STR : Types.INT`).

### The 5 Capability Kinds

| `kind` | Required Method(s) | Automatically Unlocks For... |
| :--- | :--- | :--- |
| `CAPABILITY_KINDS.SCALAR` | `sampleOne(srcEntry, ctx, opts)` | Matching primitive (`int`, `float`, `bool`, `str`) |
| `CAPABILITY_KINDS.POOL` | `getItems(srcEntry, ctx)` **or** `sample(srcEntry, ctx, { count, unique })`, optional `emptyFallback(cfg)`, optional `isCharPool: true` | Matching primitive (samples 1 item) **AND** `array` (samples `k` items with `size`, `unique`, and `order` still configurable!). If `isCharPool: true`, also unlocks `str` (generates a string of `length` from the char pool). |
| `CAPABILITY_KINDS.SIZE` | `getSize(srcEntry, ctx)` | `int` (with CP modifiers like `exact`, `[1, size]`, `[0, size-1]`, `size-1`, `size/2`) **AND** every `bound` field on every downstream plugin (e.g., vertex-weight `array` of length `tree.N`, or `V × V` matrix). |
| `CAPABILITY_KINDS.PAIR_POOL` | `samplePairs(srcEntry, ctx, { count, unique, asTuple })` | `array` (generates `q` query pairs/tuples with configurable `size`, `unique`, and `Tuples (u, v)` vs `Lists [u, v]`). |
| `CAPABILITY_KINDS.SEQUENCE` | `derive(srcEntry, ctx, opts)`, optional `supportsLengthBound: true` | `array` (if `valueType` is `Types.list(T)`) or `str` (if `valueType` is `Types.STR`). Keeps the `size`/`length` field visible when `supportsLengthBound: true`. |

---

## Complete Blueprint: Adding `tree.js`

Below is a drop-in blueprint for `complexity-generators/tree.js`. Adding this single file and adding `"tree.js"` to `manifest.json` immediately gives you:
* `int` / `str` auto-filtered to node label type (random node, root, random leaf, `N`, `height`)
* `array` of `k` distinct nodes or leaves, node-weight array aligned to `tree.N`, `q` `(u, v)` LCA queries, `q` `(ancestor, descendant)` pairs, `q` tree edges, and random root-to-leaf / simple paths
* Automatic invalidation if `labelType` switches between `int_0` and `char`, or `weighted` toggles off.

```javascript
import { genResult, pyTuple } from './rng.js';
import { Types, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

function isIndexOnlyFormat(cfg) {
  return cfg?.format === 'parent_array' || cfg?.format === 'adj_list';
}

function resolveNodeType(cfg) {
  if (isIndexOnlyFormat(cfg)) return Types.INT;
  return cfg?.labelType === 'char' ? Types.STR : Types.INT;
}

function emptyNodeFallback(cfg) {
  if (isIndexOnlyFormat(cfg)) return 0;
  if (cfg?.labelType === 'char') return 'A';
  return cfg?.labelType === 'int_1' ? 1 : 0;
}

export default {
  id: 'tree',
  name: 'Tree',
  proxyCategory: 'tree',
  entityTypes: ['tree', 'binary tree', 'bst', 'n-ary tree'],
  dimensions: { n: 'nodes' },
  cpHint: 'Typical CP limits: n ≤ 2×10^5 for DFS/LCA/HLD, n ≤ 5,000 for O(n^2) tree DP.',

  resolveType(cfg) {
    const node = resolveNodeType(cfg);
    if (cfg?.format === 'parent_array') return Types.list(Types.INT);
    if (cfg?.format === 'edge_list') {
      return Types.list(cfg.weighted ? Types.tuple(node, node, Types.INT) : Types.tuple(node, node));
    }
    const nbr = cfg?.weighted ? Types.tuple(node, Types.INT) : node;
    if (cfg?.format === 'adj_list') return Types.list(Types.list(nbr));
    return Types.dict(node, Types.list(nbr));
  },

  getFormatHint(cfg) {
    return formatTypeHint(this.resolveType(cfg));
  },

  extractDims(_val, _cfg, meta) {
    return { n: meta?.N ?? 0 };
  },

  extractDsMeta(_val, _cfg, meta) {
    if (!meta?.nodes?.length) return {};
    return {
      rootId: String(meta.root),
      nodeLabels: Object.fromEntries(meta.nodes.map((v) => [String(v), String(v)])),
    };
  },

  exports: [
    {
      id: 'N',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Node Count (N)',
      description: 'Total number of nodes in the tree (e.g. for node-value arrays of length N).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.N ?? 0,
    },
    {
      id: 'height',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Tree Height',
      description: 'Maximum depth from root to leaf (useful for k-th ancestor queries).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.height ?? 0,
    },
    {
      id: 'root',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Root Node',
      description: 'The root node of the tree.',
      valueType: (cfg) => resolveNodeType(cfg),
      sampleOne: (srcEntry) => srcEntry.meta?.root ?? emptyNodeFallback(srcEntry.config),
    },
    {
      id: 'nodes',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Tree Nodes',
      singularLabel: 'Random Tree Node',
      pluralLabel: 'Random Tree Nodes',
      description: 'Samples one or more nodes matching the tree label type.',
      valueType: (cfg) => resolveNodeType(cfg),
      getItems: (srcEntry) => srcEntry.meta?.nodes || [],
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
      getItems: (srcEntry) => srcEntry.meta?.leaves || [],
      emptyFallback: (cfg) => emptyNodeFallback(cfg),
    },
    {
      id: 'edge_weights',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Edge Weights',
      singularLabel: 'Random Edge Weight',
      pluralLabel: 'Edge Weights',
      available: (cfg) => Boolean(cfg?.weighted),
      valueType: () => Types.INT,
      getItems: (srcEntry) => (srcEntry.meta?.edges || []).map((e) => e.w),
      emptyFallback: (cfg) => Number(cfg?.minWeight) || 1,
    },
    {
      id: 'node_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Node Pairs (u, v) for LCA / Path Queries',
      pluralLabel: 'LCA / Path Query Pairs (u, v)',
      valueType: (cfg) => {
        const nt = resolveNodeType(cfg);
        return Types.tuple(nt, nt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const nodes = srcEntry.meta?.nodes || [];
        if (nodes.length < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 12 + 32;
        while (pairs.length < count && guard-- > 0) {
          const u = rng.pick(nodes);
          const v = rng.pick(nodes);
          if (u === v) continue;
          const key = `${String(u)}\0${String(v)}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([u, v]);
        }
        return pairs;
      },
    },
    {
      id: 'ancestor_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Ancestor–Descendant Pairs (anc, desc)',
      pluralLabel: 'Ancestor–Descendant Pairs',
      valueType: (cfg) => {
        const nt = resolveNodeType(cfg);
        return Types.tuple(nt, nt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const { nodes = [], parentMap = new Map() } = srcEntry.meta || {};
        const nonRoots = nodes.filter((v) => parentMap.has(v));
        if (!nonRoots.length || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 12 + 32;
        while (pairs.length < count && guard-- > 0) {
          const desc = rng.pick(nonRoots);
          const ancestors = [];
          let cur = parentMap.get(desc);
          while (cur !== undefined) {
            ancestors.push(cur);
            cur = parentMap.get(cur);
          }
          const anc = rng.pick(ancestors);
          const key = `${String(anc)}\0${String(desc)}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([anc, desc]);
        }
        return pairs;
      },
    },
    {
      id: 'root_to_leaf_path',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Root-to-Leaf Path',
      description: 'Ordered node sequence from root down to a random leaf.',
      valueType: (cfg) => Types.list(resolveNodeType(cfg)),
      derive: (srcEntry, { rng }) => {
        const { leaves = [], parentMap = new Map() } = srcEntry.meta || {};
        if (!leaves.length) return [];
        const path = [];
        let cur = rng.pick(leaves);
        while (cur !== undefined) {
          path.push(cur);
          cur = parentMap.get(cur);
        }
        return path.reverse();
      },
    },
  ],

  schema: [
    { key: 'nodes', label: 'Nodes (N)', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 7 } },
    {
      key: 'format',
      label: 'Format',
      type: 'select',
      options: ['edge_list', 'adj_dict', 'adj_list', 'parent_array'],
      optionLabels: {
        edge_list: 'Edge List',
        adj_dict: 'Adjacency Dictionary',
        adj_list: 'Adjacency List (0-indexed)',
        parent_array: 'Parent Array (parent[root] = -1)',
      },
      default: 'edge_list',
    },
    {
      key: 'labelType',
      label: 'Node Labels',
      type: 'select',
      options: ['int_0', 'int_1', 'char'],
      optionLabels: { int_0: '0-Indexed Integers', int_1: '1-Indexed Integers', char: 'Letters (A, B, ...)' },
      default: 'int_1',
      when: (cfg) => cfg.format === 'edge_list' || cfg.format === 'adj_dict',
    },
    {
      key: 'shape',
      label: 'Tree Shape',
      type: 'select',
      options: ['random', 'binary', 'line', 'star', 'caterpillar'],
      optionLabels: {
        random: 'Random Tree',
        binary: 'Binary Tree (≤ 2 children)',
        line: 'Skewed Chain / Bamboo',
        star: 'Star Graph',
        caterpillar: 'Caterpillar',
      },
      default: 'random',
    },
    {
      key: 'weighted',
      label: 'Weighted Edges',
      type: 'boolean',
      default: false,
      when: (cfg) => cfg.format !== 'parent_array',
    },
    { key: 'minWeight', label: 'Min Weight', type: 'number', default: 1, when: (cfg) => cfg.weighted && cfg.format !== 'parent_array' },
    { key: 'maxWeight', label: 'Max Weight', type: 'number', default: 10, when: (cfg) => cfg.weighted && cfg.format !== 'parent_array' },
  ],

  generate(cfg, { rng, resolveBound }) {
    const N = Math.max(0, resolveBound(cfg.nodes));
    const indexOnly = isIndexOnlyFormat(cfg);
    const labels = Array.from({ length: N }, (_, i) => {
      if (indexOnly) return i;
      if (cfg.labelType === 'char') return i < 26 ? String.fromCharCode(65 + i) : `N${i}`;
      return cfg.labelType === 'int_1' ? i + 1 : i;
    });

    const parentIdx = Array(N).fill(-1);
    const childCount = Array(N).fill(0);
    const depth = Array(N).fill(0);

    for (let v = 1; v < N; v++) {
      let p = 0;
      if (cfg.shape === 'line') p = v - 1;
      else if (cfg.shape === 'star') p = 0;
      else if (cfg.shape === 'binary') {
        p = Math.floor((v - 1) / 2);
      } else if (cfg.shape === 'caterpillar') {
        const spine = Math.max(1, Math.floor(N / 2));
        p = v < spine ? v - 1 : rng.int(0, spine - 1);
      } else {
        p = rng.int(0, v - 1);
      }
      parentIdx[v] = p;
      childCount[p]++;
      depth[v] = depth[p] + 1;
    }

    const weighted = Boolean(cfg.weighted && cfg.format !== 'parent_array');
    const edgesMeta = [];
    const parentMap = new Map();
    const edgeList = [];
    const adjDict = new Map(labels.map((l) => [l, []]));
    const adjList = Array.from({ length: N }, () => []);

    for (let v = 1; v < N; v++) {
      const u = parentIdx[v];
      const w = weighted ? rng.int(cfg.minWeight, cfg.maxWeight) : 1;
      const lu = labels[u];
      const lv = labels[v];
      parentMap.set(lv, lu);
      edgesMeta.push(weighted ? { u: lu, v: lv, w } : { u: lu, v: lv });
      edgeList.push(weighted ? pyTuple(lu, lv, w) : pyTuple(lu, lv));
      adjDict.get(lu).push(weighted ? pyTuple(lv, w) : lv);
      adjDict.get(lv).push(weighted ? pyTuple(lu, w) : lu);
      adjList[u].push(weighted ? pyTuple(v, w) : v);
      adjList[v].push(weighted ? pyTuple(u, w) : u);
    }

    const leaves = labels.filter((_, i) => childCount[i] === 0);
    const height = depth.length ? Math.max(...depth) : 0;

    const output =
      cfg.format === 'parent_array'
        ? parentIdx
        : cfg.format === 'adj_dict'
          ? adjDict
          : cfg.format === 'adj_list'
            ? adjList
            : edgeList;

    return genResult(output, {
      nodes: labels,
      root: labels[0],
      leaves,
      edges: edgesMeta,
      parentMap,
      N,
      height,
    });
  },
};
```

---

## Adding a New Consumer Adapter (Advanced)

You only need to touch `bindings.js` if you add a **new container consumer** that should derive its entire content from an upstream capability (beyond `bound` size references, which already work automatically for every plugin).

To add one, push an entry to `BINDING_ADAPTERS` in `bindings.js`:

```javascript
{
  id: 'matrix_from_pool',
  exportKind: CAPABILITY_KINDS.POOL,
  matchesConsumer(consumerPlugin, exportType) {
    return consumerPlugin?.id === 'matrix' && exportType.kind === 'int';
  },
  formatLabel(srcArgName, exp) {
    return `${srcArgName} → Fill Matrix from ${exp.label}`;
  },
  hiddenConsumerFields() {
    return ['minVal', 'maxVal', 'preset']; // Keep rows & cols visible!
  },
  optionsSchema() {
    return [];
  },
  getResultType(_consumerPlugin, exportType) {
    return Types.matrix(exportType);
  },
  execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx) {
    const R = ctx.resolveBound(consumerArg.config.rows);
    const C = ctx.resolveBound(consumerArg.config.cols);
    const items = exp.getItems(srcEntry, ctx);
    const grid = Array.from({ length: R }, () =>
      Array.from({ length: C }, () => ctx.rng.pick(items))
    );
    return genResult(grid, { rows: R, cols: C, grid });
  },
}
```

---

## Verification Checklist Before Adding a Plugin

* **Determinism:** Never call `Math.random()`. Always use `rng` from `generate(cfg, { rng, resolveBound })` and from export callbacks.
* **Safe Loops:** Any rejection-sampling loop (like `unique` pairs or non-edges) must have a finite `guard` counter so impossible constraints never freeze the browser.
* **Large Ranges:** Prefer `rng.sampleIntRange(lo, hi, k, { unique })` over building `[0..10^9]` arrays.
* **Exact Type Honesty:** Ensure `resolveType(cfg)` and every export's `valueType(cfg)` always match the runtime JS types returned by `generate()` (e.g., `int` vs `str`).
* **Empty Edge Cases:** Handle `size = 0` or `V = 0` cleanly in `generate()` and in every export (`emptyFallback` / `[]`).