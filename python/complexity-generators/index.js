/**
 * FILE: complexity-generators/index.js
 * PURPOSE:
 *   Public entry point for built-in complexity/testcase generators,
 *   universal multi-argument profile builder, and VFS custom profile discovery.
 */

import { appState } from '@core/state.js';
import { VFS_PREFIX } from '@core/custom-visualizations.js';
import { readModuleJson, importModuleSibling } from '@core/plugin-assets.js';
import {
  createRNG,
  pyTuple,
  toPython,
  toPlainPayload,
  genResult,
  unwrapGenResult,
} from './rng.js';
import { Types, formatTypeHint, isTypeCompatible } from './types.js';
import {
  CAPABILITY_KINDS,
  SIZE_MODIFIERS,
  BINDING_ADAPTERS,
  getDefaultBindingOptions,
} from './bindings.js';
import {
  inspectArgs,
  executeArgs,
  validateArgBindings,
  resolveFieldVisibility,
  getDefaultConfigForPlugin,
  mergePluginConfigDefaults,
  normalizeBindingSpec,
} from './resolver.js';

export {
  createRNG,
  pyTuple,
  toPython,
  toPlainPayload,
  genResult,
  unwrapGenResult,
  Types,
  formatTypeHint,
  isTypeCompatible,
  CAPABILITY_KINDS,
  SIZE_MODIFIERS,
  BINDING_ADAPTERS,
  getDefaultBindingOptions,
  inspectArgs,
  executeArgs,
  validateArgBindings,
  resolveFieldVisibility,
  getDefaultConfigForPlugin,
  mergePluginConfigDefaults,
  normalizeBindingSpec,
};

export const CUSTOM_PROFILE_SUFFIX = '.complexity.js';

export const CUSTOM_PROFILE_TEMPLATE = `// Custom Time Complexity Generator
export default {
  label: 'My Custom Generator',
  formatHint: 'list[int]',
  proxyCategory: 'array',
  scales: [8, 16, 32, 64, 128, 256],
  regimes: ['random', 'worst'],
  dimensions: { n: 'number of elements' },
  generate(scale, regime) {
    const arr = Array.from({ length: scale }, (_, i) =>
      regime === 'worst' ? scale - i : Math.floor(Math.random() * scale * 2)
    );
    return { payload: arr, dims: { n: scale }, extraArgs: [], rawKwargs: {}, modelMeta: {} };
  },
};
`;

export const BUILTIN_GENERATORS = {};

let loadPromise = null;

export function loadBuiltinGenerators() {
  if (loadPromise) return loadPromise;
  loadPromise = (async () => {
    try {
      const files = await readModuleJson('./manifest.json', import.meta.url);
      if (!Array.isArray(files)) {
        loadPromise = null;
        return BUILTIN_GENERATORS;
      }

      await Promise.all(
        files.map(async (file) => {
          try {
            const mod = await importModuleSibling(`./${file}`, import.meta.url);
            const candidates = mod?.default ? [mod.default] : Object.values(mod || {});
            for (const gen of candidates) {
              if (gen && gen.id && typeof gen.generate === 'function') {
                BUILTIN_GENERATORS[gen.id] = gen;
              }
            }
          } catch (err) {
            console.error(`Failed to load complexity generator (${file}):`, err);
          }
        })
      );
    } catch (err) {
      loadPromise = null;
      console.error('Failed to load complexity-generators/manifest.json:', err);
    }
    return BUILTIN_GENERATORS;
  })();
  return loadPromise;
}

export function getFirstGenerator() {
  const list = Object.values(BUILTIN_GENERATORS);
  return list[0] || null;
}

export function getDefaultOptionsForGenerator(gen) {
  const opts = {};
  for (const o of gen?.options || []) opts[o.key] = o.default;
  return opts;
}

export function resolveGeneratorForEntityType(entityType) {
  const list = Object.values(BUILTIN_GENERATORS);
  if (list.length === 0) return null;
  if (!entityType) return list[0];
  const norm = String(entityType).trim().toLowerCase();
  for (const gen of list) {
    if (gen.id === norm || gen.entityTypes?.includes(norm)) return gen;
  }
  return list[0];
}

export function buildExecutableProfile(gen, { options = {}, extraParamIds = [], tleN = 1000, seed = 42 } = {}) {
  if (!gen) return null;

  if (Array.isArray(gen.schema)) {
    const maxN = typeof gen.maxTleN === 'function' ? gen.maxTleN(options) : 100000;
    const clampedTleN = Math.max(2, Math.min(maxN, Number(tleN) || 1000));
    const globals = { n: { value: clampedTleN, min: 1, max: Math.max(clampedTleN, 1000000) } };
    const mergedCfg = mergePluginConfigDefaults(gen, options, globals);
    const plugins = { [gen.id]: gen };
    const args = [{ id: 1, name: 'arg1', pluginId: gen.id, config: mergedCfg }];

    const generateWithSchema = (scale, regime) => {
      const { entries } = executeArgs({
        args,
        plugins,
        globals,
        seed,
        primaryKey: 'n',
        overrideScale: scale,
        caseOffset: regime === 'tle' ? 0 : scale,
      });
      const firstEntry = entries[0] || null;
      const payload = firstEntry ? toPlainPayload(firstEntry.value) : undefined;
      const dims =
        firstEntry && typeof gen.extractDims === 'function'
          ? gen.extractDims(firstEntry.value, firstEntry.config, firstEntry.meta)
          : { n: scale };
      const modelMeta =
        firstEntry && typeof gen.extractDsMeta === 'function'
          ? gen.extractDsMeta(firstEntry.value, firstEntry.config, firstEntry.meta)
          : {};
      return {
        payload,
        dims,
        modelMeta,
        extraArgs: [],
        rawKwargs: {},
      };
    };

    const probeScales = (gen.probeScales || [8, 16, 32, 64, 128]).filter((s) => s <= clampedTleN);
    return {
      id: gen.id,
      proxyCategory: gen.getDsCategory ? gen.getDsCategory(mergedCfg) : (gen.proxyCategory || ''),
      dimensions: gen.dimensions || null,
      formatHint: gen.getFormatHint ? gen.getFormatHint(mergedCfg) : (gen.formatHint || ''),
      scales: probeScales.length ? probeScales : [clampedTleN],
      regimes: gen.regimes || ['default'],
      tleN: clampedTleN,
      generate: generateWithSchema,
      generateForTle: () => generateWithSchema(clampedTleN, 'tle'),
    };
  }

  const mergedOpts = { ...getDefaultOptionsForGenerator(gen), ...options };
  const utilMap = new Map((gen.paramUtilities || []).map((u) => [u.id, u]));
  const maxN = typeof gen.maxTleN === 'function' ? gen.maxTleN(mergedOpts) : 100000;
  const clampedTleN = Math.max(2, Math.min(maxN, Number(tleN) || 1000));

  const generateWithParams = (scale, regime) => {
    const base = gen.generate(scale, regime, mergedOpts);
    const extraArgs = extraParamIds
      .map((id) => utilMap.get(id)?.resolve(base.ctx))
      .filter((v) => v !== undefined);
    return {
      payload: base.payload,
      dims: base.dims,
      modelMeta: base.modelMeta || {},
      extraArgs,
      rawKwargs: {},
    };
  };

  const probeScales = (gen.probeScales || [8, 16, 32, 64, 128]).filter((s) => s <= clampedTleN);
  return {
    id: gen.id,
    proxyCategory: gen.getDsCategory ? gen.getDsCategory(mergedOpts) : (gen.proxyCategory || ''),
    dimensions: gen.dimensions || null,
    formatHint: gen.getFormatHint ? gen.getFormatHint(mergedOpts) : '',
    scales: probeScales.length ? probeScales : [clampedTleN],
    regimes: gen.regimes || ['default'],
    tleN: clampedTleN,
    generate: generateWithParams,
    generateForTle: () => generateWithParams(clampedTleN, 'tle'),
  };
}

export function buildUniversalProfile({ globals = {}, args = [], seed = 42 } = {}) {
  const primaryKey = globals.n ? 'n' : Object.keys(globals)[0] || 'n';
  const primaryVal = Math.max(2, Number(globals[primaryKey]?.value) || 2);
  const primaryArg = args[0] || null;
  const primaryPlugin = primaryArg ? BUILTIN_GENERATORS[primaryArg.pluginId] : null;
  const staticInspections = inspectArgs(args, BUILTIN_GENERATORS, globals);

  const generateCase = (overrideScale = null, caseOffset = 0) => {
    const { entries } = executeArgs({
      args,
      plugins: BUILTIN_GENERATORS,
      globals,
      seed,
      primaryKey,
      overrideScale,
      caseOffset,
    });

    const values = entries.map((e) => e.value);
    const plain = values.map(toPlainPayload);
    const firstEntry = entries[0] || null;

    const dims =
      firstEntry && primaryPlugin && typeof primaryPlugin.extractDims === 'function'
        ? primaryPlugin.extractDims(firstEntry.value, firstEntry.config, firstEntry.meta)
        : { [primaryKey]: overrideScale ?? primaryVal };

    const modelMeta =
      firstEntry && primaryPlugin && typeof primaryPlugin.extractDsMeta === 'function'
        ? primaryPlugin.extractDsMeta(firstEntry.value, firstEntry.config, firstEntry.meta)
        : {};

    let cachedPythonArgs = null;
    return {
      rawValues: values,
      entries,
      get pythonArgs() {
        if (!cachedPythonArgs) cachedPythonArgs = values.map(toPython);
        return cachedPythonArgs;
      },
      payload: plain.length > 0 ? plain[0] : undefined,
      extraArgs: plain.slice(1),
      dims,
      modelMeta,
      rawKwargs: {},
    };
  };

  const formatParts = staticInspections.map((info) => `${info.arg.name}: ${info.formatHint}`);
  const dimensions = primaryPlugin?.dimensions || { [primaryKey]: 'input size' };
  const probeScales = [8, 16, 32, 64, 128].filter((s) => s <= primaryVal);

  return {
    id: 'universal',
    proxyCategory: primaryPlugin?.getDsCategory
      ? primaryPlugin.getDsCategory(primaryArg?.config)
      : (primaryPlugin?.proxyCategory || primaryArg?.pluginId || ''),
    dimensions,
    formatHint: formatParts.join(', '),
    scales: probeScales.length ? probeScales : [primaryVal],
    regimes: ['default'],
    tleN: primaryVal,
    generate: (scale) => generateCase(scale, scale),
    generateForTle: () => generateCase(null, 0),
    generateBatch: (numCases = 1) =>
      Array.from({ length: Math.max(1, Number(numCases) || 1) }, (_, i) => generateCase(null, i)),
  };
}

export function listVfsComplexityProfiles() {
  const entries = appState.userVirtualFs?.entries || {};
  const results = [];
  for (const [fullPath, entry] of Object.entries(entries)) {
    if (entry?.type !== 'file' || entry.isBinary) continue;
    if (!fullPath.toLowerCase().endsWith(CUSTOM_PROFILE_SUFFIX)) continue;
    const fileName = fullPath.split('/').pop() || fullPath;
    results.push({
      id: `${VFS_PREFIX}${fullPath}`,
      vfsPath: fullPath,
      name: fileName.slice(0, -CUSTOM_PROFILE_SUFFIX.length),
    });
  }
  return results;
}
