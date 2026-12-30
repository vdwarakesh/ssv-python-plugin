/**
 * FILE: complexity-generators/resolver.js
 * PURPOSE:
 *   Dependency inspector, reactive binding validator, conditional field
 *   visibility evaluator, and artifact-aware execution engine.
 */

import { createRNG, unwrapGenResult } from './rng.js';
import {
  Types,
  normalizeType,
  formatTypeHint,
  isExportAvailable,
  getExportValueType,
} from './types.js';
import {
  CAPABILITY_KINDS,
  applySizeModifier,
  getDefaultBindingOptions,
  findMatchingBindings,
  findUpstreamSizeExports,
} from './bindings.js';

const tr = (key, fallback, vars = null) => {
  const res = typeof window !== 'undefined' ? window.i18n?.t?.(key, vars) : key;
  if (res && res !== key) return res;
  if (!vars) return fallback;
  return String(fallback).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`
  );
};

// Maps legacy `arg.relation.relationId` values to modern export IDs for old saved files
const LEGACY_RELATION_EXPORT_MAP = Object.freeze({
  vertex: 'vertices',
  element: 'elements',
  not_in_array: 'not_in_array',
  index: 'valid_indices',
  subarray: 'subarray',
});

function getPlugin(plugins, pluginId) {
  if (!plugins || !pluginId) return null;
  if (plugins instanceof Map) return plugins.get(pluginId) || null;
  return plugins[pluginId] || null;
}

function sameId(a, b) {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return String(a) === String(b);
}

/**
 * Normalizes both modern `arg.binding` and legacy `arg.relation` into a unified spec.
 */
export function normalizeBindingSpec(arg) {
  if (!arg) return null;
  if (arg.binding && arg.binding.sourceArgId != null && arg.binding.exportId) {
    return {
      sourceArgId: arg.binding.sourceArgId,
      exportId: arg.binding.exportId,
      adapterId: arg.binding.adapterId || null,
      options: arg.binding.options && typeof arg.binding.options === 'object' ? arg.binding.options : {},
      isLegacy: false,
    };
  }
  if (arg.relation && arg.relation.sourceArgId != null && arg.relation.relationId) {
    return {
      sourceArgId: arg.relation.sourceArgId,
      exportId: arg.relation.relationId,
      adapterId: null,
      options: {},
      isLegacy: true,
    };
  }
  return null;
}

/**
 * Builds a complete default config object for a plugin schema, anchoring
 * `bound` fields to an existing global variable.
 */
export function getDefaultConfigForPlugin(plugin, globals = {}) {
  const config = {};
  const firstGlobal = Object.keys(globals || {})[0] || 'n';
  for (const field of plugin?.schema || []) {
    config[field.key] = structuredClone(field.default);
    if (field.type === 'bound') {
      if (!config[field.key] || typeof config[field.key] !== 'object') {
        config[field.key] = { mode: 'exact', ref: firstGlobal, fixed: 5 };
      } else if (config[field.key].mode !== 'fixed' && config[field.key].mode !== 'arg') {
        if (!globals?.[config[field.key].ref]) config[field.key].ref = firstGlobal;
      }
    }
  }
  return config;
}

/**
 * Fills any missing schema defaults onto an existing config (for forward-compatible loading).
 */
export function mergePluginConfigDefaults(plugin, rawConfig, globals = {}) {
  const defaults = getDefaultConfigForPlugin(plugin, globals);
  return { ...defaults, ...(rawConfig || {}) };
}

/**
 * Computes the standalone output type of a plugin given its config.
 */
export function resolvePluginOutputType(plugin, cfg) {
  if (!plugin) return Types.ANY;
  if (typeof plugin.resolveType === 'function') {
    return normalizeType(plugin.resolveType(cfg || {}));
  }
  if (plugin.acceptedType) return normalizeType(plugin.acceptedType);
  if (plugin.id === 'int') return Types.INT;
  if (plugin.id === 'float') return Types.FLOAT;
  if (plugin.id === 'bool') return Types.BOOL;
  if (plugin.id === 'str') return Types.STR;
  return Types.ANY;
}

function diagnoseBindingFailure(spec, consumerPlugin, upstreamEntries) {
  const srcEntry = upstreamEntries.find((e) => sameId(e.arg.id, spec.sourceArgId));
  if (!srcEntry) {
    return {
      code: 'missing_source',
      message: tr(
        'tgen.err.missingSource',
        'Referenced upstream argument no longer exists or appears later in the list.'
      ),
    };
  }

  const { arg: srcArg, plugin: srcPlugin, resolvedType: srcResolvedType } = srcEntry;
  const targetExportId = spec.isLegacy
    ? (LEGACY_RELATION_EXPORT_MAP[spec.exportId] || spec.exportId)
    : spec.exportId;
  const exp = (srcPlugin?.exports || []).find((e) => e.id === targetExportId);

  if (!exp) {
    return {
      code: 'missing_export',
      message: tr('tgen.err.missingExport', '"{arg}" does not provide "{exportId}".', {
        arg: srcArg.name,
        exportId: spec.exportId,
      }),
    };
  }

  const expLabel = tr(`tgen.export.${srcPlugin.id}.${exp.id}.label`, exp.label || '');

  if (!isExportAvailable(exp, srcArg.config || {}, srcResolvedType)) {
    return {
      code: 'export_unavailable',
      message: tr(
        'tgen.err.exportUnavailable',
        '"{arg} → {label}" is unavailable under "{arg}"\'s current settings.',
        { arg: srcArg.name, label: expLabel }
      ),
    };
  }

  const exportType = getExportValueType(exp, srcArg.config || {}, srcResolvedType);
  const consumerName = consumerPlugin
    ? tr(`tgen.plugin.${consumerPlugin.id}`, consumerPlugin.name || consumerPlugin.id)
    : tr('tgen.err.thisParam', 'this parameter');
  return {
    code: 'type_mismatch',
    message: tr(
      'tgen.err.typeMismatch',
      '"{arg} → {label}" produces {type}, which is incompatible with {consumer}.',
      {
        arg: srcArg.name,
        label: expLabel,
        type: formatTypeHint(exportType),
        consumer: consumerName,
      }
    ),
  };
}

function matchActiveBinding(spec, availableBindings, consumerPlugin, upstreamEntries) {
  if (!spec) return { match: null, error: null };

  // 1. Exact match on source + export + adapter
  if (spec.adapterId) {
    const exact = availableBindings.find(
      (b) =>
        sameId(b.sourceArgId, spec.sourceArgId) &&
        b.exportId === spec.exportId &&
        b.adapterId === spec.adapterId
    );
    if (exact) return { match: exact, error: null };
  }

  // 2. Match by source + exportId (or mapped legacy relationId)
  const candidateExportIds = spec.isLegacy
    ? [spec.exportId, LEGACY_RELATION_EXPORT_MAP[spec.exportId]].filter(Boolean)
    : [spec.exportId];

  for (const expId of candidateExportIds) {
    const byExport = availableBindings.find(
      (b) => sameId(b.sourceArgId, spec.sourceArgId) && b.exportId === expId
    );
    if (byExport) return { match: byExport, error: null };
  }

  return {
    match: null,
    error: diagnoseBindingFailure(spec, consumerPlugin, upstreamEntries),
  };
}

/**
 * Evaluates whether a schema field should be shown given the current config,
 * active binding, and optional `field.when(cfg, context)` predicate.
 */
export function resolveFieldVisibility(plugin, cfg, activeBinding = null, extraCtx = {}) {
  const hiddenSet = new Set(activeBinding?.hiddenFields || []);
  const fields = plugin?.schema || [];
  const visible = [];

  for (const field of fields) {
    if (hiddenSet.has(field.key)) continue;
    if (typeof field.when === 'function') {
      try {
        if (!field.when(cfg || {}, { binding: activeBinding, ...extraCtx })) continue;
      } catch {
        continue;
      }
    }
    visible.push(field);
  }
  return visible;
}

/**
 * Inspects all arguments in order, computing each argument's resolved type,
 * available bindings, available upstream size references, active binding status,
 * compatibility errors, and visible fields.
 */
export function inspectArgs(args = [], plugins = {}, globals = {}) {
  const inspections = [];
  const upstreamEntries = [];

  for (const arg of args) {
    const plugin = getPlugin(plugins, arg.pluginId);
    const mergedCfg = plugin ? mergePluginConfigDefaults(plugin, arg.config, globals) : (arg.config || {});
    const availableBindings = plugin ? findMatchingBindings(plugin, upstreamEntries) : [];
    const availableSizeRefs = findUpstreamSizeExports(upstreamEntries);
    const spec = normalizeBindingSpec(arg);
    const { match: activeBinding, error: bindingError } = matchActiveBinding(
      spec,
      availableBindings,
      plugin,
      upstreamEntries
    );

    const bindingOptions = activeBinding
      ? {
          ...getDefaultBindingOptions(activeBinding.adapter, activeBinding.exportDef, upstreamEntries.find((e) => sameId(e.arg.id, activeBinding.sourceArgId))?.arg.config),
          ...(spec?.options || {}),
        }
      : {};

    const resolvedType = activeBinding
      ? normalizeType(activeBinding.getResultType(bindingOptions))
      : resolvePluginOutputType(plugin, mergedCfg);

    const formatHint = activeBinding
      ? formatTypeHint(resolvedType)
      : (typeof plugin?.getFormatHint === 'function'
          ? plugin.getFormatHint(mergedCfg)
          : (plugin?.formatHint || formatTypeHint(resolvedType)));

    // Validate any `bound` field pointing at an upstream `size` export
    const boundFieldErrors = {};
    const validSizeRefs = new Set(availableSizeRefs.map((r) => r.ref));
    for (const field of plugin?.schema || []) {
      if (field.type !== 'bound') continue;
      const bVal = mergedCfg[field.key];
      if (bVal && bVal.mode === 'arg') {
        if (!bVal.argRef || !validSizeRefs.has(bVal.argRef)) {
          boundFieldErrors[field.key] = {
            code: 'invalid_size_ref',
            message: tr('tgen.err.invalidSizeRef', 'Referenced upstream size is unavailable.'),
          };
        }
      }
    }

    const visibleFields = resolveFieldVisibility(plugin, mergedCfg, activeBinding, { arg, globals });

    const inspection = {
      arg,
      plugin,
      config: mergedCfg,
      resolvedType,
      formatHint,
      availableBindings,
      availableSizeRefs,
      activeBinding,
      bindingOptions,
      bindingError,
      boundFieldErrors,
      visibleFields,
      bindingOptionsSchema: activeBinding?.optionsSchema || [],
    };

    inspections.push(inspection);
    upstreamEntries.push({
      arg: { ...arg, config: mergedCfg },
      plugin,
      resolvedType,
    });
  }

  return inspections;
}

/**
 * Convenience helper returning all incompatible bindings or broken size bounds
 * across the current argument list.
 */
export function validateArgBindings(args = [], plugins = {}, globals = {}) {
  const inspections = inspectArgs(args, plugins, globals);
  const issues = [];
  for (const info of inspections) {
    if (info.bindingError) {
      issues.push({
        argId: info.arg.id,
        argName: info.arg.name,
        kind: 'binding',
        ...info.bindingError,
      });
    }
    for (const [fieldKey, err] of Object.entries(info.boundFieldErrors)) {
      issues.push({
        argId: info.arg.id,
        argName: info.arg.name,
        kind: 'bound',
        fieldKey,
        ...err,
      });
    }
  }
  return issues;
}

/**
 * Executes the full parameter pipeline deterministically, honoring active
 * bindings, upstream `size` bounds, global variable overrides, and artifacts.
 */
export function executeArgs({
  args = [],
  plugins = {},
  globals = {},
  seed = 42,
  primaryKey = null,
  overrideScale = null,
  caseOffset = 0,
} = {}) {
  const resolvedPrimaryKey = primaryKey || (globals.n ? 'n' : Object.keys(globals)[0] || 'n');
  const rng = createRNG(Number(seed) + Number(caseOffset || 0));
  const inspections = inspectArgs(args, plugins, globals);

  const getGlobalVal = (ref) =>
    overrideScale !== null && ref === resolvedPrimaryKey
      ? Number(overrideScale)
      : Number(globals[ref]?.value ?? 0);

  const resolveConfigValues = (rawCfg) => {
    const out = {};
    for (const [k, v] of Object.entries(rawCfg || {})) {
      out[k] = v && typeof v === 'object' && v.__varRef ? getGlobalVal(v.__varRef) : v;
    }
    return out;
  };

  const prevArgs = [];

  const resolveSizeRef = (argRef, modifier, ctx) => {
    if (!argRef || typeof argRef !== 'string') return 1;
    const sepIdx = argRef.lastIndexOf(':');
    if (sepIdx <= 0) return 1;
    const srcId = argRef.slice(0, sepIdx);
    const expId = argRef.slice(sepIdx + 1);

    const srcEntry = prevArgs.find((p) => sameId(p.id, srcId));
    if (!srcEntry) return 1;
    const srcPlugin = getPlugin(plugins, srcEntry.pluginId);
    const exp = (srcPlugin?.exports || []).find(
      (e) => e.id === expId && e.kind === CAPABILITY_KINDS.SIZE
    );
    if (!exp || !isExportAvailable(exp, srcEntry.config, srcEntry.resolvedType)) return 1;
    const rawSize = exp.getSize(srcEntry, ctx);
    return applySizeModifier(rawSize, modifier || 'exact', rng);
  };

  const ctx = {
    rng,
    prevArgs,
    resolveBound(boundCfg) {
      if (!boundCfg) return 1;
      if (boundCfg.mode === 'fixed') return Math.max(0, Number(boundCfg.fixed));
      if (boundCfg.mode === 'arg') {
        return Math.max(0, resolveSizeRef(boundCfg.argRef, boundCfg.modifier, ctx));
      }
      const base = getGlobalVal(boundCfg.ref);
      if (boundCfg.mode === 'max') return Math.max(1, rng.int(1, Math.max(1, base)));
      return Math.max(0, base);
    },
  };

  const entries = [];

  for (const info of inspections) {
    const { arg, plugin, activeBinding, bindingOptions } = info;
    const resolvedCfg = resolveConfigValues(info.config);
    let rawOutput = null;

    if (activeBinding) {
      const srcEntry = prevArgs.find((p) => sameId(p.id, activeBinding.sourceArgId));
      if (srcEntry) {
        rawOutput = activeBinding.adapter.execute(
          srcEntry,
          activeBinding.exportDef,
          { ...arg, config: resolvedCfg },
          plugin,
          ctx,
          bindingOptions
        );
      }
    }

    if (rawOutput === null) {
      rawOutput = plugin ? plugin.generate(resolvedCfg, ctx) : null;
    }

    const { value, meta } = unwrapGenResult(rawOutput);
    const entry = {
      id: arg.id,
      name: arg.name,
      pluginId: arg.pluginId,
      config: resolvedCfg,
      resolvedType: info.resolvedType,
      formatHint: info.formatHint,
      value,
      meta,
      bindingError: info.bindingError,
    };

    prevArgs.push(entry);
    entries.push(entry);
  }

  return { entries, inspections };
}
