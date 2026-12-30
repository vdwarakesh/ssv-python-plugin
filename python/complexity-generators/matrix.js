/**
 * FILE: complexity-generators/matrix.js
 * PURPOSE:
 *   2D Matrix & Grid CP / LeetCode parameter generator covering standard,
 *   binary 0/1, maze, character grid, sorted variants, sparse, symmetric,
 *   identity, diagonal, triangular, permutation, and Latin square matrices.
 */

import { genResult } from './rng.js';
import { Types, normalizeType, formatTypeHint } from './types.js';
import { CAPABILITY_KINDS } from './bindings.js';

const ALPHABET_PRESETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  alpha: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  dna: 'ACGT',
};

const FORCED_SQUARE_PRESETS = new Set([
  'symmetric',
  'identity',
  'diagonal',
  'upper_triangular',
  'lower_triangular',
  'perm_matrix',
  'latin_square',
]);

const NUMERIC_ONLY_PRESETS = new Set([
  'sorted_rows',
  'sorted_row_col',
  'strictly_sorted',
  'sparse',
  'symmetric',
  'identity',
  'diagonal',
  'upper_triangular',
  'lower_triangular',
  'perm_matrix',
  'latin_square',
]);

const INT_ONLY_PRESETS = new Set([
  'identity',
  'perm_matrix',
  'latin_square',
]);

function isForcedSquare(cfg) {
  return FORCED_SQUARE_PRESETS.has(cfg?.preset);
}

function isBinaryOrMaze(cfg) {
  return cfg?.preset === 'binary_0_1' || cfg?.preset === 'maze';
}

function resolveCellType(cfg) {
  const p = cfg?.preset || 'standard';
  if (p === 'maze' || p === 'char_grid') return Types.STR;
  if (p === 'binary_0_1') return cfg?.asStrCells ? Types.STR : Types.INT;
  if (INT_ONLY_PRESETS.has(p)) return Types.INT;
  if (NUMERIC_ONLY_PRESETS.has(p)) {
    return cfg?.dataType === 'float' ? Types.FLOAT : Types.INT;
  }
  return normalizeType(cfg?.dataType || 'int');
}

function canUseStrRows(cfg) {
  return resolveCellType(cfg).kind === 'str';
}

function effectiveFormat(cfg) {
  if (cfg?.format === 'str_rows' && canUseStrRows(cfg)) return 'str_rows';
  return 'matrix_2d';
}

function getCharset(cfg) {
  if (cfg?.alphabet === 'custom') {
    const raw = String(cfg?.customChars || '');
    return raw.length > 0 ? [...raw] : [...'abc'];
  }
  return [...(ALPHABET_PRESETS[cfg?.alphabet] || ALPHABET_PRESETS.upper)];
}

function getOpenVal(cfg) {
  if (cfg?.preset === 'maze') {
    const ch = String(cfg?.openChar ?? '.');
    return ch.length > 0 ? ch[0] : '.';
  }
  return cfg?.asStrCells ? '1' : 1;
}

function getWallVal(cfg) {
  if (cfg?.preset === 'maze') {
    const ch = String(cfg?.wallChar ?? '#');
    return ch.length > 0 ? ch[0] : '#';
  }
  return cfg?.asStrCells ? '0' : 0;
}

function carveMonotonicPath(grid, R, C, openVal, rng) {
  if (R <= 0 || C <= 0) return;
  const moves = [];
  for (let i = 0; i < R - 1; i++) moves.push('D');
  for (let j = 0; j < C - 1; j++) moves.push('R');
  rng.shuffle(moves);
  let r = 0;
  let c = 0;
  grid[0][0] = openVal;
  for (const m of moves) {
    if (m === 'D') r++;
    else c++;
    grid[r][c] = openVal;
  }
}

function makeNumericValue(cfg, lo, hi, rng) {
  return cfg?.dataType === 'float' ? rng.float(lo, hi, 2) : rng.int(lo, hi);
}

function makeStandardCell(cfg, lo, hi, pool, rng) {
  if (cfg?.dataType === 'str') {
    return rng.pick(pool);
  }
  return makeNumericValue(cfg, lo, hi, rng);
}

function sampleCoordsMatching(meta, predicate, { count, unique }, rng) {
  const R = meta?.rows || 0;
  const C = meta?.cols || 0;
  const grid = meta?.grid || [];
  if (R <= 0 || C <= 0 || count <= 0) return [];

  // For modest matrices scan exact matches so sparse grids always find valid cells
  if (R * C <= 25000) {
    const matches = [];
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        if (predicate(grid[r][c])) matches.push([r, c]);
      }
    }
    return rng.sample(matches, count, { unique });
  }

  // Rejection sampling for very large matrices
  const out = [];
  const seen = new Set();
  let guard = count * 30 + 128;
  while (out.length < count && guard-- > 0) {
    const r = rng.int(0, R - 1);
    const c = rng.int(0, C - 1);
    if (!predicate(grid[r][c])) continue;
    const key = `${r}:${c}`;
    if (unique && seen.has(key)) continue;
    seen.add(key);
    out.push([r, c]);
  }
  return out;
}

function sampleMatrixElements(srcEntry, { rng }, { count, unique }) {
  const meta = srcEntry.meta;
  const R = meta?.rows || 0;
  const C = meta?.cols || 0;
  const grid = meta?.grid || [];
  if (R <= 0 || C <= 0 || count <= 0) return [];

  if (!unique) {
    return Array.from({ length: count }, () => grid[rng.int(0, R - 1)][rng.int(0, C - 1)]);
  }
  if (R * C <= 25000) {
    const uniq = [];
    const seen = new Set();
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        const v = grid[r][c];
        if (!seen.has(v)) {
          seen.add(v);
          uniq.push(v);
        }
      }
    }
    return rng.sample(uniq, count, { unique: true });
  }
  const out = [];
  const seen = new Set();
  let guard = count * 20 + 64;
  while (out.length < count && guard-- > 0) {
    const v = grid[rng.int(0, R - 1)][rng.int(0, C - 1)];
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

function walkWordInGrid(meta, rng, targetLen = 0) {
  const R = meta?.rows || 0;
  const C = meta?.cols || 0;
  const grid = meta?.grid || [];
  if (R <= 0 || C <= 0) return '';

  const maxCap = Math.min(R * C, Math.max(1, targetLen > 0 ? targetLen : rng.int(2, Math.min(8, R + C))));
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];

  let best = '';
  for (let trial = 0; trial < 5; trial++) {
    let r = rng.int(0, R - 1);
    let c = rng.int(0, C - 1);
    const seen = new Set([`${r}:${c}`]);
    let word = String(grid[r][c]);
    while (word.length < maxCap) {
      const next = [];
      for (const [dr, dc] of dirs) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr >= 0 && nr < R && nc >= 0 && nc < C && !seen.has(`${nr}:${nc}`)) {
          next.push([nr, nc]);
        }
      }
      if (!next.length) break;
      [r, c] = rng.pick(next);
      seen.add(`${r}:${c}`);
      word += String(grid[r][c]);
    }
    if (word.length > best.length) best = word;
    if (best.length >= maxCap) break;
  }
  return best;
}

export default {
  id: 'matrix',
  name: 'Matrix / Grid (2D)',
  proxyCategory: 'matrix',
  entityTypes: ['matrix', 'grid', '2d array', 'maze', 'board'],
  dimensions: { R: 'sim.dimRows', C: 'sim.dimCols' },
  cpHint: 'Typical CP / LeetCode limits: R, C ≤ 1,000 for O(R·C) DP/BFS/DFS, R, C ≤ 100 for O(R·C·(R+C)) or O(n³) matrix algorithms.',

  resolveType(cfg) {
    if (effectiveFormat(cfg) === 'str_rows') return Types.list(Types.STR);
    return Types.matrix(resolveCellType(cfg));
  },

  getFormatHint(cfg) {
    return formatTypeHint(this.resolveType(cfg));
  },

  extractDims(_val, _cfg, meta) {
    return { R: meta?.rows ?? 0, C: meta?.cols ?? 0 };
  },

  exports: [
    {
      id: 'R',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Row Count (R)',
      description: 'Number of rows in the matrix.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.rows ?? 0,
    },
    {
      id: 'C',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Column Count (C)',
      description: 'Number of columns in the matrix.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => srcEntry.meta?.cols ?? 0,
    },
    {
      id: 'cell_count',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Total Cells (R × C)',
      description: 'Total number of cells in the matrix.',
      valueType: () => Types.INT,
      getSize: (srcEntry) => (srcEntry.meta?.rows ?? 0) * (srcEntry.meta?.cols ?? 0),
    },
    {
      id: 'passable_count',
      kind: CAPABILITY_KINDS.SIZE,
      label: 'Open / 1-Cell Count',
      description: 'Number of open/land (1 or openChar) cells in the grid.',
      available: (cfg) => isBinaryOrMaze(cfg),
      valueType: () => Types.INT,
      getSize: (srcEntry) => {
        const meta = srcEntry.meta;
        if (!meta?.grid) return 0;
        const openVal = meta.openVal;
        let count = 0;
        for (const row of meta.grid) {
          for (const v of row) if (v === openVal) count++;
        }
        return count;
      },
    },
    {
      id: 'valid_row_indices',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Valid Row Indices (0..R-1)',
      singularLabel: 'Valid Row Index (0..R-1)',
      pluralLabel: 'Row Indices (0..R-1)',
      description: '0-based row indices within [0, R - 1].',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const R = srcEntry.meta?.rows ?? 0;
        return R > 0 ? rng.sampleIntRange(0, R - 1, count, { unique }) : [];
      },
      emptyFallback: () => 0,
    },
    {
      id: 'valid_col_indices',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Valid Column Indices (0..C-1)',
      singularLabel: 'Valid Column Index (0..C-1)',
      pluralLabel: 'Column Indices (0..C-1)',
      description: '0-based column indices within [0, C - 1].',
      valueType: () => Types.INT,
      sample: (srcEntry, { rng }, { count, unique }) => {
        const C = srcEntry.meta?.cols ?? 0;
        return C > 0 ? rng.sampleIntRange(0, C - 1, count, { unique }) : [];
      },
      emptyFallback: () => 0,
    },
    {
      id: 'elements',
      kind: CAPABILITY_KINDS.POOL,
      label: 'Cell Values',
      singularLabel: 'Cell Value in Matrix',
      pluralLabel: 'Cell Values from Matrix',
      description: 'Samples one or more values actually present in the matrix.',
      valueType: (cfg) => resolveCellType(cfg),
      sample: sampleMatrixElements,
    },
    {
      id: 'target_not_in_matrix',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Value NOT in Matrix',
      description: 'Generates a value of the same cell type absent from the matrix.',
      valueType: (cfg) => resolveCellType(cfg),
      sampleOne: (srcEntry, { rng }) => {
        const meta = srcEntry.meta;
        const grid = meta?.grid || [];
        const ct = resolveCellType(srcEntry.config);
        if (ct.kind === 'str') {
          const used = new Set();
          for (const row of grid) for (const v of row) used.add(v);
          for (const ch of '~!@$%^&*?XYZxyz') {
            if (!used.has(ch)) return ch;
          }
          let s = 'ZZZ';
          while (used.has(s)) s += 'Z';
          return s;
        }
        if (!grid.length || !grid[0].length) return ct.kind === 'float' ? 1.5 : 1;
        let maxV = grid[0][0];
        for (const row of grid) for (const v of row) if (v > maxV) maxV = v;
        if (ct.kind === 'float') return Number((Number(maxV) + rng.float(0.5, 10, 2)).toFixed(2));
        return Math.floor(Number(maxV)) + rng.int(1, 10);
      },
    },
    {
      id: 'total_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Total Matrix Sum',
      description: 'Sum of all cells in a numeric matrix.',
      available: (cfg) => {
        const k = resolveCellType(cfg).kind;
        return k === 'int' || k === 'float';
      },
      valueType: (cfg) => resolveCellType(cfg),
      sampleOne: (srcEntry) => {
        const grid = srcEntry.meta?.grid || [];
        const ct = resolveCellType(srcEntry.config);
        let sum = 0;
        for (const row of grid) for (const v of row) sum += Number(v);
        return ct.kind === 'float' ? Number(sum.toFixed(2)) : sum;
      },
    },
    {
      id: 'row_sum',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Random Row Sum',
      description: 'Sum of a randomly chosen row.',
      available: (cfg) => {
        const k = resolveCellType(cfg).kind;
        return k === 'int' || k === 'float';
      },
      valueType: (cfg) => resolveCellType(cfg),
      sampleOne: (srcEntry, { rng }) => {
        const grid = srcEntry.meta?.grid || [];
        if (!grid.length) return 0;
        const ct = resolveCellType(srcEntry.config);
        const sum = rng.pick(grid).reduce((acc, v) => acc + Number(v), 0);
        return ct.kind === 'float' ? Number(sum.toFixed(2)) : sum;
      },
    },
    {
      id: 'cell_coords',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Cell Coordinates (r, c)',
      pluralLabel: 'Cell Coordinates (r, c)',
      description: 'Generates (r, c) coordinates inside [0, R - 1] × [0, C - 1].',
      valueType: () => Types.tuple(Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const R = srcEntry.meta?.rows ?? 0;
        const C = srcEntry.meta?.cols ?? 0;
        if (R <= 0 || C <= 0 || count <= 0) return [];
        const maxPairs = R * C;
        const target = unique ? Math.min(count, maxPairs) : count;
        const out = [];
        const seen = new Set();
        let guard = target * 12 + 48;
        while (out.length < target && guard-- > 0) {
          const r = rng.int(0, R - 1);
          const c = rng.int(0, C - 1);
          const key = `${r}:${c}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          out.push([r, c]);
        }
        return out;
      },
    },
    {
      id: 'passable_coords',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Open / Land Cells (r, c)',
      pluralLabel: 'Open / Land Cell Coordinates (r, c)',
      description: 'Coordinates of cells equal to 1 or openChar (great for BFS/DFS starts & targets).',
      available: (cfg) => isBinaryOrMaze(cfg),
      valueType: () => Types.tuple(Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, opts) =>
        sampleCoordsMatching(srcEntry.meta, (v) => v === srcEntry.meta.openVal, opts, rng),
    },
    {
      id: 'obstacle_coords',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Wall / 0 Cells (r, c)',
      pluralLabel: 'Wall / 0 Cell Coordinates (r, c)',
      description: 'Coordinates of blocked/water cells equal to 0 or wallChar.',
      available: (cfg) => isBinaryOrMaze(cfg),
      valueType: () => Types.tuple(Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, opts) =>
        sampleCoordsMatching(srcEntry.meta, (v) => v === srcEntry.meta.wallVal, opts, rng),
    },
    {
      id: 'submatrix_queries',
      kind: CAPABILITY_KINDS.PAIR_POOL,
      label: 'Submatrix Queries (r1, c1, r2, c2)',
      pluralLabel: 'Submatrix Queries (r1, c1, r2, c2)',
      description: 'Generates 2D range queries with 0 ≤ r1 ≤ r2 < R and 0 ≤ c1 ≤ c2 < C.',
      valueType: () => Types.tuple(Types.INT, Types.INT, Types.INT, Types.INT),
      samplePairs: (srcEntry, { rng }, { count, unique }) => {
        const R = srcEntry.meta?.rows ?? 0;
        const C = srcEntry.meta?.cols ?? 0;
        if (R <= 0 || C <= 0 || count <= 0) return [];
        const out = [];
        const seen = new Set();
        let guard = count * 16 + 48;
        while (out.length < count && guard-- > 0) {
          const ra = rng.int(0, R - 1);
          const rb = rng.int(0, R - 1);
          const ca = rng.int(0, C - 1);
          const cb = rng.int(0, C - 1);
          const r1 = Math.min(ra, rb);
          const r2 = Math.max(ra, rb);
          const c1 = Math.min(ca, cb);
          const c2 = Math.max(ca, cb);
          const key = `${r1}:${c1}:${r2}:${c2}`;
          if (unique && seen.has(key)) continue;
          seen.add(key);
          out.push([r1, c1, r2, c2]);
        }
        return out;
      },
    },
    {
      id: 'random_row',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Random Row',
      description: 'Extracts a full row as a 1D list.',
      valueType: (cfg) => Types.list(resolveCellType(cfg)),
      derive: (srcEntry, { rng }) => {
        const grid = srcEntry.meta?.grid || [];
        return grid.length ? rng.pick(grid).slice() : [];
      },
    },
    {
      id: 'random_col',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Random Column',
      description: 'Extracts a full column as a 1D list.',
      valueType: (cfg) => Types.list(resolveCellType(cfg)),
      derive: (srcEntry, { rng }) => {
        const meta = srcEntry.meta;
        if (!meta?.rows || !meta?.cols) return [];
        const c = rng.int(0, meta.cols - 1);
        return meta.grid.map((row) => row[c]);
      },
    },
    {
      id: 'main_diagonal',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Main Diagonal',
      description: 'Extracts grid[i][i] for 0 ≤ i < min(R, C).',
      valueType: (cfg) => Types.list(resolveCellType(cfg)),
      derive: (srcEntry) => {
        const meta = srcEntry.meta;
        const limit = Math.min(meta?.rows || 0, meta?.cols || 0);
        return Array.from({ length: limit }, (_, i) => meta.grid[i][i]);
      },
    },
    {
      id: 'anti_diagonal',
      kind: CAPABILITY_KINDS.SEQUENCE,
      label: 'Anti-Diagonal',
      description: 'Extracts grid[i][C - 1 - i] for 0 ≤ i < min(R, C).',
      valueType: (cfg) => Types.list(resolveCellType(cfg)),
      derive: (srcEntry) => {
        const meta = srcEntry.meta;
        const limit = Math.min(meta?.rows || 0, meta?.cols || 0);
        return Array.from({ length: limit }, (_, i) => meta.grid[i][meta.cols - 1 - i]);
      },
    },
    {
      id: 'word_in_grid',
      kind: CAPABILITY_KINDS.SEQUENCE,
      supportsLengthBound: true,
      label: 'Findable Word in Grid (4-Dir)',
      description: 'Walks a non-revisiting 4-directional path in the character grid (Word Search target).',
      available: (cfg) => cfg?.preset === 'char_grid',
      valueType: () => Types.STR,
      derive: (srcEntry, { rng }, opts) => walkWordInGrid(srcEntry.meta, rng, opts?.length || 0),
    },
    {
      id: 'word_not_in_grid',
      kind: CAPABILITY_KINDS.SCALAR,
      label: 'Word NOT in Grid',
      description: 'Builds a short string containing a character absent from the grid.',
      available: (cfg) => cfg?.preset === 'char_grid',
      valueType: () => Types.STR,
      sampleOne: (srcEntry, { rng }) => {
        const grid = srcEntry.meta?.grid || [];
        const used = new Set();
        for (const row of grid) for (const ch of row) used.add(ch);
        const candidates = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        for (const ch of candidates) {
          if (!used.has(ch)) return ch.repeat(rng.int(2, 4));
        }
        return 'ZZZ~';
      },
    },
  ],

  schema: [
    { key: 'rows', label: 'Rows (R)', type: 'bound', default: { mode: 'exact', ref: 'n', fixed: 4 } },
    {
      key: 'square',
      label: 'Square (C = R)',
      type: 'boolean',
      default: false,
      onDescription: 'Locks column count equal to row count.',
      offDescription: 'Allows independent row and column counts.',
      when: (cfg) => !isForcedSquare(cfg),
    },
    {
      key: 'cols',
      label: 'Columns (C)',
      type: 'bound',
      default: { mode: 'exact', ref: 'n', fixed: 4 },
      when: (cfg) => !cfg.square && !isForcedSquare(cfg),
    },
    {
      key: 'preset',
      label: 'Matrix Type',
      type: 'select',
      options: [
        'standard',
        'binary_0_1',
        'maze',
        'char_grid',
        'sorted_rows',
        'sorted_row_col',
        'strictly_sorted',
        'sparse',
        'symmetric',
        'identity',
        'diagonal',
        'upper_triangular',
        'lower_triangular',
        'perm_matrix',
        'latin_square',
      ],
      optionLabels: {
        standard: 'Standard Random',
        binary_0_1: '0/1 Binary Matrix',
        maze: 'Maze / Obstacle Grid',
        char_grid: 'Character Grid (Word Search)',
        sorted_rows: 'Row-Wise Sorted',
        sorted_row_col: 'Row & Column Sorted (Staircase)',
        strictly_sorted: 'Globally Sorted (Row-Major)',
        sparse: 'Sparse Matrix (Mostly 0s)',
        symmetric: 'Symmetric (M = Mᵀ)',
        identity: 'Identity Matrix (I)',
        diagonal: 'Diagonal Matrix',
        upper_triangular: 'Upper Triangular',
        lower_triangular: 'Lower Triangular',
        perm_matrix: 'Permutation Matrix',
        latin_square: 'Latin Square (1..R)',
      },
      optionDescriptions: {
        standard: 'Random matrix using Data Type and Min/Max Value.',
        binary_0_1: 'Matrix of 0s and 1s (islands, BFS, DP grids).',
        maze: 'Passable/wall grid with customizable characters and optional solvable path.',
        char_grid: 'Single-character grid for Word Search / grid DFS.',
        sorted_rows: 'Each row is independently sorted ascending.',
        sorted_row_col: 'Non-decreasing left-to-right and top-to-bottom.',
        strictly_sorted: 'Flattened row-major order is sorted ascending.',
        sparse: 'Mostly zeros with random non-zero values at Fill Density.',
        symmetric: 'Square matrix with M[i][j] == M[j][i].',
        identity: 'Square matrix with 1s on main diagonal and 0s elsewhere.',
        diagonal: 'Square matrix with random values on main diagonal only.',
        upper_triangular: 'Square matrix with 0s below the main diagonal.',
        lower_triangular: 'Square matrix with 0s above the main diagonal.',
        perm_matrix: 'Square 0/1 matrix with one 1 in every row and column.',
        latin_square: 'Square grid where every row and column is a permutation of 1..R.',
      },
      default: 'standard',
    },
    {
      key: 'dataType',
      label: 'Cell Type',
      type: 'select',
      options: ['int', 'float', 'str'],
      optionLabels: { int: 'Integer', float: 'Float', str: 'Character' },
      default: 'int',
      when: (cfg) =>
        cfg.preset === 'standard' ||
        (NUMERIC_ONLY_PRESETS.has(cfg.preset) && !INT_ONLY_PRESETS.has(cfg.preset)),
    },
    {
      key: 'asStrCells',
      label: 'String Cells ("0"/"1")',
      type: 'boolean',
      default: false,
      onDescription: 'Outputs "0" and "1" strings (LeetCode Number of Islands style).',
      offDescription: 'Outputs integer 0 and 1 values.',
      when: (cfg) => cfg.preset === 'binary_0_1',
    },
    {
      key: 'format',
      label: 'Output Format',
      type: 'select',
      options: ['matrix_2d', 'str_rows'],
      optionLabels: {
        matrix_2d: '2D List (list[list[T]])',
        str_rows: 'List of Strings (list[str])',
      },
      optionDescriptions: {
        matrix_2d: 'Standard 2D Python list of rows.',
        str_rows: 'Each row joined into a single string (Codeforces/AtCoder grid style).',
      },
      default: 'matrix_2d',
      when: (cfg) => canUseStrRows(cfg),
    },
    {
      key: 'minVal',
      label: 'Min Value',
      type: 'number',
      default: 0,
      description: 'Minimum numeric cell value.',
      when: (cfg) =>
        (cfg.preset === 'standard' && cfg.dataType !== 'str') ||
        (NUMERIC_ONLY_PRESETS.has(cfg.preset) && !INT_ONLY_PRESETS.has(cfg.preset)),
    },
    {
      key: 'maxVal',
      label: 'Max Value',
      type: 'number',
      default: 9,
      description: 'Maximum numeric cell value.',
      when: (cfg) =>
        (cfg.preset === 'standard' && cfg.dataType !== 'str') ||
        (NUMERIC_ONLY_PRESETS.has(cfg.preset) && !INT_ONLY_PRESETS.has(cfg.preset)),
    },
    {
      key: 'unique',
      label: 'Distinct Values',
      type: 'boolean',
      default: false,
      onDescription: 'Ensures cell values are strictly unique (widens range if R×C exceeds span).',
      offDescription: 'Allows duplicate cell values.',
      when: (cfg) =>
        (cfg.preset === 'standard' || cfg.preset === 'strictly_sorted') &&
        cfg.dataType === 'int',
    },
    {
      key: 'fillProb',
      label: 'Fill / Obstacle Density',
      type: 'number',
      min: 0,
      max: 1,
      step: 0.05,
      default: 0.35,
      allowGlobalRef: false,
      description: 'Probability of 1 (binary), wall (maze), or non-zero (sparse).',
      when: (cfg) => cfg.preset === 'binary_0_1' || cfg.preset === 'maze' || cfg.preset === 'sparse',
    },
    {
      key: 'openChar',
      label: 'Open Cell Char',
      type: 'text',
      default: '.',
      description: 'Single character for passable cells in a maze.',
      when: (cfg) => cfg.preset === 'maze',
    },
    {
      key: 'wallChar',
      label: 'Wall Cell Char',
      type: 'text',
      default: '#',
      description: 'Single character for blocked cells in a maze.',
      when: (cfg) => cfg.preset === 'maze',
    },
    {
      key: 'guaranteedPath',
      label: 'Guarantee Start → End Path',
      type: 'boolean',
      default: true,
      onDescription: 'Carves a random open path from (0, 0) to (R-1, C-1).',
      offDescription: 'No guaranteed path between corners.',
      when: (cfg) => isBinaryOrMaze(cfg),
    },
    {
      key: 'alphabet',
      label: 'Alphabet',
      type: 'select',
      options: ['upper', 'lower', 'alpha', 'digits', 'dna', 'custom'],
      optionLabels: {
        upper: 'Uppercase (A–Z)',
        lower: 'Lowercase (a–z)',
        alpha: 'Letters (a–z, A–Z)',
        digits: 'Digits (0–9)',
        dna: 'DNA (A, C, G, T)',
        custom: 'Custom Charset',
      },
      default: 'upper',
      when: (cfg) => cfg.preset === 'char_grid' || (cfg.preset === 'standard' && cfg.dataType === 'str'),
    },
    {
      key: 'customChars',
      label: 'Custom Charset',
      type: 'text',
      default: 'ABCD',
      description: 'Characters to sample from when Alphabet is Custom Charset.',
      when: (cfg) =>
        (cfg.preset === 'char_grid' || (cfg.preset === 'standard' && cfg.dataType === 'str')) &&
        cfg.alphabet === 'custom',
    },
  ],

  generate(cfg, { rng, resolveBound }) {
    const R = Math.max(0, resolveBound(cfg.rows));
    const C = cfg.square || isForcedSquare(cfg) ? R : Math.max(0, resolveBound(cfg.cols));
    const preset = cfg?.preset || 'standard';
    const format = effectiveFormat(cfg);

    if (R === 0 || C === 0) {
      return genResult([], { rows: R, cols: C, grid: [], openVal: getOpenVal(cfg), wallVal: getWallVal(cfg) });
    }

    const lo = Math.min(Number(cfg?.minVal ?? 0), Number(cfg?.maxVal ?? 9));
    const hi = Math.max(Number(cfg?.minVal ?? 0), Number(cfg?.maxVal ?? 9));
    const prob = Math.max(0, Math.min(1, Number(cfg?.fillProb ?? 0.35)));
    const charPool = getCharset(cfg);

    let grid;

    if (preset === 'binary_0_1' || preset === 'maze') {
      const openVal = getOpenVal(cfg);
      const wallVal = getWallVal(cfg);
      // In binary_0_1, fillProb is density of 1s (openVal); in maze, density of walls (wallVal)
      const isWall = preset === 'maze' ? () => rng.bool(prob) : () => !rng.bool(prob);
      grid = Array.from({ length: R }, () =>
        Array.from({ length: C }, () => (isWall() ? wallVal : openVal))
      );
      if (cfg.guaranteedPath) carveMonotonicPath(grid, R, C, openVal, rng);
    } else if (preset === 'char_grid') {
      grid = Array.from({ length: R }, () =>
        Array.from({ length: C }, () => rng.pick(charPool))
      );
    } else if (preset === 'identity') {
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: C }, (_, j) => (i === j ? 1 : 0))
      );
    } else if (preset === 'diagonal') {
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: C }, (_, j) => (i === j ? makeNumericValue(cfg, lo, hi, rng) : 0))
      );
    } else if (preset === 'upper_triangular') {
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: C }, (_, j) => (j >= i ? makeNumericValue(cfg, lo, hi, rng) : 0))
      );
    } else if (preset === 'lower_triangular') {
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: C }, (_, j) => (j <= i ? makeNumericValue(cfg, lo, hi, rng) : 0))
      );
    } else if (preset === 'symmetric') {
      grid = Array.from({ length: R }, () => Array(C).fill(0));
      for (let i = 0; i < R; i++) {
        for (let j = i; j < C; j++) {
          const v = makeNumericValue(cfg, lo, hi, rng);
          grid[i][j] = v;
          grid[j][i] = v;
        }
      }
    } else if (preset === 'sparse') {
      grid = Array.from({ length: R }, () =>
        Array.from({ length: C }, () => (rng.bool(prob) ? makeNumericValue(cfg, lo, hi, rng) : 0))
      );
    } else if (preset === 'perm_matrix') {
      const colPerm = rng.shuffle(Array.from({ length: R }, (_, i) => i));
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: C }, (_, j) => (j === colPerm[i] ? 1 : 0))
      );
    } else if (preset === 'latin_square') {
      const rowOrder = rng.shuffle(Array.from({ length: R }, (_, i) => i));
      const colOrder = rng.shuffle(Array.from({ length: R }, (_, i) => i));
      const symOrder = rng.shuffle(Array.from({ length: R }, (_, i) => i + 1));
      grid = Array.from({ length: R }, (_, i) =>
        Array.from({ length: R }, (_, j) => symOrder[(rowOrder[i] + colOrder[j]) % R])
      );
    } else if (preset === 'sorted_rows') {
      const cmp = (a, b) => a - b;
      grid = Array.from({ length: R }, () =>
        Array.from({ length: C }, () => makeNumericValue(cfg, lo, hi, rng)).sort(cmp)
      );
    } else if (preset === 'sorted_row_col') {
      const isFloat = cfg?.dataType === 'float';
      grid = Array.from({ length: R }, () => Array(C).fill(0));
      for (let i = 0; i < R; i++) {
        for (let j = 0; j < C; j++) {
          const top = i > 0 ? grid[i - 1][j] : lo;
          const left = j > 0 ? grid[i][j - 1] : lo;
          const base = Math.max(top, left);
          const remSteps = (R - 1 - i) + (C - 1 - j) + 1;
          const maxJump = Math.max(0, (hi - base) / remSteps);
          const val = isFloat
            ? Math.min(hi, Number((base + rng.float(0, maxJump, 2)).toFixed(2)))
            : Math.min(hi, base + rng.int(0, Math.floor(maxJump)));
          grid[i][j] = val;
        }
      }
    } else if (preset === 'strictly_sorted') {
      const total = R * C;
      let flat;
      if (cfg?.dataType !== 'float' && cfg?.unique) {
        const safeHi = Math.max(hi, lo + total - 1);
        flat = rng.sampleIntRange(lo, safeHi, total, { unique: true }).sort((a, b) => a - b);
      } else {
        flat = Array.from({ length: total }, () => makeNumericValue(cfg, lo, hi, rng)).sort((a, b) => a - b);
      }
      grid = Array.from({ length: R }, (_, i) => flat.slice(i * C, (i + 1) * C));
    } else {
      // Standard random matrix
      if (cfg?.dataType === 'int' && cfg?.unique) {
        const total = R * C;
        const safeHi = Math.max(hi, lo + total - 1);
        const flat = rng.sampleIntRange(lo, safeHi, total, { unique: true });
        grid = Array.from({ length: R }, (_, i) => flat.slice(i * C, (i + 1) * C));
      } else {
        grid = Array.from({ length: R }, () =>
          Array.from({ length: C }, () => makeStandardCell(cfg, lo, hi, charPool, rng))
        );
      }
    }

    const output = format === 'str_rows' ? grid.map((row) => row.join('')) : grid;

    return genResult(output, {
      rows: R,
      cols: C,
      grid,
      openVal: getOpenVal(cfg),
      wallVal: getWallVal(cfg),
    });
  },
};
