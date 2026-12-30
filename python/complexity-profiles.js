/**
 * FILE: complexity-profiles.js
 * PURPOSE:
 *   Dedicated configuration file for built-in random test-case generators used by
 *   complexity-analyzer.js, plus discovery/scaffolding for user-defined generators
 *   stored in "My Files" (userVirtualFs) as `*.complexity.js`.
 */

import { appState } from '@core/state.js';
import { VFS_PREFIX } from '@core/custom-visualizations.js';

export const CUSTOM_PROFILE_SUFFIX = '.complexity.js';

export const CUSTOM_PROFILE_TEMPLATE = `// Custom Time Complexity Generator
// Export a default object with scales, regimes, dimensions, formatHint, and generate(scale, regime).
export default {
  label: 'My Custom Generator',
  shortLabel: 'Custom',
  formatHint: 'list[int]',
  proxyCategory: 'array',
  scales: [8, 16, 32, 64, 128, 256],
  regimes: ['random', 'worst'],
  // Describe what each variable in the Big-O result represents:
  dimensions: {
    n: 'number of elements',
  },
  generate(scale, regime) {
    const arr = Array.from({ length: scale }, (_, i) =>
      regime === 'worst' ? scale - i : Math.floor(Math.random() * scale * 2)
    );
    return {
      payload: arr,
      dims: { n: scale },
      rawKwargs: {},
      modelMeta: {},
    };
  },
};
`;

const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

function buildGraphEdges(V, regime) {
  const edgeSet = new Set();
  const edges = [];
  const addEdge = (u, v) => {
    const a = Math.min(u, v);
    const b = Math.max(u, v);
    const key = `${a}:${b}`;
    if (a === b || edgeSet.has(key)) return false;
    edgeSet.add(key);
    edges.push([a, b]);
    return true;
  };

  // Spanning chain to keep the graph connected
  for (let i = 0; i < V - 1; i++) addEdge(i, i + 1);

  const targetEdges =
    regime === 'dense'
      ? Math.min(Math.floor((V * (V - 1)) / 4), V * 6)
      : Math.min(Math.floor((V * (V - 1)) / 2), V * 2);

  let guard = targetEdges * 4;
  while (edges.length < targetEdges && guard-- > 0) {
    addEdge(randInt(0, V - 1), randInt(0, V - 1));
  }
  return edges;
}

const tr = (key, fallback) => {
  const val = typeof window !== 'undefined' ? window.i18n?.t?.(key) : key;
  return val && val !== key ? val : fallback;
};

/**
 * Built-in configurable generators with multiple representations per structure.
 * Add or tweak profiles here without touching any model files.
 */
export const BUILTIN_COMPLEXITY_PROFILES = {
  // --- Arrays ---
  array_int: {
    id: 'array_int',
    groupKey: 'sim.profileGroupArray',
    get group() { return tr('sim.profileGroupArray', 'Arrays'); },
    labelKey: 'sim.profileArrayInt',
    get label() { return tr('sim.profileArrayInt', 'Array (Integers)'); },
    shortLabelKey: 'sim.profileShortArray',
    get shortLabel() { return tr('sim.profileShortArray', 'Array'); },
    formatHintKey: 'sim.profileFormatArrayInt',
    get formatHint() { return tr('sim.profileFormatArrayInt', 'list[int]'); },
    proxyCategory: 'array',
    entityTypes: ['array', 'list', 'stack', 'queue', 'deque', 'heap', 'priority queue'],
    scales: [8, 16, 32, 64, 128, 256],
    regimes: ['random', 'sorted', 'reversed'],
    dimensions: { n: 'sim.dimElements' },
    generate(scale, regime) {
      const arr =
        regime === 'sorted'
          ? Array.from({ length: scale }, (_, i) => i + 1)
          : regime === 'reversed'
            ? Array.from({ length: scale }, (_, i) => scale - i)
            : Array.from({ length: scale }, () => randInt(1, scale * 4));
      return { payload: arr, dims: { n: scale }, rawKwargs: {}, modelMeta: {} };
    },
  },

  array_str: {
    id: 'array_str',
    groupKey: 'sim.profileGroupArray',
    get group() { return tr('sim.profileGroupArray', 'Arrays'); },
    labelKey: 'sim.profileArrayStr',
    get label() { return tr('sim.profileArrayStr', 'Array (Strings)'); },
    shortLabelKey: 'sim.profileShortArrayStr',
    get shortLabel() { return tr('sim.profileShortArrayStr', 'Str Array'); },
    formatHintKey: 'sim.profileFormatArrayStr',
    get formatHint() { return tr('sim.profileFormatArrayStr', 'list[str]'); },
    proxyCategory: 'array',
    scales: [8, 16, 32, 64, 128, 256],
    regimes: ['random', 'sorted'],
    dimensions: { n: 'sim.dimElements' },
    generate(scale, regime) {
      const arr = Array.from({ length: scale }, (_, i) =>
        regime === 'sorted'
          ? `s${String(i).padStart(4, '0')}`
          : `s${randInt(100, scale * 10)}`
      );
      return { payload: arr, dims: { n: scale }, rawKwargs: {}, modelMeta: {} };
    },
  },

  // --- Graphs ---
  graph_adj_int: {
    id: 'graph_adj_int',
    groupKey: 'sim.profileGroupGraph',
    get group() { return tr('sim.profileGroupGraph', 'Graphs'); },
    labelKey: 'sim.profileGraphAdjInt',
    get label() { return tr('sim.profileGraphAdjInt', 'Graph (Adjacency List, Int)'); },
    shortLabelKey: 'sim.profileShortGraph',
    get shortLabel() { return tr('sim.profileShortGraph', 'Graph'); },
    formatHintKey: 'sim.profileFormatGraphAdjInt',
    get formatHint() { return tr('sim.profileFormatGraphAdjInt', 'dict[int, list[int]]'); },
    proxyCategory: 'graph',
    entityTypes: ['graph', 'directed graph', 'undirected graph', 'weighted graph', 'dag'],
    scales: [6, 10, 16, 24, 36, 48],
    regimes: ['sparse', 'dense'],
    dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },
    generate(scale, regime) {
      const V = scale;
      const edges = buildGraphEdges(V, regime);
      const adj = {};
      const nodeLabels = {};
      for (let i = 0; i < V; i++) {
        adj[i] = [];
        nodeLabels[String(i)] = String(i);
      }
      for (const [u, v] of edges) {
        adj[u].push(v);
        adj[v].push(u);
      }
      return { payload: adj, dims: { V, E: edges.length }, rawKwargs: {}, modelMeta: { nodeLabels } };
    },
  },

  graph_adj_str: {
    id: 'graph_adj_str',
    groupKey: 'sim.profileGroupGraph',
    get group() { return tr('sim.profileGroupGraph', 'Graphs'); },
    labelKey: 'sim.profileGraphAdjStr',
    get label() { return tr('sim.profileGraphAdjStr', 'Graph (Adjacency List, String)'); },
    shortLabelKey: 'sim.profileShortGraphStr',
    get shortLabel() { return tr('sim.profileShortGraphStr', 'Str Graph'); },
    formatHintKey: 'sim.profileFormatGraphAdjStr',
    get formatHint() { return tr('sim.profileFormatGraphAdjStr', 'dict[str, list[str]]'); },
    proxyCategory: 'graph',
    scales: [6, 10, 16, 24, 36, 48],
    regimes: ['sparse', 'dense'],
    dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },
    generate(scale, regime) {
      const V = scale;
      const edges = buildGraphEdges(V, regime);
      const adj = {};
      const nodeLabels = {};
      for (let i = 0; i < V; i++) {
        const k = `v${i}`;
        adj[k] = [];
        nodeLabels[k] = k;
      }
      for (const [u, v] of edges) {
        adj[`v${u}`].push(`v${v}`);
        adj[`v${v}`].push(`v${u}`);
      }
      return { payload: adj, dims: { V, E: edges.length }, rawKwargs: {}, modelMeta: { nodeLabels } };
    },
  },

  graph_matrix: {
    id: 'graph_matrix',
    groupKey: 'sim.profileGroupGraph',
    get group() { return tr('sim.profileGroupGraph', 'Graphs'); },
    labelKey: 'sim.profileGraphMatrix',
    get label() { return tr('sim.profileGraphMatrix', 'Graph (Adjacency Matrix)'); },
    shortLabelKey: 'sim.profileShortGraphMat',
    get shortLabel() { return tr('sim.profileShortGraphMat', 'Adj Matrix'); },
    formatHintKey: 'sim.profileFormatGraphMatrix',
    get formatHint() { return tr('sim.profileFormatGraphMatrix', 'list[list[0|1]]'); },
    proxyCategory: 'matrix',
    scales: [6, 10, 16, 24, 36],
    regimes: ['sparse', 'dense'],
    dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },
    generate(scale, regime) {
      const V = scale;
      const edges = buildGraphEdges(V, regime);
      const mat = Array.from({ length: V }, () => Array(V).fill(0));
      for (const [u, v] of edges) {
        mat[u][v] = 1;
        mat[v][u] = 1;
      }
      return { payload: mat, dims: { V, E: edges.length }, rawKwargs: {}, modelMeta: {} };
    },
  },

  graph_edges: {
    id: 'graph_edges',
    groupKey: 'sim.profileGroupGraph',
    get group() { return tr('sim.profileGroupGraph', 'Graphs'); },
    labelKey: 'sim.profileGraphEdges',
    get label() { return tr('sim.profileGraphEdges', 'Graph (Edge List)'); },
    shortLabelKey: 'sim.profileShortGraphEdges',
    get shortLabel() { return tr('sim.profileShortGraphEdges', 'Edge List'); },
    formatHintKey: 'sim.profileFormatGraphEdges',
    get formatHint() { return tr('sim.profileFormatGraphEdges', 'list[[u, v]]'); },
    proxyCategory: 'array',
    scales: [6, 10, 16, 24, 36, 48],
    regimes: ['sparse', 'dense'],
    dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },
    generate(scale, regime) {
      const V = scale;
      const edges = buildGraphEdges(V, regime);
      return { payload: edges, dims: { V, E: edges.length }, rawKwargs: {}, modelMeta: {} };
    },
  },

  graph_weighted_edges: {
    id: 'graph_weighted_edges',
    groupKey: 'sim.profileGroupGraph',
    get group() { return tr('sim.profileGroupGraph', 'Graphs'); },
    labelKey: 'sim.profileGraphWeightedEdges',
    get label() { return tr('sim.profileGraphWeightedEdges', 'Graph (Weighted Edge List)'); },
    shortLabelKey: 'sim.profileShortGraphWeighted',
    get shortLabel() { return tr('sim.profileShortGraphWeighted', 'Weighted Edges'); },
    formatHintKey: 'sim.profileFormatGraphWeighted',
    get formatHint() { return tr('sim.profileFormatGraphWeighted', 'list[[u, v, w]]'); },
    proxyCategory: 'array',
    scales: [6, 10, 16, 24, 36, 48],
    regimes: ['sparse', 'dense'],
    dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },
    generate(scale, regime) {
      const V = scale;
      const edges = buildGraphEdges(V, regime).map(([u, v]) => [u, v, randInt(1, 20)]);
      return { payload: edges, dims: { V, E: edges.length }, rawKwargs: {}, modelMeta: {} };
    },
  },

  // --- Matrices / Grids ---
  matrix_int: {
    id: 'matrix_int',
    groupKey: 'sim.profileGroupMatrix',
    get group() { return tr('sim.profileGroupMatrix', 'Matrices & Grids'); },
    labelKey: 'sim.profileMatrixInt',
    get label() { return tr('sim.profileMatrixInt', 'Matrix (Integers)'); },
    shortLabelKey: 'sim.profileShortMatrix',
    get shortLabel() { return tr('sim.profileShortMatrix', 'Matrix'); },
    formatHintKey: 'sim.profileFormatMatrixInt',
    get formatHint() { return tr('sim.profileFormatMatrixInt', 'list[list[int]]'); },
    proxyCategory: 'matrix',
    entityTypes: ['matrix', 'grid', '2d array'],
    scales: [4, 8, 12, 16, 24, 32],
    regimes: ['square', 'wide'],
    dimensions: { R: 'sim.dimRows', C: 'sim.dimCols' },
    generate(scale, regime) {
      const rows = scale;
      const cols = regime === 'wide' ? Math.max(2, Math.floor(scale * 1.5)) : scale;
      const grid = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => randInt(0, 9))
      );
      return { payload: grid, dims: { R: rows, C: cols }, rawKwargs: {}, modelMeta: {} };
    },
  },

  matrix_binary: {
    id: 'matrix_binary',
    groupKey: 'sim.profileGroupMatrix',
    get group() { return tr('sim.profileGroupMatrix', 'Matrices & Grids'); },
    labelKey: 'sim.profileMatrixBinary',
    get label() { return tr('sim.profileMatrixBinary', 'Matrix (Binary 0/1)'); },
    shortLabelKey: 'sim.profileShortMatrixBin',
    get shortLabel() { return tr('sim.profileShortMatrixBin', '0/1 Grid'); },
    formatHintKey: 'sim.profileFormatMatrixBinary',
    get formatHint() { return tr('sim.profileFormatMatrixBinary', 'list[list[0|1]]'); },
    proxyCategory: 'matrix',
    scales: [4, 8, 12, 16, 24, 32],
    regimes: ['square', 'wide'],
    dimensions: { R: 'sim.dimRows', C: 'sim.dimCols' },
    generate(scale, regime) {
      const rows = scale;
      const cols = regime === 'wide' ? Math.max(2, Math.floor(scale * 1.5)) : scale;
      const grid = Array.from({ length: rows }, () =>
        Array.from({ length: cols }, () => randInt(0, 1))
      );
      return { payload: grid, dims: { R: rows, C: cols }, rawKwargs: {}, modelMeta: {} };
    },
  },

  // --- Trees ---
  tree_level: {
    id: 'tree_level',
    groupKey: 'sim.profileGroupTree',
    get group() { return tr('sim.profileGroupTree', 'Trees'); },
    labelKey: 'sim.profileTreeLevel',
    get label() { return tr('sim.profileTreeLevel', 'Tree (Level-Order Array)'); },
    shortLabelKey: 'sim.profileShortTree',
    get shortLabel() { return tr('sim.profileShortTree', 'Tree'); },
    formatHintKey: 'sim.profileFormatTreeLevel',
    get formatHint() { return tr('sim.profileFormatTreeLevel', 'list[int]'); },
    proxyCategory: 'tree',
    entityTypes: ['tree', 'binary tree', 'binary search tree', 'bst', 'avl tree'],
    scales: [7, 15, 31, 63, 127],
    regimes: ['balanced', 'skewed'],
    dimensions: { n: 'sim.dimNodes' },
    generate(scale, regime) {
      const arr =
        regime === 'skewed'
          ? Array.from({ length: scale }, (_, i) => i + 1)
          : Array.from({ length: scale }, () => randInt(1, scale * 3));
      return { payload: arr, dims: { n: scale }, rawKwargs: {}, modelMeta: {} };
    },
  },

  // --- Strings ---
  string_alpha: {
    id: 'string_alpha',
    groupKey: 'sim.profileGroupString',
    get group() { return tr('sim.profileGroupString', 'Strings'); },
    labelKey: 'sim.profileStringAlpha',
    get label() { return tr('sim.profileStringAlpha', 'String (Lowercase Letters)'); },
    shortLabelKey: 'sim.profileShortString',
    get shortLabel() { return tr('sim.profileShortString', 'String'); },
    formatHintKey: 'sim.profileFormatStringAlpha',
    get formatHint() { return tr('sim.profileFormatStringAlpha', 'str (a-z)'); },
    proxyCategory: 'array',
    entityTypes: ['string', 'text'],
    scales: [16, 32, 64, 128, 256, 512],
    regimes: ['random', 'repeating'],
    dimensions: { n: 'sim.dimStringLen' },
    generate(scale, regime) {
      const alphabet = regime === 'repeating' ? 'ab' : 'abcdefghijklmnopqrstuvwxyz';
      let s = '';
      for (let i = 0; i < scale; i++) s += alphabet[randInt(0, alphabet.length - 1)];
      return { payload: s, dims: { n: scale }, rawKwargs: {}, modelMeta: {} };
    },
  },

  string_binary: {
    id: 'string_binary',
    groupKey: 'sim.profileGroupString',
    get group() { return tr('sim.profileGroupString', 'Strings'); },
    labelKey: 'sim.profileStringBinary',
    get label() { return tr('sim.profileStringBinary', 'String (Binary 0/1)'); },
    shortLabelKey: 'sim.profileShortStringBin',
    get shortLabel() { return tr('sim.profileShortStringBin', 'Binary Str'); },
    formatHintKey: 'sim.profileFormatStringBinary',
    get formatHint() { return tr('sim.profileFormatStringBinary', 'str (0/1)'); },
    proxyCategory: 'array',
    scales: [16, 32, 64, 128, 256, 512],
    regimes: ['random', 'repeating'],
    dimensions: { n: 'sim.dimStringLen' },
    generate(scale, regime) {
      let s = '';
      for (let i = 0; i < scale; i++) {
        s += regime === 'repeating' ? (i % 2 === 0 ? '0' : '1') : String(randInt(0, 1));
      }
      return { payload: s, dims: { n: scale }, rawKwargs: {}, modelMeta: {} };
    },
  },
};

export function resolveProfileForEntityType(entityType) {
  if (!entityType) return null;
  const normalized = String(entityType).trim().toLowerCase();
  for (const profile of Object.values(BUILTIN_COMPLEXITY_PROFILES)) {
    if (profile.id === normalized || profile.entityTypes?.includes(normalized)) {
      return profile;
    }
  }
  return null;
}

export function listVfsComplexityProfiles() {
  const entries = appState.userVirtualFs?.entries || {};
  const results = [];
  for (const [fullPath, entry] of Object.entries(entries)) {
    if (entry?.type !== 'file' || entry.isBinary) continue;
    if (!fullPath.toLowerCase().endsWith(CUSTOM_PROFILE_SUFFIX)) continue;
    const fileName = fullPath.split('/').pop() || fullPath;
    const name = fileName.slice(0, -CUSTOM_PROFILE_SUFFIX.length);
    results.push({
      id: `${VFS_PREFIX}${fullPath}`,
      vfsPath: fullPath,
      name,
    });
  }
  return results;
}