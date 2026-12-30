import { isVirtualPath, readVirtualFileText } from '@core/custom-visualizations.js';
import { readTextFileAsync } from '@core/explorer-registry.js';
import { createTransferProgressToast } from '@core/explorer-shared.js';
import { createModuleWorker } from '@core/plugin-assets.js';
import { appState } from '@core/state.js';
import { tr } from '@core/ui-helpers.js';

let worker = null;
let disposeWorkerHandle = null;
let workerInitPromise = null;
let workerGeneration = 0;
let workerReady = false;
let messageIdCounter = 0;
const pendingResolves = new Map();

const createInitialLoadState = () => ({
  ready: false,
  percent: 0,
  indeterminate: true,
  stage: 'boot',
  loadedBytes: 0,
  totalBytes: 0,
  activeFile: '',
});

let pyodideLoadState = createInitialLoadState();
const loadProgressListeners = new Set();
let pyodideLoadingToast = null;

function formatToastByteSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatPyodideToastMeta(state) {
  if (!state || state.ready) return '';
  switch (state.stage) {
    case 'runtime_script':
      return tr('sim.pyodideStageScript', 'Downloading Python loader...');
    case 'asm_js':
      return tr('sim.pyodideStageEngine', 'Loading WebAssembly engine...');
    case 'core_download':
      if (state.loadedBytes > 0 && state.totalBytes > 0) {
        const loaded = formatToastByteSize(state.loadedBytes);
        const total = formatToastByteSize(state.totalBytes);
        return state.activeFile
          ? tr('sim.pyodideStageFileBytes', 'Downloading {file} ({loaded} / {total})...', {
              file: state.activeFile,
              loaded,
              total,
            })
          : tr('sim.pyodideStageDownloadBytes', 'Downloading runtime ({loaded} / {total})...', {
              loaded,
              total,
            });
      }
      if (state.loadedBytes > 0) {
        return tr('sim.pyodideStageDownloadLoaded', 'Downloading runtime ({loaded})...', {
          loaded: formatToastByteSize(state.loadedBytes),
        });
      }
      return tr('sim.pyodideStageDownload', 'Downloading Python runtime...');
    case 'initializing':
      return tr('sim.pyodideStageInit', 'Initializing Python environment...');
    default:
      return tr('sim.pyodideStageBoot', 'Starting Python runtime...');
  }
}

function closePyodideLoadingToast() {
  if (pyodideLoadingToast) {
    pyodideLoadingToast.close();
    pyodideLoadingToast = null;
  }
}

function syncPyodideLoadingToast() {
  if (pyodideLoadState.ready) {
    closePyodideLoadingToast();
    return;
  }
  if (!pyodideLoadingToast) return;
  const pct =
    !pyodideLoadState.indeterminate &&
    typeof pyodideLoadState.percent === 'number' &&
    Number.isFinite(pyodideLoadState.percent)
      ? pyodideLoadState.percent
      : null;
  pyodideLoadingToast.update({
    label: tr('sim.loadingPyodideOnce', 'Loading Python runtime (happens only once)'),
    pct,
    meta: formatPyodideToastMeta(pyodideLoadState),
  });
}

function showPyodideLoadingToastIfNeeded() {
  if (pyodideLoadState.ready || pyodideLoadingToast) return;
  pyodideLoadingToast = createTransferProgressToast({
    label: tr('sim.loadingPyodideOnce', 'Loading Python runtime (happens only once)'),
    pct: null,
    meta: formatPyodideToastMeta(pyodideLoadState),
  });
  syncPyodideLoadingToast();
}

function notifyPyodideLoadProgress() {
  syncPyodideLoadingToast();
  const snapshot = { ...pyodideLoadState };
  for (const listener of loadProgressListeners) {
    try {
      listener(snapshot);
    } catch { }
  }
}

function resetPyodideLoadState() {
  pyodideLoadState = createInitialLoadState();
  notifyPyodideLoadProgress();
}

function updatePyodideLoadState(patch = {}) {
  const nextReady = Boolean(patch.ready ?? pyodideLoadState.ready);
  const rawPct = typeof patch.percent === 'number' ? patch.percent : pyodideLoadState.percent;
  const nextPercent = nextReady
    ? 100
    : Math.max(pyodideLoadState.percent, Math.min(99, Math.round(rawPct)));

  pyodideLoadState = {
    ready: nextReady,
    percent: nextPercent,
    indeterminate: nextReady
      ? false
      : typeof patch.indeterminate === 'boolean'
        ? patch.indeterminate
        : pyodideLoadState.indeterminate,
    stage: patch.stage || pyodideLoadState.stage,
    loadedBytes: typeof patch.loadedBytes === 'number' ? patch.loadedBytes : pyodideLoadState.loadedBytes,
    totalBytes: typeof patch.totalBytes === 'number' ? patch.totalBytes : pyodideLoadState.totalBytes,
    activeFile: nextReady
      ? ''
      : typeof patch.activeFile === 'string'
        ? patch.activeFile
        : pyodideLoadState.activeFile,
  };
  notifyPyodideLoadProgress();
}

export function isPyodideReady() {
  return Boolean(pyodideLoadState.ready);
}

export function getPyodideLoadState() {
  return { ...pyodideLoadState };
}

export function onPyodideLoadProgress(listener) {
  if (typeof listener !== 'function') return () => {};
  loadProgressListeners.add(listener);
  return () => {
    loadProgressListeners.delete(listener);
  };
}

function createFailurePayload(type, message, errorType = 'RuntimeError') {
  if (type === 'complete') return [];
  if (type === 'signatures') return null;
  if (type === 'ast_analyze') return { syntaxError: message };
  return {
    steps: [],
    error: {
      type: errorType,
      message,
      line: null,
    },
  };
}

function settlePending(id, result) {
  const entry = pendingResolves.get(id);
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  pendingResolves.delete(id);
  entry.resolve(result);
}

function failAllPending(message, errorType = 'RuntimeError') {
  closePyodideLoadingToast();
  for (const [id, entry] of Array.from(pendingResolves.entries())) {
    settlePending(id, createFailurePayload(entry.type, message, errorType));
  }
}

function scheduleRequestTimeout(id, type, timeoutMs) {
  if (!timeoutMs || timeoutMs <= 0) return null;
  const effectiveMs = workerReady ? timeoutMs : Math.max(timeoutMs, 60000);
  return setTimeout(() => {
    if (!pendingResolves.has(id)) return;
    if (type === 'run') {
      const msg = tr(
        'pyodide.executionTimedOut',
        'Execution timed out after {seconds}s (possible infinite loop or blocking operation).',
        { seconds: Math.round(effectiveMs / 1000) }
      );
      settlePending(id, createFailurePayload(type, msg, 'InfiniteLoopError'));
      failAllPending(tr('pyodide.workerCrashed', 'Python worker crashed or was restarted.'), 'RuntimeError');
      void spawnWorker();
    } else {
      settlePending(id, createFailurePayload(type, tr('pyodide.requestTimedOut', 'Request timed out.'), 'RuntimeError'));
    }
  }, effectiveMs);
}

function handleWorkerMessage(sourceWorker, event) {
  if (sourceWorker !== worker) return;

  if (event.data?.type === 'pyodide_progress') {
    if (event.data.ready) workerReady = true;
    updatePyodideLoadState(event.data);
    return;
  }

  workerReady = true;
  if (!pyodideLoadState.ready) {
    updatePyodideLoadState({
      ready: true,
      percent: 100,
      stage: 'ready',
    });
  }

  const { id, result } = event.data;
  const pendingEntry = pendingResolves.get(id);

  if (result && Array.isArray(result.steps)) {
    let accStdout = '';
    for (const step of result.steps) {
      if (step && step.stdout === undefined && step.stdoutDelta !== undefined) {
        accStdout += step.stdoutDelta;
        step.stdout = accStdout;
      } else if (step && typeof step.stdout === 'string') {
        accStdout = step.stdout;
      }
    }
  }

  if (result?.error?.i18nKey) {
    result.error.message = tr(
      result.error.i18nKey,
      result.error.message || result.error.i18nKey,
      result.error.i18nParams || null
    );
  }

  if (result && result.error && !pendingEntry?.silent) {
    console.error(
      `Python Trace Error (${result.error.type || 'Error'}${result.error.line ? ` @ line ${result.error.line}` : ''}): ${result.error.message || ''}`,
      result.error
    );
  }

  settlePending(id, result);
}

function spawnWorker() {
  const gen = ++workerGeneration;
  if (disposeWorkerHandle) {
    disposeWorkerHandle();
    disposeWorkerHandle = null;
  } else if (worker) {
    try { worker.terminate(); } catch { }
  }
  worker = null;
  workerReady = false;
  resetPyodideLoadState();

  const initPromise = createModuleWorker('./pyodide-worker.js', import.meta.url, {
    preloadText: ['./pyodide-worker.py'],
  })
    .then(({ worker: currentWorker, dispose }) => {
      if (gen !== workerGeneration) {
        dispose();
        return null;
      }
      worker = currentWorker;
      disposeWorkerHandle = dispose;
      currentWorker.onmessage = (event) => handleWorkerMessage(currentWorker, event);
      currentWorker.onerror = (err) => {
        if (currentWorker !== worker) return;
        console.error('Pyodide Worker crashed:', err);
        failAllPending(
          err.message || tr('pyodide.workerCrashed', 'Python worker crashed or was restarted.'),
          'RuntimeError'
        );
        void spawnWorker();
      };
      return currentWorker;
    })
    .catch((err) => {
      if (gen === workerGeneration) {
        workerInitPromise = null;
        failAllPending(
          err?.message || tr('pyodide.workerCrashed', 'Python worker failed to initialize.'),
          'RuntimeError'
        );
      }
      throw err;
    });

  workerInitPromise = initPromise;
  return initPromise;
}

async function ensureWorkerAsync() {
  if (worker) return worker;
  if (!workerInitPromise) return spawnWorker();
  return workerInitPromise;
}

export function terminatePyodideWorker() {
  workerGeneration++;
  workerInitPromise = null;
  closePyodideLoadingToast();
  if (disposeWorkerHandle) {
    disposeWorkerHandle();
    disposeWorkerHandle = null;
  } else if (worker) {
    try { worker.terminate(); } catch { }
  }
  worker = null;
  workerReady = false;
  failAllPending(
    tr('pyodide.workerStopped', 'Python runtime plugin was disabled.'),
    'RuntimeError'
  );
  resetPyodideLoadState();
}

async function collectVfsPythonFiles({ includeUnsavedTabs = false, vfsCwd = null } = {}) {
  const pyFiles = {};
  const entries = appState.userVirtualFs?.entries || {};
  const cwdPrefix = vfsCwd ? `${String(vfsCwd).replace(/^\/+|\/+$/g, '')}/` : null;

  for (const [path, entry] of Object.entries(entries)) {
    if (entry?.type !== 'file' || entry.isBinary || !path.endsWith('.py')) continue;
    // Skip cloud-evicted .py files outside the active project directory
    if (entry.cacheState === 'evicted' && (!cwdPrefix || !path.startsWith(cwdPrefix))) {
      continue;
    }
    const text = typeof entry.content === 'string' ? entry.content : await readTextFileAsync(path);
    if (typeof text === 'string') pyFiles[path] = text;
  }
  if (includeUnsavedTabs) {
    const editorTabs = appState.hooks?.editorTabs;
    const openTabs = editorTabs?.getOpenTabs?.() || [];
    for (const tab of openTabs) {
      if (tab?.isVfs && tab.path && tab.path.endsWith('.py') && !tab.isBinary) {
        const live = editorTabs.getTabLiveText?.(tab);
        if (typeof live === 'string') pyFiles[tab.path] = live;
      }
    }
  }
  return pyFiles;
}

export function warmUpPyodide() {
  ensureWorkerAsync()
    .then((w) => w?.postMessage({ id: -1, type: 'warmup' }))
    .catch((err) => console.error('Pyodide warmup failed:', err));
}

/**
 * Unified generic Python algorithm tracer.
 * @param {Object} config
 * @param {string} [config.proxyCategory=''] - Optional proxy category identifier
 * @param {string} config.pythonCode - Raw Python source code
 * @param {string} config.funcName - Entry function name in Python
 * @param {*} [config.modelData] - Optional serialized input payload passed to the proxy or function
 * @param {Object} [config.modelMeta={}] - Optional metadata forwarded to the data structure proxy
 * @param {Object} [config.rawKwargs={}] - User-supplied keyword arguments from the UI
 * @param {number} [config.maxSteps=9999] - Maximum execution steps before InfiniteLoopError
 */
export async function tracePythonCode({
  proxyCategory = '',
  proxyPath,
  proxyCode = null,
  pythonCode,
  funcName,
  modelData,
  modelMeta = {},
  extraArgs = [],
  rawKwargs = {},
  simMode = 'auto',
  userChoices = [],
  userInputs = [],
  mutations = undefined,
  maxSteps = 9999,
  timeoutMs = 15000,
  countOnly = false,
  vfsCwd = null,
  locale = appState.currentLocale || 'en',
  silent = false,
}) {
  let resolvedProxyPath = proxyPath;
  let resolvedProxyCode = proxyCode;
  if ((resolvedProxyCode === null || resolvedProxyCode === undefined) && resolvedProxyPath && isVirtualPath(resolvedProxyPath)) {
    resolvedProxyCode = readVirtualFileText(resolvedProxyPath) ?? (await readTextFileAsync(resolvedProxyPath));
    resolvedProxyPath = null;
  }

  const vfsPyFiles = await collectVfsPythonFiles({ vfsCwd });
  const resolvedMutations =
    countOnly || !Array.isArray(mutations) ? [] : mutations;

  let activeWorker;
  try {
    showPyodideLoadingToastIfNeeded();
    activeWorker = await ensureWorkerAsync();
    if (!activeWorker) throw new Error('Python worker unavailable.');
  } catch (err) {
    closePyodideLoadingToast();
    return createFailurePayload('run', err?.message || String(err), 'RuntimeError');
  }

  return new Promise((resolve) => {
    const id = messageIdCounter++;
    const timer = scheduleRequestTimeout(id, 'run', timeoutMs);
    pendingResolves.set(id, { resolve, timer, type: 'run', silent: Boolean(silent) });

    activeWorker.postMessage({
      id,
      type: 'run',
      proxyCategory,
      proxyPath: resolvedProxyPath,
      proxyCode: resolvedProxyCode,
      pythonCode,
      funcName,
      modelData,
      modelMeta,
      extraArgs,
      rawKwargs,
      simMode,
      userChoices,
      userInputs,
      mutations: resolvedMutations,
      maxSteps,
      countOnly,
      vfsPyFiles,
      vfsCwd,
      locale,
    });
  });
}

export async function getPythonCompletions({
  proxyCategory,
  proxyPath = null,
  proxyCode = null,
  pythonCode,
  line,
  column,
  filePath = null,
  vfsCwd = null,
  timeoutMs = 15000,
}) {
  let resolvedProxyPath = proxyPath;
  let resolvedProxyCode = proxyCode;
  if ((resolvedProxyCode === null || resolvedProxyCode === undefined) && resolvedProxyPath && isVirtualPath(resolvedProxyPath)) {
    resolvedProxyCode = readVirtualFileText(resolvedProxyPath) ?? (await readTextFileAsync(resolvedProxyPath));
    resolvedProxyPath = null;
  }

  const activeTab = appState.hooks?.editorTabs?.getActiveTab?.();
  const resolvedFilePath =
    filePath || (activeTab?.isVfs && activeTab.path ? activeTab.path : null);
  let resolvedVfsCwd = vfsCwd;
  if (!resolvedVfsCwd && resolvedFilePath) {
    const clean = String(resolvedFilePath).replace(/^vfs:\/\//i, '').replace(/^\/+/, '');
    const idx = clean.lastIndexOf('/');
    if (idx > 0) resolvedVfsCwd = clean.slice(0, idx);
  }
  const vfsPyFiles = await collectVfsPythonFiles({ includeUnsavedTabs: true, vfsCwd: resolvedVfsCwd });

  let activeWorker;
  try {
    showPyodideLoadingToastIfNeeded();
    activeWorker = await ensureWorkerAsync();
    if (!activeWorker) return [];
  } catch {
    closePyodideLoadingToast();
    return [];
  }

  return new Promise((resolve) => {
    const id = messageIdCounter++;
    const timer = scheduleRequestTimeout(id, 'complete', timeoutMs);
    pendingResolves.set(id, { resolve, timer, type: 'complete' });

    activeWorker.postMessage({
      id,
      type: 'complete',
      proxyCategory,
      proxyPath: resolvedProxyPath,
      proxyCode: resolvedProxyCode,
      pythonCode,
      line,
      column,
      filePath: resolvedFilePath,
      vfsPyFiles,
      vfsCwd: resolvedVfsCwd,
    });
  });
}

export async function getPythonSignatures({
  proxyCategory,
  proxyPath = null,
  proxyCode = null,
  pythonCode,
  line,
  column,
  filePath = null,
  vfsCwd = null,
  timeoutMs = 10000,
}) {
  let resolvedProxyPath = proxyPath;
  let resolvedProxyCode = proxyCode;
  if ((resolvedProxyCode === null || resolvedProxyCode === undefined) && resolvedProxyPath && isVirtualPath(resolvedProxyPath)) {
    resolvedProxyCode = readVirtualFileText(resolvedProxyPath) ?? (await readTextFileAsync(resolvedProxyPath));
    resolvedProxyPath = null;
  }

  const activeTab = appState.hooks?.editorTabs?.getActiveTab?.();
  const resolvedFilePath =
    filePath || (activeTab?.isVfs && activeTab.path ? activeTab.path : null);
  let resolvedVfsCwd = vfsCwd;
  if (!resolvedVfsCwd && resolvedFilePath) {
    const clean = String(resolvedFilePath).replace(/^vfs:\/\//i, '').replace(/^\/+/, '');
    const idx = clean.lastIndexOf('/');
    if (idx > 0) resolvedVfsCwd = clean.slice(0, idx);
  }
  const vfsPyFiles = await collectVfsPythonFiles({ includeUnsavedTabs: true, vfsCwd: resolvedVfsCwd });

  let activeWorker;
  try {
    showPyodideLoadingToastIfNeeded();
    activeWorker = await ensureWorkerAsync();
    if (!activeWorker) return null;
  } catch {
    closePyodideLoadingToast();
    return null;
  }

  return new Promise((resolve) => {
    const id = messageIdCounter++;
    const timer = scheduleRequestTimeout(id, 'signatures', timeoutMs);
    pendingResolves.set(id, { resolve, timer, type: 'signatures' });

    activeWorker.postMessage({
      id,
      type: 'signatures',
      proxyCategory,
      proxyPath: resolvedProxyPath,
      proxyCode: resolvedProxyCode,
      pythonCode,
      line,
      column,
      filePath: resolvedFilePath,
      vfsPyFiles,
      vfsCwd: resolvedVfsCwd,
    });
  });
}

export async function analyzePythonAst({ pythonCode, funcName = '', timeoutMs = 10000 }) {
  let activeWorker;
  try {
    showPyodideLoadingToastIfNeeded();
    activeWorker = await ensureWorkerAsync();
    if (!activeWorker) return { syntaxError: 'Python worker unavailable.' };
  } catch (err) {
    closePyodideLoadingToast();
    return { syntaxError: err?.message || String(err) };
  }

  return new Promise((resolve) => {
    const id = messageIdCounter++;
    const timer = scheduleRequestTimeout(id, 'ast_analyze', timeoutMs);
    pendingResolves.set(id, { resolve, timer, type: 'ast_analyze' });

    activeWorker.postMessage({
      id,
      type: 'ast_analyze',
      pythonCode,
      funcName,
    });
  });
}
