/**
 * FILE: content/plugins/python/tle-workbench.js
 * PURPOSE:
 *   Python Plugin workbench module:
 *     - Quick Run & Jedi Intellisense for `.py` files in the Editor
 *     - Fast TLE Check & Empirical Big-O Time Complexity Analyzer
 *     - Universal Testcase Generator modal backed by `type: "generator"` files in My Files
 *     - `#tc=` shareable generator link route
 */

import { tracePythonCode } from './pyodide-runner.js';
import {
  ensurePythonTabSavedBeforeRun,
  extractTopLevelPythonFuncName,
  startPanePyodideProgress,
  runStandalonePythonTab,
} from './python-language.js';
import {
  isAutoSaveEnabled,
  scheduleFileAutoSave,
  cancelFileAutoSave,
  registerAutoSaveFlusher,
} from '@core/userdata-bridge.js';
import { analyzePythonTimeComplexity } from './complexity-analyzer.js';
import {
  BUILTIN_GENERATORS,
  CUSTOM_PROFILE_SUFFIX,
  CUSTOM_PROFILE_TEMPLATE,
  SIZE_MODIFIERS,
  loadBuiltinGenerators,
  getFirstGenerator,
  buildUniversalProfile,
  listVfsComplexityProfiles,
  inspectArgs,
  getDefaultConfigForPlugin,
  mergePluginConfigDefaults,
  getDefaultBindingOptions,
} from './complexity-generators/index.js';

const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const sameId = (a, b) => a != null && b != null && String(a) === String(b);

export function mountPythonWorkbench(ctx, { jediPythonHint = null, complexityPlot = null } = {}) {
  const { appState, api, explorerRegistry } = ctx;
  const {
    tr,
    showToast,
    canUseFeature,
    sharedFloatingWindow,
    setFloatingWindowTitle,
    isVirtualPath,
    readVirtualFileText,
    importVirtualJsModule,
    compressToUrlToken,
    decompressFromUrlToken,
  } = api;
  const GENERATOR_FILE_TYPE = 'generator';
  const {
    VFS_PATHS,
    normalizeVfsPath,
    getBaseName,
    exists,
    readJsonFile,
    writeFile,
    writeJsonFile,
    getUniqueFilePath,
    openExplorerFilePicker,
    openExplorerSaveDialog,
    requestExplorerRefresh,
  } = explorerRegistry;

  const stateViewPane = document.getElementById('stateViewPane');
  let activePyProgressCleanup = null;

  function beginStatePaneProgress(runningLabel) {
    activePyProgressCleanup?.();
    const stop = startPanePyodideProgress(stateViewPane, runningLabel);
    const wrapped = () => {
      stop();
      if (activePyProgressCleanup === wrapped) activePyProgressCleanup = null;
    };
    activePyProgressCleanup = wrapped;
    return wrapped;
  }

  ctx.onDispose?.(() => {
    activePyProgressCleanup?.();
  });

  function getActivePythonLiveCode() {
    const activeTab = api.getActiveEditorTab();
    if (!activeTab || activeTab.ext !== '.py') return null;
    return appState.hooks.editorTabs?.getTabLiveText(activeTab) ?? null;
  }

  // --- Blender-Style Sidebar Sections (Run & Complexity/TLE) ---
  const btnRunPlayground = document.createElement('button');
  btnRunPlayground.type = 'button';
  btnRunPlayground.className = 'vscode-btn-primary npanel-action-btn';
  btnRunPlayground.title = tr('workspace.runPlaygroundCode', 'Run Python File (Ctrl+Enter)');
  btnRunPlayground.innerHTML = `<img src="images/run.png" alt="" class="npanel-btn-icon" /><span>${escHtml(tr('editor.runPythonFile', 'Run Python File'))}</span>`;

  const runHintEl = document.createElement('p');
  runHintEl.className = 'npanel-hint';

  ctx.registerSidebarSection({
    id: 'python-run',
    title: tr('plugins.pythonRunSection', 'Quick Run'),
    icon: 'images/run.png',
    order: 10,
    mount(bodyEl) {
      bodyEl.append(btnRunPlayground, runHintEl);
    },
  });

  const btnCheckTle = document.createElement('button');
  btnCheckTle.type = 'button';
  btnCheckTle.className = 'vscode-btn-secondary npanel-action-btn';
  btnCheckTle.title = tr('workspace.checkTle', 'Check TLE & Time Complexity');
  btnCheckTle.innerHTML = `<img src="images/tle.png" alt="" class="npanel-btn-icon" /><span>${escHtml(tr('workspace.checkTle', 'Check TLE & Time Complexity'))}</span>`;

  const complexityMenuBtn = document.createElement('button');
  complexityMenuBtn.type = 'button';
  complexityMenuBtn.className = 'vscode-btn-secondary npanel-action-btn';
  complexityMenuBtn.innerHTML = `<img src="images/rgen.png" alt="" class="npanel-btn-icon" /><span>${escHtml(tr('sim.complexityInputAria', 'Testcase Generator'))}</span>`;

  const tleHintEl = document.createElement('p');
  tleHintEl.className = 'npanel-hint';

  ctx.registerSidebarSection({
    id: 'python-complexity',
    title: tr('plugins.pythonComplexitySection', 'Complexity & TLE'),
    icon: 'images/tle.png',
    order: 20,
    mount(bodyEl) {
      bodyEl.append(btnCheckTle, complexityMenuBtn, tleHintEl);
    },
  });

  // --- Generator State ---
  const complexityGenState = {
    mode: 'builtin',
    vfsPath: '',
    seed: 42,
    numCases: 5,
    tleLimit: 1000000,
    globals: { n: { value: 10, min: 1, max: 1000000 } },
    args: [],
    nextArgId: 1,
    selectedPluginId: '',
  };

  let activeGeneratorFilePath = null;
  let lastSavedGenFingerprint = null;

  function allocateArgId() {
    return complexityGenState.nextArgId++;
  }

  function saveActiveGeneratorSilent() {
    if (!activeGeneratorFilePath || !exists(activeGeneratorFilePath)) return false;
    const snapshot = serializeGeneratorSettings();
    const res = writeJsonFile(activeGeneratorFilePath, snapshot, {
      source: 'app',
      persist: true,
      immediate: true,
    });
    if (res.ok) {
      lastSavedGenFingerprint = JSON.stringify(snapshot);
      syncGeneratorButtonUI();
      const banner = sharedFloatingWindow.body?.querySelector('#fw-gen-unsaved-banner');
      if (banner) banner.style.display = 'none';
      return true;
    }
    return false;
  }

  const genAutoSaveKey = `generator:${ctx.pluginKey || 'python'}`;

  function scheduleGeneratorAutoSave() {
    if (!activeGeneratorFilePath || !exists(activeGeneratorFilePath) || !hasUnsavedGenerator()) {
      cancelFileAutoSave(genAutoSaveKey);
      return;
    }
    if (!isAutoSaveEnabled()) return;
    scheduleFileAutoSave(genAutoSaveKey, () => saveActiveGeneratorSilent());
  }

  const unregisterGenFlusher = registerAutoSaveFlusher(genAutoSaveKey, () => {
    if (activeGeneratorFilePath && exists(activeGeneratorFilePath) && hasUnsavedGenerator()) {
      saveActiveGeneratorSilent();
    }
  });
  ctx.onDispose?.(() => {
    cancelFileAutoSave(genAutoSaveKey);
    unregisterGenFlusher();
  });

  function createDefaultGeneratorPayload() {
    return {
      type: GENERATOR_FILE_TYPE,
      version: 1,
      seed: 42,
      numCases: 5,
      tleLimit: 1000000,
      globals: { n: { value: 10, min: 1, max: 1000000 } },
      args: [],
    };
  }

  function serializeGeneratorSettings(state = complexityGenState) {
    return {
      type: GENERATOR_FILE_TYPE,
      version: 1,
      seed: Number(state.seed) || 0,
      numCases: Math.max(1, Number(state.numCases) || 1),
      tleLimit: Number(state.tleLimit) || 1000000,
      globals: structuredClone(state.globals || { n: { value: 10, min: 1, max: 1000000 } }),
      args: (state.args || []).map(({ id, name, pluginId, config, binding, relation }) => ({
        id,
        name: String(name || ''),
        pluginId,
        config: structuredClone(config || {}),
        ...(binding ? { binding: structuredClone(binding) } : {}),
        ...(!binding && relation ? { relation: structuredClone(relation) } : {}),
      })),
    };
  }

  const DEFAULT_GEN_FINGERPRINT = JSON.stringify(serializeGeneratorSettings());

  function hasUnsavedGenerator() {
    if (complexityGenState.mode === 'vfs' && complexityGenState.vfsPath) return false;
    const currentFp = JSON.stringify(serializeGeneratorSettings());
    if (activeGeneratorFilePath && lastSavedGenFingerprint) return currentFp !== lastSavedGenFingerprint;
    return currentFp !== DEFAULT_GEN_FINGERPRINT;
  }

  function syncGeneratorButtonUI() {
    const unsaved = hasUnsavedGenerator();
    let activeLabel;
    if (complexityGenState.mode === 'vfs' && complexityGenState.vfsPath) {
      activeLabel =
        complexityGenState.vfsPath.split('/').pop()?.replace(CUSTOM_PROFILE_SUFFIX, '') ||
        tr('tgen.customFallback', 'Custom');
    } else if (activeGeneratorFilePath) {
      activeLabel = getBaseName(activeGeneratorFilePath).replace(/\.json$/i, '');
    } else {
      activeLabel =
        complexityGenState.args.map((a) => a.name).join(', ') ||
        tr('sim.complexityInputAria', 'Testcase Generator');
    }
    const tooltip = `${tr('sim.complexityInputTitle', 'Testcase Generator')} (${activeLabel}${unsaved ? ` • ${tr('common.unsaved', 'Unsaved')}` : ''})`;
    complexityMenuBtn.title = tooltip;
    complexityMenuBtn.setAttribute('aria-label', tooltip);

    let dot = complexityMenuBtn.querySelector('.tgen-unsaved-dot');
    if (unsaved) {
      if (!dot) {
        dot = document.createElement('span');
        dot.className = 'tgen-unsaved-dot';
        dot.style.cssText =
          'position:absolute;top:2px;right:2px;width:7px;height:7px;border-radius:50%;background:#f59e0b;pointer-events:none;';
        complexityMenuBtn.appendChild(dot);
      }
    } else if (dot) {
      dot.remove();
    }
  }

  function applySettingsToGenState(settings, { filePath = null } = {}) {
    if (!settings || typeof settings !== 'object') return;
    complexityGenState.mode = 'builtin';
    complexityGenState.vfsPath = '';
    complexityGenState.seed = typeof settings.seed === 'number' ? settings.seed : 42;
    complexityGenState.numCases = typeof settings.numCases === 'number' ? Math.max(1, settings.numCases) : 5;
    complexityGenState.tleLimit = typeof settings.tleLimit === 'number' ? settings.tleLimit : 1000000;
    complexityGenState.globals =
      settings.globals && typeof settings.globals === 'object' && Object.keys(settings.globals).length > 0
        ? structuredClone(settings.globals)
        : { n: { value: 10, min: 1, max: 1000000 } };

    let maxNumericId = 0;
    const rawArgs = Array.isArray(settings.args) ? settings.args : [];
    for (const a of rawArgs) {
      if (a && a.id != null) {
        const num = Number(String(a.id).replace(/^\D+/, ''));
        if (Number.isFinite(num) && num > maxNumericId) maxNumericId = num;
      }
    }
    complexityGenState.nextArgId = maxNumericId + 1;

    let legacyCounter = 1;
    complexityGenState.args = rawArgs
      .filter((a) => a && BUILTIN_GENERATORS[a.pluginId])
      .map((a) => {
        const plugin = BUILTIN_GENERATORS[a.pluginId];
        const id = a.id != null ? a.id : legacyCounter++;
        const numericId = Number(String(id).replace(/^\D+/, ''));
        if (Number.isFinite(numericId) && numericId >= complexityGenState.nextArgId) {
          complexityGenState.nextArgId = numericId + 1;
        }
        return {
          id,
          name: String(a.name || `arg${id}`),
          pluginId: a.pluginId,
          config: mergePluginConfigDefaults(plugin, a.config, complexityGenState.globals),
          ...(a.binding ? { binding: structuredClone(a.binding) } : {}),
          ...(!a.binding && a.relation ? { relation: structuredClone(a.relation) } : {}),
        };
      });

    activeGeneratorFilePath = filePath ? normalizeVfsPath(filePath) : null;
    lastSavedGenFingerprint = activeGeneratorFilePath ? JSON.stringify(serializeGeneratorSettings()) : null;
    syncGeneratorButtonUI();
  }

  function resetGeneratorToBlank() {
    cancelFileAutoSave(genAutoSaveKey);
    activeGeneratorFilePath = null;
    lastSavedGenFingerprint = null;
    complexityGenState.mode = 'builtin';
    complexityGenState.vfsPath = '';
    complexityGenState.seed = 42;
    complexityGenState.numCases = 5;
    complexityGenState.tleLimit = 1000000;
    complexityGenState.globals = { n: { value: 10, min: 1, max: 1000000 } };
    complexityGenState.args = [];
    complexityGenState.nextArgId = 1;
    syncGeneratorButtonUI();
  }

  function addUniversalArg(pluginId, customName = null) {
    const plugin = BUILTIN_GENERATORS[pluginId] || getFirstGenerator();
    if (!plugin) return;
    const config = getDefaultConfigForPlugin(plugin, complexityGenState.globals);
    complexityGenState.args.push({
      id: allocateArgId(),
      name: customName || `arg${complexityGenState.args.length + 1}`,
      pluginId: plugin.id,
      config,
    });
  }

  function cleanupReferencesToDeletedArg(deletedId) {
    const fallbackGlobal = Object.keys(complexityGenState.globals)[0] || 'n';
    const prefix = `${deletedId}:`;
    for (const a of complexityGenState.args) {
      if (a.binding && sameId(a.binding.sourceArgId, deletedId)) delete a.binding;
      if (a.relation && sameId(a.relation.sourceArgId, deletedId)) delete a.relation;
      for (const v of Object.values(a.config || {})) {
        if (v && typeof v === 'object' && v.mode === 'arg' && String(v.argRef || '').startsWith(prefix)) {
          v.mode = 'exact';
          v.ref = fallbackGlobal;
          delete v.argRef;
          delete v.modifier;
        }
      }
    }
  }

  async function pickGeneratorFileViaExplorer() {
    return openExplorerFilePicker({
      title: tr('tgen.openDialogTitle', 'Open Testcase Generator File'),
      allowedTypes: [GENERATOR_FILE_TYPE],
      initialPath: VFS_PATHS.ROOT,
      allowCreateNew: {
        defaultName: 'generator.json',
        createContent: () => createDefaultGeneratorPayload(),
      },
    });
  }

  async function saveGeneratorFileAs(settingsObj, suggestedName = 'generator.json', currentPath = null) {
    const clean =
      String(suggestedName || 'generator')
        .trim()
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\.json$/i, '') || 'generator';
    const initialPath =
      currentPath && currentPath.includes('/')
        ? currentPath.slice(0, currentPath.lastIndexOf('/'))
        : VFS_PATHS.ROOT;

    const targetPath = await openExplorerSaveDialog({
      title: tr('tgen.saveAsDialogTitle', 'Save Generator As'),
      defaultFileName: `${clean}.json`,
      initialPath,
      requiredExt: '.json',
    });
    if (!targetPath) return null;

    const payload = {
      ...createDefaultGeneratorPayload(),
      ...(settingsObj && typeof settingsObj === 'object' ? settingsObj : {}),
      type: GENERATOR_FILE_TYPE,
      updatedAt: new Date().toISOString(),
    };
    const res = writeJsonFile(targetPath, payload, { source: 'app', persist: true, immediate: true });
    if (!res.ok) return null;
    requestExplorerRefresh();
    return targetPath;
  }

  async function createCustomComplexityProfileInMyFiles() {
    const filePath = getUniqueFilePath(VFS_PATHS.ROOT, `custom_generator${CUSTOM_PROFILE_SUFFIX}`);
    writeFile(filePath, CUSTOM_PROFILE_TEMPLATE, { isBinary: false, source: 'user', persist: true, immediate: true });
    api.openEditorTab({ path: filePath, title: getBaseName(filePath), isVfs: true, isReadOnly: false });
    requestExplorerRefresh();
    showToast(
      tr('sim.complexityCustomCreated', 'Created custom generator "{file}"', { file: getBaseName(filePath) }),
      'success'
    );
  }

  // --- Universal Testcase Generator Modal ---
  async function openComplexityGeneratorMenu() {
    await loadBuiltinGenerators();
    const renderBody = () => {
      const prevScrollTop = sharedFloatingWindow.body?.querySelector('.tgen-scroll-body')?.scrollTop || 0;
      const plugins = Object.values(BUILTIN_GENERATORS);
      const globalKeys = Object.keys(complexityGenState.globals);

      // Ensure every argument has merged defaults before inspection/rendering
      for (const a of complexityGenState.args) {
        const p = BUILTIN_GENERATORS[a.pluginId];
        if (p) a.config = mergePluginConfigDefaults(p, a.config, complexityGenState.globals);
      }

      const inspections = inspectArgs(complexityGenState.args, BUILTIN_GENERATORS, complexityGenState.globals);
      const previewProf = buildUniversalProfile(complexityGenState);
      const sigText = `def fn(${complexityGenState.args.map((a) => a.name).join(', ')})`;
      const formatHintText = previewProf.formatHint || '';
      const tleLogVal = Math.log10(Math.max(10000, Math.min(10000000, complexityGenState.tleLimit || 1000000)));

      const humanizeId = (raw) => String(raw || '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      const getPluginLabel = (plugin) => tr(`tgen.plugin.${plugin.id}`, plugin.name || humanizeId(plugin.id));
      const getFieldLabel = (plugin, f) => tr(`tgen.field.${plugin.id}.${f.key}`, f.label || humanizeId(f.key));
      const getOptionLabel = (plugin, f, opt) =>
        tr(`tgen.opt.${plugin.id}.${f.key}.${opt}`, f.optionLabels?.[opt] || humanizeId(opt));
      const getBoundModeLabel = (mode) =>
        ({
          exact: tr('tgen.boundMode.exact', 'Exact (Global)'),
          max: tr('tgen.boundMode.max', 'Up to Max (Global)'),
          fixed: tr('tgen.boundMode.fixed', 'Fixed Value'),
          arg: tr('tgen.boundMode.arg', 'From Upstream Param'),
        }[mode] || humanizeId(mode));

      const getOptionDescription = (plugin, f, v, availableSizeRefs = []) => {
        if (f.type === 'bound') {
          if (v.mode === 'fixed') {
            return tr('tgen.desc.boundFixed', 'Always uses the fixed constant {val}.', { val: v.fixed });
          }
          if (v.mode === 'arg') {
            const matchedRef = availableSizeRefs.find((sr) => sr.ref === v.argRef);
            const modObj = SIZE_MODIFIERS.find((m) => m.id === (v.modifier || 'exact'));
            if (!matchedRef) {
              return tr('tgen.desc.boundArgMissing', 'Referenced upstream size is currently unavailable.');
            }
            return tr('tgen.desc.boundArg', 'Derived from {ref} ({mod}).', {
              ref: matchedRef.label,
              mod: modObj?.label || 'Exact',
            });
          }
          const gVal = complexityGenState.globals[v.ref]?.value ?? 0;
          if (v.mode === 'max') {
            return tr('tgen.desc.boundMax', 'Picks a random size from 1 up to global "{var}" (currently {val}).', {
              var: v.ref,
              val: gVal,
            });
          }
          return tr('tgen.desc.boundExact', 'Always equals global "{var}" (currently {val}).', {
            var: v.ref,
            val: gVal,
          });
        }
        if (f.type === 'select') {
          return tr(
            `tgen.optDesc.${plugin.id}.${f.key}.${v}`,
            f.optionDescriptions?.[v] ||
              f.description ||
              tr('tgen.desc.usesOption', 'Uses "{option}".', { option: getOptionLabel(plugin, f, v) })
          );
        }
        if (f.type === 'boolean') {
          return v
            ? tr(`tgen.boolOn.${plugin.id}.${f.key}`, f.onDescription || f.description || tr('tgen.desc.enabled', 'Enabled.'))
            : tr(`tgen.boolOff.${plugin.id}.${f.key}`, f.offDescription || f.description || tr('tgen.desc.disabled', 'Disabled.'));
        }
        if (f.type === 'text') {
          return tr(
            `tgen.fieldDesc.${plugin.id}.${f.key}`,
            f.description || tr('tgen.desc.textValue', 'Text value for {field}.', { field: getFieldLabel(plugin, f) })
          );
        }
        if (v && typeof v === 'object' && v.__varRef) {
          const gVal = complexityGenState.globals[v.__varRef]?.value ?? 0;
          return tr('tgen.desc.numVarRef', 'Uses global "{var}" (currently {val}).', { var: v.__varRef, val: gVal });
        }
        const baseDesc = tr(`tgen.fieldDesc.${plugin.id}.${f.key}`, f.description || '');
        return baseDesc
          ? tr('tgen.desc.fixedWithDesc', 'Fixed at {val}. {desc}', { val: v, desc: baseDesc })
          : tr('tgen.desc.fixedNum', 'Always uses the fixed number {val}.', { val: v });
      };

      const CP_SLIDER_STOPS = [1, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];
      const SLIDER_STEPS = 1000;
      const getGlobalStops = (min, max) => [min, ...CP_SLIDER_STOPS.filter((s) => s > min && s < max), ...(max > min ? [max] : [])];
      const roundNiceCp = (val, segSpan) => {
        if (segSpan <= 20) return Math.round(val);
        if (segSpan <= 100) return Math.round(val / 5) * 5;
        if (segSpan <= 500) return Math.round(val / 10) * 10;
        if (segSpan <= 2000) return Math.round(val / 50) * 50;
        if (segSpan <= 10000) return Math.round(val / 100) * 100;
        if (segSpan <= 100000) return Math.round(val / 1000) * 1000;
        return Math.round(val / 10000) * 10000;
      };
      const sliderPosToGlobalVal = (pos, min, max) => {
        if (max <= min) return min;
        if (max - min <= 200) return Math.round(min + (pos / SLIDER_STEPS) * (max - min));
        const stops = getGlobalStops(min, max);
        const scaled = (pos / SLIDER_STEPS) * (stops.length - 1);
        const idx = Math.min(stops.length - 2, Math.floor(scaled));
        const frac = scaled - idx;
        if (frac < 0.04) return stops[idx];
        if (frac > 0.96) return stops[idx + 1];
        return Math.max(
          min,
          Math.min(max, roundNiceCp(stops[idx] + frac * (stops[idx + 1] - stops[idx]), stops[idx + 1] - stops[idx]))
        );
      };
      const globalValToSliderPos = (val, min, max) => {
        if (max <= min) return 0;
        const clamped = Math.max(min, Math.min(max, val));
        if (max - min <= 200) return Math.round(((clamped - min) / (max - min)) * SLIDER_STEPS);
        const stops = getGlobalStops(min, max);
        for (let i = 0; i < stops.length - 1; i++) {
          if (clamped <= stops[i + 1]) {
            const frac = (clamped - stops[i]) / Math.max(1, stops[i + 1] - stops[i]);
            return Math.round(((i + frac) / (stops.length - 1)) * SLIDER_STEPS);
          }
        }
        return SLIDER_STEPS;
      };

      const globalsHtml = Object.entries(complexityGenState.globals)
        .map(
          ([k, g]) => `
          <div class="tgen-global-row">
            <span class="tgen-global-name">${escHtml(k)} =</span>
            <input type="number" class="param-input-field fw-g-num" data-gkey="${escHtml(k)}" min="${g.min}" max="${g.max}" value="${g.value}" />
            <input type="range" class="vscode-slider fw-g-slider" data-gkey="${escHtml(k)}" min="0" max="${SLIDER_STEPS}" step="1" value="${globalValToSliderPos(g.value, g.min, g.max)}" />
            ${globalKeys.length > 1 ? `<button type="button" class="vscode-btn-secondary tgen-icon-btn fw-g-del" data-gkey="${escHtml(k)}">×</button>` : '<span></span>'}
          </div>`
        )
        .join('');

      if (!complexityGenState.selectedPluginId || !BUILTIN_GENERATORS[complexityGenState.selectedPluginId]) {
        complexityGenState.selectedPluginId = plugins[0]?.id || '';
      }
      const pluginRadiosHtml = plugins
        .map((p) => {
          const checked = complexityGenState.selectedPluginId === p.id;
          return `<label class="tgen-plugin-radio-option${checked ? ' is-selected' : ''}"><input type="radio" name="fw-arg-add-radio" class="fw-arg-add-radio" value="${escHtml(p.id)}" ${checked ? 'checked' : ''} /><span>${escHtml(getPluginLabel(p))}</span></label>`;
        })
        .join('');

      const argsHtml =
        inspections.length === 0
          ? `<div class="tgen-empty-args">${escHtml(tr('tgen.noArgsYet', 'No arguments configured yet. Select a parameter type above and click + Add.'))}</div>`
          : inspections
              .map((info, argIdx) => {
                const {
                  arg,
                  plugin,
                  availableBindings,
                  availableSizeRefs,
                  activeBinding,
                  bindingOptions,
                  bindingOptionsSchema,
                  bindingError,
                  boundFieldErrors,
                  visibleFields,
                } = info;
                if (!plugin) return '';

                const activeBindKey = activeBinding ? activeBinding.key : '';
                const showBindSelector = availableBindings.length > 0 || Boolean(bindingError);

                const bindingSelectHtml = showBindSelector
                  ? `<div class="tgen-field tgen-arg-binding-wrap">
                      <span class="tgen-field-label">${escHtml(tr('tgen.constraintRelation', 'Dependency / Relation'))}</span>
                      <select class="param-input-field fw-arg-binding" data-aid="${escHtml(arg.id)}">
                        <option value="">${escHtml(tr('tgen.independent', 'Independent'))}</option>
                        ${availableBindings
                          .map(
                            (b) =>
                              `<option value="${escHtml(b.key)}" ${activeBindKey === b.key ? 'selected' : ''}>${escHtml(b.label)}</option>`
                          )
                          .join('')}
                      </select>
                      ${
                        activeBinding?.description
                          ? `<span class="tgen-field-desc">${escHtml(activeBinding.description)}</span>`
                          : ''
                      }
                    </div>`
                  : '';

                const bindingErrorHtml = bindingError
                  ? `<div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.4rem 0.6rem;margin-bottom:0.45rem;border-radius:0.25rem;border:1px solid #ef4444;background:color-mix(in srgb, #ef4444 12%, var(--bg-elevated));font-size:0.76rem;color:#fca5a5;">
                      <span>${escHtml(bindingError.message)}</span>
                      <button type="button" class="vscode-btn-secondary fw-arg-binding-clear" data-aid="${escHtml(arg.id)}" style="padding:0.12rem 0.45rem;min-height:1.4rem;font-size:0.72rem;">${escHtml(tr('tgen.resetBindingBtn', 'Reset'))}</button>
                    </div>`
                  : '';

                const bindingOptsHtml =
                  activeBinding && bindingOptionsSchema.length > 0
                    ? `<div class="tgen-fields-grid" style="margin-bottom: 0.45rem;">${bindingOptionsSchema
                        .map((bf) => {
                          const curVal = bindingOptions[bf.key] ?? bf.default;
                          const desc = bf.optionDescriptions?.[curVal] || bf.description || '';
                          if (bf.type === 'select') {
                            const opts = (bf.options || [])
                              .map(
                                (o) =>
                                  `<option value="${escHtml(o)}" ${curVal === o ? 'selected' : ''}>${escHtml(bf.optionLabels?.[o] || humanizeId(o))}</option>`
                              )
                              .join('');
                            return `<label class="tgen-field"><span class="tgen-field-label">${escHtml(bf.label)}</span><select class="param-input-field fw-arg-bind-opt" data-aid="${escHtml(arg.id)}" data-bkey="${escHtml(bf.key)}">${opts}</select>${desc ? `<span class="tgen-field-desc">${escHtml(desc)}</span>` : ''}</label>`;
                          }
                          if (bf.type === 'boolean') {
                            return `<div class="tgen-field"><label class="tgen-field-check"><input type="checkbox" class="filter-checkbox fw-arg-bind-opt" data-aid="${escHtml(arg.id)}" data-bkey="${escHtml(bf.key)}" ${curVal ? 'checked' : ''} /><span>${escHtml(bf.label)}</span></label>${desc ? `<span class="tgen-field-desc">${escHtml(desc)}</span>` : ''}</div>`;
                          }
                          return `<label class="tgen-field"><span class="tgen-field-label">${escHtml(bf.label)}</span><input type="number" class="param-input-field fw-arg-bind-opt" data-aid="${escHtml(arg.id)}" data-bkey="${escHtml(bf.key)}" value="${escHtml(curVal)}" />${desc ? `<span class="tgen-field-desc">${escHtml(desc)}</span>` : ''}</label>`;
                        })
                        .join('')}</div>`
                    : '';

                const fieldsHtml = visibleFields
                  .map((f) => {
                    const v = arg.config[f.key];
                    const labelText = getFieldLabel(plugin, f);
                    const fieldErr = boundFieldErrors[f.key];
                    const descHtml = `<span class="tgen-field-desc" data-desc-aid="${escHtml(arg.id)}" data-desc-fkey="${escHtml(f.key)}"${fieldErr ? ' style="color:#fca5a5;"' : ''}>${escHtml(fieldErr ? fieldErr.message : getOptionDescription(plugin, f, v, availableSizeRefs))}</span>`;

                    if (f.type === 'bound') {
                      const boundModes = [
                        'exact',
                        'max',
                        'fixed',
                        ...(availableSizeRefs.length > 0 || v.mode === 'arg' ? ['arg'] : []),
                      ];
                      const modeOpts = boundModes
                        .map(
                          (m) =>
                            `<option value="${m}" ${v.mode === m ? 'selected' : ''}>${escHtml(getBoundModeLabel(m))}</option>`
                        )
                        .join('');
                      const refOpts = globalKeys
                        .map(
                          (gk) =>
                            `<option value="${escHtml(gk)}" ${v.ref === gk ? 'selected' : ''}>${escHtml(gk)}</option>`
                        )
                        .join('');
                      const argRefOpts = availableSizeRefs
                        .map(
                          (sr) =>
                            `<option value="${escHtml(sr.ref)}" ${v.argRef === sr.ref ? 'selected' : ''}>${escHtml(sr.label)}</option>`
                        )
                        .join('');
                      const modOpts = SIZE_MODIFIERS.map(
                        (m) =>
                          `<option value="${escHtml(m.id)}" ${(v.modifier || 'exact') === m.id ? 'selected' : ''}>${escHtml(m.label)}</option>`
                      ).join('');

                      const isFixed = v.mode === 'fixed';
                      const isArg = v.mode === 'arg';
                      const isGlobal = !isFixed && !isArg;

                      const secondaryControlHtml = isGlobal
                        ? `<select class="param-input-field fw-arg-bound-ref" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}">${refOpts}</select>`
                        : isFixed
                          ? `<input type="number" class="param-input-field fw-arg-bound-fixed" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" value="${escHtml(v.fixed)}" />`
                          : `<select class="param-input-field fw-arg-bound-argref" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}">${argRefOpts}</select>`;

                      return `<div class="tgen-field">
                        <span class="tgen-field-label">${escHtml(labelText)}</span>
                        <div class="tgen-field-pair">
                          <select class="param-input-field fw-arg-bound-mode" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}">${modeOpts}</select>
                          ${secondaryControlHtml}
                        </div>
                        ${
                          isArg
                            ? `<select class="param-input-field fw-arg-bound-mod" style="margin-top:0.25rem;" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}">${modOpts}</select>`
                            : ''
                        }
                        ${descHtml}
                      </div>`;
                    }
                    if (f.type === 'boolean') {
                      return `<div class="tgen-field"><label class="tgen-field-check"><input type="checkbox" class="filter-checkbox fw-arg-field" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" ${v ? 'checked' : ''} /><span>${escHtml(labelText)}</span></label>${descHtml}</div>`;
                    }
                    if (f.type === 'select') {
                      const opts = (f.options || [])
                        .map(
                          (o) =>
                            `<option value="${escHtml(o)}" ${v === o ? 'selected' : ''}>${escHtml(getOptionLabel(plugin, f, o))}</option>`
                        )
                        .join('');
                      return `<label class="tgen-field"><span class="tgen-field-label">${escHtml(labelText)}</span><select class="param-input-field fw-arg-field" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}">${opts}</select>${descHtml}</label>`;
                    }
                    if (f.type === 'text') {
                      return `<label class="tgen-field"><span class="tgen-field-label">${escHtml(labelText)}</span><input type="text" class="param-input-field fw-arg-field" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" value="${escHtml(v)}" />${descHtml}</label>`;
                    }
                    const allowGlobalRef = f.allowGlobalRef !== false && !(f.max !== undefined && f.max <= 1);
                    const isVarRef = allowGlobalRef && v && typeof v === 'object' && v.__varRef;
                    const numAttrs = [
                      f.min !== undefined ? `min="${f.min}"` : '',
                      f.max !== undefined ? `max="${f.max}"` : '',
                      f.step !== undefined ? `step="${f.step}"` : '',
                    ]
                      .filter(Boolean)
                      .join(' ');
                    if (!allowGlobalRef) {
                      const cleanVal = v && typeof v === 'object' ? (f.default ?? 0) : v;
                      return `<label class="tgen-field"><span class="tgen-field-label">${escHtml(labelText)}</span><input type="number" class="param-input-field fw-arg-field" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" value="${escHtml(cleanVal)}" ${numAttrs} />${descHtml}</label>`;
                    }
                    const numRefOpts = [
                      `<option value="__fixed__" ${!isVarRef ? 'selected' : ''}>${escHtml(tr('tgen.boundMode.fixed', 'Fixed Value'))}</option>`,
                      ...globalKeys.map(
                        (gk) =>
                          `<option value="${escHtml(gk)}" ${isVarRef && v.__varRef === gk ? 'selected' : ''}>${escHtml(gk)}</option>`
                      ),
                    ].join('');
                    return `<div class="tgen-field"><span class="tgen-field-label">${escHtml(labelText)}</span><div class="tgen-field-pair"><select class="param-input-field fw-arg-num-ref" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" data-default="${escHtml(f.default ?? 0)}">${numRefOpts}</select>${!isVarRef ? `<input type="number" class="param-input-field fw-arg-field" data-aid="${escHtml(arg.id)}" data-fkey="${escHtml(f.key)}" value="${escHtml(v)}" ${numAttrs} />` : ''}</div>${descHtml}</div>`;
                  })
                  .join('');

                return `
                  <div class="tgen-arg-card">
                    <div class="tgen-arg-header">
                      <input type="text" class="param-input-field tgen-arg-name-input fw-arg-name" data-aid="${escHtml(arg.id)}" value="${escHtml(arg.name)}" />
                      <div class="tgen-arg-badges">
                        <span class="tgen-arg-type-badge">${escHtml(getPluginLabel(plugin))}</span>
                        <span class="tgen-arg-type-badge" style="opacity:0.75;font-family:var(--font-mono);">${escHtml(info.formatHint)}</span>
                      </div>
                      <div class="tgen-arg-actions">
                        ${argIdx > 0 ? `<button type="button" class="vscode-btn-secondary tgen-icon-btn fw-arg-move" data-aid="${escHtml(arg.id)}" data-dir="-1" title="${escHtml(tr('tgen.moveUp', 'Move up'))}">↑</button>` : ''}
                        ${argIdx < inspections.length - 1 ? `<button type="button" class="vscode-btn-secondary tgen-icon-btn fw-arg-move" data-aid="${escHtml(arg.id)}" data-dir="1" title="${escHtml(tr('tgen.moveDown', 'Move down'))}">↓</button>` : ''}
                        <button type="button" class="vscode-btn-secondary tgen-icon-btn fw-arg-del" data-aid="${escHtml(arg.id)}">×</button>
                      </div>
                    </div>
                    ${bindingSelectHtml}
                    ${bindingErrorHtml}
                    ${bindingOptsHtml}
                    ${fieldsHtml ? `<div class="tgen-fields-grid">${fieldsHtml}</div>` : ''}
                  </div>`;
              })
              .join('');

      const vfsItems = listVfsComplexityProfiles()
        .map((vp) => {
          const active = complexityGenState.mode === 'vfs' && complexityGenState.vfsPath === vp.id;
          return `<button type="button" class="${active ? 'vscode-btn-primary' : 'vscode-btn-secondary'} fw-gen-vfs-btn" data-vfs-id="${escHtml(vp.id)}">${escHtml(tr('sim.complexityCustomPrefix', 'Custom: {name}', { name: vp.name }))}</button>`;
        })
        .join('');

      const activeFileLabel = activeGeneratorFilePath
        ? activeGeneratorFilePath.replace(/^content\//, '')
        : tr('tgen.unsavedSessionLabel', 'Unsaved Session Generator');

      sharedFloatingWindow.setContent(`
        <div class="tgen-shell" style="position: relative;">
          <div class="tgen-topbar">
            <div class="tgen-sig-wrap">
              <div class="tgen-sig-code">${escHtml(sigText)}</div>
              <div class="tgen-sig-hint">${escHtml(activeFileLabel)}${formatHintText ? ` • ${escHtml(formatHintText)}` : ''}</div>
            </div>
            <div class="tgen-topbar-actions">
              <button type="button" id="fw-gen-open-btn" class="vscode-btn-secondary">${escHtml(tr('tgen.openBtn', 'Open...'))}</button>
              <button type="button" id="fw-gen-save-btn" class="vscode-btn-secondary">${escHtml(tr('common.save', 'Save'))}</button>
              <button type="button" id="fw-gen-save-as-btn" class="vscode-btn-secondary">${escHtml(tr('tgen.saveAsBtn', 'Save As...'))}</button>
              <button type="button" id="fw-gen-new-btn" class="vscode-btn-secondary">${escHtml(tr('tgen.newBtn', 'New'))}</button>
              <button type="button" id="fw-gen-raw-json-btn" class="vscode-btn-secondary">${escHtml(tr('tgen.rawJsonBtn', 'Raw JSON'))}</button>
              <button type="button" id="fw-gen-copy-sample" class="vscode-btn-primary">${escHtml(tr('sim.genCopySample', 'Copy Sample'))}</button>
              <button type="button" id="fw-gen-download-json" class="vscode-btn-secondary">${escHtml(tr('tgen.downloadJsonBtn', 'Download JSON'))}</button>
              <button type="button" id="fw-gen-share-link" class="vscode-btn-secondary">${escHtml(tr('tgen.shareLinkBtn', 'Share Link'))}</button>
            </div>
          </div>
          <div id="fw-gen-unsaved-banner" style="display: none; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.45rem 0.75rem; border-radius: 0.25rem; border: 1px solid #f59e0b; background: color-mix(in srgb, #f59e0b 12%, var(--bg-elevated)); font-size: 0.8rem;">
            <span id="fw-gen-unsaved-text"></span>
            <button type="button" id="fw-gen-banner-save" class="vscode-btn-secondary" style="padding: 0.15rem 0.55rem; min-height: 1.55rem; border-color: #f59e0b; color: #f59e0b;">${escHtml(tr('common.save', 'Save'))}</button>
          </div>
          <div class="tgen-scroll-body">
            <section class="tgen-section">
              <div class="tgen-section-header"><h4 class="tgen-section-title">${escHtml(tr('tgen.globalVariables', 'Global Variables'))}</h4></div>
              <div class="tgen-section-body">
                <div class="tgen-globals-list">${globalsHtml}</div>
                <div class="tgen-global-add-wrap">
                  <div class="tgen-global-add-row">
                    <input type="text" id="fw-g-new-name" class="param-input-field tgen-var-name-input" placeholder="${escHtml(tr('tgen.varNamePlaceholder', 'var (e.g. m)'))}" />
                    <input type="number" id="fw-g-new-min" class="param-input-field tgen-var-bound-input" value="1" />
                    <input type="number" id="fw-g-new-max" class="param-input-field tgen-var-bound-input" value="1000000" />
                    <button type="button" id="fw-g-add-btn" class="vscode-btn-secondary">${escHtml(tr('tgen.addVarBtn', '+ Var'))}</button>
                  </div>
                </div>
              </div>
            </section>
            <section class="tgen-section">
              <div class="tgen-section-header"><h4 class="tgen-section-title">${escHtml(tr('tgen.execRngSettings', 'Execution & RNG Settings'))}</h4></div>
              <div class="tgen-section-body tgen-settings-grid">
                <div class="tgen-field"><span class="tgen-field-label">${escHtml(tr('tgen.testCases', 'Test Cases'))}</span><input type="number" id="fw-gen-cases" class="param-input-field tgen-cases-input" min="1" max="100" value="${complexityGenState.numCases}" /></div>
                <div class="tgen-field"><span class="tgen-field-label">${escHtml(tr('tgen.rngSeed', 'RNG Seed'))}</span><div class="tgen-control-group"><input type="number" id="fw-gen-seed" class="param-input-field tgen-seed-input" value="${complexityGenState.seed}" /><button type="button" id="fw-gen-rand-seed" class="vscode-btn-secondary">${escHtml(tr('tgen.randomize', 'Randomize'))}</button></div></div>
                <div class="tgen-field"><span class="tgen-field-label">${escHtml(tr('tgen.tleStepLimit', 'TLE Step Limit'))}</span><div class="tgen-tle-group"><input type="range" id="fw-tle-limit-slider" class="vscode-slider" min="4" max="7" step="0.1" value="${tleLogVal.toFixed(2)}" /><strong id="fw-tle-limit-label" class="tgen-mono-val">${Number(complexityGenState.tleLimit).toLocaleString()}</strong></div></div>
              </div>
            </section>
            <section class="tgen-section">
              <div class="tgen-section-header"><h4 class="tgen-section-title">${escHtml(tr('tgen.functionArguments', 'Function Arguments'))}</h4></div>
              <div class="tgen-add-bar"><div class="tgen-plugin-radio-group" role="radiogroup">${pluginRadiosHtml}</div><button type="button" id="fw-arg-add-btn" class="vscode-btn-secondary">+ ${escHtml(tr('common.add', 'Add'))}</button></div>
              <div class="tgen-args-list">${argsHtml}</div>
              ${vfsItems ? `<div class="tgen-vfs-bar"><span class="tgen-control-label">${escHtml(tr('tgen.customProfiles', 'Custom Profiles:'))}</span>${vfsItems}</div>` : ''}
            </section>
          </div>
          <div class="tgen-footer">
            <button type="button" id="fw-complexity-create-custom" class="vscode-btn-secondary">${escHtml(tr('sim.complexityNewCustomOption', '+ New Custom Generator (.js)'))}</button>
            <button type="button" id="fw-complexity-done" class="vscode-btn-primary">${escHtml(tr('common.done', 'Done'))}</button>
          </div>
        </div>
      `);

      const body = sharedFloatingWindow.body;
      const scrollBody = body.querySelector('.tgen-scroll-body');
      if (scrollBody && prevScrollTop > 0) scrollBody.scrollTop = prevScrollTop;

      const findArg = (rawId) => complexityGenState.args.find((a) => sameId(a.id, rawId));
      const findInspection = (rawId) => inspections.find((inf) => sameId(inf.arg.id, rawId));

      const unsavedBanner = body.querySelector('#fw-gen-unsaved-banner');
      const unsavedTextEl = body.querySelector('#fw-gen-unsaved-text');
      const syncUnsavedWarningUI = () => {
        const unsaved = hasUnsavedGenerator();
        syncGeneratorButtonUI();
        if (!unsavedBanner) return;
        unsavedBanner.style.display = unsaved ? 'flex' : 'none';
        if (unsaved) {
          unsavedTextEl.textContent = activeGeneratorFilePath
            ? tr('tgen.unsavedFileChanges', 'Unsaved changes to "{name}".', {
                name: getBaseName(activeGeneratorFilePath),
              })
            : tr('tgen.unsavedSession', 'Generator for this session is not saved.');
        }
        scheduleGeneratorAutoSave();
      };

      const saveCurrentGenerator = async ({ forceSaveAs = false } = {}) => {
        cancelFileAutoSave(genAutoSaveKey);
        const snapshot = serializeGeneratorSettings();
        if (!forceSaveAs && activeGeneratorFilePath && exists(activeGeneratorFilePath)) {
          const res = writeJsonFile(activeGeneratorFilePath, snapshot, { source: 'app', persist: true, immediate: true });
          if (res.ok) {
            lastSavedGenFingerprint = JSON.stringify(snapshot);
            syncUnsavedWarningUI();
            showToast(
              tr('common.savedFile', 'Saved "{name}"', { name: getBaseName(activeGeneratorFilePath) }),
              'success'
            );
          }
          return;
        }
        const suggestedName =
          (activeGeneratorFilePath ? getBaseName(activeGeneratorFilePath) : null) ||
          `${complexityGenState.args.map((a) => a.name).join('_') || 'generator'}.json`;
        sharedFloatingWindow.close();
        const savedPath = await saveGeneratorFileAs(snapshot, suggestedName, activeGeneratorFilePath);
        if (savedPath) {
          activeGeneratorFilePath = savedPath;
          lastSavedGenFingerprint = JSON.stringify(snapshot);
          syncGeneratorButtonUI();
          showToast(
            tr('common.savedToPath', 'Saved to {path}', { path: savedPath.replace(/^content\//, '') }),
            'success'
          );
        }
        await openComplexityGeneratorMenu();
      };

      body.querySelector('#fw-gen-open-btn').onclick = async () => {
        sharedFloatingWindow.close();
        const picked = await pickGeneratorFileViaExplorer();
        if (picked) await openGeneratorFile(picked);
        else await openComplexityGeneratorMenu();
      };
      body.querySelector('#fw-gen-save-btn').onclick = () => saveCurrentGenerator({ forceSaveAs: false });
      body.querySelector('#fw-gen-save-as-btn').onclick = () => saveCurrentGenerator({ forceSaveAs: true });
      body.querySelector('#fw-gen-banner-save').onclick = () => saveCurrentGenerator({ forceSaveAs: false });
      body.querySelector('#fw-gen-new-btn').onclick = () => {
        resetGeneratorToBlank();
        renderBody();
      };
      body.querySelector('#fw-gen-raw-json-btn').onclick = () => {
        if (!activeGeneratorFilePath || !exists(activeGeneratorFilePath)) {
          const target = getUniqueFilePath(
            VFS_PATHS.AUTOSAVE_DIR,
            `${complexityGenState.args.map((a) => a.name).join('_') || 'generator'}.json`
          );
          const snap = serializeGeneratorSettings();
          writeJsonFile(target, snap, { source: 'app', persist: true, immediate: true });
          activeGeneratorFilePath = target;
          lastSavedGenFingerprint = JSON.stringify(snap);
          syncGeneratorButtonUI();
        }
        sharedFloatingWindow.close();
        api.openEditorTab({
          path: activeGeneratorFilePath,
          title: getBaseName(activeGeneratorFilePath),
          isVfs: true,
          isReadOnly: false,
          viewMode: 'source',
        });
      };

      syncUnsavedWarningUI();

      body.querySelector('#fw-gen-cases').oninput = (e) => {
        complexityGenState.numCases = Math.max(1, Number(e.target.value) || 1);
        syncUnsavedWarningUI();
      };
      body.querySelector('#fw-gen-seed').oninput = (e) => {
        complexityGenState.seed = Number(e.target.value) || 0;
        syncUnsavedWarningUI();
      };
      body.querySelector('#fw-gen-rand-seed').onclick = () => {
        complexityGenState.seed = Math.floor(Math.random() * 1e9);
        renderBody();
      };
      const tleSlider = body.querySelector('#fw-tle-limit-slider');
      const tleLbl = body.querySelector('#fw-tle-limit-label');
      tleSlider.oninput = () => {
        const val = Math.round(10 ** parseFloat(tleSlider.value));
        complexityGenState.tleLimit = val;
        tleLbl.textContent = val.toLocaleString();
        syncUnsavedWarningUI();
      };
      body.querySelectorAll('.fw-g-slider').forEach((sl) => {
        sl.oninput = () => {
          const k = sl.getAttribute('data-gkey');
          const g = complexityGenState.globals[k];
          g.value = sliderPosToGlobalVal(Number(sl.value), g.min, g.max);
          const numInp = body.querySelector(`.fw-g-num[data-gkey="${k}"]`);
          if (numInp) numInp.value = g.value;
          syncUnsavedWarningUI();
        };
      });
      body.querySelectorAll('.fw-g-num').forEach((inp) => {
        inp.oninput = () => {
          const k = inp.getAttribute('data-gkey');
          const val = Number(inp.value) || 0;
          const g = complexityGenState.globals[k];
          g.value = val;
          if (val > g.max) g.max = val;
          const sl = body.querySelector(`.fw-g-slider[data-gkey="${k}"]`);
          if (sl) sl.value = globalValToSliderPos(val, g.min, g.max);
          syncUnsavedWarningUI();
        };
      });
      body.querySelectorAll('.fw-g-del').forEach((btn) => {
        btn.onclick = () => {
          const k = btn.getAttribute('data-gkey');
          delete complexityGenState.globals[k];
          const fallback = Object.keys(complexityGenState.globals)[0];
          for (const a of complexityGenState.args) {
            for (const [fk, v] of Object.entries(a.config)) {
              if (v && typeof v === 'object' && v.ref === k) v.ref = fallback;
              if (v && typeof v === 'object' && v.__varRef === k) a.config[fk] = { __varRef: fallback };
            }
          }
          renderBody();
        };
      });
      body.querySelector('#fw-g-add-btn').onclick = () => {
        const name = body.querySelector('#fw-g-new-name').value.trim();
        const min = Number(body.querySelector('#fw-g-new-min').value) || 1;
        const max = Number(body.querySelector('#fw-g-new-max').value) || 50;
        if (name && !complexityGenState.globals[name]) {
          complexityGenState.globals[name] = { value: Math.min(max, Math.max(min, 5)), min, max };
          renderBody();
        }
      };
      body.querySelectorAll('.fw-arg-add-radio').forEach((radio) => {
        radio.onchange = () => {
          if (!radio.checked) return;
          complexityGenState.selectedPluginId = radio.value;
          body
            .querySelectorAll('.tgen-plugin-radio-option')
            .forEach((lbl) => lbl.classList.toggle('is-selected', lbl.contains(radio)));
        };
      });
      body.querySelector('#fw-arg-add-btn').onclick = () => {
        const selectedId =
          body.querySelector('input[name="fw-arg-add-radio"]:checked')?.value || complexityGenState.selectedPluginId;
        if (!selectedId) return;
        complexityGenState.mode = 'builtin';
        addUniversalArg(selectedId);
        syncGeneratorButtonUI();
        renderBody();
      };
      body.querySelectorAll('.fw-arg-move').forEach((btn) => {
        btn.onclick = () => {
          const rawId = btn.getAttribute('data-aid');
          const dir = Number(btn.getAttribute('data-dir')) || 0;
          const idx = complexityGenState.args.findIndex((a) => sameId(a.id, rawId));
          const targetIdx = idx + dir;
          if (idx < 0 || targetIdx < 0 || targetIdx >= complexityGenState.args.length) return;
          const arr = complexityGenState.args;
          [arr[idx], arr[targetIdx]] = [arr[targetIdx], arr[idx]];
          syncGeneratorButtonUI();
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-del').forEach((btn) => {
        btn.onclick = () => {
          const rawId = btn.getAttribute('data-aid');
          complexityGenState.args = complexityGenState.args.filter((a) => !sameId(a.id, rawId));
          cleanupReferencesToDeletedArg(rawId);
          syncGeneratorButtonUI();
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-binding').forEach((sel) => {
        sel.onchange = () => {
          const rawId = sel.getAttribute('data-aid');
          const arg = findArg(rawId);
          const info = findInspection(rawId);
          if (!arg) return;
          delete arg.relation;
          if (!sel.value) {
            delete arg.binding;
          } else {
            const chosen = info?.availableBindings.find((b) => b.key === sel.value);
            if (chosen) {
              const srcArg = findArg(chosen.sourceArgId);
              arg.binding = {
                sourceArgId: chosen.sourceArgId,
                exportId: chosen.exportId,
                adapterId: chosen.adapterId,
                options: getDefaultBindingOptions(chosen.adapter, chosen.exportDef, srcArg?.config),
              };
            }
          }
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-binding-clear').forEach((btn) => {
        btn.onclick = () => {
          const arg = findArg(btn.getAttribute('data-aid'));
          if (!arg) return;
          delete arg.binding;
          delete arg.relation;
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-bind-opt').forEach((el) => {
        el.onchange = () => {
          const arg = findArg(el.getAttribute('data-aid'));
          if (!arg?.binding) return;
          const bkey = el.getAttribute('data-bkey');
          if (!arg.binding.options) arg.binding.options = {};
          if (el.type === 'checkbox') arg.binding.options[bkey] = el.checked;
          else if (el.type === 'number') arg.binding.options[bkey] = Number(el.value);
          else arg.binding.options[bkey] = el.value;
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-name').forEach((inp) => {
        inp.oninput = () => {
          const arg = findArg(inp.getAttribute('data-aid'));
          if (arg) {
            arg.name = inp.value;
            const sigCode = body.querySelector('.tgen-sig-code');
            if (sigCode) sigCode.textContent = `def fn(${complexityGenState.args.map((a) => a.name).join(', ')})`;
            syncUnsavedWarningUI();
          }
        };
      });
      const refreshFieldDesc = (arg, fk) => {
        const plugin = BUILTIN_GENERATORS[arg.pluginId];
        const field = plugin?.schema?.find((f) => f.key === fk);
        const info = findInspection(arg.id);
        const descEl = body.querySelector(`.tgen-field-desc[data-desc-aid="${arg.id}"][data-desc-fkey="${fk}"]`);
        if (plugin && field && descEl) {
          descEl.textContent = getOptionDescription(plugin, field, arg.config[fk], info?.availableSizeRefs || []);
        }
        syncUnsavedWarningUI();
      };
      body.querySelectorAll('.fw-arg-bound-mode').forEach((sel) => {
        sel.onchange = () => {
          const rawId = sel.getAttribute('data-aid');
          const arg = findArg(rawId);
          const info = findInspection(rawId);
          if (!arg) return;
          const fk = sel.getAttribute('data-fkey');
          const boundCfg = arg.config[fk];
          boundCfg.mode = sel.value;
          if (sel.value === 'arg') {
            if (!boundCfg.argRef || !info?.availableSizeRefs.some((sr) => sr.ref === boundCfg.argRef)) {
              boundCfg.argRef = info?.availableSizeRefs[0]?.ref || '';
            }
            boundCfg.modifier = boundCfg.modifier || 'exact';
          }
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-bound-ref').forEach((sel) => {
        sel.onchange = () => {
          const arg = findArg(sel.getAttribute('data-aid'));
          if (arg) {
            arg.config[sel.getAttribute('data-fkey')].ref = sel.value;
            refreshFieldDesc(arg, sel.getAttribute('data-fkey'));
          }
        };
      });
      body.querySelectorAll('.fw-arg-bound-argref').forEach((sel) => {
        sel.onchange = () => {
          const arg = findArg(sel.getAttribute('data-aid'));
          if (arg) {
            arg.config[sel.getAttribute('data-fkey')].argRef = sel.value;
            renderBody();
          }
        };
      });
      body.querySelectorAll('.fw-arg-bound-mod').forEach((sel) => {
        sel.onchange = () => {
          const arg = findArg(sel.getAttribute('data-aid'));
          if (arg) {
            arg.config[sel.getAttribute('data-fkey')].modifier = sel.value;
            refreshFieldDesc(arg, sel.getAttribute('data-fkey'));
          }
        };
      });
      body.querySelectorAll('.fw-arg-bound-fixed').forEach((inp) => {
        inp.oninput = () => {
          const arg = findArg(inp.getAttribute('data-aid'));
          if (arg) {
            arg.config[inp.getAttribute('data-fkey')].fixed = Number(inp.value);
            refreshFieldDesc(arg, inp.getAttribute('data-fkey'));
          }
        };
      });
      body.querySelectorAll('.fw-arg-num-ref').forEach((sel) => {
        sel.onchange = () => {
          const arg = findArg(sel.getAttribute('data-aid'));
          if (!arg) return;
          const fk = sel.getAttribute('data-fkey');
          arg.config[fk] =
            sel.value === '__fixed__' ? Number(sel.getAttribute('data-default') || 0) : { __varRef: sel.value };
          renderBody();
        };
      });
      body.querySelectorAll('.fw-arg-field').forEach((el) => {
        const isReactiveControl = el.type === 'checkbox' || el.tagName === 'SELECT';
        const handler = () => {
          const arg = findArg(el.getAttribute('data-aid'));
          if (!arg) return;
          const fk = el.getAttribute('data-fkey');
          if (el.type === 'checkbox') arg.config[fk] = el.checked;
          else if (el.type === 'number') arg.config[fk] = Number(el.value);
          else arg.config[fk] = el.value;
          if (isReactiveControl) {
            // Re-render so conditional `when` fields and downstream typed bindings update live
            renderBody();
          } else {
            refreshFieldDesc(arg, fk);
          }
        };
        el.onchange = handler;
        if (!isReactiveControl) el.oninput = handler;
      });
      body.querySelectorAll('.fw-gen-vfs-btn').forEach((b) => {
        b.onclick = () => {
          complexityGenState.mode = 'vfs';
          complexityGenState.vfsPath = b.getAttribute('data-vfs-id');
          syncGeneratorButtonUI();
          sharedFloatingWindow.close();
        };
      });
      body.querySelector('#fw-complexity-create-custom').onclick = async () => {
        sharedFloatingWindow.close();
        await createCustomComplexityProfileInMyFiles();
        syncGeneratorButtonUI();
      };
      body.querySelector('#fw-gen-copy-sample').onclick = () => {
        const sampleGlobals = {};
        for (const [k, g] of Object.entries(complexityGenState.globals)) {
          sampleGlobals[k] = { ...g, value: Math.max(1, Math.min(Number(g.value) || 5, 6)) };
        }
        const [sampleCase] = buildUniversalProfile({
          ...complexityGenState,
          numCases: 1,
          globals: sampleGlobals,
        }).generateBatch(1);
        if (!sampleCase) return;
        navigator.clipboard
          .writeText(`# Sample Case (seed=${complexityGenState.seed})\nfn(${sampleCase.pythonArgs.join(', ')})`)
          .then(() => {
            showToast(tr('sim.copiedClipboard', 'Copied to clipboard'), 'success');
          });
      };
      body.querySelector('#fw-gen-download-json').onclick = () => {
        const cases =
          buildUniversalProfile(complexityGenState).generateBatch(Math.max(1, Number(complexityGenState.numCases) || 1)) ||
          [];
        const blob = new Blob(
          [
            JSON.stringify(
              {
                seed: complexityGenState.seed,
                numCases: cases.length,
                globals: complexityGenState.globals,
                args: complexityGenState.args,
                testCases: cases.map((c) => ({
                  pythonArgs: c.pythonArgs,
                  payload: c.payload,
                  extraArgs: c.extraArgs,
                  dims: c.dims,
                })),
              },
              null,
              2
            ),
          ],
          { type: 'application/json' }
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `testcases-seed-${complexityGenState.seed}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      body.querySelector('#fw-gen-share-link').onclick = async () => {
        try {
          const token = await compressToUrlToken(serializeGeneratorSettings());
          await navigator.clipboard.writeText(`${window.location.origin}/#tc=${token}`);
          showToast(tr('tgen.shareLinkCopied', 'Shareable generator link copied to clipboard!'), 'success');
        } catch {
          showToast(tr('tgen.shareLinkCopyFailed', 'Failed to copy shareable link.'), 'error');
        }
      };
      body.querySelector('#fw-complexity-done').onclick = () => {
        syncGeneratorButtonUI();
        sharedFloatingWindow.close();
      };
    };

    setFloatingWindowTitle(sharedFloatingWindow, tr('sim.complexityMenuTitle', 'Testcase Generator & TLE Settings'));
    renderBody();
    sharedFloatingWindow.open();
  }

  async function openGeneratorFile(vfsPath, genData = null) {
    await loadBuiltinGenerators();
    const normPath = normalizeVfsPath(vfsPath);
    const data = genData || readJsonFile(normPath).data;
    if (!data || typeof data !== 'object') {
      showToast(tr('tgen.invalidGeneratorFile', 'Invalid generator file.'), 'error');
      return;
    }
    applySettingsToGenState(data, { filePath: normPath });
    await openComplexityGeneratorMenu();
  }

  // --- Standalone Python Runner & Fast TLE / Complexity Check ---
  async function runEditorCode() {
    const activeTab = api.getActiveEditorTab();
    if (!activeTab || activeTab.ext !== '.py' || activeTab.viewMode !== 'source') return;
    await runStandalonePythonTab(activeTab, {
      runningLabel: tr('sim.runningPlayground', 'Running Python...'),
      floatingWindow: sharedFloatingWindow,
      setTitle: setFloatingWindowTitle,
      onStateChange: (running) => {
        btnRunPlayground.disabled = Boolean(running);
      },
    });
  }

  function buildComplexityHighlightHtml(complexityResult) {
    if (!complexityResult) return '';
    const levelLabel =
      {
        high: () => tr('sim.complexityConfidenceHigh', 'High'),
        medium: () => tr('sim.complexityConfidenceMedium', 'Medium'),
        low: () => tr('sim.complexityConfidenceLow', 'Low'),
      }[complexityResult.confidenceLevel]?.() || tr('sim.complexityConfidenceLow', 'Low');
    const badgeColor =
      complexityResult.confidenceLevel === 'high'
        ? '#22c55e'
        : complexityResult.confidenceLevel === 'medium'
          ? '#f59e0b'
          : 'var(--text-muted)';
    const confidencePct =
      typeof complexityResult.confidenceScore === 'number'
        ? ` (${Math.round(complexityResult.confidenceScore)}%)`
        : '';
    const reasonFallbacks = {
      'sim.complexitySyntaxError': (p) => tr('sim.complexitySyntaxError', 'Syntax error in Python code.', p),
      'sim.complexityNoProfile': (p) =>
        tr('sim.complexityNoProfile', 'Estimated from static AST analysis (no input generator profile).', p),
      'sim.complexityEarlyTle': (p) =>
        tr('sim.complexityEarlyTle', 'Hit step limit early after {count} sample(s); estimated from AST.', p),
      'sim.complexityInsufficientData': (p) =>
        tr('sim.complexityInsufficientData', 'Not enough empirical samples ({count}) for curve fitting.', p),
      'sim.complexityBuiltinSort': (p) =>
        tr('sim.complexityBuiltinSort', 'Detected built-in sort operation (O(n log n)).', p),
      'sim.complexityEarlyExitWarning': (p) =>
        tr('sim.complexityEarlyExitWarning', 'Measured constant steps despite nested loops (possible early exit).', p),
      'sim.complexityConstantMatch': (p) =>
        tr('sim.complexityConstantMatch', 'Step count remained constant across input scales.', p),
      'sim.complexityHeapqAdjusted': (p) =>
        tr('sim.complexityHeapqAdjusted', 'Fitted {count} empirical samples (R² = {r2}, adjusted for heapq).', p),
      'sim.complexityEmpiricalMatched': (p) =>
        tr('sim.complexityEmpiricalMatched', 'Fitted {count} empirical samples (R² = {r2}).', p),
    };
    const reasonText = complexityResult.reasonKey
      ? (reasonFallbacks[complexityResult.reasonKey]?.(complexityResult.reasonParams || {}) ??
          tr(complexityResult.reasonKey, complexityResult.reasonKey, complexityResult.reasonParams || {}))
      : '';
    const dimFallbacks = {
      'sim.dimElements': () => tr('sim.dimElements', 'elements'),
      'sim.dimVertices': () => tr('sim.dimVertices', 'vertices'),
      'sim.dimEdges': () => tr('sim.dimEdges', 'edges'),
      'sim.dimRows': () => tr('sim.dimRows', 'rows'),
      'sim.dimCols': () => tr('sim.dimCols', 'columns'),
      'sim.dimNodes': () => tr('sim.dimNodes', 'nodes'),
      'sim.dimStringLen': () => tr('sim.dimStringLen', 'string length'),
    };
    const dims = complexityResult.dimensions;
    const dimsHtml =
      dims && Object.keys(dims).length > 0
        ? `<div style="margin-top: 0.3rem; font-size: 0.78rem;">${escHtml(tr('sim.complexityWherePrefix', 'where'))} ${Object.entries(dims)
            .map(
              ([k, desc]) =>
                `<code>${escHtml(k)}</code> = ${escHtml(
                  typeof desc === 'string' && desc.startsWith('sim.')
                    ? (dimFallbacks[desc]?.() ?? tr(desc, desc))
                    : desc
                )}`
            )
            .join(', ')}</div>`
        : '';

    return `
      <div class="complexity-highlight-card" style="margin-bottom: 0.75rem; padding: 0.65rem 0.8rem; border-radius: 0.3rem; border: 1px solid var(--accent-primary); background: color-mix(in srgb, var(--accent-primary) 10%, var(--bg-elevated));">
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap;">
          <span style="font-size: 0.72rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: var(--accent-primary);">${escHtml(tr('sim.complexityEstimatedTitle', 'Estimated Time Complexity'))}</span>
          <span style="font-size: 0.74rem; font-weight: 600; padding: 0.12rem 0.45rem; border: 1px solid ${badgeColor}; color: ${badgeColor};">${escHtml(tr('sim.complexityConfidenceLabel', 'Confidence'))}: ${escHtml(levelLabel)}${confidencePct}</span>
        </div>
        <div style="margin-top: 0.35rem; font-family: var(--font-mono); font-size: 1.15rem; font-weight: 700; color: var(--text-bright);">${escHtml(complexityResult.bigO || '-')}</div>
        ${dimsHtml}
        ${reasonText ? `<div style="margin-top: 0.35rem; font-size: 0.78rem; color: var(--text-muted);">${escHtml(reasonText)}</div>` : ''}
        <div style="margin-top: 0.45rem; padding-top: 0.4rem; border-top: 1px solid var(--border-color); font-size: 0.74rem; color: #f59e0b;">${escHtml(tr('sim.complexityEstimateWarning', 'Empirical estimate based on traced Python steps; actual worst-case complexity may differ.'))}</div>
      </div>
    `;
  }

  async function runTleCheck() {
    if (!canUseFeature('tleChecker', { isDemo: Boolean(appState.hooks.isCurrentContextDemo?.()) })) {
      showToast(tr('sim.tleProOnly', 'Fast TLE & Time Complexity Check is a Pro feature.'), 'info', 2500);
      return;
    }

    let activeTab = api.getActiveEditorTab();
    if (!activeTab || activeTab.ext !== '.py') return;

    const isWritableVfs = Boolean(activeTab.isVfs && !activeTab.isReadOnly);
    let tlePythonCode = null;
    if (isWritableVfs) {
      const prepared = await ensurePythonTabSavedBeforeRun(activeTab, {
        floatingWindow: sharedFloatingWindow,
        setTitle: setFloatingWindowTitle,
      });
      if (!prepared) return;
      activeTab = prepared.tab;
      tlePythonCode = prepared.code;
    } else {
      tlePythonCode = getActivePythonLiveCode();
    }
    if (tlePythonCode === null) return;

    api.setActiveStateTab('state', tr('workspace.tabStateVariables', 'State variables'));
    const stopProgress = beginStatePaneProgress(
      tr('sim.tleRunning', 'Running TLE & time complexity analysis...')
    );

    try {
      await loadBuiltinGenerators();
      const TLE_LIMIT = complexityGenState.tleLimit || 1000000;
      const funcName = extractTopLevelPythonFuncName(tlePythonCode);

      let resolvedCustomProfile = null;
      if (complexityGenState.mode === 'vfs' && isVirtualPath(complexityGenState.vfsPath)) {
        const mod = await importVirtualJsModule(complexityGenState.vfsPath);
        resolvedCustomProfile = mod?.default || mod || null;
      } else {
        resolvedCustomProfile = buildUniversalProfile(complexityGenState);
      }

      const rawVfsPath = activeTab.isVfs && activeTab.path
        ? String(activeTab.path).replace(/^vfs:\/\//i, '').replace(/^\/+/, '')
        : '';
      const vfsCwd = rawVfsPath.includes('/') ? rawVfsPath.slice(0, rawVfsPath.lastIndexOf('/')) : null;

      const resolvedCategory = resolvedCustomProfile?.proxyCategory || '';
      const tleSample =
        typeof resolvedCustomProfile?.generateForTle === 'function' ? resolvedCustomProfile.generateForTle() : null;

      const res = await tracePythonCode({
        proxyCategory: resolvedCategory,
        pythonCode: tlePythonCode,
        funcName,
        modelData: tleSample?.payload,
        modelMeta: tleSample?.modelMeta || {},
        extraArgs: tleSample ? tleSample.extraArgs : [],
        rawKwargs: tleSample ? tleSample.rawKwargs : {},
        simMode: 'auto',
        maxSteps: TLE_LIMIT,
        countOnly: true,
        vfsCwd,
      });

      const complexityResult = await analyzePythonTimeComplexity({
        pythonCode: tlePythonCode,
        funcName,
        customProfile: resolvedCustomProfile,
        proxyCategory: resolvedCategory,
        vfsCwd,
      });

      const stepCount = Number(res.stepCount || 0).toLocaleString();
      const elapsed = res.elapsedMs !== undefined ? `${res.elapsedMs} ms` : '-';
      const isTle = Boolean(res.tleExceeded);
      const hasErr = Boolean(res.error);
      const bannerText = isTle
        ? tr('sim.tleExceeded', 'Time Limit Exceeded (> {limit} steps)', { limit: TLE_LIMIT.toLocaleString() })
        : hasErr
          ? escHtml(`${res.error.type}: ${res.error.message}`)
          : tr('sim.tlePassed', 'Passed within step limit ({count} steps)', { count: stepCount });

      const rowsHtml = [
        [
          tr('sim.tleStatus', 'Status'),
          isTle
            ? tr('sim.tleStatusExceeded', 'TLE Exceeded')
            : hasErr
              ? res.error.type
              : tr('sim.tleStatusCompleted', 'Completed'),
        ],
        [tr('sim.tleStepsExecuted', 'Steps Executed'), `${stepCount} / ${TLE_LIMIT.toLocaleString()}`],
        [tr('sim.tleExecTime', 'Execution Time'), elapsed],
      ]
        .map(
          ([k, v]) =>
            `<div class="state-var-row"><div class="state-var-key">${escHtml(k)}</div><div class="state-var-val">${escHtml(v)}</div></div>`
        )
        .join('');

      const hasPlotSamples = Boolean(
        complexityPlot && Array.isArray(complexityResult?.samples) && complexityResult.samples.length >= 2
      );
      const runLabel =
        (api.getActiveEditorTab?.()?.title?.replace(/\.py$/i, '') || funcName || 'algorithm') +
        (funcName && funcName !== 'main' ? ` (${funcName})` : '');

      const miniPlotHtml = hasPlotSamples
        ? `
          <div class="cplot-mini-card">
            <div class="cplot-mini-header">
              <span>${escHtml(tr('cplot.scalingCurvePoints', 'Scaling Curve ({count} points)', { count: complexityResult.samples.length }))}</span>
              <div class="cplot-mini-actions">
                <button type="button" id="tle-btn-open-plot" class="syllabus-mini-btn">${escHtml(tr('cplot.openPlotter', 'Open Plotter'))}</button>
                <button type="button" id="tle-btn-add-plot" class="syllabus-mini-btn">${escHtml(tr('cplot.compareBtn', '+ Compare'))}</button>
                <button type="button" id="tle-btn-save-plot" class="syllabus-mini-btn">${escHtml(tr('cplot.savePlotBtn', 'Save Plot'))}</button>
              </div>
            </div>
            <canvas id="tle-mini-plot-canvas" class="cplot-mini-canvas"></canvas>
          </div>
        `
        : '';

      stopProgress();
      const scopeAttr = ctx.scopeId ? ` data-gp-scope="${escHtml(ctx.scopeId)}"` : '';
      stateViewPane.innerHTML = `
        <div class="card-inner-pad"${scopeAttr}>
          ${buildComplexityHighlightHtml(complexityResult)}
          ${miniPlotHtml}
          <div class="state-step-banner${isTle || hasErr ? ' is-error' : ' is-found'}"><span>${bannerText}</span></div>
          <div class="state-vars-grid">${rowsHtml}</div>
          ${res.stdout ? `<pre style="margin-top: 0.75rem; padding: 0.55rem 0.7rem; background: var(--bg-input); border: 1px solid var(--border-color); font-family: var(--font-mono); white-space: pre-wrap;">${escHtml(res.stdout)}</pre>` : ''}
        </div>
      `;

      if (hasPlotSamples) {
        const miniCanvas = stateViewPane.querySelector('#tle-mini-plot-canvas');
        if (miniCanvas) {
          requestAnimationFrame(() =>
            complexityPlot.drawMiniPreview(miniCanvas, { name: runLabel, complexityResult })
          );
        }
        stateViewPane.querySelector('#tle-btn-open-plot')?.addEventListener('click', () => {
          complexityPlot.openLivePlotFromAnalysis({ name: runLabel, complexityResult });
        });
        stateViewPane.querySelector('#tle-btn-add-plot')?.addEventListener('click', () => {
          complexityPlot.addSeriesToActivePlot({ name: runLabel, complexityResult });
        });
        stateViewPane.querySelector('#tle-btn-save-plot')?.addEventListener('click', () => {
          complexityPlot.saveAnalysisAsPlotFile({ name: runLabel, complexityResult });
        });
      }
    } catch (err) {
      stopProgress();
      stateViewPane.innerHTML = `<div class="card-inner-pad"><span class="card-body-text" style="color: #ef4444;">${escHtml(tr('sim.tleCheckError', 'TLE check error: {message}', { message: err.message }))}</span></div>`;
    } finally {
      stopProgress();
    }
  }

  // --- Button Wiring & Plugin Registrations ---
  btnRunPlayground.addEventListener('click', runEditorCode);
  complexityMenuBtn.addEventListener('click', () => openComplexityGeneratorMenu());
  btnCheckTle.addEventListener('click', runTleCheck);

  ctx.registerEditorEnhancer({
    syncHeader({ activeTab, fileExt, viewMode }) {
      const isPySource = Boolean(activeTab && fileExt === '.py' && viewMode === 'source');

      btnRunPlayground.disabled = !isPySource;
      runHintEl.textContent = isPySource
        ? tr('plugins.pythonRunReadyHint', 'Ready to run "{file}" (Ctrl+Enter).', {
            file: activeTab.title || 'script.py',
          })
        : tr(
            'plugins.pythonRunOpenFileHint',
            'Open a .py file in the Editor to run it.'
          );

      btnCheckTle.disabled = !isPySource;
      const hasConfiguredInputs =
        (complexityGenState.mode === 'vfs' && Boolean(complexityGenState.vfsPath)) ||
        complexityGenState.args.length > 0;
      tleHintEl.textContent = isPySource
        ? hasConfiguredInputs
          ? tr('plugins.pythonTleReadyHint', 'Analyze empirical Big-O and step limits for "{file}".', {
              file: activeTab.title || 'script.py',
            })
          : tr(
              'plugins.pythonTleConfigureHint',
              'Analyze Big-O & step limits for "{file}". Add parameters in Testcase Generator if your function expects arguments.',
              { file: activeTab.title || 'script.py' }
            )
        : tr(
            'plugins.pythonTleOpenFileHint',
            'Open a .py file in the Editor to run TLE & complexity analysis.'
          );
      syncGeneratorButtonUI();
    },
    getHintFn({ ext }) {
      return ext === '.py' ? jediPythonHint : null;
    },
    getCtrlEnterHandler({ ext, tab }) {
      return ext === '.py' && tab?.viewMode === 'source' ? runEditorCode : null;
    },
  });

  ctx.registerFileType(GENERATOR_FILE_TYPE, {
    get label() { return tr('tgen.fileTypeLabel', 'Testcase Generator'); },
    get badge() { return tr('tgen.fileTypeBadge', 'Generator'); },
    onOpen: async (vfsPath, data) => openGeneratorFile(vfsPath, data),
    onChange: (vfsPath, data, event) => {
      if (event.source === 'app') return;
      if (activeGeneratorFilePath && normalizeVfsPath(vfsPath) === activeGeneratorFilePath) {
        applySettingsToGenState(data, { filePath: vfsPath });
      }
    },
    onDelete: (vfsPath) => {
      if (activeGeneratorFilePath === normalizeVfsPath(vfsPath)) {
        activeGeneratorFilePath = null;
        lastSavedGenFingerprint = null;
        syncGeneratorButtonUI();
      }
    },
    onRename: (oldPath, newPath) => {
      if (activeGeneratorFilePath === normalizeVfsPath(oldPath)) {
        activeGeneratorFilePath = normalizeVfsPath(newPath);
        syncGeneratorButtonUI();
      }
    },
  });

  ctx.registerContextMenuAction({
    id: 'open-generator-config',
    get label() { return tr('tgen.openInGenerator', 'Open in Testcase Generator'); },
    match: ({ isDir, fileType }) => !isDir && fileType === GENERATOR_FILE_TYPE,
    run: async ({ fullPath, data }) => openGeneratorFile(fullPath, data),
  });

  ctx.registerHashRoute('#tc=', async (token) => {
    try {
      await loadBuiltinGenerators();
      const decoded = await decompressFromUrlToken(token);
      if (!decoded || typeof decoded !== 'object') throw new Error('Invalid token');
      applySettingsToGenState(decoded, { filePath: null });
      await openComplexityGeneratorMenu();
      showToast(
        tr('tgen.loadedSharedToast', 'Loaded shared testcase generator. Click Save As to keep it in My Files.'),
        'success',
        2500
      );
    } catch {
      showToast(tr('tgen.loadSharedFailed', 'Failed to load shared testcase generator link.'), 'error');
    }
  });

  ctx.onLocaleChange(() => {
    syncGeneratorButtonUI();
    appState.hooks.editorTabs?.syncHeaderControls?.();
  });

  loadBuiltinGenerators().then(() => syncGeneratorButtonUI());

  return { hasUnsavedGenerator, openComplexityGeneratorMenu };
}
