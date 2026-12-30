const PYODIDE_CDN_BASE = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
const DOWNLOAD_START_PCT = 12;
const DOWNLOAD_SPAN_PCT = 73; // 12% -> 85%
const ASSET_BUCKET_WEIGHTS = {
    meta: 0.06,   // e.g. pyodide-lock.json
    wasm: 0.62,   // e.g. pyodide.asm.wasm
    stdlib: 0.32, // e.g. python_stdlib.zip
};

const pyodideDownloadAssets = new Map();

let lastProgressPercent = 0;
let lastProgressStage = '';
let lastProgressIndeterminate = true;
let lastProgressEmitAt = 0;
let pyodideLoadDone = false;

function classifyAssetBucket(urlStr) {
    const cleanPath = String(urlStr || '').split('?')[0].split('#')[0].toLowerCase();
    if (cleanPath.endsWith('.wasm')) return 'wasm';
    if (cleanPath.endsWith('.zip')) return 'stdlib';
    return 'meta';
}

function getAssetDisplayName(urlStr) {
    const cleanPath = String(urlStr || '').split('?')[0].split('#')[0];
    const idx = cleanPath.lastIndexOf('/');
    return idx >= 0 ? cleanPath.slice(idx + 1) : cleanPath;
}

function computeDownloadSnapshot() {
    const assets = Array.from(pyodideDownloadAssets.values());
    const buckets = { meta: [], wasm: [], stdlib: [] };
    for (const asset of assets) {
        if (!buckets[asset.bucket]) buckets.meta.push(asset);
        else buckets[asset.bucket].push(asset);
    }

    let weightedFraction = 0;
    let hasComputableActive = false;
    let hasUncomputableActive = false;
    let loadedTotal = 0;
    let expectedTotal = 0;
    let allComputable = assets.length > 0;

    for (const [bucketName, weight] of Object.entries(ASSET_BUCKET_WEIGHTS)) {
        const list = buckets[bucketName];
        if (!list || list.length === 0) continue;
        let bucketSum = 0;
        for (const asset of list) {
            loadedTotal += asset.loaded;
            if (asset.done) {
                bucketSum += 1;
                expectedTotal += asset.total > 0 ? asset.total : asset.loaded;
            } else if (asset.lengthComputable && asset.total > 0) {
                bucketSum += Math.min(1, asset.loaded / asset.total);
                expectedTotal += asset.total;
                hasComputableActive = true;
            } else {
                allComputable = false;
                hasUncomputableActive = true;
            }
        }
        weightedFraction += weight * (bucketSum / list.length);
    }

    const hasWasm = buckets.wasm.length > 0;
    const hasStdlib = buckets.stdlib.length > 0;
    const allWasmDone = hasWasm && buckets.wasm.every((a) => a.done);
    const allStdlibDone = hasStdlib && buckets.stdlib.every((a) => a.done);
    const activeAssets = assets.filter((a) => !a.done);
    const activeComputable = activeAssets.filter((a) => a.lengthComputable && a.total > 0);

    let displayLoaded = loadedTotal;
    let displayTotal = 0;
    let activeFile = '';

    if (hasWasm && hasStdlib && allComputable) {
        displayTotal = expectedTotal;
    } else if (activeComputable.length === 1) {
        activeFile = activeComputable[0].name;
        displayLoaded = activeComputable[0].loaded;
        displayTotal = activeComputable[0].total;
    } else if (activeAssets.length === 1) {
        activeFile = activeAssets[0].name;
        displayLoaded = activeAssets[0].loaded;
    } else if (!hasWasm && !hasStdlib) {
        displayLoaded = 0;
    }

    return {
        weightedFraction: Math.min(1, weightedFraction),
        loadedBytes: Math.round(displayLoaded),
        totalBytes: Math.round(displayTotal),
        activeFile,
        indeterminate: (hasUncomputableActive && !hasComputableActive) || (assets.length === 0),
        downloadsComplete: allWasmDone && allStdlibDone && activeAssets.length === 0,
    };
}

function emitPyodideProgress({
    percent,
    stage,
    indeterminate = false,
    loadedBytes = 0,
    totalBytes = 0,
    activeFile = '',
    ready = false,
    force = false,
}) {
    const now = Date.now();
    const nextIndet = ready ? false : Boolean(indeterminate);
    const clamped = ready
        ? 100
        : Math.max(lastProgressPercent, Math.min(99, Math.round(percent)));
    const stageChanged = stage !== lastProgressStage;
    const indetChanged = nextIndet !== lastProgressIndeterminate;

    if (
        !force &&
        !ready &&
        !stageChanged &&
        !indetChanged &&
        clamped === lastProgressPercent &&
        now - lastProgressEmitAt < 80
    ) {
        return;
    }

    lastProgressPercent = clamped;
    lastProgressStage = stage;
    lastProgressIndeterminate = nextIndet;
    lastProgressEmitAt = now;

    self.postMessage({
        type: 'pyodide_progress',
        percent: clamped,
        indeterminate: nextIndet,
        stage,
        loadedBytes: Math.round(loadedBytes),
        totalBytes: Math.round(totalBytes),
        activeFile,
        ready: Boolean(ready),
    });
}

function emitDownloadProgress(force = false) {
    if (pyodideLoadDone) return;
    const snap = computeDownloadSnapshot();

    if (snap.downloadsComplete) {
        emitPyodideProgress({
            percent: DOWNLOAD_START_PCT + DOWNLOAD_SPAN_PCT,
            stage: 'initializing',
            indeterminate: true,
            loadedBytes: snap.loadedBytes,
            totalBytes: snap.totalBytes,
            force: true,
        });
        return;
    }

    emitPyodideProgress({
        percent: DOWNLOAD_START_PCT + snap.weightedFraction * DOWNLOAD_SPAN_PCT,
        stage: 'core_download',
        indeterminate: snap.indeterminate,
        loadedBytes: snap.loadedBytes,
        totalBytes: snap.totalBytes,
        activeFile: snap.activeFile,
        force,
    });
}

function parseXhrHeaders(rawHeaders) {
    const headers = new Headers();
    if (!rawHeaders) return headers;
    for (const line of rawHeaders.trim().split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx <= 0) continue;
        const key = line.slice(0, idx).trim();
        const val = line.slice(idx + 1).trim();
        if (!key) continue;
        const lower = key.toLowerCase();
        // XHR returns already-decoded bytes in xhr.response, so strip transfer headers
        if (lower === 'content-encoding' || lower === 'content-length') continue;
        try {
            headers.append(key, val);
        } catch (_) { }
    }
    return headers;
}

function fetchWithXhrProgress(urlStr, init) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', urlStr, true);
        xhr.responseType = 'arraybuffer';

        if (init?.credentials === 'include') {
            xhr.withCredentials = true;
        }
        if (init?.headers) {
            new Headers(init.headers).forEach((val, key) => {
                try {
                    xhr.setRequestHeader(key, val);
                } catch (_) { }
            });
        }

        let onAbort = null;
        const cleanupAbort = () => {
            if (onAbort && init?.signal) {
                init.signal.removeEventListener('abort', onAbort);
                onAbort = null;
            }
        };

        if (init?.signal) {
            if (init.signal.aborted) {
                reject(new DOMException('Aborted', 'AbortError'));
                return;
            }
            onAbort = () => xhr.abort();
            init.signal.addEventListener('abort', onAbort, { once: true });
        }

        const assetKey = urlStr.split('?')[0].split('#')[0];
        const entry = {
            name: getAssetDisplayName(urlStr),
            bucket: classifyAssetBucket(urlStr),
            loaded: 0,
            total: 0,
            lengthComputable: false,
            done: false,
        };
        pyodideDownloadAssets.set(assetKey, entry);
        emitDownloadProgress(true);

                xhr.onprogress = (ev) => {
            if (pyodideLoadDone) return;
            const loaded = Math.max(0, ev.loaded || 0);
            entry.loaded = loaded;
            if (ev.lengthComputable && ev.total > 0 && loaded <= ev.total) {
                entry.total = ev.total;
                entry.lengthComputable = true;
            } else {
                entry.total = 0;
                entry.lengthComputable = false;
            }
            emitDownloadProgress(false);
        };

        xhr.onload = () => {
            cleanupAbort();
            if (xhr.status < 200 || xhr.status >= 600) {
                pyodideDownloadAssets.delete(assetKey);
                emitDownloadProgress(true);
                reject(new TypeError(`Failed to fetch ${urlStr}`));
                return;
            }

            if (!pyodideLoadDone) {
                if (xhr.status >= 200 && xhr.status < 300) {
                    entry.done = true;
                    if (entry.lengthComputable && entry.total > 0) {
                        entry.loaded = entry.total;
                    } else if (entry.loaded === 0 && xhr.response instanceof ArrayBuffer) {
                        entry.loaded = xhr.response.byteLength;
                        entry.total = xhr.response.byteLength;
                        entry.lengthComputable = entry.total > 0;
                    } else {
                        entry.total = entry.loaded;
                    }
                } else {
                    pyodideDownloadAssets.delete(assetKey);
                }
                emitDownloadProgress(true);
            }

            const headers = parseXhrHeaders(xhr.getAllResponseHeaders());
            if (assetKey.toLowerCase().endsWith('.wasm') && !headers.has('content-type')) {
                headers.set('content-type', 'application/wasm');
            }
            const isNullBody = xhr.status === 204 || xhr.status === 205 || xhr.status === 304;
            resolve(
                new Response(isNullBody ? null : xhr.response, {
                    status: xhr.status,
                    statusText: xhr.statusText,
                    headers,
                })
            );
        };

        xhr.onerror = () => {
            cleanupAbort();
            pyodideDownloadAssets.delete(assetKey);
            emitDownloadProgress(true);
            reject(new TypeError(`Network error while fetching ${urlStr}`));
        };

        xhr.onabort = () => {
            cleanupAbort();
            pyodideDownloadAssets.delete(assetKey);
            emitDownloadProgress(true);
            reject(new DOMException('Aborted', 'AbortError'));
        };

        xhr.send();
    });
}

emitPyodideProgress({ percent: 4, stage: 'runtime_script', indeterminate: true, force: true });
importScripts(`${PYODIDE_CDN_BASE}pyodide.js`);
emitPyodideProgress({ percent: 8, stage: 'asm_js', indeterminate: true, force: true });

const origImportScripts = self.importScripts.bind(self);
self.importScripts = (...urls) => {
    const hasAsmJs = urls.some((u) => String(u).includes('pyodide.asm.js'));
    if (hasAsmJs) {
        emitPyodideProgress({ percent: 8, stage: 'asm_js', indeterminate: true, force: true });
    }
    const ret = origImportScripts(...urls);
    if (hasAsmJs) {
        emitPyodideProgress({
            percent: DOWNLOAD_START_PCT,
            stage: 'core_download',
            indeterminate: true,
            force: true,
        });
    }
    return ret;
};

const origFetch = self.fetch.bind(self);
self.fetch = (input, init) => {
    const isSimpleInput = typeof input === 'string' || input instanceof URL;
    const urlStr = isSimpleInput ? String(input) : '';
    const cleanPath = urlStr.split('?')[0].split('#')[0].toLowerCase();
    const method = String(init?.method || 'GET').toUpperCase();
    const isPyodideAsset =
        isSimpleInput &&
        urlStr.startsWith(PYODIDE_CDN_BASE) &&
        !cleanPath.endsWith('.js');

    if (
        pyodideLoadDone ||
        !isPyodideAsset ||
        method !== 'GET' ||
        init?.body != null ||
        init?.integrity
    ) {
        return origFetch(input, init);
    }
    return fetchWithXhrProgress(urlStr, init);
};

function restorePyodideLoadHooks() {
    self.fetch = origFetch;
    self.importScripts = origImportScripts;
}

let pyodideReadyPromise = loadPyodide({ indexURL: PYODIDE_CDN_BASE });
pyodideReadyPromise.then(
    () => {
        pyodideLoadDone = true;
        restorePyodideLoadHooks();
        const snap = computeDownloadSnapshot();
        emitPyodideProgress({
            percent: 100,
            stage: 'ready',
            indeterminate: false,
            loadedBytes: snap.loadedBytes,
            totalBytes: snap.totalBytes,
            ready: true,
            force: true,
        });
    },
    () => {
        pyodideLoadDone = true;
        restorePyodideLoadHooks();
    }
);
let jediLoadedPromise = null;
function tr(i18nKey, fallbackTemplate, i18nParams = null) {
    const fallbackMessage = i18nParams
        ? String(fallbackTemplate).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, name) =>
              i18nParams[name] !== undefined ? String(i18nParams[name]) : `{${name}}`
          )
        : String(fallbackTemplate);
    return { i18nKey, i18nParams, fallbackMessage };
}

function createI18nError({ i18nKey, i18nParams, fallbackMessage }) {
    const err = new Error(fallbackMessage);
    err.i18nKey = i18nKey;
    err.i18nParams = i18nParams;
    return err;
}

function ensureJediLoaded(py) {
    if (!jediLoadedPromise) {
        jediLoadedPromise = py.loadPackage('jedi')
            .then(() => py.runPythonAsync(`import jedi`))
            .catch((err) => {
                jediLoadedPromise = null;
                throw err;
            });
    }
    return jediLoadedPromise;
}

let tracerScriptPromise = null;

function getTracerScript() {
    if (self.__SS_IS_VIRTUAL_WORKER__) {
        const preloaded = self.__SS_PRELOADED_FILES__?.['./pyodide-worker.py'];
        if (typeof preloaded === 'string') {
            return Promise.resolve(preloaded);
        }
        return Promise.reject(
            createI18nError(
                tr(
                    'pyodide.failedToLoadFile',
                    'Failed to load {file} (Status: {status})',
                    { file: 'pyodide-worker.py', status: 404 }
                )
            )
        );
    }
    if (!tracerScriptPromise) {
        tracerScriptPromise = fetch(new URL('./pyodide-worker.py', self.location.href), { cache: 'no-store' })
            .then(res => {
                if (!res.ok) {
                    throw createI18nError(
                        tr(
                            'pyodide.failedToLoadFile',
                            'Failed to load {file} (Status: {status})',
                            { file: 'pyodide-worker.py', status: res.status }
                        )
                    );
                }
                return res.text();
            })
            .catch(err => {
                tracerScriptPromise = null;
                throw err;
            });
    }
    return tracerScriptPromise;
}

const proxyScriptCache = new Map();

const toSnakeCase = (str) =>
    String(str || '')
        .trim()
        .replace(/['’]/g, '')
        .replace(/\+/g, 'plus')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toLowerCase();

function getProxyScript(proxyPath = null) {
    if (!proxyPath) return Promise.resolve('');
    const clean = proxyPath.replace(/^\/+/, '');
    const originPrefix = typeof self.__SS_ORIGIN__ === 'string' ? self.__SS_ORIGIN__ : '';
    const fetchPath = `${originPrefix}/${clean.endsWith('.py') ? clean : `${clean}.py`}`;

    if (!proxyScriptCache.has(fetchPath)) {
        const promise = fetch(fetchPath, { cache: 'no-store' })
            .then(res => {
                if (!res.ok) {
                    throw createI18nError(
                        tr(
                            'pyodide.failedToLoadFile',
                            'Failed to load {file} (Status: {status})',
                            { file: fetchPath, status: res.status }
                        )
                    );
                }
                return res.text();
            })
            .catch(err => {
                proxyScriptCache.delete(fetchPath);
                throw err;
            });
        proxyScriptCache.set(fetchPath, promise);
    }
    return proxyScriptCache.get(fetchPath);
}

const writtenVfsFiles = new Map();
let lastVfsSearchPathsJson = '';
let lastJediProxyCode = null;
const JEDI_PROXY_STUB_DIR = '/tmp/_ss_jedi_stubs';
const JEDI_PROXY_STUB_FILE = `${JEDI_PROXY_STUB_DIR}/_ss_proxy_ctx.py`;

async function syncVfsPyFiles(py, vfsPyFiles, vfsCwd) {
    const root = '/vfs';
    const files = vfsPyFiles && typeof vfsPyFiles === 'object' ? vfsPyFiles : {};
    const nextPaths = new Set();
    let changed = false;

    try { py.FS.mkdirTree(root); } catch (_) { }

    for (const relPath of Object.keys(files)) {
        const cleanRel = String(relPath).replace(/^\/+/, '');
        if (cleanRel) nextPaths.add(`${root}/${cleanRel}`);
    }

    // Remove deleted or renamed virtual files so stale modules cannot be imported
    for (const prevPath of Array.from(writtenVfsFiles.keys())) {
        if (!nextPaths.has(prevPath)) {
            try { py.FS.unlink(prevPath); } catch (_) { }
            writtenVfsFiles.delete(prevPath);
            changed = true;
        }
    }

    // Write only added or modified virtual .py files into Pyodide's Emscripten FS
    for (const [relPath, content] of Object.entries(files)) {
        const cleanRel = String(relPath).replace(/^\/+/, '');
        if (!cleanRel) continue;
        const fullPath = `${root}/${cleanRel}`;
        const text = String(content || '');
        if (writtenVfsFiles.get(fullPath) === text) continue;
        const lastSlash = fullPath.lastIndexOf('/');
        if (lastSlash > 0) {
            py.FS.mkdirTree(fullPath.slice(0, lastSlash));
        }
        py.FS.writeFile(fullPath, text, { encoding: 'utf8' });
        writtenVfsFiles.set(fullPath, text);
        changed = true;
    }

    const searchPaths = [];
    const pushPath = (p) => {
        if (p && !searchPaths.includes(p)) searchPaths.push(p);
    };
    if (vfsCwd) {
        const cleanCwd = String(vfsCwd).replace(/^\/+|\/+$/g, '');
        if (cleanCwd) pushPath(`${root}/${cleanCwd}`);
    }
    pushPath(`${root}/content/My Files`);
    pushPath(root);

    const searchPathsJson = JSON.stringify(searchPaths);
    if (changed || searchPathsJson !== lastVfsSearchPathsJson) {
        lastVfsSearchPathsJson = searchPathsJson;
        py.globals.set('_vfs_search_paths', searchPathsJson);
        await py.runPythonAsync(`
import sys, json, importlib
_paths = json.loads(_vfs_search_paths)
sys.path = [p for p in sys.path if not str(p).startswith('/vfs')]
for _p in reversed(_paths):
    sys.path.insert(0, _p)
for _mname, _mod in list(sys.modules.items()):
    _mfile = getattr(_mod, '__file__', None)
    if isinstance(_mfile, str) and _mfile.startswith('/vfs'):
        del sys.modules[_mname]
importlib.invalidate_caches()
        `);
    }

    return { changed, searchPaths };
}

function syncJediProxyStub(py, proxyCode) {
    const normalized = String(proxyCode || '');
    if (normalized === lastJediProxyCode) return false;
    lastJediProxyCode = normalized;
    if (normalized.trim()) {
        py.FS.mkdirTree(JEDI_PROXY_STUB_DIR);
        py.FS.writeFile(JEDI_PROXY_STUB_FILE, normalized, { encoding: 'utf8' });
    } else {
        try { py.FS.unlink(JEDI_PROXY_STUB_FILE); } catch (_) { }
    }
    return true;
}

const pendingEvents = [];
let isProcessingQueue = false;

function getMessagePriority(type) {
    if (type === 'run') return 0;
    if (type === 'ast_analyze') return 1;
    if (type === 'warmup') return 2;
    return 3; // 'complete'
}

async function drainMessageQueue() {
    if (isProcessingQueue) return;
    isProcessingQueue = true;
    try {
        while (pendingEvents.length > 0) {
            let nextIdx = 0;
            let bestPrio = getMessagePriority(pendingEvents[0]?.data?.type);
            for (let i = 1; i < pendingEvents.length; i++) {
                const prio = getMessagePriority(pendingEvents[i]?.data?.type);
                if (prio < bestPrio) {
                    bestPrio = prio;
                    nextIdx = i;
                }
            }
            const [event] = pendingEvents.splice(nextIdx, 1);
            try {
                await handleMessage(event);
            } catch (err) {
                console.error('Unhandled Pyodide Worker error:', err);
                const id = event?.data?.id;
                const type = event?.data?.type;
                if (id !== undefined && id !== -1) {
                    const fallback =
                        type === 'complete'
                            ? []
                            : type === 'signatures'
                                ? null
                                : type === 'ast_analyze'
                                    ? { syntaxError: err?.message || String(err) }
                                    : {
                                    steps: [],
                                    error: {
                                        type: 'RuntimeError',
                                        message: err?.message || String(err),
                                        line: null,
                                    },
                                };
                    self.postMessage({ id, result: fallback });
                }
            }
        }
    } finally {
        isProcessingQueue = false;
    }
}

self.onmessage = (event) => {
    // Drop older queued autocomplete/signature requests so rapid typing cannot stall runs
    const incomingType = event?.data?.type;
    if (incomingType === 'complete' || incomingType === 'signatures') {
        for (let i = pendingEvents.length - 1; i >= 0; i--) {
            if (pendingEvents[i]?.data?.type === incomingType) {
                const stale = pendingEvents.splice(i, 1)[0];
                if (stale?.data?.id !== undefined) {
                    self.postMessage({
                        id: stale.data.id,
                        result: incomingType === 'complete' ? [] : null,
                    });
                }
            }
        }
    }
    pendingEvents.push(event);
    drainMessageQueue();
};

async function handleMessage(event) {
    const {
        id,
        type,
        proxyCategory,
        pythonCode,
        funcName,
        modelData,
        modelMeta,
        extraArgs,
        rawKwargs,
        simMode,
        userChoices,
        userInputs,
        mutations,
        maxSteps,
        countOnly,
        locale,
        line,
        column,
    } = event.data;

    if (type === 'warmup') {
        try {
            const py = await pyodideReadyPromise;
            await py.runPythonAsync(`
import sys
import json
import inspect
import traceback
import ast
import math
import heapq
from collections import deque, OrderedDict
            `);
            self.postMessage({ id, status: 'ready' });
        } catch (err) {
            console.error('Worker warm-up failed:', err);
        }
        return;
    }

    if (type === 'ast_analyze') {
        try {
            const py = await pyodideReadyPromise;
            py.globals.set('_ast_source', pythonCode || '');
            py.globals.set('_ast_func_name', funcName || '');

            const rawAstJson = await py.runPythonAsync(`
import ast, json

def _analyze_ast(source, target_func):
    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        return json.dumps({"syntaxError": str(e)})

    func_node = None
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and (not target_func or node.name == target_func):
            func_node = node
            break
    root = func_node or tree
    fname = func_node.name if func_node else target_func

    max_loop_depth = 0
    has_halving_loop = False
    has_heapq = False
    has_sort = False
    recursive_calls = 0
    has_memo = False
    has_visited = False
    has_divide_and_conquer = False
    has_two_pointer = False

    if func_node:
        for dec in func_node.decorator_list:
            d_str = ast.unparse(dec) if hasattr(ast, 'unparse') else ''
            if 'cache' in d_str or 'memo' in d_str:
                has_memo = True

    def _is_constant_for_loop(node):
        if not isinstance(node, ast.For):
            return False
        it = node.iter
        if isinstance(it, (ast.Tuple, ast.List, ast.Set)) and len(it.elts) <= 10:
            return True
        if (
            isinstance(it, ast.Call)
            and isinstance(it.func, ast.Name)
            and it.func.id == 'range'
            and len(it.args) == 1
            and isinstance(it.args[0], ast.Constant)
            and isinstance(it.args[0].value, int)
            and it.args[0].value <= 10
        ):
            return True
        return False

    def _arg_is_halved_or_sliced(arg):
        for sub in ast.walk(arg):
            if isinstance(sub, ast.Slice):
                return True
            if isinstance(sub, ast.BinOp) and isinstance(sub.op, (ast.FloorDiv, ast.Div, ast.RShift)):
                return True
            if isinstance(sub, ast.Name) and sub.id.lower() in ('mid', 'half', 'pivot', 'm'):
                return True
        return False

    def visit(node, depth):
        nonlocal max_loop_depth, has_halving_loop, has_heapq, has_sort, recursive_calls, has_memo, has_visited, has_divide_and_conquer, has_two_pointer
        is_loop = isinstance(node, (ast.For, ast.While, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)) and not _is_constant_for_loop(node)
        next_depth = depth + 1 if is_loop else depth
        if next_depth > max_loop_depth:
            max_loop_depth = next_depth

        if is_loop and isinstance(node, ast.While):
            for sub in ast.walk(node):
                if isinstance(sub, ast.AugAssign) and isinstance(sub.op, (ast.FloorDiv, ast.Div, ast.RShift)):
                    has_halving_loop = True
                elif isinstance(sub, ast.BinOp) and isinstance(sub.op, (ast.FloorDiv, ast.RShift)):
                    if isinstance(sub.right, ast.Constant) and sub.right.value in (2, 1):
                        has_halving_loop = True
            if depth >= 1:
                for sub in ast.walk(node):
                    if isinstance(sub, ast.AugAssign) and isinstance(sub.op, (ast.Add, ast.Sub)):
                        if isinstance(sub.target, ast.Name) and sub.target.id.lower() in ('l', 'left', 'r', 'right', 'start', 'lo', 'hi', 'slow', 'fast'):
                            has_two_pointer = True

        if isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                if node.func.id == 'sorted':
                    has_sort = True
                elif fname and node.func.id == fname:
                    recursive_calls += 1
                    if any(_arg_is_halved_or_sliced(a) for a in node.args):
                        has_divide_and_conquer = True
            elif isinstance(node.func, ast.Attribute):
                if node.func.attr == 'sort':
                    has_sort = True
                elif node.func.attr in ('heappush', 'heappop', 'heapify', 'heappushpop', 'heapreplace'):
                    has_heapq = True

        if isinstance(node, ast.Name):
            low = node.id.lower()
            if 'memo' in low or 'cache' in low or 'dp' == low:
                has_memo = True
            if 'visited' in low or 'seen' in low:
                has_visited = True

        for child in ast.iter_child_nodes(node):
            visit(child, next_depth)

    visit(root, 0)
    return json.dumps({
        "maxLoopDepth": max_loop_depth,
        "hasHalvingLoop": has_halving_loop,
        "hasHeapq": has_heapq,
        "hasSort": has_sort,
        "recursiveCalls": recursive_calls,
        "hasMemo": has_memo,
        "hasVisited": has_visited,
        "hasDivideAndConquer": has_divide_and_conquer,
        "hasTwoPointer": has_two_pointer,
        "syntaxError": None,
    })

_analyze_ast(_ast_source, _ast_func_name)
            `);

            py.globals.delete('_ast_source');
            py.globals.delete('_ast_func_name');
            self.postMessage({ id, result: JSON.parse(rawAstJson) });
        } catch (err) {
            self.postMessage({ id, result: { syntaxError: err.message || String(err) } });
        }
        return;
    }

    if (type === 'complete') {
        try {
            const py = await pyodideReadyPromise;
            await ensureJediLoaded(py);

            const { changed: vfsChanged, searchPaths } = await syncVfsPyFiles(
                py,
                event.data.vfsPyFiles,
                event.data.vfsCwd
            );

            let proxyCode = '';
            if (event.data.proxyCode !== null && event.data.proxyCode !== undefined) {
                proxyCode = String(event.data.proxyCode);
            } else if (event.data.proxyPath) {
                try {
                    proxyCode = await getProxyScript(event.data.proxyPath);
                } catch (_) { }
            }
            const proxyChanged = syncJediProxyStub(py, proxyCode);

            const cleanFilePath = event.data.filePath
                ? String(event.data.filePath).replace(/^vfs:\/\//i, '').replace(/^\/+/, '')
                : '';
            const scriptPath = cleanFilePath ? `/vfs/${cleanFilePath}` : '/vfs/__editor_buffer__.py';
            const jediSearchPaths = proxyCode.trim()
                ? [...searchPaths, JEDI_PROXY_STUB_DIR]
                : [...searchPaths];

            py.globals.set('_jedi_user_source', pythonCode || '');
            py.globals.set('_jedi_proxy_code', proxyCode);
            py.globals.set('_jedi_line', line || 1);
            py.globals.set('_jedi_col', column || 0);
            py.globals.set('_jedi_script_path', scriptPath);
            py.globals.set('_jedi_search_paths_json', JSON.stringify(jediSearchPaths));
            py.globals.set('_jedi_clear_cache', Boolean(vfsChanged || proxyChanged));

            let rawCompletions = '[]';
            try {
                rawCompletions = await py.runPythonAsync(`
import ast
import json
import os
import re
import jedi

_COMMON_BUILTINS = frozenset({
    'len', 'range', 'enumerate', 'zip', 'min', 'max', 'sum', 'abs',
    'sorted', 'reversed', 'list', 'dict', 'set', 'tuple', 'str', 'int',
    'float', 'bool', 'print', 'input', 'isinstance', 'any', 'all', 'map',
    'filter', 'next', 'iter', 'type', 'round', 'pow', 'divmod', 'ord',
    'chr', 'id', 'hash', 'super', 'frozenset', 'open',
})

_CORE_KEYWORDS = frozenset({
    'if', 'elif', 'else', 'for', 'while', 'in', 'not', 'and', 'or',
    'return', 'def', 'class', 'break', 'continue', 'pass', 'True',
    'False', 'None', 'import', 'from', 'as', 'with', 'try', 'except',
    'finally', 'raise', 'yield', 'lambda', 'is', 'del', 'global',
    'nonlocal', 'assert',
})

_COMMON_METHODS = frozenset({
    'append', 'pop', 'popleft', 'appendleft', 'extend', 'insert', 'remove',
    'clear', 'copy', 'count', 'index', 'sort', 'reverse', 'add', 'discard',
    'update', 'union', 'intersection', 'difference', 'get', 'items', 'keys',
    'values', 'setdefault', 'split', 'rsplit', 'join', 'strip', 'lstrip',
    'rstrip', 'replace', 'find', 'startswith', 'endswith', 'lower', 'upper',
    'isdigit', 'isalpha', 'format',
})

_EXC_SUFFIXES = ('Error', 'Warning', 'Exception', 'Exit', 'Interrupt')
_EXC_EXACT = frozenset({'BaseException', 'StopIteration', 'StopAsyncIteration', 'GeneratorExit'})

def _extract_user_imports(lines, header_offset):
    imported = set()
    for raw in lines[header_offset:]:
        code = raw.split('#', 1)[0].strip()
        if not code:
            continue
        m_imp = re.match(r'^import\\s+(.+)$', code)
        if m_imp:
            for part in m_imp.group(1).split(','):
                part = part.strip()
                if not part:
                    continue
                if ' as ' in part:
                    imported.add(part.split(' as ', 1)[1].strip())
                else:
                    imported.add(part.split('.', 1)[0].strip())
            continue
        m_from = re.match(r'^from\\s+\\S+\\s+import\\s+(.+)$', code)
        if m_from:
            body = m_from.group(1).strip().strip('()')
            for part in body.split(','):
                part = part.strip()
                if not part or part == '*':
                    continue
                if ' as ' in part:
                    imported.add(part.split(' as ', 1)[1].strip())
                else:
                    imported.add(part)
    return imported

def _is_exception_name(name):
    return name in _EXC_EXACT or name.endswith(_EXC_SUFFIXES)

def _match_rank(name, prefix):
    if not prefix:
        return 0
    if name.startswith(prefix):
        return 0
    low_name = name.lower()
    low_pref = prefix.lower()
    if low_name.startswith(low_pref):
        return 1
    # Word-boundary / snake_case / camelCase match (e.g. "pl" -> "pop_left" or "popLeft")
    boundaries = [low_name[0]]
    for i in range(1, len(name)):
        if name[i - 1] == '_' or (name[i].isupper() and not name[i - 1].isupper()):
            boundaries.append(low_name[i])
    b_idx = 0
    for ch in boundaries:
        if b_idx < len(low_pref) and ch == low_pref[b_idx]:
            b_idx += 1
    if b_idx == len(low_pref):
        return 2
    if f'_{low_pref}' in low_name:
        return 2
    return 3

def _find_proxy_return_class(proxy_code):
    if not proxy_code or not proxy_code.strip():
        return None
    try:
        tree = ast.parse(proxy_code)
    except SyntaxError:
        return None
    defined_classes = {
        n.name for n in tree.body if isinstance(n, ast.ClassDef)
    }
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == 'create_visual_model':
            for sub in ast.walk(node):
                if isinstance(sub, ast.Return) and isinstance(sub.value, ast.Call):
                    if isinstance(sub.value.func, ast.Name) and sub.value.func.id in defined_classes:
                        return sub.value.func.id
    return None

def _inject_proxy_param_annotation(user_code, cursor_line, proxy_class_name):
    if not proxy_class_name or not user_code:
        return user_code, 0
    user_lines = user_code.splitlines(keepends=True)
    patched = False
    for idx, raw_line in enumerate(user_lines):
        lineno = idx + 1
        if lineno >= cursor_line:
            break
        m = re.match(r'^(def\\s+[A-Za-z_]\\w*\\s*\\(\\s*)([A-Za-z_]\\w*)(\\s*(?:,|\\)|=))', raw_line)
        if m:
            pname = m.group(2)
            if pname not in ('self', 'cls') and not pname.startswith('_'):
                user_lines[idx] = (
                    f"{m.group(1)}{pname}: __ss_p.{proxy_class_name}"
                    f"{raw_line[m.end(2):]}"
                )
                patched = True
                break
    if not patched:
        return user_code, 0
    return f"import _ss_proxy_ctx as __ss_p\\n{''.join(user_lines)}", 1

def _get_jedi_completions(user_source, proxy_code, user_line, col, script_path, search_paths_json, clear_cache):
    try:
        if clear_cache:
            try:
                import parso.cache
                parso.cache.parser_cache.clear()
            except Exception:
                pass

        proxy_class = _find_proxy_return_class(proxy_code)
        source, header_offset = _inject_proxy_param_annotation(user_source, user_line, proxy_class)
        line = user_line + header_offset

        lines = source.splitlines()
        cur_line = lines[line - 1] if 1 <= line <= len(lines) else ''
        before = cur_line[:col]
        m_pref = re.search(r'([A-Za-z0-9_]*)$', before)
        prefix = m_pref.group(1) if m_pref else ''
        before_prefix = before[:len(before) - len(prefix)]

        is_dot_access = before_prefix.rstrip().endswith('.')
        is_exc_context = (not is_dot_access) and bool(re.search(r'\\b(?:except|raise)\\b[^:#]*$', before))
        is_module_import = (not is_dot_access) and bool(
            re.match(r'^\\s*import\\s+', before) or re.match(r'^\\s*from\\s+[A-Za-z0-9_.]*$', before)
        )
        is_from_import_member = (not is_dot_access) and bool(re.match(r'^\\s*from\\s+\\S+\\s+import\\s+', before))

        wants_private = prefix.startswith('_')
        wants_dunder = prefix.startswith('__')
        imported_names = _extract_user_imports(lines, header_offset)

        raw_paths = json.loads(search_paths_json) if search_paths_json else []
        valid_paths = [p for p in raw_paths if isinstance(p, str) and os.path.isdir(p)]
        project = jedi.Project(path='/vfs', added_sys_path=valid_paths)
        script = jedi.Script(code=source, path=script_path, project=project)
        completions = script.complete(line=line, column=col, fuzzy=(len(prefix) >= 2))

        script_mod = os.path.splitext(os.path.basename(script_path))[0] if script_path else '__main__'
        local_mods = {'__main__', script_mod}

        scored = []
        for c in completions:
            name = c.name
            if not name or name in ('__ss_p', '_ss_proxy_ctx'):
                continue
            if name.startswith('__'):
                if not wants_dunder:
                    continue
                priv_rank = 2
            elif name.startswith('_'):
                if not wants_private:
                    continue
                priv_rank = 1
            else:
                priv_rank = 0

            ctype = c.type or ''
            try:
                mod_name = c.module_name or ''
            except Exception:
                mod_name = ''
            try:
                in_builtin = bool(c.in_builtin_module())
            except Exception:
                in_builtin = (mod_name == 'builtins')
            try:
                def_line = c.line
            except Exception:
                def_line = None
            try:
                name_syms = c.name_with_symbols or name
            except Exception:
                name_syms = name
            try:
                pref_len = c.get_completion_prefix_length()
            except Exception:
                pref_len = len(prefix)
            if pref_len is None or (len(prefix) >= 2 and pref_len == 0):
                pref_len = len(prefix)

            m_rank = _match_rank(name, prefix)
            is_in_user_mod = mod_name in local_mods
            prox = (2, 0)
            if isinstance(def_line, int) and is_in_user_mod and def_line > header_offset:
                prox = (0, line - def_line) if def_line <= line else (1, def_line - line)

            if is_dot_access:
                if priv_rank > 0:
                    tier = 3 + priv_rank
                    sub = 0
                elif name in _COMMON_METHODS:
                    tier = 0
                    sub = 0
                elif ctype in ('property', 'instance', 'statement', 'param'):
                    tier = 1
                    sub = 0
                elif ctype in ('function', 'class'):
                    tier = 1
                    sub = 1
                else:
                    tier = 2
                    sub = 0
            elif is_module_import:
                tier = 0 if ctype == 'module' else (1 if ctype == 'keyword' else 2)
                sub = 0
            elif is_from_import_member:
                tier = 0 if priv_rank == 0 else 2
                sub = 0 if ctype in ('function', 'class', 'statement', 'instance') else 1
            elif is_exc_context:
                if _is_exception_name(name):
                    tier = 0
                    sub = 0 if is_in_user_mod else 1
                elif is_in_user_mod and (def_line is None or def_line > header_offset):
                    tier = 1
                    sub = 0
                else:
                    tier = 3
                    sub = 0
            else:
                is_kwarg = (ctype == 'param' and name_syms.endswith('='))
                is_user_local = (
                    is_in_user_mod
                    and not in_builtin
                    and (def_line is None or def_line > header_offset)
                )
                if is_kwarg:
                    tier = 0
                    sub = 0
                elif is_user_local and ctype in ('param', 'statement', 'instance'):
                    tier = 0
                    sub = 1
                elif is_user_local and ctype in ('function', 'class', 'property'):
                    tier = 0
                    sub = 2
                elif name in imported_names:
                    tier = 1
                    sub = 0
                elif ctype == 'keyword' and name in _CORE_KEYWORDS:
                    tier = 2
                    sub = 0
                elif in_builtin and name in _COMMON_BUILTINS:
                    tier = 2
                    sub = 1
                elif _is_exception_name(name):
                    tier = 4
                    sub = 0
                elif ctype == 'keyword' or in_builtin:
                    tier = 3
                    sub = 0
                else:
                    tier = 2
                    sub = 2

            is_kwarg_item = (not is_dot_access and ctype == 'param' and name_syms.endswith('='))
            if is_kwarg_item:
                kind_label = 'kwarg'
            elif is_dot_access and ctype == 'function':
                kind_label = 'method'
            elif ctype in ('statement', 'instance'):
                kind_label = 'variable'
            else:
                kind_label = ctype or 'variable'

            sort_key = (m_rank, tier, sub, priv_rank, prox, name.lower(), name)
            scored.append((sort_key, c, name, kind_label, pref_len, is_kwarg_item))

        scored.sort(key=lambda entry: entry[0])

        def _extract_doc_summary(completion_obj, skip_name=''):
            try:
                raw = (completion_obj.docstring(raw=True) or '').strip()
            except Exception:
                return ''
            if not raw:
                return ''
            for para in re.split(r'\\n\\s*\\n', raw):
                clean = ' '.join(para.split())
                if not clean:
                    continue
                if skip_name and re.match(rf'^{re.escape(skip_name)}\\s*\\(.*\\)\\s*$', clean):
                    continue
                return clean[:177] + '...' if len(clean) > 180 else clean
            return ''

        results = []
        seen = set()
        for _, c_obj, name, kind_label, pref_len, is_kwarg_item in scored:
            if name in seen:
                continue
            seen.add(name)

            is_callable = kind_label in ('function', 'method')
            sig_str = ''
            has_params = False
            if is_callable or (kind_label == 'class' and not is_exc_context):
                try:
                    sigs = c_obj.get_signatures()
                    if sigs:
                        p_strs = [p.description.replace('param ', '', 1) for p in sigs[0].params]
                        sig_str = '(' + ', '.join(p_strs) + ')'
                        has_params = len(p_strs) > 0
                    elif is_callable:
                        sig_str = '()'
                except Exception:
                    if is_callable:
                        sig_str = '()'

            doc_summary = '' if kind_label == 'keyword' else _extract_doc_summary(c_obj, name)

            results.append({
                "name": name,
                "type": kind_label,
                "signature": sig_str,
                "docSummary": doc_summary,
                "isCallable": is_callable,
                "hasParams": has_params,
                "isKwarg": is_kwarg_item,
                "prefixLen": pref_len,
            })
            if len(results) >= 40:
                break
        return json.dumps(results)
    except Exception:
        return "[]"

_get_jedi_completions(
    _jedi_user_source,
    _jedi_proxy_code,
    _jedi_line,
    _jedi_col,
    _jedi_script_path,
    _jedi_search_paths_json,
    _jedi_clear_cache
)
                `);
            } finally {
                py.globals.delete('_jedi_user_source');
                py.globals.delete('_jedi_proxy_code');
                py.globals.delete('_jedi_line');
                py.globals.delete('_jedi_col');
                py.globals.delete('_jedi_script_path');
                py.globals.delete('_jedi_search_paths_json');
                py.globals.delete('_jedi_clear_cache');
            }
            self.postMessage({ id, result: JSON.parse(rawCompletions) });
        } catch (err) {
            self.postMessage({ id, result: [] });
        }
        return;
    }

    if (type === 'signatures') {
        try {
            const py = await pyodideReadyPromise;
            await ensureJediLoaded(py);

            const { changed: vfsChanged, searchPaths } = await syncVfsPyFiles(
                py,
                event.data.vfsPyFiles,
                event.data.vfsCwd
            );

            let proxyCode = '';
            if (event.data.proxyCode !== null && event.data.proxyCode !== undefined) {
                proxyCode = String(event.data.proxyCode);
            } else if (event.data.proxyPath) {
                try {
                    proxyCode = await getProxyScript(event.data.proxyPath);
                } catch (_) { }
            }
            const proxyChanged = syncJediProxyStub(py, proxyCode);

            const cleanFilePath = event.data.filePath
                ? String(event.data.filePath).replace(/^vfs:\/\//i, '').replace(/^\/+/, '')
                : '';
            const scriptPath = cleanFilePath ? `/vfs/${cleanFilePath}` : '/vfs/__editor_buffer__.py';
            const jediSearchPaths = proxyCode.trim()
                ? [...searchPaths, JEDI_PROXY_STUB_DIR]
                : [...searchPaths];

            py.globals.set('_sig_user_source', pythonCode || '');
            py.globals.set('_sig_proxy_code', proxyCode);
            py.globals.set('_sig_line', line || 1);
            py.globals.set('_sig_col', column || 0);
            py.globals.set('_sig_script_path', scriptPath);
            py.globals.set('_sig_search_paths_json', JSON.stringify(jediSearchPaths));
            py.globals.set('_sig_clear_cache', Boolean(vfsChanged || proxyChanged));

            let rawSigJson = 'null';
            try {
                rawSigJson = await py.runPythonAsync(`
import ast
import json
import os
import re
import jedi

def _sig_find_proxy_class(proxy_code):
    if not proxy_code or not proxy_code.strip():
        return None
    try:
        tree = ast.parse(proxy_code)
    except SyntaxError:
        return None
    defined = {n.name for n in tree.body if isinstance(n, ast.ClassDef)}
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == 'create_visual_model':
            for sub in ast.walk(node):
                if isinstance(sub, ast.Return) and isinstance(sub.value, ast.Call):
                    if isinstance(sub.value.func, ast.Name) and sub.value.func.id in defined:
                        return sub.value.func.id
    return None

def _sig_inject_proxy(user_code, cursor_line, proxy_cls):
    if not proxy_cls or not user_code:
        return user_code, 0
    lines = user_code.splitlines(keepends=True)
    for idx, raw_line in enumerate(lines):
        if idx + 1 >= cursor_line:
            break
        m = re.match(r'^(def\\s+[A-Za-z_]\\w*\\s*\\(\\s*)([A-Za-z_]\\w*)(\\s*(?:,|\\)|=))', raw_line)
        if m and m.group(2) not in ('self', 'cls') and not m.group(2).startswith('_'):
            lines[idx] = f"{m.group(1)}{m.group(2)}: __ss_p.{proxy_cls}{raw_line[m.end(2):]}"
            return f"import _ss_proxy_ctx as __ss_p\\n{''.join(lines)}", 1
    return user_code, 0

def _get_jedi_signatures(user_source, proxy_code, user_line, col, script_path, search_paths_json, clear_cache):
    try:
        if clear_cache:
            try:
                import parso.cache
                parso.cache.parser_cache.clear()
            except Exception:
                pass
        proxy_cls = _sig_find_proxy_class(proxy_code)
        source, header_offset = _sig_inject_proxy(user_source, user_line, proxy_cls)
        raw_paths = json.loads(search_paths_json) if search_paths_json else []
        valid_paths = [p for p in raw_paths if isinstance(p, str) and os.path.isdir(p)]
        project = jedi.Project(path='/vfs', added_sys_path=valid_paths)
        script = jedi.Script(code=source, path=script_path, project=project)
        sigs = script.get_signatures(line=user_line + header_offset, column=col)
        if not sigs:
            return "null"
        s = sigs[0]
        params = [p.description.replace('param ', '', 1) for p in s.params]
        active_idx = s.index if isinstance(s.index, int) else 0
        raw_doc = ''
        try:
            raw_doc = (s.docstring(raw=True) or '').strip()
        except Exception:
            raw_doc = ''
        doc_summary = ''
        if raw_doc:
            for para in re.split(r'\\n\\s*\\n', raw_doc):
                clean = ' '.join(para.split())
                if clean and not re.match(rf'^{re.escape(s.name)}\\s*\\(.*\\)\\s*$', clean):
                    doc_summary = clean[:157] + '...' if len(clean) > 160 else clean
                    break
        return json.dumps({
            "name": s.name,
            "params": params,
            "activeIndex": active_idx,
            "docSummary": doc_summary,
        })
    except Exception:
        return "null"

_get_jedi_signatures(
    _sig_user_source,
    _sig_proxy_code,
    _sig_line,
    _sig_col,
    _sig_script_path,
    _sig_search_paths_json,
    _sig_clear_cache
)
                `);
            } finally {
                py.globals.delete('_sig_user_source');
                py.globals.delete('_sig_proxy_code');
                py.globals.delete('_sig_line');
                py.globals.delete('_sig_col');
                py.globals.delete('_sig_script_path');
                py.globals.delete('_sig_search_paths_json');
                py.globals.delete('_sig_clear_cache');
            }
            self.postMessage({ id, result: JSON.parse(rawSigJson) });
        } catch (err) {
            self.postMessage({ id, result: null });
        }
        return;
    }

    if (type === 'run') {
        try {
            const category = toSnakeCase(proxyCategory);
            const [py, tracerScript, dsProxyCode] = await Promise.all([
                pyodideReadyPromise,
                getTracerScript(),
                event.data.proxyCode !== null && event.data.proxyCode !== undefined
                    ? Promise.resolve(event.data.proxyCode)
                    : getProxyScript(event.data.proxyPath),
            ]);

            await syncVfsPyFiles(py, event.data.vfsPyFiles, event.data.vfsCwd);

            py.globals.set('_user_code', pythonCode);
            py.globals.set('_func_name', funcName);
            py.globals.set('_proxy_category', category);
            py.globals.set('_proxy_code', dsProxyCode);
            py.globals.set('_has_model_data', modelData !== undefined);
            py.globals.set('_model_payload_json', JSON.stringify(modelData ?? null));
            py.globals.set('_model_meta_json', JSON.stringify(modelMeta || {}));
            py.globals.set('_extra_args_json', JSON.stringify(extraArgs || []));
            py.globals.set('_raw_kwargs_json', JSON.stringify(rawKwargs || {}));
            py.globals.set('_sim_mode', simMode || 'auto');
            py.globals.set('_user_choices_json', JSON.stringify(userChoices || []));
            py.globals.set('_user_inputs_json', JSON.stringify(userInputs || []));
            py.globals.set('_mutations_json', JSON.stringify(mutations || []));
            py.globals.set('_MAX_STEPS', maxSteps || 9999);
            py.globals.set('_count_only', Boolean(countOnly));
            py.globals.set('_locale', locale || 'en');

            await py.runPythonAsync(`
import io, sys
_ss_orig_stderr = sys.stderr
class _NullStream:
    def write(self, s):
        return len(s) if isinstance(s, str) else 0
    def flush(self):
        pass
_ss_stderr_buf = _NullStream() if _count_only else io.StringIO()
sys.stderr = _ss_stderr_buf
            `);
            let rawJson;
            let capturedStderr = '';
            try {
                rawJson = await py.runPythonAsync(tracerScript);
            } finally {
                capturedStderr = await py.runPythonAsync(`
_ss_err_out = '' if globals().get('_count_only') else (
    _ss_stderr_buf.getvalue() if '_ss_stderr_buf' in globals() and hasattr(_ss_stderr_buf, 'getvalue') else ''
)
if '_ss_orig_stderr' in globals():
    sys.stderr = _ss_orig_stderr
for _gname in (
    '_trace_steps', '_pending_steps', '_stdout_buffer', '_stdout_emitted_idx',
    '_entry_frame', '_unwinding_frames', '_suspended_gen_frames',
    '_exhausted_loop_vars_by_frame', '_yield_offsets_cache', '_frame_uid_map',
    '_next_frame_uid', '_visual_model', '_payload', '_ns', '_proxy_ns', '_return_val',
    '_user_code', '_proxy_code', '_has_model_data', '_has_custom_proxy',
    '_model_payload_json', '_model_meta_json', '_model_meta', '_extra_args_json',
    '_raw_kwargs_json', '_user_choices_json', '_user_inputs_json', '_user_choices',
    '_user_inputs', '_mutations_json', '_raw_mutations', '_mutations_by_step', '_mutation_warnings',
    '_patched_originals', '_code_lines', '_line_occurrences', '_loop_targets',
    '_assign_targets', '_while_lines', '_top_level_funcs', '_error_info',
    '_last_executed_line', '_step_count', '_first_param', '_count_only', '_sim_mode',
    '_locale', '_proxy_category', '_MAX_STEPS', '_func_name', 'create_visual_model',
    '_fn', '_sig_params', '_fn_params', '_eval_args', '_eval_kwargs',
    '_vfs_search_paths', '_ss_stderr_buf', '_ss_orig_stderr'
):
    globals().pop(_gname, None)
_ss_err_out
                `);
            }
            const parsedResult = JSON.parse(rawJson);
            if (capturedStderr && !parsedResult.stderr) {
                parsedResult.stderr = capturedStderr;
            }
            self.postMessage({ id, result: parsedResult });

        } catch (fatalErr) {
            console.error('Worker Execution Fatal Error:', fatalErr);

            self.postMessage({
                id,
                result: {
                    steps: [],
                    error: {
                        type: 'RuntimeError',
                        message: fatalErr.message || String(fatalErr),
                        i18nKey: fatalErr.i18nKey || null,
                        i18nParams: fatalErr.i18nParams || null,
                        line: null,
                    },
                },
            });
        }
    }
}