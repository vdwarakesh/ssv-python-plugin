/**
 * FILE: content/plugins/python/plugin.js
 * PURPOSE:
 *   Built-in Global Python Runtime & Workbench Plugin.
 *   Owns Pyodide execution/tracing, Jedi intellisense, standalone `.py` runner,
 *   Fast TLE / Big-O complexity analyzer, Complexity Plotter, and Testcase
 *   Generator  exposed to subjects and user plugins via `ctx.getService('python')`.
 */

import {
  warmUpPyodide,
  terminatePyodideWorker,
  tracePythonCode,
  getPythonCompletions,
  getPythonSignatures,
  analyzePythonAst,
  isPyodideReady,
  getPyodideLoadState,
  onPyodideLoadProgress,
} from './pyodide-runner.js';
import {
  createPythonIntellisense,
  ensurePythonTabSavedBeforeRun,
  extractTopLevelPythonFuncName,
  formatByteSize,
  formatPyodideStageDetail,
  toRuntimeLoadState,
  renderPyodideProgressCard,
  startPanePyodideProgress,
  formatPyStateValue,
  getPyTypeLabel,
  isPyContainerExpr,
  formatPyEditableValue,
  formatPyScalarInput,
  parsePyScalarInput,
  runStandalonePythonTab,
} from './python-language.js';
import { analyzePythonTimeComplexity } from './complexity-analyzer.js';
import { mountComplexityPlot } from './complexity-plot.js';
import { mountPythonWorkbench } from './tle-workbench.js';

export function activate(ctx) {
  let customContextResolver = null;

  const { jediPythonHint, dispose: disposeIntellisense } = createPythonIntellisense({
    scopeId: ctx.scopeId || null,
    resolveContext: () => {
      if (typeof customContextResolver === 'function') {
        const custom = customContextResolver();
        if (custom) return custom;
      }
      const activeTab = ctx.api.getActiveEditorTab();
      const filePath = activeTab?.isVfs && activeTab.path ? activeTab.path : null;
      return { proxyCategory: 'python', proxyPath: null, filePath };
    },
  });

  const complexityPlot = mountComplexityPlot(ctx);
  const workbench = mountPythonWorkbench(ctx, { jediPythonHint, complexityPlot });

  const pythonService = {
    id: 'python',
    version: '1.0.0',
    extensions: ['.py'],
    capabilities: {
      run: true,
      trace: true,
      liveMutate: true,
      intellisense: true,
      signatures: true,
      astAnalyze: true,
    },

    warmUp: warmUpPyodide,
    terminate: terminatePyodideWorker,
    tracePythonCode,
    getPythonCompletions,
    getPythonSignatures,
    analyzePythonAst,
    analyzePythonTimeComplexity,
    isPyodideReady,
    getPyodideLoadState,
    onPyodideLoadProgress,

    formatByteSize,
    formatPyodideStageDetail,
    toRuntimeLoadState,
    renderPyodideProgressCard,
    startPanePyodideProgress,

    createPythonIntellisense,
    jediPythonHint,
    ensurePythonTabSavedBeforeRun,
    extractTopLevelPythonFuncName,
    runStandalonePythonTab,

    formatPyStateValue,
    getPyTypeLabel,
    isPyContainerExpr,
    formatPyEditableValue,
    formatPyScalarInput,
    parsePyScalarInput,

    complexityPlot,
    hasUnsavedGenerator: () => Boolean(workbench?.hasUnsavedGenerator?.()),
    openComplexityGeneratorMenu: () => workbench?.openComplexityGeneratorMenu?.(),

    setIntellisenseContextResolver(fn) {
      customContextResolver = typeof fn === 'function' ? fn : null;
      return () => {
        if (customContextResolver === fn) customContextResolver = null;
      };
    },

    registerSidebarSection(spec) {
      return ctx.registerSidebarSection(spec);
    },
  };

  ctx.registerService('python', pythonService);

  ctx.onDispose(() => {
    customContextResolver = null;
    disposeIntellisense();
    terminatePyodideWorker();
  });
}