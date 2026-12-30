/**
 * FILE: complexity-generators/bindings.js
 * PURPOSE:
 *   Universal Provider -> Adapter -> Consumer binding engine.
 *   Providers declare typed capability `exports` (scalar, pool, size, pair_pool, sequence);
 *   adapters automatically match them against compatible consumers while preserving
 *   relevant consumer-side options (size, unique, order, etc.).
 */

import { genResult, pyTuple, isPyTuple } from './rng.js';
import {
  Types,
  normalizeType,
  isTypeCompatible,
  defaultFallbackForType,
  isExportAvailable,
  getExportValueType,
} from './types.js';

const tr = (key, fallback, vars = null) => {
  const res = typeof window !== 'undefined' ? window.i18n?.t?.(key, vars) : key;
  if (res && res !== key) return res;
  if (!vars) return fallback;
  return String(fallback).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, k) =>
    vars[k] !== undefined ? String(vars[k]) : `{${k}}`
  );
};

export const CAPABILITY_KINDS = Object.freeze({
  SCALAR: 'scalar',
  POOL: 'pool',
  SIZE: 'size',
  PAIR_POOL: 'pair_pool',
  SEQUENCE: 'sequence',
});

export const SIZE_MODIFIERS = Object.freeze([
  {
    id: 'exact',
    get label() { return tr('tgen.sizeMod.exact', 'Exact (= size)'); },
    get description() { return tr('tgen.sizeModDesc.exact', 'Matches the referenced size exactly.'); },
  },
  {
    id: 'range_1_to_size',
    get label() { return tr('tgen.sizeMod.range_1_to_size', 'Random in [1, size]'); },
    get description() { return tr('tgen.sizeModDesc.range_1_to_size', 'Random integer from 1 up to the referenced size.'); },
  },
  {
    id: 'range_0_to_size_minus_1',
    get label() { return tr('tgen.sizeMod.range_0_to_size_minus_1', 'Random in [0, size - 1]'); },
    get description() { return tr('tgen.sizeModDesc.range_0_to_size_minus_1', 'Random 0-based index below the referenced size.'); },
  },
  {
    id: 'size_minus_1',
    get label() { return tr('tgen.sizeMod.size_minus_1', 'size - 1'); },
    get description() { return tr('tgen.sizeModDesc.size_minus_1', 'One less than the referenced size (min 0).'); },
  },
  {
    id: 'size_plus_1',
    get label() { return tr('tgen.sizeMod.size_plus_1', 'size + 1'); },
    get description() { return tr('tgen.sizeModDesc.size_plus_1', 'One more than the referenced size.'); },
  },
  {
    id: 'half',
    get label() { return tr('tgen.sizeMod.half', 'floor(size / 2)'); },
    get description() { return tr('tgen.sizeModDesc.half', 'Half of the referenced size (min 1).'); },
  },
  {
    id: 'range_1_to_half',
    get label() { return tr('tgen.sizeMod.range_1_to_half', 'Random in [1, size / 2]'); },
    get description() { return tr('tgen.sizeModDesc.range_1_to_half', 'Random integer between 1 and half the referenced size.'); },
  },
]);

export function applySizeModifier(rawSize, modifier, rng) {
  const s = Math.max(0, Math.floor(Number(rawSize) || 0));
  switch (modifier) {
    case 'range_1_to_size':
      return s <= 1 ? Math.max(0, s) : rng.int(1, s);
    case 'range_0_to_size_minus_1':
      return s <= 1 ? 0 : rng.int(0, s - 1);
    case 'size_minus_1':
      return Math.max(0, s - 1);
    case 'size_plus_1':
      return s + 1;
    case 'half':
      return Math.max(1, Math.floor(s / 2));
    case 'range_1_to_half': {
      const hi = Math.max(1, Math.floor(s / 2));
      return rng.int(1, hi);
    }
    case 'exact':
    default:
      return s;
  }
}

export function applyArrayOrder(arr, order, elemType, rng) {
  if (!Array.isArray(arr) || arr.length <= 1 || !order || order === 'random') return arr;
  const t = normalizeType(elemType);
  if (t.kind !== 'int' && t.kind !== 'float' && t.kind !== 'str') return arr;

  const cmp = t.kind === 'str' ? (a, b) => String(a).localeCompare(String(b)) : (a, b) => Number(a) - Number(b);
  const out = arr.slice();

  if (order === 'asc') {
    out.sort(cmp);
    return out;
  }
  if (order === 'desc') {
    out.sort((a, b) => -cmp(a, b));
    return out;
  }
  if (order === 'nearly_sorted') {
    out.sort(cmp);
    const swaps = Math.max(1, Math.floor(out.length * 0.15));
    for (let i = 0; i < swaps; i++) {
      const idx = rng.int(0, out.length - 2);
      [out[idx], out[idx + 1]] = [out[idx + 1], out[idx]];
    }
    return out;
  }
  if (order === 'mountain') {
    out.sort(cmp);
    const left = out.filter((_, i) => i % 2 === 0);
    const right = out.filter((_, i) => i % 2 === 1).reverse();
    return [...left, ...right];
  }
  return out;
}

export function buildArrayMeta(arr, elemType) {
  const t = normalizeType(elemType);
  const meta = {
    elements: arr,
    length: arr.length,
    elemType: t,
  };
  if ((t.kind === 'int' || t.kind === 'float') && arr.length > 0) {
    let min = arr[0];
    let max = arr[0];
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      const v = Number(arr[i]);
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    meta.min = min;
    meta.max = max;
    meta.sum = sum;
  }
  return meta;
}

function getConsumerRole(plugin) {
  if (!plugin) return 'custom';
  if (plugin.consumerRole) return plugin.consumerRole;
  if (plugin.id === 'array') return 'array';
  if (plugin.id === 'int' || plugin.id === 'float' || plugin.id === 'bool' || plugin.id === 'str') {
    return 'primitive';
  }
  return 'custom';
}

function getPrimitiveAcceptedType(plugin) {
  if (!plugin) return Types.ANY;
  if (plugin.acceptedType) return normalizeType(plugin.acceptedType);
  if (plugin.id === 'int') return Types.INT;
  if (plugin.id === 'float') return Types.FLOAT;
  if (plugin.id === 'bool') return Types.BOOL;
  if (plugin.id === 'str') return Types.STR;
  return Types.ANY;
}

function allSchemaKeys(plugin) {
  return (plugin?.schema || []).map((f) => f.key);
}

function sampleFromPoolExport(exp, srcEntry, ctx, { count = 1, unique = true } = {}) {
  if (typeof exp.sample === 'function') {
    return exp.sample(srcEntry, ctx, { count, unique }) || [];
  }
  if (typeof exp.getItems === 'function') {
    const items = exp.getItems(srcEntry, ctx) || [];
    return ctx.rng.sample(items, count, { unique });
  }
  return [];
}

function formatPairOutput(rawPairs, asTuple) {
  return rawPairs.map((pair) => {
    const items = isPyTuple(pair) ? pair.items : Array.isArray(pair) ? pair : [pair];
    return asTuple ? pyTuple(...items) : items.slice();
  });
}

function pairListResultType(pairType, asTuple) {
  const t = normalizeType(pairType);
  if (asTuple) return Types.list(t);
  if (t.kind === 'tuple' && t.items.length > 0) {
    const first = t.items[0];
    const uniform = t.items.every((it) => it.kind === first.kind);
    return Types.list(Types.list(uniform ? first : Types.ANY));
  }
  return Types.list(Types.list(Types.ANY));
}

const ARRAY_VALUE_FIELDS = ['preset', 'dataType', 'minVal', 'maxVal', 'targetSum', 'kDistinct'];

/**
 * Modular adapter registry. Each adapter bridges one capability `kind`
 * to a class of consumer plugins.
 */
export const BINDING_ADAPTERS = [
  {
    id: 'primitive_from_scalar',
    exportKind: CAPABILITY_KINDS.SCALAR,
    matchesConsumer(consumerPlugin, exportType) {
      if (getConsumerRole(consumerPlugin) !== 'primitive') return false;
      const accepted = getPrimitiveAcceptedType(consumerPlugin);
      return isTypeCompatible(exportType, accepted);
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${exp.singularLabel || exp.label}`;
    },
    hiddenConsumerFields(consumerPlugin) {
      return allSchemaKeys(consumerPlugin);
    },
    optionsSchema() {
      return [];
    },
    getResultType(_consumerPlugin, exportType) {
      return normalizeType(exportType);
    },
    execute(srcEntry, exp, _consumerArg, _consumerPlugin, ctx, bindingOpts) {
      const val = exp.sampleOne(srcEntry, ctx, bindingOpts || {});
      return genResult(val, { value: val });
    },
  },

  {
    id: 'primitive_from_pool',
    exportKind: CAPABILITY_KINDS.POOL,
    matchesConsumer(consumerPlugin, exportType) {
      if (getConsumerRole(consumerPlugin) !== 'primitive') return false;
      const accepted = getPrimitiveAcceptedType(consumerPlugin);
      return isTypeCompatible(exportType, accepted);
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${exp.singularLabel || tr('tgen.bind.randomFrom', 'Random from {label}', { label: exp.label })}`;
    },
    hiddenConsumerFields(consumerPlugin) {
      return allSchemaKeys(consumerPlugin);
    },
    optionsSchema() {
      return [];
    },
    getResultType(_consumerPlugin, exportType) {
      return normalizeType(exportType);
    },
    execute(srcEntry, exp, _consumerArg, _consumerPlugin, ctx) {
      const picked = sampleFromPoolExport(exp, srcEntry, ctx, { count: 1, unique: true });
      if (picked.length > 0) return genResult(picked[0], { value: picked[0] });
      const fallback =
        typeof exp.emptyFallback === 'function'
          ? exp.emptyFallback(srcEntry.config)
          : defaultFallbackForType(getExportValueType(exp, srcEntry.config, srcEntry.resolvedType));
      return genResult(fallback, { value: fallback });
    },
  },

  {
    id: 'int_from_size',
    exportKind: CAPABILITY_KINDS.SIZE,
    matchesConsumer(consumerPlugin) {
      if (getConsumerRole(consumerPlugin) !== 'primitive') return false;
      const accepted = getPrimitiveAcceptedType(consumerPlugin);
      return accepted.kind === 'int';
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${tr('tgen.bind.sizeLabel', '{label} (Size)', { label: exp.label })}`;
    },
    hiddenConsumerFields(consumerPlugin) {
      return allSchemaKeys(consumerPlugin);
    },
    optionsSchema() {
      return [
        {
          key: 'modifier',
          label: tr('tgen.bindOpt.sizeRelation', 'Size Relation'),
          type: 'select',
          options: SIZE_MODIFIERS.map((m) => m.id),
          optionLabels: Object.fromEntries(SIZE_MODIFIERS.map((m) => [m.id, m.label])),
          optionDescriptions: Object.fromEntries(SIZE_MODIFIERS.map((m) => [m.id, m.description])),
          default: 'exact',
        },
      ];
    },
    getResultType() {
      return Types.INT;
    },
    execute(srcEntry, exp, _consumerArg, _consumerPlugin, ctx, bindingOpts) {
      const size = exp.getSize(srcEntry, ctx);
      const val = applySizeModifier(size, bindingOpts?.modifier || 'exact', ctx.rng);
      return genResult(val, { value: val });
    },
  },

  {
    id: 'str_from_sequence',
    exportKind: CAPABILITY_KINDS.SEQUENCE,
    matchesConsumer(consumerPlugin, exportType) {
      return consumerPlugin?.id === 'str' && isTypeCompatible(exportType, Types.STR);
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${exp.label}`;
    },
    hiddenConsumerFields(consumerPlugin, exp) {
      const keep = exp.supportsLengthBound ? new Set(['length']) : new Set();
      return allSchemaKeys(consumerPlugin).filter((k) => !keep.has(k));
    },
    optionsSchema() {
      return [];
    },
    getResultType() {
      return Types.STR;
    },
    execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx, bindingOpts) {
      const opts = { ...(bindingOpts || {}) };
      if (exp.supportsLengthBound && consumerArg.config?.length) {
        opts.length = ctx.resolveBound(consumerArg.config.length);
      }
      const val = String(exp.derive(srcEntry, ctx, opts) ?? '');
      return genResult(val, { text: val, length: val.length, chars: [...val] });
    },
  },

  {
    id: 'str_from_char_pool',
    exportKind: CAPABILITY_KINDS.POOL,
    matchesConsumer(consumerPlugin, exportType, exp) {
      return (
        consumerPlugin?.id === 'str' &&
        Boolean(exp.isCharPool) &&
        isTypeCompatible(exportType, Types.STR)
      );
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${tr('tgen.bind.stringUsing', 'String Using {label}', { label: exp.label })}`;
    },
    hiddenConsumerFields(consumerPlugin) {
      return allSchemaKeys(consumerPlugin).filter((k) => k !== 'length');
    },
    optionsSchema() {
      return [];
    },
    getResultType() {
      return Types.STR;
    },
    execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx) {
      const len = consumerArg.config?.length ? ctx.resolveBound(consumerArg.config.length) : 5;
      const chars = sampleFromPoolExport(exp, srcEntry, ctx, { count: len, unique: false });
      const val = chars.join('');
      return genResult(val, { text: val, length: val.length, chars: [...val] });
    },
  },

  {
    id: 'array_from_pool',
    exportKind: CAPABILITY_KINDS.POOL,
    matchesConsumer(consumerPlugin) {
      return getConsumerRole(consumerPlugin) === 'array';
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${tr('tgen.bind.samplePlural', 'Sample {label}', { label: exp.pluralLabel || exp.label })}`;
    },
    hiddenConsumerFields() {
      return ARRAY_VALUE_FIELDS;
    },
    optionsSchema() {
      return [];
    },
    getResultType(_consumerPlugin, exportType) {
      return Types.list(normalizeType(exportType));
    },
    execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx) {
      const cfg = consumerArg.config || {};
      const len = cfg.size ? ctx.resolveBound(cfg.size) : 5;
      const elemType = getExportValueType(exp, srcEntry.config, srcEntry.resolvedType);
      const sampled = sampleFromPoolExport(exp, srcEntry, ctx, {
        count: len,
        unique: Boolean(cfg.unique),
      });
      const ordered = applyArrayOrder(sampled, cfg.order, elemType, ctx.rng);
      return genResult(ordered, buildArrayMeta(ordered, elemType));
    },
  },

  {
    id: 'array_from_pair_pool',
    exportKind: CAPABILITY_KINDS.PAIR_POOL,
    matchesConsumer(consumerPlugin) {
      return getConsumerRole(consumerPlugin) === 'array';
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${exp.pluralLabel || exp.label}`;
    },
    hiddenConsumerFields() {
      return [...ARRAY_VALUE_FIELDS, 'order'];
    },
    optionsSchema() {
      return [
        {
          key: 'pairFormat',
          label: tr('tgen.bindOpt.itemFormat', 'Item Format'),
          type: 'select',
          options: ['tuple', 'list'],
          optionLabels: {
            tuple: tr('tgen.bindOpt.pairTuple', 'Tuples (u, v)'),
            list: tr('tgen.bindOpt.pairList', 'Lists [u, v]'),
          },
          optionDescriptions: {
            tuple: tr('tgen.bindOpt.pairTupleDesc', 'Formats each pair/query as a Python tuple (u, v).'),
            list: tr('tgen.bindOpt.pairListDesc', 'Formats each pair/query as a Python list [u, v].'),
          },
          default: 'tuple',
        },
      ];
    },
    getResultType(_consumerPlugin, exportType, bindingOpts) {
      return pairListResultType(exportType, (bindingOpts?.pairFormat || 'tuple') === 'tuple');
    },
    execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx, bindingOpts) {
      const cfg = consumerArg.config || {};
      const len = cfg.size ? ctx.resolveBound(cfg.size) : 5;
      const asTuple = (bindingOpts?.pairFormat || 'tuple') === 'tuple';
      const rawPairs = exp.samplePairs(srcEntry, ctx, {
        count: len,
        unique: Boolean(cfg.unique),
        asTuple,
      }) || [];
      const formatted = formatPairOutput(rawPairs, asTuple);
      const exportType = getExportValueType(exp, srcEntry.config, srcEntry.resolvedType);
      const listType = pairListResultType(exportType, asTuple);
      return genResult(formatted, {
        elements: formatted,
        length: formatted.length,
        elemType: listType.elem,
      });
    },
  },

  {
    id: 'array_from_sequence',
    exportKind: CAPABILITY_KINDS.SEQUENCE,
    matchesConsumer(consumerPlugin, exportType) {
      if (getConsumerRole(consumerPlugin) !== 'array') return false;
      return normalizeType(exportType).kind === 'list';
    },
    formatLabel(srcArgName, exp) {
      return `${srcArgName} → ${exp.label}`;
    },
    hiddenConsumerFields(_consumerPlugin, exp) {
      const hidden = [...ARRAY_VALUE_FIELDS, 'unique', 'order'];
      if (!exp.supportsLengthBound) hidden.push('size');
      return hidden;
    },
    optionsSchema() {
      return [];
    },
    getResultType(_consumerPlugin, exportType) {
      return normalizeType(exportType);
    },
    execute(srcEntry, exp, consumerArg, _consumerPlugin, ctx, bindingOpts) {
      const opts = { ...(bindingOpts || {}) };
      if (exp.supportsLengthBound && consumerArg.config?.size) {
        opts.length = ctx.resolveBound(consumerArg.config.size);
      }
      const arr = exp.derive(srcEntry, ctx, opts) || [];
      const exportType = normalizeType(getExportValueType(exp, srcEntry.config, srcEntry.resolvedType));
      const elemType = exportType.kind === 'list' ? exportType.elem : Types.ANY;
      return genResult(arr, buildArrayMeta(arr, elemType));
    },
  },

  {
    id: 'legacy_relation',
    exportKind: 'legacy_relation',
    matchesConsumer() {
      return true;
    },
    formatLabel(srcArgName, rel) {
      return `${srcArgName} → ${rel.label}`;
    },
    hiddenConsumerFields(consumerPlugin) {
      return allSchemaKeys(consumerPlugin);
    },
    optionsSchema() {
      return [];
    },
    getResultType() {
      return Types.ANY;
    },
    execute(srcEntry, rel, _consumerArg, _consumerPlugin, ctx) {
      const val = rel.pick(srcEntry.value, srcEntry.config, ctx.rng);
      return genResult(val, {});
    },
  },
];

const ADAPTER_BY_ID = new Map(BINDING_ADAPTERS.map((a) => [a.id, a]));

export function getAdapterById(id) {
  return ADAPTER_BY_ID.get(id) || null;
}

export function getDefaultBindingOptions(adapter, exp, srcCfg) {
  const opts = {};
  if (!adapter || typeof adapter.optionsSchema !== 'function') return opts;
  for (const field of adapter.optionsSchema(exp, srcCfg) || []) {
    opts[field.key] = structuredClone(field.default);
  }
  return opts;
}

/**
 * Discovers every valid, config-compatible binding for `consumerPlugin` from
 * the list of upstream arguments (`upstreamEntries`: [{ arg, plugin, resolvedType }]).
 */
export function findMatchingBindings(consumerPlugin, upstreamEntries) {
  const results = [];
  if (!consumerPlugin || !Array.isArray(upstreamEntries)) return results;

  for (const entry of upstreamEntries) {
    const { arg: srcArg, plugin: srcPlugin, resolvedType: srcResolvedType } = entry;
    if (!srcArg || !srcPlugin) continue;
    const srcCfg = srcArg.config || {};

    if (Array.isArray(srcPlugin.exports) && srcPlugin.exports.length > 0) {
      for (const exp of srcPlugin.exports) {
        if (!isExportAvailable(exp, srcCfg, srcResolvedType)) continue;
        const exportType = getExportValueType(exp, srcCfg, srcResolvedType);

        const localizedExp = {
          label: tr(`tgen.export.${srcPlugin.id}.${exp.id}.label`, exp.label || ''),
          singularLabel: exp.singularLabel
            ? tr(`tgen.export.${srcPlugin.id}.${exp.id}.singular`, exp.singularLabel)
            : null,
          pluralLabel: exp.pluralLabel
            ? tr(`tgen.export.${srcPlugin.id}.${exp.id}.plural`, exp.pluralLabel)
            : null,
          description: exp.description
            ? tr(`tgen.export.${srcPlugin.id}.${exp.id}.desc`, exp.description)
            : '',
        };

        for (const adapter of BINDING_ADAPTERS) {
          if (adapter.exportKind !== exp.kind) continue;
          if (!adapter.matchesConsumer(consumerPlugin, exportType, exp, srcCfg)) continue;

          results.push({
            key: `${srcArg.id}:${exp.id}:${adapter.id}`,
            sourceArgId: srcArg.id,
            sourceArgName: srcArg.name,
            exportId: exp.id,
            adapterId: adapter.id,
            exportKind: exp.kind,
            exportDef: exp,
            adapter,
            exportType,
            label: adapter.formatLabel(srcArg.name, localizedExp),
            description: localizedExp.description,
            optionsSchema: adapter.optionsSchema(exp, srcCfg),
            hiddenFields: adapter.hiddenConsumerFields(consumerPlugin, exp),
            getResultType: (bindingOpts) => adapter.getResultType(consumerPlugin, exportType, bindingOpts),
          });
        }
      }
    } else if (Array.isArray(srcPlugin.relations) && srcPlugin.relations.length > 0) {
      const legacyAdapter = ADAPTER_BY_ID.get('legacy_relation');
      for (const rel of srcPlugin.relations) {
        results.push({
          key: `${srcArg.id}:${rel.id}:legacy_relation`,
          sourceArgId: srcArg.id,
          sourceArgName: srcArg.name,
          exportId: rel.id,
          adapterId: 'legacy_relation',
          exportKind: 'legacy_relation',
          exportDef: rel,
          adapter: legacyAdapter,
          exportType: Types.ANY,
          label: legacyAdapter.formatLabel(srcArg.name, rel),
          description: rel.description || '',
          optionsSchema: [],
          hiddenFields: legacyAdapter.hiddenConsumerFields(consumerPlugin, rel),
          getResultType: () => Types.ANY,
        });
      }
    }
  }

  return results;
}

/**
 * Returns all upstream `size` exports that can drive any `bound` field
 * (e.g. `graph.V`, `graph.E`, `array.length`, `string.length`, `int.value`).
 */
export function findUpstreamSizeExports(upstreamEntries) {
  const results = [];
  if (!Array.isArray(upstreamEntries)) return results;

  for (const entry of upstreamEntries) {
    const { arg: srcArg, plugin: srcPlugin, resolvedType: srcResolvedType } = entry;
    if (!srcArg || !srcPlugin || !Array.isArray(srcPlugin.exports)) continue;
    const srcCfg = srcArg.config || {};

    for (const exp of srcPlugin.exports) {
      if (exp.kind !== CAPABILITY_KINDS.SIZE) continue;
      if (!isExportAvailable(exp, srcCfg, srcResolvedType)) continue;
      const expLabel = tr(`tgen.export.${srcPlugin.id}.${exp.id}.label`, exp.label || '');
      const expDesc = exp.description
        ? tr(`tgen.export.${srcPlugin.id}.${exp.id}.desc`, exp.description)
        : '';
      results.push({
        ref: `${srcArg.id}:${exp.id}`,
        sourceArgId: srcArg.id,
        sourceArgName: srcArg.name,
        exportId: exp.id,
        exportDef: exp,
        label: `${srcArg.name} → ${expLabel}`,
        description: expDesc,
      });
    }
  }
  return results;
}
