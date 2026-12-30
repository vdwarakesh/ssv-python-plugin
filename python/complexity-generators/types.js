/**
 * FILE: complexity-generators/types.js
 * PURPOSE:
 *   Config-aware value type descriptors and strict compatibility checks
 *   for parameter bindings.
 */

export const Types = Object.freeze({
  INT: Object.freeze({ kind: 'int' }),
  FLOAT: Object.freeze({ kind: 'float' }),
  BOOL: Object.freeze({ kind: 'bool' }),
  STR: Object.freeze({ kind: 'str' }),
  ANY: Object.freeze({ kind: 'any' }),
  list(elem) {
    return Object.freeze({ kind: 'list', elem: normalizeType(elem) });
  },
  tuple(...items) {
    return Object.freeze({ kind: 'tuple', items: items.map(normalizeType) });
  },
  dict(key, val) {
    return Object.freeze({ kind: 'dict', key: normalizeType(key), val: normalizeType(val) });
  },
  matrix(elem) {
    return Object.freeze({ kind: 'matrix', elem: normalizeType(elem) });
  },
});

const PRIMITIVE_MAP = {
  int: Types.INT,
  float: Types.FLOAT,
  bool: Types.BOOL,
  str: Types.STR,
  string: Types.STR,
  any: Types.ANY,
};

export function normalizeType(t) {
  if (!t) return Types.ANY;
  if (typeof t === 'string') return PRIMITIVE_MAP[t.toLowerCase()] || Types.ANY;
  if (typeof t === 'object' && t.kind) {
    if (PRIMITIVE_MAP[t.kind]) return PRIMITIVE_MAP[t.kind];
    if (t.kind === 'list') return Types.list(t.elem);
    if (t.kind === 'matrix') return Types.matrix(t.elem);
    if (t.kind === 'tuple') return Types.tuple(...(t.items || []));
    if (t.kind === 'dict') return Types.dict(t.key, t.val);
  }
  return Types.ANY;
}

export function isTypeCompatible(sourceType, targetType, { allowIntToFloat = false } = {}) {
  const s = normalizeType(sourceType);
  const t = normalizeType(targetType);

  if (s.kind === 'any' || t.kind === 'any') return true;
  if (allowIntToFloat && s.kind === 'int' && t.kind === 'float') return true;

  if (s.kind === 'matrix' && t.kind === 'list' && t.elem?.kind === 'list') {
    return isTypeCompatible(s.elem, t.elem.elem, { allowIntToFloat });
  }
  if (s.kind !== t.kind) return false;

  switch (s.kind) {
    case 'int':
    case 'float':
    case 'bool':
    case 'str':
      return true;
    case 'list':
    case 'matrix':
      return isTypeCompatible(s.elem, t.elem, { allowIntToFloat });
    case 'tuple':
      return (
        s.items.length === t.items.length &&
        s.items.every((item, idx) => isTypeCompatible(item, t.items[idx], { allowIntToFloat }))
      );
    case 'dict':
      return (
        isTypeCompatible(s.key, t.key, { allowIntToFloat }) &&
        isTypeCompatible(s.val, t.val, { allowIntToFloat })
      );
    default:
      return false;
  }
}

export function typesEqual(a, b) {
  return isTypeCompatible(a, b) && isTypeCompatible(b, a);
}

export function formatTypeHint(type) {
  const t = normalizeType(type);
  switch (t.kind) {
    case 'int':
    case 'float':
    case 'bool':
    case 'str':
      return t.kind;
    case 'list':
      return `list[${formatTypeHint(t.elem)}]`;
    case 'matrix':
      return `list[list[${formatTypeHint(t.elem)}]]`;
    case 'tuple':
      return `tuple[${t.items.map(formatTypeHint).join(', ')}]`;
    case 'dict':
      return `dict[${formatTypeHint(t.key)}, ${formatTypeHint(t.val)}]`;
    default:
      return 'Any';
  }
}

export function defaultFallbackForType(type) {
  const t = normalizeType(type);
  switch (t.kind) {
    case 'int':
      return 0;
    case 'float':
      return 0.0;
    case 'bool':
      return false;
    case 'str':
      return '';
    case 'list':
    case 'matrix':
      return [];
    case 'dict':
      return new Map();
    default:
      return null;
  }
}

export function isExportAvailable(exp, srcCfg, srcResolvedType = null) {
  if (!exp) return false;
  if (typeof exp.available === 'function') {
    try {
      return Boolean(exp.available(srcCfg || {}, srcResolvedType));
    } catch {
      return false;
    }
  }
  return true;
}

export function getExportValueType(exp, srcCfg, srcResolvedType = null) {
  if (!exp) return Types.ANY;
  if (typeof exp.valueType === 'function') {
    return normalizeType(exp.valueType(srcCfg || {}, srcResolvedType));
  }
  return normalizeType(exp.valueType);
}
