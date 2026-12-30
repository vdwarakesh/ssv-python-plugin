/**
 * FILE: complexity-generators/graph.js
 * PURPOSE:
 *   Graph CP parameter generator supporting adj_dict, edge_list, adj_list, and adj_matrix,
 *   with representation-independent artifacts and config-aware typed exports.
 */

import { genResult, pyTuple } from './rng.js';
import { Types, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

function isIndexOnlyFormat(cfg) {
  return cfg?.format === 'adj_list' || cfg?.format === 'adj_matrix';
}

function resolveVertexType(cfg) {
  if (isIndexOnlyFormat(cfg)) return Types.INT;
  return cfg?.labelType === 'char' ? Types.STR : Types.INT;
}

function emptyVertexFallback(cfg) {
  if (isIndexOnlyFormat(cfg)) return 0;
  if (cfg?.labelType === 'char') return 'A';
  return cfg?.labelType === 'int_1' ? 1 : 0;
}

function computeComponents(vertices, adjMap) {
  const undirected = new Map(vertices.map((v) => [v, []]));
  for (const [u, nbrs] of adjMap.entries()) {
    for (const { to } of nbrs) {
      undirected.get(u)?.push(to);
      undirected.get(to)?.push(u);
    }
  }
  const visited = new Set();
  const comps = [];
  for (const v of vertices) {
    if (visited.has(v)) continue;
    const comp = [];
    const queue = [v];
    visited.add(v);
    for (let head = 0; head < queue.length; head++) {
      const cur = queue[head];
      comp.push(cur);
      for (const nxt of undirected.get(cur) || []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    comps.push(comp);
  }
  return comps;
}

function getReachableFrom(start, adjMap) {
  const visited = new Set([start]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head];
    for (const { to } of adjMap.get(cur) || []) {
      if (!visited.has(to)) {
        visited.add(to);
        queue.push(to);
      }
    }
  }
  return [...visited];
}

export default {
  id: 'graph',
  name: 'Graph',
  entityTypes: ['graph', 'directed graph', 'undirected graph', 'weighted graph', 'dag'],
  cpHint: 'Typical CP / LeetCode limits: Sparse graphs (V ≤ 10^5, E ≤ 2×10^5); Dense / Adjacency Matrix graphs (V ≤ 500).',
  dimensions: { V: 'sim.dimVertices', E: 'sim.dimEdges' },

  getDsCategory(cfg) {
    return cfg?.format === 'adj_matrix' ? 'matrix' : 'graph';
  },

  resolveType(cfg) {
    const node = resolveVertexType(cfg);
    if (cfg?.format === 'adj_matrix') return Types.matrix(Types.INT);
    if (cfg?.format === 'edge_list') {
      const edgeT = cfg.weighted ? Types.tuple(node, node, Types.INT) : Types.tuple(node, node);
      return Types.list(edgeT);
    }
    const nbrT = cfg?.weighted ? Types.tuple(node, Types.INT) : node;
    if (cfg?.format === 'adj_list') return Types.list(Types.list(nbrT));
    return Types.dict(node, Types.list(nbrT));
  },

  getFormatHint(cfg) {
    return formatTypeHint(this.resolveType(cfg));
  },

  extractDims(val, cfg, meta) {
    if (meta && typeof meta.V === 'number' && typeof meta.E === 'number') {
      return { V: meta.V, E: meta.E };
    }
    if (cfg?.format === 'edge_list' && Array.isArray(val)) {
      const nodes = new Set();
      for (const e of val) {
        const items = e?.items || e;
        if (items && items.length >= 2) {
          nodes.add(items[0]);
          nodes.add(items[1]);
        }
      }
      return { V: Math.max(nodes.size, 1), E: val.length };
    }
    if (cfg?.format === 'adj_matrix' && Array.isArray(val)) {
      const V = val.length;
      let count = 0;
      for (let i = 0; i < V; i++) {
        for (let j = 0; j < (val[i]?.length || 0); j++) {
          if (val[i][j] !== 0) count++;
        }
      }
      return { V, E: cfg.directed ? count : Math.floor(count / 2) };
    }
    if (cfg?.format === 'adj_list' && Array.isArray(val)) {
      const V = val.length;
      let degSum = 0;
      for (const nbrs of val) degSum += nbrs?.length || 0;
      return { V, E: cfg.directed ? degSum : Math.floor(degSum / 2) };
    }
    const V = val instanceof Map ? val.size : 0;
    let degSum = 0;
    if (val instanceof Map) for (const nbrs of val.values()) degSum += nbrs.length;
    const E = cfg?.directed ? degSum : Math.floor(degSum / 2);
    return { V, E };
  },

  extractDsMeta(_val, cfg, meta) {
    if (cfg?.format === 'adj_matrix') return {};
    const verts = meta?.vertices || [];
    if (!verts.length) return {};
    return {
      nodeLabels: Object.fromEntries(verts.map((v) => [String(v), String(v)])),
    };
  },

  exports: [
    {
      id: 'V',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Vertex Count (V)',
      description: 'Number of vertices V (e.g. for vertex-weight arrays of length V or K ≤ V).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.V ?? 0,
    },
    {
      id: 'E',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Edge Count (E)',
      description: 'Number of edges E (e.g. for edge-cost arrays of length E).',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.E ?? 0,
    },
    {
      id: 'vertices',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Vertices',
      singularLabel: 'Random Vertex',
      pluralLabel: 'Random Vertices',
      description: 'Samples one or more vertices matching the graph label type (int or str).',
      valueType: (cfg) => resolveVertexType(cfg),
      getItems: (srcEntry) => srcEntry.meta?.vertices || [],
      emptyFallback: (cfg) => emptyVertexFallback(cfg),
    },
    {
      id: 'high_degree_vertex',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Highest-Degree Vertex',
      description: 'Returns a vertex with the maximum degree (useful as a BFS/Dijkstra hub source).',
      valueType: (cfg) => resolveVertexType(cfg),
      sampleOne: (srcEntry) => {
        const verts = srcEntry.meta?.vertices || [];
        const adjMap = srcEntry.meta?.adjMap;
        if (!verts.length) return emptyVertexFallback(srcEntry.config);
        if (!adjMap) return verts[0];
        let best = verts[0];
        let bestDeg = -1;
        for (const v of verts) {
          const deg = (adjMap.get(v) || []).length;
          if (deg > bestDeg) {
            bestDeg = deg;
            best = v;
          }
        }
        return best;
      },
    },
    {
      id: 'sink_or_leaf',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Low-Degree / Sink Vertices',
      singularLabel: 'Low-Degree / Sink Vertex',
      pluralLabel: 'Low-Degree / Sink Vertices',
      description: 'Vertices with minimum out-degree (sinks in DAGs or leaves in trees).',
      valueType: (cfg) => resolveVertexType(cfg),
      getItems: (srcEntry) => {
        const verts = srcEntry.meta?.vertices || [];
        const adjMap = srcEntry.meta?.adjMap;
        if (!verts.length || !adjMap) return verts;
        let minDeg = Infinity;
        for (const v of verts) {
          const d = (adjMap.get(v) || []).length;
          if (d < minDeg) minDeg = d;
        }
        return verts.filter((v) => (adjMap.get(v) || []).length === minDeg);
      },
      emptyFallback: (cfg) => emptyVertexFallback(cfg),
    },
    {
      id: 'edge_weights',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Edge Weights',
      singularLabel: 'Random Edge Weight',
      pluralLabel: 'Edge Weights',
      description: 'Samples edge weights from the generated weighted graph.',
      available: (cfg) => Boolean(cfg?.weighted),
      valueType: () => Types.INT,
      getItems: (srcEntry) => (srcEntry.meta?.edges || []).map((e) => e.w),
      emptyFallback: (cfg) => Number(cfg?.minWeight) || 1,
    },
    {
      id: 'partition_a',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Bipartite Partition A',
      singularLabel: 'Vertex in Partition A',
      pluralLabel: 'Vertices in Partition A',
      description: 'Vertices belonging to the left partition of a bipartite graph.',
      available: (cfg) => Boolean(cfg?.bipartite),
      valueType: (cfg) => resolveVertexType(cfg),
      getItems: (srcEntry) => srcEntry.meta?.partitions?.[0] || [],
      emptyFallback: (cfg) => emptyVertexFallback(cfg),
    },
    {
      id: 'partition_b',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Bipartite Partition B',
      singularLabel: 'Vertex in Partition B',
      pluralLabel: 'Vertices in Partition B',
      description: 'Vertices belonging to the right partition of a bipartite graph.',
      available: (cfg) => Boolean(cfg?.bipartite),
      valueType: (cfg) => resolveVertexType(cfg),
      getItems: (srcEntry) => srcEntry.meta?.partitions?.[1] || [],
      emptyFallback: (cfg) => emptyVertexFallback(cfg),
    },
    {
      id: 'vertex_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Vertex Pairs (u, v)',
      pluralLabel: 'Vertex Pairs (u, v)',
      description: 'Generates pairs of distinct vertices (u, v) for shortest-path or connectivity queries.',
      valueType: (cfg) => {
        const vt = resolveVertexType(cfg);
        return Types.tuple(vt, vt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const verts = srcEntry.meta?.vertices || [];
        if (verts.length < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        const maxPairs = verts.length * (verts.length - 1);
        const target = unique ? Math.min(count, maxPairs) : count;
        let guard = target * 12 + 32;
        while (pairs.length < target && guard-- > 0) {
          const u = rng.pick(verts);
          const v = rng.pick(verts);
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
      id: 'existing_edges',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Existing Edges (u, v)',
      pluralLabel: 'Existing Edges (u, v)',
      description: 'Samples (u, v) pairs that correspond to actual edges in the graph.',
      valueType: (cfg) => {
        const vt = resolveVertexType(cfg);
        return Types.tuple(vt, vt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const edges = (srcEntry.meta?.edges || []).map((e) => [e.u, e.v]);
        return rng.sample(edges, count, { unique });
      },
    },
    {
      id: 'non_edges',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Non-Edge Pairs (u, v)',
      pluralLabel: 'Non-Edge Pairs (u, v)',
      description: 'Generates pairs of distinct vertices (u, v) that do NOT have a direct edge.',
      valueType: (cfg) => {
        const vt = resolveVertexType(cfg);
        return Types.tuple(vt, vt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const verts = srcEntry.meta?.vertices || [];
        const adjMap = srcEntry.meta?.adjMap;
        if (verts.length < 2 || count <= 0) return [];
        const edgeKeys = new Set();
        if (adjMap) {
          for (const [u, nbrs] of adjMap.entries()) {
            for (const { to } of nbrs) edgeKeys.add(`${String(u)}\0${String(to)}`);
          }
        }
        const pairs = [];
        const seen = new Set();
        let guard = count * 20 + 64;
        while (pairs.length < count && guard-- > 0) {
          const u = rng.pick(verts);
          const v = rng.pick(verts);
          if (u === v) continue;
          const k = `${String(u)}\0${String(v)}`;
          if (edgeKeys.has(k)) continue;
          if (!srcEntry.config?.directed && edgeKeys.has(`${String(v)}\0${String(u)}`)) continue;
          const dedupKey = srcEntry.config?.directed ? k : [String(u), String(v)].sort().join('\0');
          if (unique && seen.has(dedupKey)) continue;
          seen.add(dedupKey);
          pairs.push([u, v]);
        }
        return pairs;
      },
    },
    {
      id: 'connected_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Reachable Pairs (u, v)',
      pluralLabel: 'Reachable Pairs (u, v)',
      description: 'Generates (u, v) pairs where v is guaranteed reachable from u.',
      valueType: (cfg) => {
        const vt = resolveVertexType(cfg);
        return Types.tuple(vt, vt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const verts = srcEntry.meta?.vertices || [];
        const adjMap = srcEntry.meta?.adjMap;
        const comps = srcEntry.meta?.components || [];
        if (verts.length < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 16 + 48;

        if (!srcEntry.config?.directed) {
          const multiComps = comps.filter((c) => c.length >= 2);
          if (!multiComps.length) return [];
          while (pairs.length < count && guard-- > 0) {
            const comp = rng.pick(multiComps);
            const [u, v] = rng.sample(comp, 2, { unique: true });
            const key = `${String(u)}\0${String(v)}`;
            if (unique && seen.has(key)) continue;
            seen.add(key);
            pairs.push([u, v]);
          }
          return pairs;
        }

        const reachCache = new Map();
        while (pairs.length < count && guard-- > 0) {
          const u = rng.pick(verts);
          if (!reachCache.has(u)) {
            reachCache.set(u, getReachableFrom(u, adjMap).filter((x) => x !== u));
          }
          const targets = reachCache.get(u);
          if (!targets.length) continue;
          const v = rng.pick(targets);
          const key = `${String(u)}\0${String(v)}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([u, v]);
        }
        return pairs;
      },
    },
    {
      id: 'disconnected_pairs',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Disconnected Pairs (u, v)',
      pluralLabel: 'Disconnected Pairs (u, v)',
      description: 'Generates (u, v) pairs belonging to different connected components.',
      available: (cfg) => !cfg?.connected,
      valueType: (cfg) => {
        const vt = resolveVertexType(cfg);
        return Types.tuple(vt, vt);
      },
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const comps = srcEntry.meta?.components || [];
        if (comps.length < 2 || count <= 0) return [];
        const pairs = [];
        const seen = new Set();
        let guard = count * 16 + 48;
        while (pairs.length < count && guard-- > 0) {
          const [c1, c2] = rng.sample(comps, 2, { unique: true });
          const u = rng.pick(c1);
          const v = rng.pick(c2);
          const key = `${String(u)}\0${String(v)}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          pairs.push([u, v]);
        }
        return pairs;
      },
    },
    {
      id: 'simple_path',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Simple Path of Vertices',
      description: 'Walks a random simple path (no repeated vertices) through the graph.',
      valueType: (cfg) => Types.list(resolveVertexType(cfg)),
      derive: (srcEntry, { rng }, opts) => {
        const verts = srcEntry.meta?.vertices || [];
        const adjMap = srcEntry.meta?.adjMap;
        if (!verts.length) return [];
        const maxLen = opts?.length > 0 ? Math.min(verts.length, opts.length) : Math.min(verts.length, 6);
        let bestPath = [rng.pick(verts)];

        for (let trial = 0; trial < 5; trial++) {
          let cur = rng.pick(verts);
          const path = [cur];
          const seen = new Set([cur]);
          while (path.length < maxLen) {
            const nbrs = (adjMap?.get(cur) || []).map((e) => e.to).filter((x) => !seen.has(x));
            if (!nbrs.length) break;
            cur = rng.pick(nbrs);
            seen.add(cur);
            path.push(cur);
          }
          if (path.length > bestPath.length) bestPath = path;
          if (bestPath.length >= maxLen) break;
        }
        return bestPath;
      },
    },
    {
      id: 'topological_order',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Topological Ordering',
      description: 'Valid topological ordering of all vertices in this DAG.',
      available: (cfg) => Boolean(cfg?.directed && !cfg?.cyclic),
      valueType: (cfg) => Types.list(resolveVertexType(cfg)),
      derive: (srcEntry) => (srcEntry.meta?.topoOrder || srcEntry.meta?.vertices || []).slice(),
    },
  ],

  schema: [
    { key: 'vertices', label: 'Vertices (V)', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 5 } },
    {
      key: 'edges',
      label: 'Edges (E)',
      type: 'bound',
      default: { mode: 'exact', ref: 'n', fixed: 8 },
      when: (cfg) => Boolean(cfg.cyclic || cfg.directed || !cfg.connected),
    },
    {
      key: 'format',
      label: 'Format',
      type: 'select',
      options: ['adj_dict', 'edge_list', 'adj_list', 'adj_matrix'],
      optionLabels: {
        adj_dict: 'Adjacency Dictionary',
        edge_list: 'Edge List',
        adj_list: 'Adjacency List (0-indexed)',
        adj_matrix: 'Adjacency Matrix (V × V)',
      },
      optionDescriptions: {
        adj_dict: 'Dict mapping each node label to its list of neighbors.',
        edge_list: 'List of (u, v) or (u, v, weight) edge tuples.',
        adj_list: 'List of length V where adj[u] holds neighbors of 0-indexed vertex u.',
        adj_matrix: 'V × V 2D integer matrix (0 = no edge, 1 or weight = edge).',
      },
      default: 'adj_dict',
    },
    {
      key: 'labelType',
      label: 'Node Labels',
      type: 'select',
      options: ['int_0', 'int_1', 'char'],
      optionLabels: { int_0: '0-Indexed Integers', int_1: '1-Indexed Integers', char: 'Letters (A, B, ...)' },
      optionDescriptions: {
        int_0: 'Labels vertices as integers 0, 1, ..., V - 1.',
        int_1: 'Labels vertices as integers 1, 2, ..., V.',
        char: 'Labels vertices as strings A, B, ..., Z (then N26, N27, ...).',
      },
      default: 'int_0',
      when: (cfg) => cfg.format === 'adj_dict' || cfg.format === 'edge_list',
    },
    {
      key: 'directed',
      label: 'Directed',
      type: 'boolean',
      default: true,
      onDescription: 'Edges are one-way (u → v).',
      offDescription: 'Edges are bidirectional (u ↔ v).',
    },
    {
      key: 'weighted',
      label: 'Weighted',
      type: 'boolean',
      default: true,
      onDescription: 'Every edge includes a random integer weight.',
      offDescription: 'Edges are unweighted.',
    },
    {
      key: 'minWeight',
      label: 'Min Weight',
      type: 'number',
      default: 1,
      description: 'Minimum edge weight when Weighted is enabled.',
      when: (cfg) => Boolean(cfg.weighted),
    },
    {
      key: 'maxWeight',
      label: 'Max Weight',
      type: 'number',
      default: 10,
      description: 'Maximum edge weight when Weighted is enabled.',
      when: (cfg) => Boolean(cfg.weighted),
    },
    {
      key: 'connected',
      label: 'Connected',
      type: 'boolean',
      default: true,
      onDescription: 'Guarantees a spanning tree so all vertices belong to one component.',
      offDescription: 'Splits vertices into disconnected components.',
    },
    {
      key: 'components',
      label: 'Components',
      type: 'number',
      min: 2,
      default: 2,
      allowGlobalRef: false,
      description: 'Number of disconnected components (capped at V) when Connected is disabled.',
      when: (cfg) => !cfg.connected,
    },
    {
      key: 'cyclic',
      label: 'Allow Cycles',
      type: 'boolean',
      default: true,
      onDescription: 'Cycles are allowed in the generated graph.',
      offDescription: 'Acyclic only (generates a DAG if directed, or a tree/forest if undirected).',
    },
    {
      key: 'bipartite',
      label: 'Bipartite',
      type: 'boolean',
      default: false,
      onDescription: 'Edges only connect nodes across two disjoint partitions.',
      offDescription: 'Edges can connect any pair of distinct nodes.',
    },
    {
      key: 'selfLoops',
      label: 'Allow Self-Loops',
      type: 'boolean',
      default: false,
      onDescription: 'Allows edges from a vertex to itself (u → u).',
      offDescription: 'No self-loops.',
      when: (cfg) => Boolean(cfg.cyclic && !cfg.bipartite),
    },
    {
      key: 'multiEdges',
      label: 'Allow Parallel Edges',
      type: 'boolean',
      default: false,
      onDescription: 'Allows multiple parallel edges between the same pair of vertices.',
      offDescription: 'Simple graph (at most one edge per pair).',
      when: (cfg) => cfg.format !== 'adj_matrix',
    },
  ],

  generate(cfg, { rng, resolveBound }) {
    const V = Math.max(0, resolveBound(cfg.vertices));
    const indexOnly = isIndexOnlyFormat(cfg);
    const labels = Array.from({ length: V }, (_, i) => {
      if (indexOnly) return i;
      if (cfg.labelType === 'char') return i < 26 ? String.fromCharCode(65 + i) : `N${i}`;
      return cfg.labelType === 'int_1' ? i + 1 : i;
    });

    const allowSelfLoops = Boolean(cfg.selfLoops && cfg.cyclic && !cfg.bipartite);
    const allowMultiEdges = Boolean(cfg.multiEdges && cfg.format !== 'adj_matrix');

    const adjMap = new Map(labels.map((l) => [l, []]));
    const edgesMeta = [];
    const edgeSet = new Set();

    const format = cfg.format || 'adj_dict';
    const adjDict = format === 'adj_dict' ? new Map(labels.map((l) => [l, []])) : null;
    const adjList = format === 'adj_list' ? Array.from({ length: V }, () => []) : null;
    const edgeList = format === 'edge_list' ? [] : null;
    const adjMatrix = format === 'adj_matrix' ? Array.from({ length: V }, () => Array(V).fill(0)) : null;

    // Partition vertices into components (1 component when connected, k components when disconnected)
    const compGroups = [];
    if (V > 0) {
      if (cfg.connected || V === 1) {
        compGroups.push(Array.from({ length: V }, (_, i) => i));
      } else {
        const k = Math.min(V, Math.max(2, Math.floor(Number(cfg.components) || 2)));
        for (let c = 0; c < k; c++) compGroups.push([]);
        for (let i = 0; i < V; i++) compGroups[i % k].push(i);
      }
    }

    const addEdge = (u, v) => {
      if (u === v && !allowSelfLoops) return false;
      if (cfg.bipartite && (u & 1) === (v & 1)) return false;
      if (!cfg.cyclic && cfg.directed && u > v) [u, v] = [v, u];

      const a = cfg.directed ? u : Math.min(u, v);
      const b = cfg.directed ? v : Math.max(u, v);
      const key = `${a}:${b}`;
      if (!allowMultiEdges && edgeSet.has(key)) return false;
      edgeSet.add(key);

      const w = cfg.weighted ? rng.int(cfg.minWeight, cfg.maxWeight) : 1;
      const lu = labels[u];
      const lv = labels[v];

      edgesMeta.push(cfg.weighted ? { u: lu, v: lv, w } : { u: lu, v: lv });
      adjMap.get(lu).push({ to: lv, w });
      if (!cfg.directed && u !== v) adjMap.get(lv).push({ to: lu, w });

      if (format === 'edge_list') {
        edgeList.push(cfg.weighted ? pyTuple(lu, lv, w) : pyTuple(lu, lv));
      } else if (format === 'adj_dict') {
        adjDict.get(lu).push(cfg.weighted ? pyTuple(lv, w) : lv);
        if (!cfg.directed && u !== v) {
          adjDict.get(lv).push(cfg.weighted ? pyTuple(lu, w) : lu);
        }
      } else if (format === 'adj_list') {
        adjList[u].push(cfg.weighted ? pyTuple(v, w) : v);
        if (!cfg.directed && u !== v) {
          adjList[v].push(cfg.weighted ? pyTuple(u, w) : u);
        }
      } else if (format === 'adj_matrix') {
        adjMatrix[u][v] = w;
        if (!cfg.directed) adjMatrix[v][u] = w;
      }
      return true;
    };

    // Build spanning tree per component so connected=true is 1 component and connected=false has clean components
    for (const group of compGroups) {
      for (let idx = 1; idx < group.length; idx++) {
        const v = group[idx];
        const candidates = group
          .slice(0, idx)
          .filter((u) => !cfg.bipartite || (u & 1) !== (v & 1));
        if (candidates.length > 0) {
          addEdge(rng.pick(candidates), v);
        }
      }
    }

    // Add remaining edges up to requested target
    if ((cfg.cyclic || cfg.directed) && V > 1) {
      const MAX_SAFE_EDGES = 200_000;
      const requestedEdges = Math.max(0, resolveBound(cfg.edges));
      const maxEdges = allowMultiEdges
        ? MAX_SAFE_EDGES
        : (cfg.directed ? V * (V - 1) : (V * (V - 1)) / 2) + (allowSelfLoops ? V : 0);
      const target = Math.min(requestedEdges, maxEdges, MAX_SAFE_EDGES);
      const eligibleGroups = compGroups.filter((g) => g.length >= (allowSelfLoops ? 1 : 2));

      if (eligibleGroups.length > 0) {
        const maxAttempts = Math.min(Math.max(maxEdges * 4, 1000), target * 6 + 1000);
        let attempts = 0;
        while (edgesMeta.length < target && attempts < maxAttempts) {
          attempts++;
          const g = rng.pick(eligibleGroups);
          addEdge(rng.pick(g), rng.pick(g));
        }
      }
    }

    const components = computeComponents(labels, adjMap);
    const partitions = cfg.bipartite
      ? [labels.filter((_, i) => (i & 1) === 0), labels.filter((_, i) => (i & 1) === 1)]
      : null;

    const meta = {
      vertices: labels,
      edges: edgesMeta,
      adjMap,
      V,
      E: edgesMeta.length,
      directed: Boolean(cfg.directed),
      weighted: Boolean(cfg.weighted),
      bipartite: Boolean(cfg.bipartite),
      partitions,
      components,
      topoOrder: cfg.directed && !cfg.cyclic ? labels.slice() : null,
    };

    const output =
      format === 'edge_list'
        ? edgeList
        : format === 'adj_list'
          ? adjList
          : format === 'adj_matrix'
            ? adjMatrix
            : adjDict;

    return genResult(output, meta);
  },
};
