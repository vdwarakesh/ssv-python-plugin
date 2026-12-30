/**
 * FILE: content/plugins/python/python-language.js
 * PURPOSE:
 *   Python language runtime utilities:
 *     - VS Code-style Jedi Intellisense, doc tooltips, signature help, and prefix caching
 *     - Standalone Python script preparation & execution (Quick Run + Ctrl+Enter)
 *     - Python value/type formatting and Pyodide load-progress UI helpers
 */

import { appState } from '@core/state.js';
import { escHtml, tr } from '@core/ui-helpers.js';
import {
  tracePythonCode,
  getPythonCompletions,
  getPythonSignatures,
  getPyodideLoadState,
  onPyodideLoadProgress,
} from './pyodide-runner.js';

export function extractTopLevelPythonFuncName(code = '') {
  const match = String(code).match(/^def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/m);
  return match ? match[1] : 'main';
}

export function formatByteSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatPyodideStageDetail(pyState) {
  if (!pyState || pyState.ready) return '';
  switch (pyState.stage) {
    case 'runtime_script':
      return tr('sim.pyodideStageScript', 'Downloading Python loader...');
    case 'asm_js':
      return tr('sim.pyodideStageEngine', 'Loading WebAssembly engine...');
    case 'core_download':
      if (pyState.loadedBytes > 0 && pyState.totalBytes > 0) {
        const loaded = formatByteSize(pyState.loadedBytes);
        const total = formatByteSize(pyState.totalBytes);
        return pyState.activeFile
          ? tr('sim.pyodideStageFileBytes', 'Downloading {file} ({loaded} / {total})...', {
              file: pyState.activeFile,
              loaded,
              total,
            })
          : tr('sim.pyodideStageDownloadBytes', 'Downloading runtime ({loaded} / {total})...', {
              loaded,
              total,
            });
      }
      if (pyState.loadedBytes > 0) {
        return tr('sim.pyodideStageDownloadLoaded', 'Downloading runtime ({loaded})...', {
          loaded: formatByteSize(pyState.loadedBytes),
        });
      }
      return tr('sim.pyodideStageDownload', 'Downloading Python runtime...');
    case 'initializing':
      return tr('sim.pyodideStageInit', 'Initializing Python environment...');
    default:
      return tr('sim.pyodideStageBoot', 'Starting Python runtime...');
  }
}

export function toRuntimeLoadState(pyState) {
  if (!pyState) return null;
  if (pyState.ready) {
    return { ready: true, percent: 100, indeterminate: false, label: '', detail: '' };
  }
  return {
    ready: false,
    percent: typeof pyState.percent === 'number' ? pyState.percent : null,
    indeterminate: Boolean(pyState.indeterminate),
    label: tr('sim.loadingPyodideOnce', 'Loading Python runtime (happens only once)'),
    detail: formatPyodideStageDetail(pyState),
  };
}

export function renderPyodideProgressCard(containerEl, pyState, runningLabel) {
  if (!containerEl) return;
  let card = containerEl.querySelector('.sim-loading-card');
  if (!card) {
    containerEl.innerHTML = `
      <div class="vfs-progress-stage sim-loading-stage">
        <div class="vfs-progress-card sim-loading-card" role="status" aria-live="polite">
          <div class="vfs-progress-header">
            <span class="vfs-progress-title"></span>
            <span class="vfs-progress-pct"></span>
          </div>
          <div class="vfs-progress-track">
            <div class="vfs-progress-fill"></div>
          </div>
          <div class="vfs-progress-meta"></div>
        </div>
      </div>
    `;
    card = containerEl.querySelector('.sim-loading-card');
  }
  if (!card) return;

  const titleEl = card.querySelector('.vfs-progress-title');
  const pctEl = card.querySelector('.vfs-progress-pct');
  const fillEl = card.querySelector('.vfs-progress-fill');
  const metaEl = card.querySelector('.vfs-progress-meta');

  if (pyState && !pyState.ready) {
    const hasPct =
      !pyState.indeterminate &&
      typeof pyState.percent === 'number' &&
      Number.isFinite(pyState.percent);
    titleEl.textContent = tr('sim.loadingPyodideOnce', 'Loading Python runtime (happens only once)');
    if (hasPct) {
      const pct = Math.max(0, Math.min(99, Math.round(pyState.percent)));
      pctEl.textContent = `${pct}%`;
      fillEl.classList.remove('is-indeterminate');
      fillEl.style.width = `${pct}%`;
    } else {
      pctEl.textContent = '';
      fillEl.classList.add('is-indeterminate');
      fillEl.style.width = '';
    }
    metaEl.textContent = formatPyodideStageDetail(pyState);
  } else {
    titleEl.textContent = runningLabel || tr('sim.runningPython', 'Running Python...');
    pctEl.textContent = '';
    fillEl.classList.add('is-indeterminate');
    fillEl.style.width = '';
    metaEl.textContent = '';
  }
}

export function startPanePyodideProgress(containerEl, runningLabel) {
  let active = true;
  const render = (pyState) => {
    if (!active) return;
    renderPyodideProgressCard(containerEl, pyState, runningLabel);
  };
  render(getPyodideLoadState());
  const unsub = onPyodideLoadProgress(render);
  return () => {
    if (!active) return;
    active = false;
    unsub();
  };
}

export function formatPyStateValue(val) {
  if (val === null) return 'None';
  if (val === undefined) return '';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  if (Array.isArray(val)) return `[${val.map(formatPyStateValue).join(', ')}]`;
  if (typeof val === 'object') {
    return `{${Object.entries(val).map(([k, v]) => `${k}: ${formatPyStateValue(v)}`).join(', ')}}`;
  }
  return String(val);
}

export function getPyTypeLabel(val, typeHint = '', depth = 0) {
  const hint = String(typeHint || '').trim();
  if (val === null) return 'None';
  if (val === undefined) return 'undefined';
  if (typeof val === 'boolean') return 'bool';
  if (typeof val === 'number') {
    if (hint === 'float') return 'float';
    return Number.isInteger(val) ? 'int' : 'float';
  }
  if (typeof val === 'string') {
    if ((val === '∞' || val === '-∞') && (hint === 'float' || hint === 'int')) return 'float';
    return 'str';
  }
  if (Array.isArray(val)) {
    const container = ['set', 'tuple', 'deque', 'frozenset'].includes(hint) ? hint : 'list';
    if (depth >= 3) return container;
    if (val.length === 0) return `${container}[empty]`;
    const elemTypes = val.map((item) => getPyTypeLabel(item, '', depth + 1));
    const unique = [...new Set(elemTypes)];
    if (unique.length === 1) return `${container}[${unique[0]}]`;
    if (container === 'tuple' && elemTypes.length <= 3) return `${container}[${elemTypes.join(', ')}]`;
    return `${container}[mixed]`;
  }
  if (typeof val === 'object') {
    const container = hint && !['dict', 'object'].includes(hint) ? hint : 'dict';
    if (depth >= 3) return container;
    const entries = Object.entries(val);
    if (entries.length === 0) return `${container}[empty]`;
    const keyType = entries.every(([k]) => /^-?\d+$/.test(k)) ? 'int' : 'str';
    const valTypes = [...new Set(entries.map(([, v]) => getPyTypeLabel(v, '', depth + 1)))];
    return `${container}[${keyType}, ${valTypes.length === 1 ? valTypes[0] : 'mixed'}]`;
  }
  return hint || typeof val;
}

export function isPyContainerExpr(expr) {
  return /^[\[\{\(]|^(?:set|list|tuple|dict|deque)\s*\(/.test(expr);
}

export function formatPyEditableValue(val, pyType = '') {
  if (val === null || val === undefined) return 'None';
  if (val === '∞') return 'inf';
  if (val === '-∞') return '-inf';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return JSON.stringify(val);
  if (Array.isArray(val)) {
    if (pyType === 'set') {
      return val.length === 0 ? 'set()' : `{${val.map((x) => formatPyEditableValue(x)).join(', ')}}`;
    }
    return `[${val.map((x) => formatPyEditableValue(x)).join(', ')}]`;
  }
  if (typeof val === 'object') {
    return `{${Object.entries(val)
      .map(([k, v]) => `${JSON.stringify(k)}: ${formatPyEditableValue(v)}`)
      .join(', ')}}`;
  }
  return String(val);
}

export function formatPyScalarInput(val) {
  if (val === null || val === undefined) return 'None';
  if (val === '∞') return 'inf';
  if (val === '-∞') return '-inf';
  if (typeof val === 'boolean') return val ? 'True' : 'False';
  if (typeof val === 'number') return String(val);
  if (typeof val === 'string') return val;
  return formatPyEditableValue(val);
}

export function parsePyScalarInput(rawText) {
  const s = String(rawText ?? '').trim();
  if (s === 'None' || s === 'null') return null;
  if (s === 'True' || s === 'true') return true;
  if (s === 'False' || s === 'false') return false;
  if (s === 'inf' || s === '+inf' || s === '∞' || s === 'Infinity') return '∞';
  if (s === '-inf' || s === '-∞' || s === '-Infinity') return '-∞';
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

const COMPLETION_CACHE_TTL_MS = 30_000;
const COMPLETION_TRUNCATED_LIMIT = 40;

const HINT_KIND_META = {
  variable: { badge: 'var', cls: 'is-var' },
  param: { badge: 'arg', cls: 'is-param' },
  kwarg: { badge: 'kw=', cls: 'is-param' },
  function: { badge: 'fn', cls: 'is-fn' },
  method: { badge: 'mth', cls: 'is-method' },
  class: { badge: 'cls', cls: 'is-cls' },
  module: { badge: 'mod', cls: 'is-mod' },
  keyword: { badge: 'kw', cls: 'is-kw' },
  property: { badge: 'prop', cls: 'is-prop' },
};

function highlightMatchHtml(name, prefix) {
  const safeName = String(name || '');
  const pref = String(prefix || '');
  if (!pref) return escHtml(safeName);

  const lowName = safeName.toLowerCase();
  const lowPref = pref.toLowerCase();
  if (lowName.startsWith(lowPref)) {
    return `<mark class="cm-hint-match">${escHtml(safeName.slice(0, pref.length))}</mark>${escHtml(safeName.slice(pref.length))}`;
  }

  let out = '';
  let pIdx = 0;
  for (let i = 0; i < safeName.length; i++) {
    const ch = escHtml(safeName[i]);
    if (pIdx < lowPref.length && lowName[i] === lowPref[pIdx]) {
      out += `<mark class="cm-hint-match">${ch}</mark>`;
      pIdx++;
    } else {
      out += ch;
    }
  }
  return out;
}

export function scoreClientPrefixMatch(name, prefix) {
  if (!prefix) return 0;
  const str = String(name || '');
  if (str.startsWith(prefix)) return 0;

  const lowName = str.toLowerCase();
  const lowPref = prefix.toLowerCase();
  if (lowName.startsWith(lowPref)) return 1;

  const boundaries = [lowName[0]];
  for (let i = 1; i < str.length; i++) {
    if (str[i - 1] === '_' || (str[i] >= 'A' && str[i] <= 'Z' && !(str[i - 1] >= 'A' && str[i - 1] <= 'Z'))) {
      boundaries.push(lowName[i]);
    }
  }
  let bIdx = 0;
  for (let i = 0; i < boundaries.length && bIdx < lowPref.length; i++) {
    if (boundaries[i] === lowPref[bIdx]) bIdx++;
  }
  if (bIdx === lowPref.length || lowName.includes(`_${lowPref}`)) return 2;

  let pIdx = 0;
  for (let i = 0; i < lowName.length && pIdx < lowPref.length; i++) {
    if (lowName[i] === lowPref[pIdx]) pIdx++;
  }
  return pIdx === lowPref.length ? 3 : -1;
}

export function refineCompletionsForPrefix(items, typedPrefix) {
  if (!Array.isArray(items) || items.length === 0) return [];
  if (!typedPrefix) return items;

  const wantsPrivate = typedPrefix.startsWith('_');
  const wantsDunder = typedPrefix.startsWith('__');
  const scored = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const name = item?.name || '';
    if (!name) continue;
    if (name.startsWith('__') && !wantsDunder) continue;
    if (name.startsWith('_') && !name.startsWith('__') && !wantsPrivate) continue;
    const rank = scoreClientPrefixMatch(name, typedPrefix);
    if (rank >= 0) scored.push({ rank, origIdx: i, item });
  }

  scored.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.origIdx - b.origIdx));
  return scored.map((entry) => entry.item);
}

function extractIdentifierPrefixAt(editor, cursor) {
  const lineText = editor.getLine(cursor.line) || '';
  const before = lineText.slice(0, cursor.ch);
  const match = before.match(/([A-Za-z0-9_]*)$/);
  const typedPrefix = match ? match[1] : '';
  const anchorCh = cursor.ch - typedPrefix.length;
  return {
    typedPrefix,
    anchorCh,
    beforeAnchor: lineText.slice(0, anchorCh),
  };
}

function isCursorInsideCall(editor) {
  const cursor = editor.getCursor();
  const minLine = Math.max(0, cursor.line - 12);
  let depth = 0;
  for (let ln = cursor.line; ln >= minLine; ln--) {
    const text = editor.getLine(ln) || '';
    const endCh = ln === cursor.line ? cursor.ch : text.length;
    for (let ch = endCh - 1; ch >= 0; ch--) {
      const c = text[ch];
      if (c !== '(' && c !== ')') continue;
      const tok = editor.getTokenTypeAt?.({ line: ln, ch: ch + 1 }) || '';
      if (/\b(?:comment|string|string-2)\b/.test(tok)) continue;
      if (c === ')') depth++;
      else if (c === '(') {
        if (depth === 0) return true;
        depth--;
      }
    }
  }
  return false;
}

function defaultResolvePythonContext() {
  const activeTab = appState.hooks?.editorTabs?.getActiveTab?.();
  const filePath = activeTab?.isVfs && activeTab.path ? activeTab.path : null;
  return { proxyCategory: 'python', proxyPath: null, filePath };
}

/**
 * Creates a self-contained Jedi Python Intellisense + Signature Help controller.
 */
function isInsideImportDefOrDecorator(cm, pos) {
  const lineText = cm.getLine(pos.line) || '';
  const beforeFrom = lineText.slice(0, pos.ch);
  if (/^\s*(?:from\s+\S+\s+import\b|import\b|(?:async\s+)?def\s+|class\s+|@)/.test(beforeFrom)) {
    return true;
  }

  const minLine = Math.max(0, pos.line - 12);
  let depth = 0;
  for (let ln = pos.line; ln >= minLine; ln--) {
    const text = cm.getLine(ln) || '';
    const endCh = ln === pos.line ? pos.ch : text.length;
    for (let ch = endCh - 1; ch >= 0; ch--) {
      const c = text[ch];
      if (c !== '(' && c !== ')') continue;
      const tok = cm.getTokenTypeAt?.({ line: ln, ch: ch + 1 }) || '';
      if (/\b(?:comment|string|string-2)\b/.test(tok)) continue;
      if (c === ')') depth++;
      else if (c === '(') {
        if (depth === 0) {
          return /^\s*from\s+\S+\s+import\s*$/.test(text.slice(0, ch));
        }
        depth--;
      }
    }
  }
  return false;
}

export function createPythonIntellisense({ resolveContext = defaultResolvePythonContext, scopeId = null } = {}) {
  let hintDocTooltipEl = null;
  let hintDocAnchorRowEl = null;
  let sigPopupEl = null;
  let sigPopupEditor = null;
  let completionCache = null;
  let hintReqSeq = 0;
  let activeHintEditor = null;
  let popupInteractionKind = null;
  let globalListenersAttached = false;
  const attachedEditors = new Map();

  function hideHintDocTooltip() {
    if (hintDocTooltipEl) {
      hintDocTooltipEl.remove();
      hintDocTooltipEl = null;
    }
    hintDocAnchorRowEl = null;
  }

  function positionHintDocTooltip() {
    if (!hintDocTooltipEl) return;
    const menuEl =
      hintDocAnchorRowEl?.closest?.('.CodeMirror-hints') ||
      document.querySelector('.CodeMirror-hints');
    if (!menuEl || !menuEl.isConnected) {
      hideHintDocTooltip();
      return;
    }

    const tip = hintDocTooltipEl;
    const menuRect = menuEl.getBoundingClientRect();
    const pad = 8;
    const gap = 8;
    const rightSpace = window.innerWidth - pad - (menuRect.right + gap);
    const leftSpace = menuRect.left - gap - pad;
    const fullAvailHeight = Math.max(96, window.innerHeight - pad * 2);

    let left;
    let top;

    if (rightSpace >= 220 && rightSpace >= leftSpace) {
      tip.style.maxWidth = `${Math.floor(Math.min(448, rightSpace))}px`;
      tip.style.maxHeight = `${Math.floor(Math.min(288, fullAvailHeight))}px`;
      const tipRect = tip.getBoundingClientRect();
      left = menuRect.right + gap;
      top = Math.min(
        Math.max(pad, menuRect.top),
        Math.max(pad, window.innerHeight - tipRect.height - pad)
      );
    } else if (leftSpace >= 220) {
      tip.style.maxWidth = `${Math.floor(Math.min(448, leftSpace))}px`;
      tip.style.maxHeight = `${Math.floor(Math.min(288, fullAvailHeight))}px`;
      const tipRect = tip.getBoundingClientRect();
      left = menuRect.left - gap - tipRect.width;
      top = Math.min(
        Math.max(pad, menuRect.top),
        Math.max(pad, window.innerHeight - tipRect.height - pad)
      );
    } else {
      const belowSpace = window.innerHeight - pad - (menuRect.bottom + gap);
      const aboveSpace = menuRect.top - gap - pad;
      const placeBelow = belowSpace >= aboveSpace;
      const verticalAvail = Math.max(96, placeBelow ? belowSpace : aboveSpace);
      tip.style.maxWidth = `${Math.floor(Math.min(448, window.innerWidth - pad * 2))}px`;
      tip.style.maxHeight = `${Math.floor(Math.min(288, verticalAvail))}px`;
      const tipRect = tip.getBoundingClientRect();
      left = Math.min(
        Math.max(pad, menuRect.left),
        Math.max(pad, window.innerWidth - tipRect.width - pad)
      );
      top = placeBelow
        ? menuRect.bottom + gap
        : Math.max(pad, menuRect.top - gap - tipRect.height);
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  function showHintDocTooltip(item, hintRowEl) {
    hideHintDocTooltip();
    if (!item || (!item.signature && !item.docSummary)) return;
    const menuEl = hintRowEl?.closest?.('.CodeMirror-hints');
    if (!menuEl) return;

    const tip = document.createElement('div');
    tip.className = 'cm-hint-doc-tooltip';
    if (scopeId) tip.dataset.gpScope = scopeId;
    const headerSig = `${item.name}${item.signature || ''}`;
    tip.innerHTML = `
      <div class="cm-hint-doc-sig">${escHtml(headerSig)}</div>
      ${item.docSummary ? `<div class="cm-hint-doc-body">${escHtml(item.docSummary)}</div>` : ''}
    `;
    tip.addEventListener('mousedown', (ev) => {
      if (ev.offsetX <= tip.clientWidth && ev.offsetY <= tip.clientHeight) {
        ev.preventDefault();
      }
    });
    document.body.appendChild(tip);
    hintDocTooltipEl = tip;
    hintDocAnchorRowEl = hintRowEl;

    positionHintDocTooltip();
  }

  function hideSignaturePopup() {
    if (sigPopupEl) {
      sigPopupEl.remove();
      sigPopupEl = null;
    }
    sigPopupEditor = null;
  }

  function cancelAllPendingSigHelp() {
    for (const ctrl of attachedEditors.values()) {
      ctrl.cancelSig();
    }
  }

  function closeActiveHints(editor = null) {
    hintReqSeq++;
    const targets = editor
      ? [editor]
      : Array.from(new Set([activeHintEditor, ...attachedEditors.keys()].filter(Boolean)));
    for (const ed of targets) {
      const active = ed?.state?.completionActive;
      if (active && typeof active.close === 'function') {
        active.close();
      }
    }
    if (!editor || activeHintEditor === editor) {
      activeHintEditor = null;
    }
    hideHintDocTooltip();
  }

  function positionSignaturePopup(editor = sigPopupEditor) {
    if (!sigPopupEl) return;
    const wrapper = editor?.getWrapperElement?.();
    if (!wrapper?.isConnected) {
      hideSignaturePopup();
      return;
    }

    const pad = 8;
    const gap = 6;
    const coords = editor.cursorCoords(true, 'window');
    const wrapRect = wrapper.getBoundingClientRect();
    if (
      coords.bottom < wrapRect.top ||
      coords.top > wrapRect.bottom ||
      coords.right < wrapRect.left ||
      coords.left > wrapRect.right
    ) {
      sigPopupEl.style.display = 'none';
      return;
    }

    const menuEl = document.querySelector('.CodeMirror-hints');
    const menuRect = menuEl ? menuEl.getBoundingClientRect() : null;
    const hasOpenHints = Boolean(menuRect && menuRect.width > 0 && menuRect.height > 0);

    sigPopupEl.style.display = '';
    sigPopupEl.classList.remove('is-compact');
    sigPopupEl.style.maxHeight = `${Math.max(96, Math.floor(Math.min(288, window.innerHeight - pad * 2)))}px`;

    let popRect = sigPopupEl.getBoundingClientRect();
    let left = Math.min(
      Math.max(pad, coords.left),
      Math.max(pad, window.innerWidth - popRect.width - pad)
    );
    let top = coords.top - popRect.height - gap;

    if (hasOpenHints) {
      if (top < pad) {
        // Hide signature docstring first so the header bar can fit cleanly above the cursor
        sigPopupEl.classList.add('is-compact');
        popRect = sigPopupEl.getBoundingClientRect();
        top = coords.top - popRect.height - gap;
      }

      if (top < pad) {
        // Cursor is at the very top (e.g. line 1): park strictly below the completion menu, or defer until closed
        const belowMenuTop = menuRect.bottom + gap;
        const belowMenuSpace = window.innerHeight - pad - belowMenuTop;
        if (belowMenuSpace >= popRect.height) {
          top = belowMenuTop;
          left = Math.min(
            Math.max(pad, menuRect.left),
            Math.max(pad, window.innerWidth - popRect.width - pad)
          );
        } else {
          sigPopupEl.style.display = 'none';
          return;
        }
      }
    } else if (top < pad) {
      const belowSpace = window.innerHeight - pad - (coords.bottom + gap);
      const aboveSpace = coords.top - gap - pad;
      if (belowSpace >= aboveSpace) {
        sigPopupEl.style.maxHeight = `${Math.max(80, Math.floor(Math.min(288, belowSpace)))}px`;
        top = coords.bottom + gap;
      } else {
        sigPopupEl.style.maxHeight = `${Math.max(80, Math.floor(Math.min(288, aboveSpace)))}px`;
        popRect = sigPopupEl.getBoundingClientRect();
        top = Math.max(pad, coords.top - popRect.height - gap);
      }
    }

    sigPopupEl.style.left = `${Math.round(left)}px`;
    sigPopupEl.style.top = `${Math.round(top)}px`;
  }

  function showSignaturePopup(editor, sigData) {
    hideSignaturePopup();
    if (!sigData || !sigData.name) return;
    if (!editor.getWrapperElement?.()?.isConnected) return;

    const popup = document.createElement('div');
    popup.className = 'cm-signature-popup';
    if (scopeId) popup.dataset.gpScope = scopeId;

    const paramsHtml = (sigData.params || [])
      .map((p, idx) => {
        const cls = idx === sigData.activeIndex ? 'cm-sig-param is-active' : 'cm-sig-param';
        return `<span class="${cls}">${escHtml(p)}</span>`;
      })
      .join('<span class="cm-sig-sep">, </span>');

    popup.innerHTML = `
      <div class="cm-sig-header">
        <span class="cm-sig-name">${escHtml(sigData.name)}</span>(${paramsHtml})
      </div>
      ${sigData.docSummary ? `<div class="cm-sig-doc">${escHtml(sigData.docSummary)}</div>` : ''}
    `;
    popup.addEventListener('mousedown', (ev) => {
      if (ev.offsetX <= popup.clientWidth && ev.offsetY <= popup.clientHeight) {
        ev.preventDefault();
      }
    });
    document.body.appendChild(popup);
    sigPopupEl = popup;
    sigPopupEditor = editor;

    positionSignaturePopup(editor);
  }

  function onDocumentPointerDown(ev) {
    const target = ev.target;
    const inHints = Boolean(target?.closest?.('.CodeMirror-hints'));
    const inHintTooltip = Boolean(target?.closest?.('.cm-hint-doc-tooltip'));
    const inSigPopup = Boolean(target?.closest?.('.cm-signature-popup'));

    if (inHints) {
      popupInteractionKind = 'hints';
      return;
    }
    if (inHintTooltip) {
      popupInteractionKind = 'tooltip';
      return;
    }

    popupInteractionKind = inSigPopup ? 'sig' : null;
    closeActiveHints();

    if (!inSigPopup && sigPopupEl) {
      const inSigEditor = Boolean(sigPopupEditor?.getWrapperElement?.()?.contains?.(target));
      if (!inSigEditor) {
        cancelAllPendingSigHelp();
        hideSignaturePopup();
      }
    }
  }

  function onDocumentPointerUp() {
    const prevKind = popupInteractionKind;
    setTimeout(() => {
      if (popupInteractionKind === prevKind) {
        popupInteractionKind = null;
      }
      if (
        prevKind === 'tooltip' &&
        activeHintEditor?.state?.completionActive &&
        !activeHintEditor.hasFocus?.()
      ) {
        activeHintEditor.focus?.();
      }
    }, 0);
  }

  function onWindowBlur() {
    popupInteractionKind = null;
    closeActiveHints();
    cancelAllPendingSigHelp();
    hideSignaturePopup();
  }

  function onViewportChange(ev) {
    const target = ev?.target;
    if (
      target instanceof Element &&
      (target.matches('.CodeMirror-hints, .cm-hint-doc-tooltip, .cm-signature-popup') ||
        target.closest?.('.CodeMirror-hints, .cm-hint-doc-tooltip, .cm-signature-popup'))
    ) {
      return;
    }
    positionHintDocTooltip();
    positionSignaturePopup();
  }

  function ensureGlobalListeners() {
    if (globalListenersAttached) return;
    globalListenersAttached = true;
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('pointerup', onDocumentPointerUp, true);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
  }

  function removeGlobalListeners() {
    if (!globalListenersAttached) return;
    globalListenersAttached = false;
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('pointerup', onDocumentPointerUp, true);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
  }

  function attachPythonSignatureHelp(editor) {
    if (!editor || attachedEditors.has(editor) || editor._ssSigHelpAttached) return;
    ensureGlobalListeners();
    editor._ssSigHelpAttached = true;

    let timer = null;
    let blurCloseTimer = null;
    let sigSeq = 0;

    const cancelSig = () => {
      sigSeq++;
      clearTimeout(timer);
      timer = null;
    };

    const requestSig = (delayMs = 110) => {
      clearTimeout(timer);
      if (!isCursorInsideCall(editor)) {
        sigSeq++;
        hideSignaturePopup();
        return;
      }
      timer = setTimeout(async () => {
        if (!editor.hasFocus?.() || !isCursorInsideCall(editor)) {
          hideSignaturePopup();
          return;
        }
        const mySeq = ++sigSeq;
        const cursor = editor.getCursor();
        const { proxyCategory, proxyPath, filePath } = resolveContext();
        const sigData = await getPythonSignatures({
          proxyCategory,
          proxyPath,
          pythonCode: editor.getValue(),
          line: cursor.line + 1,
          column: cursor.ch,
          filePath,
        });
        if (mySeq !== sigSeq || !editor.hasFocus?.() || !editor.getWrapperElement?.()?.isConnected) {
          return;
        }
        if (sigData) showSignaturePopup(editor, sigData);
        else hideSignaturePopup();
      }, delayMs);
    };

    const onCursorActivity = () => requestSig(120);
    const onInputRead = (_ed, change) => {
      const ch = change?.text?.[0];
      if (ch === '(' || ch === ',') requestSig(40);
      else if (ch === ')') requestSig(30);
    };
    const onChange = (_ed, change) => {
      if (!completionCache || completionCache.editor !== editor) return;
      const isMultiLine =
        (change.text && change.text.length > 1) ||
        (change.removed && change.removed.length > 1);
      const outsidePrefix =
        isMultiLine ||
        change.from.line !== completionCache.line ||
        change.to.line !== completionCache.line ||
        change.from.ch < completionCache.anchorCh;
      if (outsidePrefix) {
        completionCache = null;
      }
    };
    const onScroll = () => {
      positionHintDocTooltip();
      positionSignaturePopup(editor);
    };
    const onBlur = () => {
      if (popupInteractionKind === 'sig') return;
      cancelSig();
      if (sigPopupEditor === editor) hideSignaturePopup();
      if (popupInteractionKind !== 'hints' && popupInteractionKind !== 'tooltip') {
        hintReqSeq++;
        clearTimeout(blurCloseTimer);
        blurCloseTimer = setTimeout(() => {
          if (
            !editor.hasFocus?.() &&
            popupInteractionKind !== 'hints' &&
            popupInteractionKind !== 'tooltip'
          ) {
            closeActiveHints(editor);
          }
        }, 180);
      }
    };
    const onKeydown = (_ed, ev) => {
      if (ev.key === 'Escape') {
        cancelSig();
        hideSignaturePopup();
      }
    };

    editor._triggerPythonSignatureHelp = () => requestSig(35);
    editor.on('cursorActivity', onCursorActivity);
    editor.on('inputRead', onInputRead);
    editor.on('change', onChange);
    editor.on('scroll', onScroll);
    editor.on('blur', onBlur);
    editor.on('keydown', onKeydown);

    attachedEditors.set(editor, {
      cancelSig,
      cleanup: () => {
        cancelSig();
        clearTimeout(blurCloseTimer);
        editor.off('cursorActivity', onCursorActivity);
        editor.off('inputRead', onInputRead);
        editor.off('change', onChange);
        editor.off('scroll', onScroll);
        editor.off('blur', onBlur);
        editor.off('keydown', onKeydown);
        delete editor._ssSigHelpAttached;
        delete editor._triggerPythonSignatureHelp;
      },
    });
  }

  function buildCodeMirrorHintResult(editor, items, line, anchorCh, endCh, typedPrefix) {
    const from = window.CodeMirror.Pos(line, anchorCh);
    const to = window.CodeMirror.Pos(line, endCh);

    const hintResult = {
      list: items.map((item) => {
        const meta = HINT_KIND_META[item.type] || { badge: item.type || 'sym', cls: 'is-var' };
        const detailText = item.signature || (item.isKwarg ? 'param' : item.type || '');
        return {
          text: item.isKwarg ? `${item.name}=` : item.name,
          displayText: item.name,
          _raw: item,
          render: (el) => {
            el.innerHTML = `
              <span class="cm-hint-main">
                <span class="cm-hint-kind ${meta.cls}">${escHtml(meta.badge)}</span>
                <span class="cm-hint-label">${highlightMatchHtml(item.name, typedPrefix)}${item.isKwarg ? '=' : ''}</span>
              </span>
              <span class="cm-hint-detail">${escHtml(detailText)}</span>
            `;
          },
          hint: (cm, data, completion) => {
            const cFrom = completion.from || data.from;
            const cTo = completion.to || data.to;
            const lineText = cm.getLine(cTo.line) || '';
            const afterChar = lineText.slice(cTo.ch, cTo.ch + 1);
            const isImportOrDef = isInsideImportDefOrDecorator(cm, cFrom);

            if (item.isCallable && !isImportOrDef && afterChar !== '(') {
              cm.replaceRange(`${item.name}()`, cFrom, cTo, 'complete');
              const nextCh = cFrom.ch + item.name.length + (item.hasParams ? 1 : 2);
              cm.setCursor({ line: cFrom.line, ch: nextCh });
              if (item.hasParams) cm._triggerPythonSignatureHelp?.();
            } else {
              const insertStr = item.isKwarg ? `${item.name}=` : item.name;
              cm.replaceRange(insertStr, cFrom, cTo, 'complete');
            }
          },
        };
      }),
      from,
      to,
    };

    activeHintEditor = editor;

    window.CodeMirror.on(hintResult, 'select', (completion, el) => {
      showHintDocTooltip(completion?._raw, el);
      positionSignaturePopup();
    });
    window.CodeMirror.on(hintResult, 'close', () => {
      if (activeHintEditor === editor) activeHintEditor = null;
      hideHintDocTooltip();
      requestAnimationFrame(() => positionSignaturePopup());
    });

    return hintResult;
  }

  function tryRefineFromCache(editor, cursor, ident, contextKey) {
    const cache = completionCache;
    if (!cache) return null;
    if (
      cache.editor !== editor ||
      cache.line !== cursor.line ||
      cache.anchorCh !== ident.anchorCh ||
      cache.beforeAnchor !== ident.beforeAnchor ||
      cache.contextKey !== contextKey ||
      cache.docLineCount !== editor.lineCount() ||
      Date.now() - cache.fetchedAt > COMPLETION_CACHE_TTL_MS
    ) {
      return null;
    }

    const { typedPrefix } = ident;
    if (!typedPrefix.toLowerCase().startsWith(cache.basePrefix.toLowerCase())) return null;
    if (typedPrefix.startsWith('_') && !cache.basePrefix.startsWith('_')) return null;
    if (typedPrefix.startsWith('__') && !cache.basePrefix.startsWith('__')) return null;

    const refined = refineCompletionsForPrefix(cache.items, typedPrefix);
    if (cache.truncated && typedPrefix !== cache.basePrefix) {
      if (cache.basePrefix.length === 0 || refined.length < 12) return null;
    }
    return refined;
  }

  async function jediPythonHint(editor) {
    ensureGlobalListeners();
    if (!editor?.hasFocus?.() || !editor.getWrapperElement?.()?.isConnected) return null;

    const cursor = editor.getCursor();
    const token = editor.getTokenAt(cursor);
    if (/\b(?:comment|string|string-2)\b/.test(token.type || '')) return null;

    const mySeq = ++hintReqSeq;
    const { proxyCategory, proxyPath, filePath } = resolveContext();
    const contextKey = `${proxyCategory}|${proxyPath || ''}|${filePath || ''}`;
    const ident = extractIdentifierPrefixAt(editor, cursor);

    const cachedRefined = tryRefineFromCache(editor, cursor, ident, contextKey);
    if (cachedRefined !== null) {
      if (cachedRefined.length === 0) return null;
      return buildCodeMirrorHintResult(editor, cachedRefined, cursor.line, ident.anchorCh, cursor.ch, ident.typedPrefix);
    }

    const requestLineText = editor.getLine(cursor.line) || '';
    const requestDocLineCount = editor.lineCount();

    const items = await getPythonCompletions({
      proxyCategory,
      proxyPath,
      pythonCode: editor.getValue(),
      line: cursor.line + 1,
      column: cursor.ch,
      filePath,
    });

    if (mySeq !== hintReqSeq || !editor.hasFocus?.() || !editor.getWrapperElement?.()?.isConnected) {
      return null;
    }
    if (editor.lineCount() !== requestDocLineCount) return null;

    if (!items || items.length === 0) {
      completionCache = {
        editor,
        line: cursor.line,
        anchorCh: ident.anchorCh,
        beforeAnchor: ident.beforeAnchor,
        basePrefix: ident.typedPrefix,
        contextKey,
        docLineCount: requestDocLineCount,
        items: [],
        truncated: false,
        fetchedAt: Date.now(),
      };
      return null;
    }

    const workerPrefixLen = items[0].prefixLen ?? ident.typedPrefix.length;
    const resolvedAnchorCh = Math.max(0, cursor.ch - workerPrefixLen);
    const baseBeforeAnchor = requestLineText.slice(0, resolvedAnchorCh);
    const basePrefix = requestLineText.slice(resolvedAnchorCh, cursor.ch);
    const truncated = items.length >= COMPLETION_TRUNCATED_LIMIT;

    completionCache = {
      editor,
      line: cursor.line,
      anchorCh: resolvedAnchorCh,
      beforeAnchor: baseBeforeAnchor,
      basePrefix,
      contextKey,
      docLineCount: requestDocLineCount,
      items,
      truncated,
      fetchedAt: Date.now(),
    };

    const liveCursor = editor.getCursor();
    if (liveCursor.line !== cursor.line || liveCursor.ch < resolvedAnchorCh) return null;
    const liveLineText = editor.getLine(liveCursor.line) || '';
    if (liveLineText.slice(0, resolvedAnchorCh) !== baseBeforeAnchor) return null;

    const livePrefix = liveLineText.slice(resolvedAnchorCh, liveCursor.ch);
    if (livePrefix && !/^[A-Za-z0-9_]+$/.test(livePrefix)) return null;

    let displayItems = items;
    if (livePrefix !== basePrefix) {
      if (!livePrefix.toLowerCase().startsWith(basePrefix.toLowerCase())) return null;
      if (livePrefix.startsWith('_') && !basePrefix.startsWith('_')) return null;
      if (livePrefix.startsWith('__') && !basePrefix.startsWith('__')) return null;
      displayItems = refineCompletionsForPrefix(items, livePrefix);
      if (truncated && (basePrefix.length === 0 || displayItems.length < 12)) return null;
    }
    if (displayItems.length === 0) return null;

    return buildCodeMirrorHintResult(editor, displayItems, liveCursor.line, resolvedAnchorCh, liveCursor.ch, livePrefix);
  }
  jediPythonHint.onAttach = attachPythonSignatureHelp;

  function dispose() {
    popupInteractionKind = null;
    closeActiveHints();
    cancelAllPendingSigHelp();
    hideSignaturePopup();
    completionCache = null;
    for (const ctrl of attachedEditors.values()) {
      ctrl.cleanup();
    }
    attachedEditors.clear();
    removeGlobalListeners();
  }

  return { jediPythonHint, dispose };
}

// --- Shared Save-Before-Run Guard ---

async function promptSavePythonTabBeforeRun(tab, { floatingWindow = null, setTitle = null } = {}) {
  let fw = floatingWindow;
  let setFwTitle = setTitle;
  if (!fw || typeof setFwTitle !== 'function') {
    const mod = await import('@core/floating-window.js');
    fw = fw || mod.sharedFloatingWindow;
    setFwTitle = setFwTitle || mod.setFloatingWindowTitle;
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (choice) => {
      if (settled) return;
      settled = true;
      resolve(choice);
    };

    setFwTitle(
      fw,
      tr('editor.unsavedRunTitle', 'Unsaved Changes')
    );
    fw.setContent(`
      <div class="fw-stack">
        <p class="fw-copy">${tr(
          'editor.unsavedRunPrompt',
          '{name} has unsaved changes. Save the file before running?',
          { name: `<strong>${escHtml(tab.title || 'script.py')}</strong>` }
        )}</p>
        <div class="fw-actions">
          <button type="button" id="fw-py-save-run" class="vscode-btn-primary">${escHtml(
            tr('editor.saveAndRun', 'Save & Run')
          )}</button>
          <button type="button" id="fw-py-save-cancel" class="vscode-btn-secondary">${escHtml(
            tr('common.cancel', 'Cancel')
          )}</button>
        </div>
      </div>
    `);

    fw.open(() => finish(false));

    const saveBtn = fw.body.querySelector('#fw-py-save-run');
    const cancelBtn = fw.body.querySelector('#fw-py-save-cancel');

    saveBtn?.addEventListener('click', () => {
      finish(true);
      fw.close();
    });
    cancelBtn?.addEventListener('click', () => {
      finish(false);
      fw.close();
    });

    setTimeout(() => saveBtn?.focus(), 20);
  });
}

export async function ensurePythonTabSavedBeforeRun(tab, { floatingWindow = null, setTitle = null } = {}) {
  if (!tab || tab.ext !== '.py') return null;

  const editorTabs = appState.hooks?.editorTabs;
  const isDirty = Boolean(editorTabs?.isTabDirty ? editorTabs.isTabDirty(tab) : tab.dirty);

  if (isDirty && tab.isVfs && !tab.isReadOnly) {
    if (tab.id) {
      const { cancelFileAutoSave } = await import('@core/userdata-bridge.js');
      cancelFileAutoSave(`editor:${tab.id}`);
    }
    const shouldSave = await promptSavePythonTabBeforeRun(tab, { floatingWindow, setTitle });
    if (!shouldSave) return null;
    let saved = false;
    if (typeof editorTabs?.saveTab === 'function') {
      saved = await editorTabs.saveTab(tab, { saveAs: false });
    } else {
      const currentActive = editorTabs?.getActiveTab?.();
      if (currentActive && tab.id && currentActive.id !== tab.id) return null;
      saved = await editorTabs?.saveActiveTab?.({ saveAs: false });
    }
    if (!saved) return null;
  }

  const currentActive = editorTabs?.getActiveTab?.();
  const runTab = currentActive && (!tab.id || currentActive.id === tab.id) ? currentActive : tab;
  if (!runTab || runTab.ext !== '.py') return null;

  let code = null;
  if (runTab.isVfs && runTab.path) {
    const { normalizeVfsPath, readTextFile } = await import('@core/explorer-registry.js');
    const savedText = readTextFile(normalizeVfsPath(runTab.path));
    if (savedText !== null && savedText !== undefined) {
      code = savedText;
    }
  }
  if (code === null) {
    code = runTab.isVfs
      ? (runTab.savedContent ?? '')
      : (editorTabs?.getTabLiveText?.(runTab) ?? runTab.savedContent ?? '');
  }

  return { tab: runTab, code };
}

// --- Standalone Python Script Preparation & Runner ---

function areParamsAllOptional(paramText) {
  const trimmed = String(paramText || '').trim();
  if (!trimmed) return true;

  let depth = 0;
  let inQuote = null;
  let inTriple = null;
  let current = '';
  let hasDefault = false;
  const parts = [];

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    if (inTriple) {
      current += ch;
      if (ch === '\\' && i + 1 < trimmed.length) {
        current += trimmed[++i];
      } else if (trimmed.startsWith(inTriple, i)) {
        current += trimmed.slice(i + 1, i + 3);
        i += 2;
        inTriple = null;
      }
      continue;
    }

    if (inQuote) {
      current += ch;
      if (ch === '\\' && i + 1 < trimmed.length) {
        current += trimmed[++i];
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === '#') {
      const nlIdx = trimmed.indexOf('\n', i);
      if (nlIdx === -1) break;
      i = nlIdx;
      continue;
    }

    if (trimmed.startsWith('"""', i) || trimmed.startsWith("'''", i)) {
      inTriple = trimmed.slice(i, i + 3);
      current += inTriple;
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      depth++;
      current += ch;
    } else if (ch === ')' || ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push({ text: current.trim(), hasDefault });
      current = '';
      hasDefault = false;
    } else {
      if (ch === '=' && depth === 0) hasDefault = true;
      current += ch;
    }
  }

  if (current.trim()) parts.push({ text: current.trim(), hasDefault });

  return parts.every(
    ({ text, hasDefault: paramHasDefault }) =>
      !text || text === '/' || text === '*' || text.startsWith('*') || paramHasDefault
  );
}

function scanLineTripleQuoteState(line, startTriple, startIdx = 0) {
  let inTriple = startTriple;
  let inQuote = null;
  for (let i = startIdx; i < line.length; i++) {
    const ch = line[i];
    if (inTriple) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (line.startsWith(inTriple, i)) {
        inTriple = null;
        i += 2;
      }
      continue;
    }
    if (inQuote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      inTriple = line.slice(i, i + 3);
      i += 2;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    }
  }
  return inTriple;
}

function consumeDefParamsFromLine(line, startIdx, state) {
  let inQuote = null;
  for (let i = startIdx; i < line.length; i++) {
    const ch = line[i];
    if (state.inTriple) {
      state.params += ch;
      if (ch === '\\' && i + 1 < line.length) {
        state.params += line[++i];
      } else if (line.startsWith(state.inTriple, i)) {
        state.params += line.slice(i + 1, i + 3);
        i += 2;
        state.inTriple = null;
      }
      continue;
    }
    if (inQuote) {
      state.params += ch;
      if (ch === '\\' && i + 1 < line.length) {
        state.params += line[++i];
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (ch === '#') break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) {
      state.inTriple = line.slice(i, i + 3);
      state.params += state.inTriple;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      state.params += ch;
      continue;
    }
    if (ch === '(') {
      state.depth++;
      if (state.depth === 1) continue;
    } else if (ch === ')') {
      state.depth--;
      if (state.depth === 0) {
        state.done = true;
        return i + 1;
      }
    }
    if (state.depth >= 1) {
      state.params += ch;
    }
  }
  if (state.depth >= 1) state.params += '\n';
  return line.length;
}

/**
 * Prepares standalone Python code for `pyodide-worker.py`:
 *   - If the file only defines functions/classes/imports and the first top-level
 *     function is callable with 0 arguments, invokes that function directly.
 *   - Otherwise (top-level script statements, or functions requiring arguments),
 *     appends a zero-arg `_ss_script_entry` hook so top-level code executes cleanly
 *     without altering user line numbers.
 */
export function prepareStandalonePythonRun(rawCode = '') {
  const code = String(rawCode || '');
  const lines = code.replace(/\r\n?/g, '\n').split('\n');
  let firstDef = null;
  let collectingDef = null;
  let hasTopLevelExec = false;
  let inTripleQuote = null;

  for (const line of lines) {
    if (collectingDef) {
      const nextIdx = consumeDefParamsFromLine(line, 0, collectingDef);
      if (collectingDef.done) {
        firstDef = { name: collectingDef.name, params: collectingDef.params };
        inTripleQuote = scanLineTripleQuoteState(line, collectingDef.inTriple, nextIdx);
        collectingDef = null;
      }
      continue;
    }

    if (inTripleQuote) {
      inTripleQuote = scanLineTripleQuoteState(line, inTripleQuote, 0);
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (/^[ \t]/.test(line)) {
      inTripleQuote = scanLineTripleQuoteState(line, null, 0);
      continue;
    }

    if (/^(?:[rRbBuUfF]{0,2})(?:"""|''')/.test(trimmed)) {
      inTripleQuote = scanLineTripleQuoteState(line, null, 0);
      continue;
    }

    const defMatch = line.match(/^def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
    if (defMatch) {
      if (!firstDef) {
        const openParenIdx = defMatch[0].length - 1;
        const state = {
          name: defMatch[1],
          params: '',
          depth: 0,
          inTriple: null,
          done: false,
        };
        const nextIdx = consumeDefParamsFromLine(line, openParenIdx, state);
        if (state.done) {
          firstDef = { name: state.name, params: state.params };
          inTripleQuote = scanLineTripleQuoteState(line, state.inTriple, nextIdx);
        } else {
          collectingDef = state;
        }
      } else {
        inTripleQuote = scanLineTripleQuoteState(line, null, 0);
      }
      continue;
    }

    if (/^(?:async\s+def|class|import|from|@)\b/.test(trimmed)) {
      inTripleQuote = scanLineTripleQuoteState(line, null, 0);
      continue;
    }

    hasTopLevelExec = true;
    inTripleQuote = scanLineTripleQuoteState(line, null, 0);
  }

  if (!hasTopLevelExec && firstDef && areParamsAllOptional(firstDef.params)) {
    return { pythonCode: code, funcName: firstDef.name, isScriptMode: false };
  }

  return {
    pythonCode: `${code}\n\ndef _ss_script_entry():\n    return None\n`,
    funcName: '_ss_script_entry',
    isScriptMode: true,
  };
}

function renderStandaloneRunOutput(stateViewPane, res, { isScriptMode }) {
  if (!stateViewPane) return;
  const formatVal = (v) => formatPyStateValue(v);

  const stdoutText = res?.stdout || '';
  const stderrText = res?.stderr || '';
  const combinedOut = [stdoutText, stderrText].filter(Boolean).join(stdoutText && stderrText ? '\n' : '');

  const stdoutHtml = combinedOut
    ? `
      <div class="state-stdout-block">
        <div class="state-stdout-heading">${escHtml(tr('sim.consoleStdout', 'Console Output (stdout)'))}</div>
        <pre class="state-stdout-pre">${escHtml(combinedOut)}</pre>
      </div>
    `
    : '';

  if (res?.error) {
    const linePart = res.error.line ? ` (Line ${res.error.line})` : '';
    const errText = `${res.error.type || 'Error'}: ${res.error.message || ''}${linePart}`;
    stateViewPane.innerHTML = `
      <div class="card-inner-pad">
        <div class="state-step-banner is-error"><span>${escHtml(errText)}</span></div>
        ${stdoutHtml}
      </div>
    `;
    return;
  }

  const elapsed = typeof res?.elapsedMs === 'number' ? ` (${res.elapsedMs} ms)` : '';
  const showReturn = !isScriptMode && res?.returnValue !== null && res?.returnValue !== undefined;
  const returnRowHtml = showReturn
    ? `
      <div class="state-vars-grid">
        <div class="state-var-row">
          <div class="state-var-key">return</div>
          <div class="state-var-val is-highlight">${escHtml(formatVal(res.returnValue))}</div>
        </div>
      </div>
    `
    : '';
  const emptyNoteHtml = !combinedOut && !showReturn
    ? `<p class="fw-copy-muted">${escHtml(tr('editor.noOutputProduced', 'Script finished with no console output.'))}</p>`
    : '';

  stateViewPane.innerHTML = `
    <div class="card-inner-pad">
      <div class="state-step-banner is-found"><span>${escHtml(`${tr('sim.execFinished', 'Execution finished')}${elapsed}`)}</span></div>
      ${returnRowHtml}
      ${stdoutHtml}
      ${emptyNoteHtml}
    </div>
  `;
}

let isRunningStandalone = false;

export async function runStandalonePythonTab(
  initialTab,
  { runningLabel = null, onStateChange = null, floatingWindow = null, setTitle = null } = {}
) {
  if (isRunningStandalone) return;
  if (!initialTab || initialTab.ext !== '.py') return;

  isRunningStandalone = true;
  onStateChange?.(true);

  let stateViewPane = null;
  let isScriptMode = true;
  let stopProgress = null;

  try {
    const prepared = await ensurePythonTabSavedBeforeRun(initialTab, { floatingWindow, setTitle });
    if (!prepared) return;
    const tab = prepared.tab;
    const rawCode = prepared.code ?? '';
    stateViewPane = document.getElementById('stateViewPane');
    appState.hooks?.setActiveStateTab?.('state');
    if (stateViewPane) {
      stopProgress = startPanePyodideProgress(
        stateViewPane,
        runningLabel || tr('sim.runningPython', 'Running Python...')
      );
    }

    let vfsCwd = null;
    if (tab.isVfs && tab.path) {
      const clean = String(tab.path).replace(/^vfs:\/\//i, '').replace(/^\/+/, '');
      const slashIdx = clean.lastIndexOf('/');
      if (slashIdx > 0) vfsCwd = clean.slice(0, slashIdx);
    }

    const prep = prepareStandalonePythonRun(rawCode);
    const { pythonCode, funcName } = prep;
    isScriptMode = prep.isScriptMode;

    const maxInputs = 20;
    const userInputs = [];
    let res = null;
    let inputCancelled = false;
    let inputLimitReached = false;

    for (let attempt = 0; attempt <= maxInputs; attempt++) {
      res = await tracePythonCode({
        proxyCategory: '',
        pythonCode,
        funcName,
        userInputs,
        mutations: [],
        vfsCwd,
      });
      const lastStep = res?.steps?.[res.steps.length - 1];
      if (lastStep?.interaction?.type === 'stdin_input') {
        if (attempt >= maxInputs) {
          inputLimitReached = true;
          break;
        }
        const { openNamePromptDialog } = await import('@core/ui-helpers.js');
        const entered = await openNamePromptDialog({
          title: lastStep.interaction.title || tr('sim.inputRequired', 'Input Required'),
          placeholder: lastStep.interaction.reason || tr('sim.stdinPlaceholder', 'Enter input...'),
          confirmText: tr('sim.submit', 'Submit'),
          cancelText: tr('common.cancel', 'Cancel'),
          primaryConfirm: true,
          stripSlashes: false,
        });
        if (entered === null) {
          inputCancelled = true;
          break;
        }
        userInputs.push(entered);
        continue;
      }
      break;
    }

    stopProgress?.();
    stopProgress = null;

    if (inputCancelled) {
      renderStandaloneRunOutput(
        stateViewPane,
        {
          ...res,
          error: {
            type: tr('common.cancelled', 'Cancelled'),
            message: tr('sim.inputCancelled', 'Execution cancelled while waiting for input.'),
            line: null,
          },
        },
        { isScriptMode }
      );
    } else if (inputLimitReached) {
      renderStandaloneRunOutput(
        stateViewPane,
        {
          ...res,
          error: {
            type: 'RuntimeError',
            message: tr('sim.inputLimitExceeded', 'Maximum interactive input limit (20) reached.'),
            line: null,
          },
        },
        { isScriptMode }
      );
    } else {
      renderStandaloneRunOutput(stateViewPane, res, { isScriptMode });
    }
  } catch (err) {
    stopProgress?.();
    stopProgress = null;
    if (stateViewPane) {
      renderStandaloneRunOutput(
        stateViewPane,
        { error: { type: 'RuntimeError', message: err?.message || String(err), line: null } },
        { isScriptMode }
      );
    }
  } finally {
    stopProgress?.();
    isRunningStandalone = false;
    onStateChange?.(false);
  }
}
