/**
 * FILE: complexity-analyzer.js
 * PURPOSE:
 *   Generic, Dimension-Agnostic 3-Layer Python Time Complexity Analyzer:
 *   - Layer 1: Domain-agnostic AST inspection (C-level built-ins, recursion, loop depth)
 *   - Layer 2: Model-driven multi-regime empirical probing (countOnly tracing)
 *   - Layer 3: Parametric Log-Log OLS Regression + BIC model selection + confidence scoring
 */

import { analyzePythonAst, tracePythonCode } from './pyodide-runner.js';
import { BUILTIN_COMPLEXITY_PROFILES } from './complexity-profiles.js';

const profileRegistry = new Map();

export function registerComplexityProfile(id, profile) {
  if (id && profile && typeof profile.generate === 'function') {
    profileRegistry.set(String(id), profile);
  }
}

for (const [id, profile] of Object.entries(BUILTIN_COMPLEXITY_PROFILES)) {
  registerComplexityProfile(id, profile);
}

export function getComplexityProfile(id) {
  return profileRegistry.get(String(id)) || null;
}

export function listComplexityProfiles() {
  return Array.from(profileRegistry.entries()).map(([id, profile]) => ({
    id,
    groupKey: profile.groupKey || null,
    labelKey: profile.labelKey || null,
    label: profile.label || id,
    shortLabelKey: profile.shortLabelKey || null,
    shortLabel: profile.shortLabel || null,
    formatHintKey: profile.formatHintKey || null,
    formatHint: profile.formatHint || null,
  }));
}

// --- Math: Pure-JS OLS Solver + BIC ---
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    [M[col], M[pivot]] = [M[pivot], M[col]];

    const div = M[col][col];
    for (let c = col; c <= n; c++) M[col][c] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

function fitOLS(X, y, weights = null) {
  const m = y.length;
  const p = X[0].length;
  if (m <= p) return null;

  const XtX = Array.from({ length: p }, () => Array(p).fill(0));
  const Xty = Array(p).fill(0);
  for (let i = 0; i < m; i++) {
    const w = weights ? weights[i] : 1;
    for (let j = 0; j < p; j++) {
      Xty[j] += w * X[i][j] * y[i];
      for (let k = 0; k < p; k++) XtX[j][k] += w * X[i][j] * X[i][k];
    }
  }

  const beta = solveLinearSystem(XtX, Xty);
  if (!beta) return null;

  const meanY = y.reduce((a, v) => a + v, 0) / m;
  let rss = 0;
  let tss = 0;
  for (let i = 0; i < m; i++) {
    let pred = 0;
    for (let j = 0; j < p; j++) pred += beta[j] * X[i][j];
    rss += (y[i] - pred) ** 2;
    tss += (y[i] - meanY) ** 2;
  }

  const r2 = tss < 1e-12 ? 1 : Math.max(0, 1 - rss / tss);
  const bic = m * Math.log(Math.max(rss / m, 1e-12)) + p * Math.log(m);
  return { beta, rss, r2, bic };
}

// --- Formatting Helpers for Arbitrary Parametric Exponents ---
function snapExponent(val) {
  const nearestHalf = Math.round(val * 2) / 2;
  if (Math.abs(val - nearestHalf) <= 0.12) return nearestHalf;
  return Math.round(val * 100) / 100;
}

function toSuperscript(val) {
  const map = {
    '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
    '.': '·', '-': '⁻', '+': '⁺', '(': '⁽', ')': '⁾', ' ': ' ',
    'a': 'ᵃ', 'b': 'ᵇ', 'c': 'ᶜ', 'd': 'ᵈ', 'e': 'ᵉ', 'k': 'ᵏ', 'm': 'ᵐ', 'n': 'ⁿ', 'r': 'ʳ', 'v': 'ᵛ',
    'C': 'ᶜ', 'E': 'ᴱ', 'K': 'ᴷ', 'M': 'ᴹ', 'N': 'ᴺ', 'R': 'ᴿ', 'V': 'ⱽ',
  };
  return String(val)
    .split('')
    .map((ch) => map[ch] || ch)
    .join('');
}

function formatPolyLog(varName, rawA, rawB) {
  const a = snapExponent(rawA);
  const b = snapExponent(rawB);
  const wrapped = varName.includes(' ') ? `(${varName})` : varName;

  const parts = [];
  if (a > 0.05) {
    if (a === 0.5) parts.push(`√${wrapped}`);
    else if (a === 1) parts.push(wrapped);
    else parts.push(`${wrapped}${toSuperscript(a)}`);
  }
  if (b > 0.05) {
    const logBase = `log ${wrapped}`;
    parts.push(b === 1 ? logBase : `log${toSuperscript(b)} ${wrapped}`);
  }
  return parts.length ? `O(${parts.join(' ')})` : 'O(1)';
}

function extractBasisVariables(samples) {
  const keys = Object.keys(samples[0]?.dims || {});
  const primaryBases = [];
  const bases = [];

  for (const k of keys) {
    const vals = samples.map((s) => Number(s.dims[k] || 0));
    if (Math.max(...vals) > Math.min(...vals) && Math.min(...vals) > 0) {
      const b = { name: k, values: vals, isPrimary: true };
      primaryBases.push(b);
      bases.push(b);
    }
  }

  // Pairwise sums and products for any number of active dimensions
  for (let i = 0; i < primaryBases.length; i++) {
    for (let j = i + 1; j < primaryBases.length; j++) {
      const a = primaryBases[i];
      const b = primaryBases[j];
      const sumVals = a.values.map((v, idx) => v + b.values[idx]);
      if (Math.max(...sumVals) > Math.min(...sumVals)) {
        bases.push({ name: `${a.name} + ${b.name}`, values: sumVals, isPrimary: false });
      }
      const prodVals = a.values.map((v, idx) => v * b.values[idx]);
      if (Math.max(...prodVals) > Math.min(...prodVals)) {
        bases.push({ name: `${a.name}·${b.name}`, values: prodVals, isPrimary: false });
      }
    }
  }

  // Total sum and product when 3+ dimensions are present
  if (primaryBases.length >= 3) {
    const allSum = samples.map((_, idx) => primaryBases.reduce((acc, b) => acc + b.values[idx], 0));
    if (Math.max(...allSum) > Math.min(...allSum)) {
      bases.push({ name: primaryBases.map((b) => b.name).join(' + '), values: allSum, isPrimary: false });
    }
    const allProd = samples.map((_, idx) => primaryBases.reduce((acc, b) => acc * b.values[idx], 1));
    if (Math.max(...allProd) > Math.min(...allProd)) {
      bases.push({ name: primaryBases.map((b) => b.name).join('·'), values: allProd, isPrimary: false });
    }
  }

  return { bases, primaryBases };
}

function fitMultiTermCurve(featureCols, yVals) {
  const m = yVals.length;
  const p = featureCols.length + 1;
  if (m <= p) return null;
  for (const col of featureCols) {
    if (!col.every((v) => Number.isFinite(v))) return null;
    if (Math.max(...col) - Math.min(...col) < 1e-9) return null;
  }

  const X = Array.from({ length: m }, (_, i) => [1, ...featureCols.map((col) => col[i])]);
  // Relative-error weights (1 / y^2) so small and large scales contribute equally
  const weights = yVals.map((v) => 1 / (Math.max(1, v) ** 2));
  const fit = fitOLS(X, yVals, weights);
  if (!fit) return null;
  // Require every asymptotic term to have a strictly positive contribution
  for (let j = 1; j < p; j++) {
    if (fit.beta[j] <= 1e-9) return null;
  }

  const logY = yVals.map((v) => Math.log(Math.max(1, v)));
  const meanLogY = logY.reduce((a, v) => a + v, 0) / m;
  let rss = 0;
  let tss = 0;
  for (let i = 0; i < m; i++) {
    let pred = fit.beta[0];
    for (let j = 1; j < p; j++) pred += fit.beta[j] * featureCols[j - 1][i];
    if (pred <= 0) return null;
    const logPred = Math.log(Math.max(1, pred));
    rss += (logY[i] - logPred) ** 2;
    tss += (logY[i] - meanLogY) ** 2;
  }
  const r2 = tss < 1e-12 ? 1 : Math.max(0, 1 - rss / tss);
  let bic = m * Math.log(Math.max(rss / m, 1e-12)) + p * Math.log(m);

  // Extrapolative validation: fit on smaller scales and penalize error on the largest scale(s)
  if (m >= 5) {
    const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => yVals[a] - yVals[b]);
    const split = Math.max(p + 1, Math.floor(m * 0.75));
    const trainIdx = order.slice(0, split);
    const testIdx = order.slice(split);

    if (trainIdx.length > p && testIdx.length >= 1) {
      const trainX = trainIdx.map((i) => X[i]);
      const trainY = trainIdx.map((i) => yVals[i]);
      const trainW = trainIdx.map((i) => weights[i]);
      const trainFit = fitOLS(trainX, trainY, trainW);

      if (trainFit && trainFit.beta.slice(1).every((b) => b > 1e-9)) {
        let extrapErr = 0;
        let validExtrap = true;
        for (const i of testIdx) {
          let pred = trainFit.beta[0];
          for (let j = 1; j < p; j++) pred += trainFit.beta[j] * featureCols[j - 1][i];
          if (pred <= 0) {
            validExtrap = false;
            break;
          }
          extrapErr += (Math.log(Math.max(1, yVals[i])) - Math.log(Math.max(1, pred))) ** 2;
        }
        if (validExtrap) {
          bic += (extrapErr / testIdx.length) * m * 1.5;
        }
      }
    }
  }

  return { r2, bic };
}

function fitCanonicalCurve(fVals, yVals) {
  return fitMultiTermCurve([fVals], yVals);
}

function evaluateParametricModels(samples, astInfo) {
  const y = samples.map((s) => Math.max(1, s.steps));
  const logY = y.map((v) => Math.log(v));
  const { bases, primaryBases } = extractBasisVariables(samples);
  const candidateMap = new Map();

  const addCandidate = (cand) => {
    const prev = candidateMap.get(cand.label);
    if (!prev || cand.bic < prev.bic) {
      candidateMap.set(cand.label, cand);
    }
  };

  for (const basis of bases) {
    const u = basis.values;
    const wrapped = basis.name.includes(' ') ? `(${basis.name})` : basis.name;
    const log2U = u.map((v) => Math.log2(Math.max(2, v)));
    const lnU = u.map((v) => Math.log(Math.max(2, v)));
    const baseSimplicity = basis.isPrimary ? 1 : 2;

    const canonicalSpecs = [
      { label: `O(√${wrapped})`, vals: u.map((v) => Math.sqrt(v)), hasLog: false, simplicity: baseSimplicity },
      { label: `O(${wrapped})`, vals: u, hasLog: false, simplicity: baseSimplicity },
      { label: `O(${wrapped}√${wrapped})`, vals: u.map((v) => v * Math.sqrt(v)), hasLog: false, simplicity: baseSimplicity },
      { label: `O(${wrapped}²)`, vals: u.map((v) => v * v), hasLog: false, simplicity: baseSimplicity },
      { label: `O(${wrapped}³)`, vals: u.map((v) => v * v * v), hasLog: false, simplicity: baseSimplicity },
    ];

    // Only apply log(u) to primary dimensions; log(A + B) and log(A·B) are asymptotically redundant
    if (basis.isPrimary) {
      canonicalSpecs.push(
        { label: `O(log ${wrapped})`, vals: log2U, hasLog: true, simplicity: 1 },
        { label: `O(${wrapped} log ${wrapped})`, vals: u.map((v, i) => v * log2U[i]), hasLog: true, simplicity: 1 },
        { label: `O(${wrapped}² log ${wrapped})`, vals: u.map((v, i) => v * v * log2U[i]), hasLog: true, simplicity: 1 }
      );
    }

    const maxU = Math.max(...u);
    if (basis.isPrimary && maxU <= 30) {
      canonicalSpecs.push({
        label: `O(2${toSuperscript(wrapped)})`,
        vals: u.map((v) => 2 ** v),
        hasLog: false,
        isExponential: true,
        simplicity: 1,
      });
    }
    if (basis.isPrimary && maxU <= 14) {
      const fact = (n) => {
        let r = 1;
        for (let k = 2; k <= Math.round(n); k++) r *= k;
        return r;
      };
      canonicalSpecs.push({
        label: `O(${wrapped}!)`,
        vals: u.map(fact),
        hasLog: false,
        simplicity: 1,
      });
    }

    for (const spec of canonicalSpecs) {
      const res = fitCanonicalCurve(spec.vals, y);
      if (res) {
        addCandidate({
          label: spec.label,
          bic: res.bic,
          r2: res.r2,
          hasLog: Boolean(spec.hasLog),
          isExponential: Boolean(spec.isExponential),
          simplicity: spec.simplicity,
        });
      }
    }

    if (basis.isPrimary) {
      // Fallback log-log exponential for arbitrary bases (e.g. O(3^n))
      const expFit = fitOLS(u.map((x) => [1, x]), logY);
      if (expFit && expFit.beta[1] > 0.05) {
        const base = Math.exp(expFit.beta[1]);
        if (base > 2.2 && base <= 10) {
          const cleanBase = Math.abs(base - Math.round(base)) <= 0.15 ? Math.round(base) : base.toFixed(1);
          addCandidate({
            label: `O(${cleanBase}${toSuperscript(wrapped)})`,
            bic: expFit.bic,
            r2: expFit.r2,
            hasLog: false,
            isExponential: true,
            simplicity: 4,
          });
        }
      }

      // Fallback log-log factorial for larger u where direct u! overflows
      if (maxU > 14) {
        const factFit = fitOLS(u.map((x, i) => [1, x * lnU[i]]), logY);
        if (factFit && factFit.beta[1] > 0.3) {
          addCandidate({
            label: `O(${wrapped}!)`,
            bic: factFit.bic,
            r2: factFit.r2,
            hasLog: false,
            isExponential: false,
            simplicity: 2,
          });
        }
      }

      // Generic power-law fallback for arbitrary exponents (e.g. O(n⁴), O(n¹·⁵⁸))
      const polyFit = fitOLS(lnU.map((lx) => [1, lx]), logY);
      if (polyFit && polyFit.beta[1] > 0.15 && polyFit.beta[1] <= 8) {
        const genericLabel = formatPolyLog(basis.name, polyFit.beta[1], 0);
        if (!candidateMap.has(genericLabel)) {
          addCandidate({
            label: genericLabel,
            bic: polyFit.bic + 1.5,
            r2: polyFit.r2,
            hasLog: false,
            isExponential: false,
            simplicity: 4,
          });
        }
      }
    }
  }

  // Standard multi-dimensional mixed models (e.g., O(E log V), O((V + E) log V), O(E + V log V))
  if (primaryBases.length >= 2 && samples.length >= 5) {
    for (let i = 0; i < primaryBases.length; i++) {
      for (let j = 0; j < primaryBases.length; j++) {
        if (i === j) continue;
        const a = primaryBases[i];
        const b = primaryBases[j];
        const log2A = a.values.map((v) => Math.log2(Math.max(2, v)));

        const multiSpecs = [
          {
            label: `O(${b.name} log ${a.name})`,
            cols: [b.values.map((v, idx) => v * log2A[idx])],
            hasLog: true,
            simplicity: 2,
          },
          {
            label: `O((${a.name} + ${b.name}) log ${a.name})`,
            cols: [a.values.map((v, idx) => (v + b.values[idx]) * log2A[idx])],
            hasLog: true,
            simplicity: 3,
          },
          {
            label: `O(${b.name} + ${a.name} log ${a.name})`,
            cols: [b.values, a.values.map((v, idx) => v * log2A[idx])],
            hasLog: true,
            simplicity: 3,
          },
        ];

        for (const spec of multiSpecs) {
          const res = fitMultiTermCurve(spec.cols, y);
          if (res) {
            addCandidate({
              label: spec.label,
              bic: res.bic,
              r2: res.r2,
              hasLog: spec.hasLog,
              isExponential: false,
              simplicity: spec.simplicity,
            });
          }
        }
      }
    }
  }

  const candidates = Array.from(candidateMap.values());
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.bic - b.bic);

  const minBic = candidates[0].bic;
  const BIC_TIE_BAND = 1.2;
  const topBand = candidates.filter((c) => c.bic <= minBic + BIC_TIE_BAND);
  const prefersLog = Boolean(
    astInfo.hasHeapq || astInfo.hasSort || astInfo.hasHalvingLoop || astInfo.hasDivideAndConquer
  );

  topBand.sort((a, b) => {
    if (prefersLog && a.hasLog !== b.hasLog) return a.hasLog ? -1 : 1;
    if (a.simplicity !== b.simplicity) return a.simplicity - b.simplicity;
    return a.bic - b.bic;
  });

  const best = topBand[0];
  const nextDistinct = candidates.find((c) => c.label !== best.label);
  const bicGap = nextDistinct ? Math.max(0, nextDistinct.bic - best.bic) : 6;
  const score = Math.round(Math.min(99, Math.max(30, best.r2 * 82 + Math.min(17, bicGap * 2.5))));
  const confidenceLevel = score >= 85 ? 'high' : score >= 60 ? 'medium' : 'low';

  return {
    bigO: best.label,
    r2: best.r2,
    confidenceLevel,
    confidenceScore: score,
    adjustedForHeapq: false,
  };
}

function estimateFromAstOnly(astInfo, reasonKey, reasonParams = {}, score = 25) {
  const astFallback =
    astInfo.recursiveCalls >= 2 && !astInfo.hasMemo
      ? (astInfo.hasDivideAndConquer ? 'O(n log n)' : 'O(2ⁿ)')
      : astInfo.hasSort
        ? 'O(n log n)'
        : astInfo.maxLoopDepth >= 3
          ? `O(n${toSuperscript(astInfo.maxLoopDepth)})`
          : astInfo.maxLoopDepth === 2
            ? (astInfo.hasTwoPointer ? 'O(n)' : 'O(n²)')
            : astInfo.maxLoopDepth === 1
              ? (astInfo.hasHalvingLoop ? 'O(log n)' : 'O(n)')
              : '-';
  return {
    bigO: astFallback,
    confidenceLevel: 'low',
    confidenceScore: score,
    reasonKey,
    reasonParams,
    samples: [],
  };
}

// --- Main Entry Point ---
export async function analyzePythonTimeComplexity({
  pythonCode,
  funcName,
  profileId = null,
  customProfile = null,
  proxyCategory = '',
  proxyPath = null,
  proxyCode = null,
  vfsCwd = null,
  probeMaxSteps = 200000,
  timeBudgetMs = 2200,
}) {
  // LAYER 1: Domain-agnostic Static AST Inspection
  const astInfo = await analyzePythonAst({ pythonCode, funcName });
  if (astInfo?.syntaxError) {
    return {
      bigO: '-',
      confidenceLevel: 'low',
      confidenceScore: 0,
      reasonKey: 'sim.complexitySyntaxError',
      reasonParams: {},
      samples: [],
    };
  }

  // LAYER 2: Model-Driven Multi-Regime Probing (no hardcoded fallback generators)
  const profile = customProfile || (profileId ? getComplexityProfile(profileId) : null);
  if (!profile || typeof profile.generate !== 'function') {
    return estimateFromAstOnly(astInfo, 'sim.complexityNoProfile', {}, 35);
  }

  const scales = profile.scales || [8, 16, 32, 64, 128, 256];
  const regimes = profile.regimes || ['default'];
  const dimensions = profile.dimensions || null;
  const formatHintKey = profile.formatHintKey || null;
  const formatHint = profile.formatHint || null;
  const effectiveDsCategory = profile.proxyCategory || proxyCategory;

  const samplesByKey = new Map();
  const startedAt = performance.now();
  let hitEarlyTle = false;

  const runProbe = async (scale, regime) => {
    if (performance.now() - startedAt > timeBudgetMs) return { aborted: true };
    const generated = profile.generate(scale, regime);
    const payload = generated && typeof generated === 'object' && 'payload' in generated ? generated.payload : generated;
    const dims = generated && generated.dims ? generated.dims : { n: scale };
    const extraArgs = Array.isArray(generated?.extraArgs) ? generated.extraArgs : [];
    const rawKwargs = generated && generated.rawKwargs ? generated.rawKwargs : {};
    const modelMeta = generated && generated.modelMeta ? generated.modelMeta : {};

    const res = await tracePythonCode({
      proxyCategory: effectiveDsCategory,
      proxyPath,
      proxyCode,
      pythonCode,
      funcName,
      modelData: payload,
      modelMeta,
      extraArgs,
      rawKwargs,
      simMode: 'auto',
      maxSteps: probeMaxSteps,
      countOnly: true,
      vfsCwd,
    });

    if (res.error && !res.tleExceeded) return { error: true };
    if (res.tleExceeded) {
      hitEarlyTle = true;
      return { tle: true };
    }

    const steps = Number(res.stepCount || 0);
    const sampleKey = Object.keys(dims)
      .sort()
      .map((k) => `${k}=${dims[k]}`)
      .join(',');
    const prev = samplesByKey.get(sampleKey);
    if (!prev || steps > prev.steps) {
      samplesByKey.set(sampleKey, { dims, steps });
    }
    return { steps };
  };

  for (const regime of regimes) {
    let lastScale = scales[0] || 8;
    let lastSteps = 0;
    let regimeCount = 0;

    for (const scale of scales) {
      const out = await runProbe(scale, regime);
      if (out.aborted || out.error) break;
      if (out.tle) {
        // Adaptive down-scaling for exponential/factorial algorithms that TLE early
        if (regimeCount < 3 && scale > 4) {
          for (const small of [2, 3, 4, 5, 6].filter((s) => s < scale)) {
            const smallOut = await runProbe(small, regime);
            if (smallOut.aborted || smallOut.error || smallOut.tle) break;
          }
        }
        break;
      }
      lastScale = scale;
      lastSteps = out.steps;
      regimeCount++;
    }

    // Adaptive up-scaling for fast algorithms so O(n) vs O(n log n) separates cleanly
    const isLikelyLinearOrLog = astInfo.maxLoopDepth <= 1 && astInfo.recursiveCalls === 0;
    const maxAdaptiveScale = isLikelyLinearOrLog
      ? Math.max(lastScale * 16, 16384)
      : Math.max(lastScale * 8, 2048);
    while (
      regimeCount >= 3 &&
      lastSteps < probeMaxSteps * 0.15 &&
      lastScale * 2 <= maxAdaptiveScale &&
      performance.now() - startedAt < timeBudgetMs * 0.75
    ) {
      lastScale *= 2;
      const out = await runProbe(lastScale, regime);
      if (out.aborted || out.error || out.tle) break;
      lastSteps = out.steps;
    }
  }

  const samples = Array.from(samplesByKey.values());

  // LAYER 3: Parametric Log-Log Regression + BIC Selection
  if (samples.length < 3) {
    return {
      ...estimateFromAstOnly(
        astInfo,
        hitEarlyTle ? 'sim.complexityEarlyTle' : 'sim.complexityInsufficientData',
        { count: samples.length },
        hitEarlyTle ? 45 : 25
      ),
      dimensions,
    };
  }

  const ys = samples.map((s) => s.steps);
  if (Math.max(...ys) - Math.min(...ys) <= 2) {
    if (astInfo.hasSort) {
      return {
        bigO: 'O(n log n)',
        confidenceLevel: 'medium',
        confidenceScore: 78,
        reasonKey: 'sim.complexityBuiltinSort',
        reasonParams: {},
        dimensions,
        samples,
      };
    }
    return {
      bigO: 'O(1)',
      confidenceLevel: astInfo.maxLoopDepth >= 2 ? 'low' : 'high',
      confidenceScore: astInfo.maxLoopDepth >= 2 ? 40 : 94,
      reasonKey: astInfo.maxLoopDepth >= 2 ? 'sim.complexityEarlyExitWarning' : 'sim.complexityConstantMatch',
      reasonParams: {},
      dimensions,
      samples,
    };
  }

  const fit = evaluateParametricModels(samples, astInfo);
  if (!fit) {
    return {
      bigO: '-',
      confidenceLevel: 'low',
      confidenceScore: 25,
      reasonKey: 'sim.complexityInsufficientData',
      reasonParams: { count: samples.length },
      dimensions,
      samples,
    };
  }

  return {
    bigO: fit.bigO,
    confidenceLevel: fit.confidenceLevel,
    confidenceScore: fit.confidenceScore,
    reasonKey: fit.adjustedForHeapq ? 'sim.complexityHeapqAdjusted' : 'sim.complexityEmpiricalMatched',
    reasonParams: { count: samples.length, r2: fit.r2.toFixed(2) },
    dimensions,
    formatHintKey,
    formatHint,
    samples,
  };
}