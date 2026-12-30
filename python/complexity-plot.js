/**
 * FILE: content/plugins/python/complexity-plot.js
 * PURPOSE:
 *   Interactive Big-O Scaling & Crossover Chart module for the Python plugin.
 *   Enforces strictly ONE graph per saved `type: "complexity-plot"` file, while
 *   letting users temporarily combine multiple saved or live plots inside the
 *   viewer for visual comparison, crossover detection, and PNG export.
 */

export const COMPLEXITY_PLOT_FILE_TYPE = 'complexity-plot';

const SERIES_PALETTE = [
  '#6285f5',
  '#f1ac4b',
  '#12a67c',
  '#e55959',
  '#b678f5',
  '#22c1dc',
  '#f075b4',
  '#94c93d',
];

const REFERENCE_SPECS = [
  { id: 'O(log n)', fn: (x) => Math.log2(Math.max(2, x)) },
  { id: 'O(n)', fn: (x) => Math.max(1, x) },
  { id: 'O(n log n)', fn: (x) => Math.max(1, x) * Math.log2(Math.max(2, x)) },
  { id: 'O(n²)', fn: (x) => Math.max(1, x) ** 2 },
];

const escHtml = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function formatCompactNumber(val) {
  if (!Number.isFinite(val)) return '0';
  const abs = Math.abs(val);
  if (abs >= 1e6) return `${(val / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${(val / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}k`;
  return Number.isInteger(val) ? String(val) : val.toFixed(1);
}

function getCssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function nextPaletteColor(existingSeries = []) {
  const used = new Set(existingSeries.map((s) => s?.color).filter(Boolean));
  return SERIES_PALETTE.find((c) => !used.has(c)) || SERIES_PALETTE[existingSeries.length % SERIES_PALETTE.length];
}

function normalizeSingleSeries(raw, fallbackColor = SERIES_PALETTE[0]) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.samples)) return null;
  const samples = raw.samples
    .filter((pt) => pt && typeof pt.steps === 'number' && pt.dims && typeof pt.dims === 'object')
    .map((pt) => ({ dims: { ...pt.dims }, steps: Number(pt.steps) }));
  return {
    id: raw.id || `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: String(raw.name || 'Algorithm').trim() || 'Algorithm',
    bigO: raw.bigO || '-',
    confidenceLevel: raw.confidenceLevel || 'low',
    confidenceScore: typeof raw.confidenceScore === 'number' ? raw.confidenceScore : null,
    color: raw.color || fallbackColor,
    visible: raw.visible !== false,
    dimensions: raw.dimensions ? { ...raw.dimensions } : null,
    formatHint: raw.formatHint || '',
    samples,
  };
}

export function createSeriesFromAnalysis({ name, complexityResult, color = null }) {
  return normalizeSingleSeries(
    {
      name: String(name || 'Algorithm').trim() || 'Algorithm',
      bigO: complexityResult?.bigO || '-',
      confidenceLevel: complexityResult?.confidenceLevel || 'low',
      confidenceScore:
        typeof complexityResult?.confidenceScore === 'number' ? complexityResult.confidenceScore : null,
      color: color || SERIES_PALETTE[0],
      visible: true,
      dimensions: complexityResult?.dimensions || null,
      formatHint: complexityResult?.formatHint || '',
      samples: Array.isArray(complexityResult?.samples) ? complexityResult.samples : [],
    },
    color || SERIES_PALETTE[0]
  );
}

/**
 * Strictly single-graph file schema (`plot` is a single object, never an array).
 */
export function createSinglePlotDoc({ title = 'Complexity Plot', plot = null } = {}) {
  const cleanPlot = plot ? normalizeSingleSeries(plot, plot.color || SERIES_PALETTE[0]) : null;
  return {
    type: COMPLEXITY_PLOT_FILE_TYPE,
    version: 1,
    title: String(title || cleanPlot?.name || 'Complexity Plot').trim() || 'Complexity Plot',
    axisScale: 'linear',
    xMetric: 'auto',
    showReferences: false,
    plot: cleanPlot,
  };
}

function normalizeSinglePlotDoc(raw) {
  const base = createSinglePlotDoc();
  if (!raw || typeof raw !== 'object') return base;

  // Accept canonical `plot` object; fall back to first entry of legacy `series` array if encountered
  const rawPlot =
    raw.plot && typeof raw.plot === 'object'
      ? raw.plot
      : Array.isArray(raw.series) && raw.series.length > 0
        ? raw.series[0]
        : null;

  return {
    ...base,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : base.title,
    axisScale: raw.axisScale === 'log' ? 'log' : 'linear',
    xMetric: typeof raw.xMetric === 'string' && raw.xMetric ? raw.xMetric : 'auto',
    showReferences: Boolean(raw.showReferences),
    plot: rawPlot ? normalizeSingleSeries(rawPlot, rawPlot.color || SERIES_PALETTE[0]) : null,
  };
}

function stripRuntimeFieldsFromPlot(plot) {
  if (!plot) return null;
  return {
    id: plot.id,
    name: plot.name,
    bigO: plot.bigO,
    confidenceLevel: plot.confidenceLevel,
    confidenceScore: plot.confidenceScore,
    color: plot.color,
    visible: plot.visible !== false,
    dimensions: plot.dimensions || null,
    formatHint: plot.formatHint || '',
    samples: plot.samples,
  };
}

// --- Dimension / X-Metric Extraction & Crossover Detection ---

function getAvailableXMetrics(seriesList) {
  const keySet = new Set();
  for (const s of seriesList) {
    for (const pt of s?.samples || []) {
      for (const k of Object.keys(pt.dims || {})) keySet.add(k);
    }
  }
  const primaries = [...keySet];
  const metrics = [...primaries];
  for (let i = 0; i < primaries.length; i++) {
    for (let j = i + 1; j < primaries.length; j++) {
      metrics.push(`${primaries[i]} + ${primaries[j]}`);
      metrics.push(`${primaries[i]}·${primaries[j]}`);
    }
  }
  return metrics.length > 0 ? metrics : ['n'];
}

function evalSampleX(dims, metric) {
  if (!dims || typeof dims !== 'object') return null;
  if (dims[metric] != null) return Number(dims[metric]);
  if (typeof metric === 'string') {
    if (metric.includes(' + ')) {
      const parts = metric.split(' + ');
      if (parts.every((k) => dims[k] != null)) {
        return parts.reduce((acc, k) => acc + Number(dims[k]), 0);
      }
    }
    if (metric.includes('·')) {
      const parts = metric.split('·');
      if (parts.every((k) => dims[k] != null)) {
        return parts.reduce((acc, k) => acc * Number(dims[k]), 1);
      }
    }
  }
  const firstKey = Object.keys(dims)[0];
  return firstKey ? Number(dims[firstKey]) : null;
}

function extractPointsForSeries(series, xMetric) {
  const byX = new Map();
  for (const pt of series?.samples || []) {
    const x = evalSampleX(pt.dims, xMetric);
    const y = Number(pt.steps);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const prev = byX.get(x);
    if (prev === undefined || y > prev) byX.set(x, y);
  }
  return [...byX.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([x, y]) => ({ x, y }));
}

function interpolateY(points, x) {
  if (!points || points.length === 0) return null;
  if (x < points[0].x || x > points[points.length - 1].x) return null;
  for (let i = 0; i < points.length; i++) {
    if (points[i].x === x) return points[i].y;
    if (i < points.length - 1 && x > points[i].x && x < points[i + 1].x) {
      const frac = (x - points[i].x) / (points[i + 1].x - points[i].x);
      return points[i].y + frac * (points[i + 1].y - points[i].y);
    }
  }
  return null;
}

function computeCrossovers(plottedSeries) {
  const crossovers = [];
  for (let i = 0; i < plottedSeries.length; i++) {
    for (let j = i + 1; j < plottedSeries.length; j++) {
      const a = plottedSeries[i];
      const b = plottedSeries[j];
      if (a.points.length < 2 || b.points.length < 2) continue;

      const xUnion = [...new Set([...a.points.map((p) => p.x), ...b.points.map((p) => p.x)])].sort(
        (u, v) => u - v
      );
      let prev = null;
      for (const x of xUnion) {
        const yA = interpolateY(a.points, x);
        const yB = interpolateY(b.points, x);
        if (yA === null || yB === null) {
          prev = null;
          continue;
        }
        const diff = yA - yB;
        if (prev !== null && prev.diff * diff < 0) {
          const frac = Math.abs(prev.diff) / (Math.abs(prev.diff) + Math.abs(diff));
          const cx = prev.x + frac * (x - prev.x);
          const cy = prev.yA + frac * (yA - prev.yA);
          crossovers.push({ x: cx, y: cy, aName: a.series.name, bName: b.series.name });
        }
        prev = { x, yA, yB, diff };
      }
    }
  }
  return crossovers;
}

// --- Pure Canvas Chart Painter (shared by Full Plotter, Mini Preview & PNG Export) ---

export function drawComplexityChart(
  canvas,
  viewConfig,
  {
    compact = false,
    hoverScreenX = null,
    backgroundFill = null,
    showEmbeddedLegend = false,
    emptyText = 'No visible plots. Run Check TLE or click "+ Combine Plot" to compare saved plots.',
    yAxisLabel = 'Steps',
  } = {}
) {
  const rect = canvas.getBoundingClientRect();
  const cssW = rect.width || canvas.width || 480;
  const cssH = rect.height || canvas.height || 260;
  if (cssW <= 0 || cssH <= 0) return { hoverInfo: null, crossovers: [] };

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const bgCard = backgroundFill || getCssVar('--bg-card', '#1f1f1f');
  const borderCol = getCssVar('--border-color', '#2b2b2b');
  const textPrimary = getCssVar('--text-primary', '#cccccc');
  const textBright = getCssVar('--text-bright', '#ffffff');
  const textMuted = getCssVar('--text-muted', '#858585');
  const fontMono = getCssVar('--font-mono', 'monospace');
  const fontSans = getCssVar('--font-sans', 'sans-serif');

  ctx.fillStyle = bgCard;
  ctx.fillRect(0, 0, cssW, cssH);

  const seriesList = Array.isArray(viewConfig?.series) ? viewConfig.series : [];
  const availableMetrics = getAvailableXMetrics(seriesList);
  const activeMetric =
    viewConfig?.xMetric && viewConfig.xMetric !== 'auto' && availableMetrics.includes(viewConfig.xMetric)
      ? viewConfig.xMetric
      : availableMetrics[0];

  const plotted = seriesList
    .filter((s) => s && s.visible !== false)
    .map((s) => ({ series: s, points: extractPointsForSeries(s, activeMetric) }))
    .filter((item) => item.points.length > 0);

  if (plotted.length === 0) {
    ctx.fillStyle = textMuted;
    ctx.font = `500 13px ${fontSans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(emptyText, cssW / 2, cssH / 2);
    return { hoverInfo: null, crossovers: [], activeMetric };
  }

  const isLog = viewConfig?.axisScale === 'log';
  const pad = compact
    ? { top: 12, right: 14, bottom: 26, left: 46 }
    : { top: showEmbeddedLegend ? 38 : 18, right: 24, bottom: 38, left: 60 };
  const plotW = Math.max(20, cssW - pad.left - pad.right);
  const plotH = Math.max(20, cssH - pad.top - pad.bottom);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of plotted) {
    for (const pt of item.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
  }

  const xDomMin = isLog ? Math.max(1, minX) : Math.min(0, minX);
  const xDomMax = Math.max(xDomMin + 1, maxX);
  const yDomMin = isLog ? Math.max(1, minY) : 0;
  const yDomMax = Math.max(yDomMin + 1, maxY * (isLog ? 1.35 : 1.12));

  const logMinX = Math.log10(Math.max(1, xDomMin));
  const logMaxX = Math.log10(Math.max(10, xDomMax));
  const logMinY = Math.log10(Math.max(1, yDomMin));
  const logMaxY = Math.log10(Math.max(10, yDomMax));

  const mapX = (val) => {
    if (isLog) {
      const lv = Math.log10(Math.max(1, val));
      return pad.left + ((lv - logMinX) / Math.max(1e-6, logMaxX - logMinX)) * plotW;
    }
    return pad.left + ((val - xDomMin) / Math.max(1e-6, xDomMax - xDomMin)) * plotW;
  };

  const mapY = (val) => {
    if (isLog) {
      const lv = Math.log10(Math.max(1, val));
      return pad.top + plotH - ((lv - logMinY) / Math.max(1e-6, logMaxY - logMinY)) * plotH;
    }
    return pad.top + plotH - ((val - yDomMin) / Math.max(1e-6, yDomMax - yDomMin)) * plotH;
  };

  // 1. Gridlines & Axis Ticks
  const yTicks = compact ? 3 : 5;
  const xTicks = compact ? 4 : 6;

  ctx.save();
  ctx.strokeStyle = borderCol;
  ctx.lineWidth = 1;
  ctx.font = `500 ${compact ? 10 : 11}px ${fontMono}`;
  ctx.fillStyle = textMuted;

  for (let i = 0; i <= yTicks; i++) {
    const frac = i / yTicks;
    const yVal = isLog
      ? 10 ** (logMinY + frac * (logMaxY - logMinY))
      : yDomMin + frac * (yDomMax - yDomMin);
    const py = Math.round(pad.top + plotH - frac * plotH) + 0.5;
    ctx.beginPath();
    ctx.moveTo(pad.left, py);
    ctx.lineTo(pad.left + plotW, py);
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(formatCompactNumber(Math.round(yVal)), pad.left - 6, py);
  }

  for (let i = 0; i <= xTicks; i++) {
    const frac = i / xTicks;
    const xVal = isLog
      ? 10 ** (logMinX + frac * (logMaxX - logMinX))
      : xDomMin + frac * (xDomMax - xDomMin);
    const px = Math.round(pad.left + frac * plotW) + 0.5;
    ctx.beginPath();
    ctx.moveTo(px, pad.top);
    ctx.lineTo(px, pad.top + plotH);
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(formatCompactNumber(Math.round(xVal)), px, pad.top + plotH + 5);
  }

  ctx.strokeStyle = textMuted;
  ctx.globalAlpha = 0.55;
  ctx.beginPath();
  ctx.moveTo(pad.left, pad.top);
  ctx.lineTo(pad.left, pad.top + plotH);
  ctx.lineTo(pad.left + plotW, pad.top + plotH);
  ctx.stroke();
  ctx.restore();

  if (!compact) {
    ctx.save();
    ctx.font = `600 11px ${fontSans}`;
    ctx.fillStyle = textPrimary;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${activeMetric}${isLog ? ' (log₁₀)' : ''}`, pad.left + plotW / 2, cssH - 4);

    ctx.translate(14, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`${yAxisLabel}${isLog ? ' (log₁₀)' : ''}`, 0, 0);
    ctx.restore();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(pad.left, pad.top, plotW, plotH);
  ctx.clip();

  // 2. Theoretical Reference Curves
  if (viewConfig?.showReferences && !compact && plotted[0].points.length >= 2) {
    const anchorPts = plotted[0].points;
    const anchor = anchorPts[Math.floor(anchorPts.length / 2)];
    const stepsCount = 48;

    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.lineWidth = 1.25;
    ctx.font = `600 10px ${fontMono}`;

    REFERENCE_SPECS.forEach((ref) => {
      const scaleK = anchor.y / Math.max(1e-6, ref.fn(anchor.x));
      ctx.strokeStyle = textMuted;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      let started = false;
      let labelPt = null;

      for (let s = 0; s <= stepsCount; s++) {
        const frac = s / stepsCount;
        const xv = isLog
          ? 10 ** (logMinX + frac * (logMaxX - logMinX))
          : Math.max(1, xDomMin + frac * (xDomMax - xDomMin));
        const yv = scaleK * ref.fn(xv);
        if (!Number.isFinite(yv) || yv <= 0) continue;
        const px = mapX(xv);
        const py = mapY(yv);
        if (!started) { ctx.moveTo(px, py); started = true; }
        else ctx.lineTo(px, py);
        if (py >= pad.top + 12 && py <= pad.top + plotH - 8 && px <= pad.left + plotW - 44) {
          labelPt = { x: px, y: py };
        }
      }
      ctx.stroke();

      if (labelPt) {
        ctx.globalAlpha = 0.85;
        ctx.fillStyle = textMuted;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(ref.id, labelPt.x + 4, labelPt.y - 2);
      }
    });
    ctx.restore();
  }

  // 3. Measured Curves & Points
  for (const { series, points } of plotted) {
    ctx.save();
    ctx.strokeStyle = series.color;
    ctx.lineWidth = compact ? 2 : 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    points.forEach((pt, idx) => {
      const px = mapX(pt.x);
      const py = mapY(pt.y);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();

    ctx.fillStyle = series.color;
    const rad = compact ? 2.8 : 4;
    for (const pt of points) {
      ctx.beginPath();
      ctx.arc(mapX(pt.x), mapY(pt.y), rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // 4. Crossover Point Markers
  const crossovers = computeCrossovers(plotted);
  if (!compact && crossovers.length > 0) {
    ctx.save();
    for (const cr of crossovers) {
      const cx = mapX(cr.x);
      const cy = mapY(cr.y);
      ctx.beginPath();
      ctx.arc(cx, cy, 6, 0, Math.PI * 2);
      ctx.fillStyle = bgCard;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = textBright;
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.restore();

  // 5. Embedded Legend (for PNG export)
  if (showEmbeddedLegend) {
    ctx.save();
    ctx.font = `600 11px ${fontSans}`;
    let lx = pad.left;
    const ly = 14;
    for (const { series } of plotted) {
      const label = `${series.name} (${series.bigO})`;
      ctx.fillStyle = series.color;
      ctx.fillRect(lx, ly - 5, 10, 10);
      ctx.fillStyle = textBright;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 14, ly);
      lx += 24 + ctx.measureText(label).width;
      if (lx > cssW - 40) break;
    }
    ctx.restore();
  }

  // 6. Hover Crosshair & Tooltip Data
  let hoverInfo = null;
  if (!compact && hoverScreenX !== null && hoverScreenX >= pad.left && hoverScreenX <= pad.left + plotW) {
    const allXs = [...new Set(plotted.flatMap((p) => p.points.map((pt) => pt.x)))].sort((a, b) => a - b);
    let nearestX = allXs[0];
    let bestDist = Infinity;
    for (const x of allXs) {
      const d = Math.abs(mapX(x) - hoverScreenX);
      if (d < bestDist) {
        bestDist = d;
        nearestX = x;
      }
    }

    const hx = Math.round(mapX(nearestX)) + 0.5;
    ctx.save();
    ctx.strokeStyle = textMuted;
    ctx.setLineDash([4, 4]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, pad.top);
    ctx.lineTo(hx, pad.top + plotH);
    ctx.stroke();
    ctx.restore();

    const rows = [];
    for (const { series, points } of plotted) {
      const exact = points.find((p) => p.x === nearestX);
      const yVal = exact ? exact.y : interpolateY(points, nearestX);
      if (yVal !== null) {
        const py = mapY(yVal);
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, py, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = series.color;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = textBright;
        ctx.stroke();
        ctx.restore();
        rows.push({
          name: series.name,
          bigO: series.bigO,
          color: series.color,
          steps: Math.round(yVal),
          interpolated: !exact,
        });
      }
    }

    hoverInfo = { x: nearestX, metric: activeMetric, screenX: hx, rows };
  }

  return { hoverInfo, crossovers, activeMetric };
}

// --- Plugin Mount ---

export function mountComplexityPlot(ctx) {
  const RENDERER_ID = `${ctx.pluginKey || 'python'}:complexity-plot`;
  const { appState, api, explorerRegistry } = ctx;
  const { tr, showToast, openEditorTab } = api;
  const {
    VFS_PATHS,
    normalizeVfsPath,
    getBaseName,
    readJsonFile,
    writeJsonFile,
    openExplorerFilePicker,
    openExplorerSaveDialog,
    requestExplorerRefresh,
  } = explorerRegistry;

  function isPlotTab(tab) {
    if (!tab) return false;
    if (tab.rendererId === RENDERER_ID) return true;
    if (tab.ext === '.json' && tab.isVfs && tab.path) {
      const parsed = readJsonFile(tab.path);
      return parsed.ok && parsed.data?.type === COMPLEXITY_PLOT_FILE_TYPE;
    }
    return false;
  }

  function findActivePlotTab() {
    const active = api.getActiveEditorTab?.();
    if (active && isPlotTab(active)) return active;
    const all = api.getOpenEditorTabs?.() || [];
    return all.find(isPlotTab) || null;
  }

  function getTabOverlays(tab) {
    if (!Array.isArray(tab._compareOverlays)) tab._compareOverlays = [];
    return tab._compareOverlays;
  }

  function readPrimaryDocFromTab(tab, rawContent = null) {
    if (tab.kind === 'virtual' && tab.data) {
      return normalizeSinglePlotDoc(tab.data);
    }
    const text = rawContent ?? appState.hooks.editorTabs?.getTabLiveText(tab);
    if (typeof text === 'string' && text.trim()) {
      try {
        return normalizeSinglePlotDoc(JSON.parse(text));
      } catch {}
    }
    if (tab.isVfs && tab.path) {
      const parsed = readJsonFile(tab.path);
      if (parsed.ok) return normalizeSinglePlotDoc(parsed.data);
    }
    return createSinglePlotDoc();
  }

  /**
   * Commits ONLY the single primary plot document to the tab's file draft/data.
   * View-only overlays are never written to the file.
   */
  function commitPrimaryDocToTab(tab, doc) {
    const cleanDoc = {
      type: COMPLEXITY_PLOT_FILE_TYPE,
      version: 1,
      title: doc.title,
      axisScale: doc.axisScale === 'log' ? 'log' : 'linear',
      xMetric: doc.xMetric || 'auto',
      showReferences: Boolean(doc.showReferences),
      plot: stripRuntimeFieldsFromPlot(doc.plot),
    };
    if (tab.kind === 'virtual') {
      tab.data = cleanDoc;
      tab.dirty = Boolean(cleanDoc.plot);
      appState.hooks.editorTabs?.renderTabStrip?.();
      appState.hooks.editorTabs?.syncHeaderControls?.();
    } else {
      const nextText = JSON.stringify(cleanDoc, null, 2);
      tab.draft = nextText;
      tab.dirty = nextText !== tab.savedContent;
      if (typeof appState.hooks.editorTabs?.notifyTabDraftChanged === 'function') {
        appState.hooks.editorTabs.notifyTabDraftChanged(tab);
      } else {
        appState.hooks.editorTabs?.renderTabStrip?.();
        appState.hooks.editorTabs?.syncHeaderControls?.();
      }
    }
  }

  /**
   * Saves strictly ONE plot to a `.json` file in My Files.
   */
  async function saveSinglePlotAsNewFile(singlePlot, { title = null, axisScale = 'linear', xMetric = 'auto', showReferences = false, initialPath = VFS_PATHS.ROOT } = {}) {
    if (!singlePlot) {
      showToast(tr('cplot.noSinglePlotToSave', 'No single plot to save.'), 'info');
      return null;
    }
    const plotName = title || singlePlot.name || 'complexity-plot';
    const cleanFileName =
      String(plotName)
        .trim()
        .replace(/[<>:"/\\|?*]+/g, '_')
        .replace(/\.json$/i, '') || 'complexity-plot';

    const targetPath = await openExplorerSaveDialog({
      title: tr('cplot.savePlotAsTitle', 'Save Plot "{name}" As', { name: singlePlot.name }),
      defaultFileName: `${cleanFileName}.json`,
      initialPath: initialPath || VFS_PATHS.ROOT,
      requiredExt: '.json',
    });
    if (!targetPath) return null;

    const payload = {
      type: COMPLEXITY_PLOT_FILE_TYPE,
      version: 1,
      title: plotName,
      axisScale: axisScale === 'log' ? 'log' : 'linear',
      xMetric: xMetric || 'auto',
      showReferences: Boolean(showReferences),
      plot: stripRuntimeFieldsFromPlot(singlePlot),
      updatedAt: new Date().toISOString(),
    };

    const res = writeJsonFile(targetPath, payload, { source: 'app', persist: true, immediate: true });
    if (!res.ok) {
      showToast(tr('cplot.saveFailedQuota', 'Failed to save plot (check storage quota).'), 'error');
      return null;
    }
    requestExplorerRefresh();
    showToast(tr('common.savedFile', 'Saved "{name}"', { name: getBaseName(targetPath) }), 'success', 1600);
    return targetPath;
  }

  function openPlotFileTab(vfsPath) {
    const norm = normalizeVfsPath(vfsPath);
    return openEditorTab({
      path: norm,
      title: getBaseName(norm),
      isVfs: true,
      isReadOnly: false,
      rendererId: RENDERER_ID,
      viewMode: 'preview',
    });
  }

  function openLivePlotFromAnalysis({ name, complexityResult }) {
    const plot = createSeriesFromAnalysis({ name, complexityResult });
    const doc = createSinglePlotDoc({ title: plot.name, plot });
    return openEditorTab({
      id: `virtual:cplot:${Date.now().toString(36)}`,
      kind: 'virtual',
      title: `${plot.name}.plot.json`,
      ext: '.json',
      rendererId: RENDERER_ID,
      viewMode: 'preview',
      data: doc,
    });
  }

  function addSeriesToActivePlot({ name, complexityResult }) {
    const targetTab = findActivePlotTab();
    if (!targetTab) {
      return openLivePlotFromAnalysis({ name, complexityResult });
    }
    const primaryDoc = readPrimaryDocFromTab(targetTab);
    const overlays = getTabOverlays(targetTab);
    const existing = [...(primaryDoc.plot ? [primaryDoc.plot] : []), ...overlays];
    const overlaySeries = createSeriesFromAnalysis({
      name,
      complexityResult,
      color: nextPaletteColor(existing),
    });
    overlaySeries._isOverlay = true;
    overlaySeries._isUnsavedOverlay = true;
    overlays.push(overlaySeries);

    if (targetTab.id === api.getActiveEditorTab?.()?.id) {
      appState.hooks.editorTabs?.renderActiveTab?.();
    } else {
      appState.hooks.editorTabs?.activateTab(targetTab.id);
    }
    showToast(
      tr('cplot.overlaidToast', 'Overlaid "{name}" onto {tab} (view-only)', {
        name: overlaySeries.name,
        tab: targetTab.title,
      }),
      'success',
      1800
    );
    return targetTab;
  }

  function overlayPlotFileIntoTab(targetTab, sourceVfsPath) {
    const parsed = readJsonFile(sourceVfsPath);
    if (!parsed.ok || parsed.data?.type !== COMPLEXITY_PLOT_FILE_TYPE) {
      showToast(tr('cplot.invalidPlotFile', 'Selected file is not a valid complexity plot.'), 'error');
      return false;
    }
    const incomingDoc = normalizeSinglePlotDoc(parsed.data);
    if (!incomingDoc.plot) {
      showToast(tr('cplot.noPlotData', 'No plot data found in selected file.'), 'info');
      return false;
    }
    const primaryDoc = readPrimaryDocFromTab(targetTab);
    const overlays = getTabOverlays(targetTab);
    const existing = [...(primaryDoc.plot ? [primaryDoc.plot] : []), ...overlays];

    overlays.push({
      ...incomingDoc.plot,
      id: `ov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      color: nextPaletteColor(existing),
      visible: true,
      _isOverlay: true,
      _isUnsavedOverlay: false,
      _sourcePath: normalizeVfsPath(sourceVfsPath),
    });

    if (targetTab.id === api.getActiveEditorTab?.()?.id) {
      appState.hooks.editorTabs?.renderActiveTab?.();
    } else {
      appState.hooks.editorTabs?.activateTab(targetTab.id);
    }
    showToast(
      tr('cplot.combinedIntoView', 'Combined "{name}" into view', { name: getBaseName(sourceVfsPath) }),
      'success',
      1600
    );
    return true;
  }

  // --- Register Unified Editor Renderer (`type: "complexity-plot"`) ---
  ctx.registerEditorRenderer({
    id: RENDERER_ID,
    fileTypes: [COMPLEXITY_PLOT_FILE_TYPE],
    getSourceText: (tab) => JSON.stringify(readPrimaryDocFromTab(tab), null, 2),
    renderPreview(paneEl, tab, rawContent) {
      const doc = readPrimaryDocFromTab(tab, rawContent);
      const overlays = getTabOverlays(tab);
      let hoverScreenX = null;

      const getAllCombinedSeries = () => [
        ...(doc.plot ? [doc.plot] : []),
        ...overlays,
      ];

      paneEl.innerHTML = `
        <div class="cplot-shell">
          <div class="cplot-toolbar">
            <div class="cplot-toolbar-left">
              <div class="cplot-seg" role="group" aria-label="${escHtml(tr('cplot.axisScaleAria', 'Axis Scale'))}">
                <button type="button" class="cplot-seg-btn${doc.axisScale === 'linear' ? ' active' : ''}" data-scale="linear">${escHtml(tr('cplot.scaleLinear', 'Linear'))}</button>
                <button type="button" class="cplot-seg-btn${doc.axisScale === 'log' ? ' active' : ''}" data-scale="log">${escHtml(tr('cplot.scaleLogLog', 'Log-Log'))}</button>
              </div>
              <label class="cplot-x-select-wrap">
                <span>X:</span>
                <select class="param-input-field cplot-x-select"></select>
              </label>
              <label class="cplot-ref-toggle">
                <input type="checkbox" class="filter-checkbox cplot-ref-chk"${doc.showReferences ? ' checked' : ''} />
                <span>${escHtml(tr('cplot.bigORef', 'Big-O Ref'))}</span>
              </label>
            </div>
            <div class="cplot-toolbar-right">
              <button type="button" class="vscode-btn-secondary cplot-btn cplot-combine-btn" title="${escHtml(tr('cplot.combinePlotTitle', 'Overlay another saved plot from My Files for comparison'))}">${escHtml(tr('cplot.combinePlotBtn', '+ Combine Plot'))}</button>
              <button type="button" class="vscode-btn-secondary cplot-btn cplot-save-as-btn">${escHtml(tab.kind === 'virtual' ? tr('cplot.savePlotEllipsis', 'Save Plot...') : tr('cplot.saveAsBtn', 'Save As...'))}</button>
              <button type="button" class="vscode-btn-secondary cplot-btn cplot-png-btn" title="${escHtml(tr('cplot.downloadPngTitle', 'Download chart as PNG'))}">${escHtml(tr('cplot.pngBtn', 'PNG'))}</button>
            </div>
          </div>

          <div class="cplot-canvas-stage">
            <canvas class="cplot-canvas"></canvas>
            <div class="cplot-tooltip" style="display: none;"></div>
          </div>

          <div class="cplot-crossovers" style="display: none;"></div>
          <div class="cplot-legend"></div>
        </div>
      `;

      const canvas = paneEl.querySelector('.cplot-canvas');
      const stageEl = paneEl.querySelector('.cplot-canvas-stage');
      const tooltipEl = paneEl.querySelector('.cplot-tooltip');
      const crossoversEl = paneEl.querySelector('.cplot-crossovers');
      const legendEl = paneEl.querySelector('.cplot-legend');
      const xSelect = paneEl.querySelector('.cplot-x-select');
      const refChk = paneEl.querySelector('.cplot-ref-chk');
      const saveAsBtn = paneEl.querySelector('.cplot-save-as-btn');

      const syncSaveButtonState = () => {
        const hasMultiple = getAllCombinedSeries().length > 1;
        const hasSingleSaveable = Boolean(doc.plot) && overlays.length === 0;
        saveAsBtn.disabled = !hasSingleSaveable;
        saveAsBtn.style.opacity = hasSingleSaveable ? '1' : '0.45';
        saveAsBtn.title = hasMultiple
          ? tr('cplot.saveDisabledMultiTitle', 'Each plot file can only store 1 graph. Remove combined overlays to save, or save individual unsaved curves below.')
          : !doc.plot
            ? tr('cplot.noPrimaryPlot', 'No primary plot to save.')
            : tr('cplot.saveSinglePlotTitle', 'Save this single plot to My Files');
      };

      const syncXOptions = () => {
        const metrics = getAvailableXMetrics(getAllCombinedSeries());
        const cur = doc.xMetric !== 'auto' && metrics.includes(doc.xMetric) ? doc.xMetric : metrics[0];
        xSelect.innerHTML = metrics
          .map((m) => `<option value="${escHtml(m)}"${m === cur ? ' selected' : ''}>${escHtml(m)}</option>`)
          .join('');
      };

      const renderLegend = () => {
        legendEl.innerHTML = '';
        const allSeries = getAllCombinedSeries();
        if (allSeries.length === 0) {
          legendEl.innerHTML = `<span class="playback-muted-label" style="font-size: 0.78rem;">${escHtml(tr('cplot.noPlotsLoaded', 'No plots loaded. Click "+ Combine Plot" to compare saved plots.'))}</span>`;
          return;
        }

        const buildChip = (series, { isOverlay, overlayIdx = -1 }) => {
          const chip = document.createElement('div');
          chip.className = `cplot-series-chip${series.visible === false ? ' is-hidden' : ''}`;
          const overlayBadge = isOverlay
            ? `<span class="cplot-series-bigo" style="opacity: 0.75;">${escHtml(tr('cplot.overlayBadge', 'overlay'))}</span>`
            : '';
          const saveOverlayBtnHtml =
            isOverlay && series._isUnsavedOverlay
              ? `<button type="button" class="syllabus-mini-btn cplot-save-ov-btn" title="${escHtml(tr('cplot.saveOverlayTitle', 'Save this plot as its own file'))}">${escHtml(tr('common.save', 'Save'))}</button>`
              : '';
          const removeBtnHtml = isOverlay
            ? `<button type="button" class="cplot-series-del" title="${escHtml(tr('cplot.removeOverlayTitle', 'Remove overlay from comparison'))}">&times;</button>`
            : '';

          chip.innerHTML = `
            <input type="checkbox" class="filter-checkbox cplot-series-vis"${series.visible !== false ? ' checked' : ''} title="${escHtml(tr('cplot.toggleCurveTitle', 'Show / hide curve'))}" />
            <button type="button" class="cplot-color-swatch" style="background: ${escHtml(series.color)};" title="${escHtml(tr('cplot.changeColorTitle', 'Click to change color'))}"></button>
            <span class="cplot-series-name" title="${isOverlay ? escHtml(series.name) : escHtml(tr('cplot.clickToRename', 'Click to rename'))}">${escHtml(series.name)}</span>
            <span class="cplot-series-bigo">${escHtml(series.bigO || '-')}</span>
            ${overlayBadge}
            ${saveOverlayBtnHtml}
            ${removeBtnHtml}
          `;

          chip.querySelector('.cplot-series-vis').addEventListener('change', (e) => {
            series.visible = e.target.checked;
            if (!isOverlay) commitPrimaryDocToTab(tab, doc);
            redraw();
            renderLegend();
          });

          chip.querySelector('.cplot-color-swatch').addEventListener('click', () => {
            const curIdx = SERIES_PALETTE.indexOf(series.color);
            series.color = SERIES_PALETTE[(curIdx + 1) % SERIES_PALETTE.length];
            if (!isOverlay) commitPrimaryDocToTab(tab, doc);
            redraw();
            renderLegend();
          });

          if (!isOverlay) {
            const nameSpan = chip.querySelector('.cplot-series-name');
            nameSpan.addEventListener('click', () => {
              const inp = document.createElement('input');
              inp.type = 'text';
              inp.className = 'param-input-field cplot-rename-input';
              inp.value = series.name;
              nameSpan.replaceWith(inp);
              inp.focus();
              inp.select();
              const done = () => {
                const next = inp.value.trim();
                if (next && next !== series.name) {
                  series.name = next;
                  doc.title = next;
                  commitPrimaryDocToTab(tab, doc);
                }
                renderLegend();
                redraw();
              };
              inp.onblur = done;
              inp.onkeydown = (ev) => {
                ev.stopPropagation();
                if (ev.key === 'Enter') { ev.preventDefault(); done(); }
                if (ev.key === 'Escape') { ev.preventDefault(); renderLegend(); }
              };
            });
          }

          chip.querySelector('.cplot-save-ov-btn')?.addEventListener('click', async () => {
            const savedPath = await saveSinglePlotAsNewFile(series, {
              title: series.name,
              axisScale: doc.axisScale,
              xMetric: doc.xMetric,
              showReferences: doc.showReferences,
            });
            if (savedPath) {
              series._isUnsavedOverlay = false;
              series._sourcePath = savedPath;
              renderLegend();
            }
          });

          chip.querySelector('.cplot-series-del')?.addEventListener('click', () => {
            if (overlayIdx >= 0) overlays.splice(overlayIdx, 1);
            syncXOptions();
            syncSaveButtonState();
            renderLegend();
            redraw();
          });

          legendEl.appendChild(chip);
        };

        if (doc.plot) buildChip(doc.plot, { isOverlay: false });
        overlays.forEach((ov, idx) => buildChip(ov, { isOverlay: true, overlayIdx: idx }));
      };

      const redraw = () => {
        const res = drawComplexityChart(
          canvas,
          {
            axisScale: doc.axisScale,
            xMetric: doc.xMetric,
            showReferences: doc.showReferences,
            series: getAllCombinedSeries(),
          },
          {
            hoverScreenX,
            emptyText: tr('cplot.emptyCanvasMsg', 'No visible plots. Run Check TLE or click "+ Combine Plot" to compare saved plots.'),
            yAxisLabel: tr('cplot.yAxisSteps', 'Steps'),
          }
        );

        if (res.crossovers && res.crossovers.length > 0) {
          crossoversEl.style.display = 'flex';
          crossoversEl.innerHTML = res.crossovers
            .map(
              (c) =>
                `<span class="cplot-crossover-pill">${escHtml(tr('cplot.crossoverPrefix', 'Crossover:'))} <strong>${escHtml(c.aName)}</strong> × <strong>${escHtml(c.bName)}</strong> @ ${escHtml(res.activeMetric)} ≈ ${formatCompactNumber(Math.round(c.x))}</span>`
            )
            .join('');
        } else {
          crossoversEl.style.display = 'none';
        }

        if (res.hoverInfo && res.hoverInfo.rows.length > 0) {
          tooltipEl.style.display = 'flex';
          tooltipEl.innerHTML = `
            <div class="cplot-tt-head">${escHtml(res.hoverInfo.metric)} = ${Number(res.hoverInfo.x).toLocaleString()}</div>
            ${res.hoverInfo.rows
              .map(
                (r) => `
              <div class="cplot-tt-row">
                <span class="cplot-tt-dot" style="background: ${escHtml(r.color)};"></span>
                <span class="cplot-tt-name">${escHtml(r.name)}</span>
                <span class="cplot-tt-val">${r.interpolated ? '~' : ''}${r.steps.toLocaleString()}</span>
              </div>`
              )
              .join('')}
          `;
          const stageW = stageEl.clientWidth;
          const ttW = tooltipEl.offsetWidth || 150;
          const placeLeft = res.hoverInfo.screenX + 14 + ttW > stageW;
          tooltipEl.style.left = `${Math.max(8, placeLeft ? res.hoverInfo.screenX - ttW - 12 : res.hoverInfo.screenX + 12)}px`;
          tooltipEl.style.top = '10px';
        } else {
          tooltipEl.style.display = 'none';
        }
      };

      paneEl.querySelectorAll('.cplot-seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          doc.axisScale = btn.getAttribute('data-scale') === 'log' ? 'log' : 'linear';
          paneEl.querySelectorAll('.cplot-seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
          if (doc.plot) commitPrimaryDocToTab(tab, doc);
          redraw();
        });
      });

      xSelect.addEventListener('change', () => {
        doc.xMetric = xSelect.value;
        if (doc.plot) commitPrimaryDocToTab(tab, doc);
        redraw();
      });

      refChk.addEventListener('change', () => {
        doc.showReferences = refChk.checked;
        if (doc.plot) commitPrimaryDocToTab(tab, doc);
        redraw();
      });

      paneEl.querySelector('.cplot-combine-btn').addEventListener('click', async () => {
        const picked = await openExplorerFilePicker({
          title: tr('cplot.combineDialogTitle', 'Combine Complexity Plot Into View'),
          allowedTypes: [COMPLEXITY_PLOT_FILE_TYPE],
          initialPath: VFS_PATHS.ROOT,
        });
        if (!picked) return;
        overlayPlotFileIntoTab(tab, picked);
      });

      saveAsBtn.addEventListener('click', async () => {
        if (overlays.length > 0) {
          showToast(
            tr('cplot.singleGraphOnlyToast', 'A plot file can only contain one graph. Remove overlays first or save individual plots.'),
            'info',
            2600
          );
          return;
        }
        if (!doc.plot) return;
        const currentDir =
          tab.isVfs && tab.path && tab.path.includes('/')
            ? normalizeVfsPath(tab.path).slice(0, normalizeVfsPath(tab.path).lastIndexOf('/'))
            : VFS_PATHS.ROOT;
        const savedPath = await saveSinglePlotAsNewFile(doc.plot, {
          title: doc.title || doc.plot.name,
          axisScale: doc.axisScale,
          xMetric: doc.xMetric,
          showReferences: doc.showReferences,
          initialPath: currentDir,
        });
        if (!savedPath) return;
        if (tab.kind === 'virtual') {
          const oldId = tab.id;
          openPlotFileTab(savedPath);
          api.closeEditorTab(oldId);
        } else {
          openPlotFileTab(savedPath);
        }
      });

      paneEl.querySelector('.cplot-png-btn').addEventListener('click', () => {
        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = 1280;
        exportCanvas.height = 720;
        exportCanvas.style.width = '1280px';
        exportCanvas.style.height = '720px';
        drawComplexityChart(
          exportCanvas,
          {
            axisScale: doc.axisScale,
            xMetric: doc.xMetric,
            showReferences: doc.showReferences,
            series: getAllCombinedSeries(),
          },
          {
            compact: false,
            showEmbeddedLegend: true,
            emptyText: tr('cplot.emptyCanvasMsg', 'No visible plots. Run Check TLE or click "+ Combine Plot" to compare saved plots.'),
            yAxisLabel: tr('cplot.yAxisSteps', 'Steps'),
          }
        );
        const a = document.createElement('a');
        a.href = exportCanvas.toDataURL('image/png');
        a.download = `${(doc.title || 'complexity-plot').replace(/\s+/g, '_')}.png`;
        a.click();
      });

      canvas.addEventListener('pointermove', (e) => {
        const rect = canvas.getBoundingClientRect();
        hoverScreenX = e.clientX - rect.left;
        redraw();
      });
      canvas.addEventListener('pointerleave', () => {
        hoverScreenX = null;
        redraw();
      });

      const ro = new ResizeObserver(() => requestAnimationFrame(redraw));
      ro.observe(stageEl);

      const themeObs = new MutationObserver(() => requestAnimationFrame(redraw));
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

      syncXOptions();
      syncSaveButtonState();
      renderLegend();
      requestAnimationFrame(redraw);

      return () => {
        ro.disconnect();
        themeObs.disconnect();
      };
    },
  });

  // --- Register Explorer File Type & Right-Click Combine Action ---
  ctx.registerFileType(COMPLEXITY_PLOT_FILE_TYPE, {
    get label() { return tr('cplot.fileTypeLabel', 'Complexity Plot'); },
    get badge() { return tr('cplot.fileTypeBadge', 'Plot'); },
    onOpen: (vfsPath) => {
      openPlotFileTab(vfsPath);
    },
  });

  ctx.registerContextMenuAction({
    id: 'combine-complexity-plot',
    get label() { return tr('cplot.addToOpenPlot', 'Add to Open Complexity Plot'); },
    match: ({ isDir, fileType }) => !isDir && fileType === COMPLEXITY_PLOT_FILE_TYPE,
    run: ({ fullPath }) => {
      const activePlot = findActivePlotTab();
      if (!activePlot) {
        openPlotFileTab(fullPath);
        return;
      }
      overlayPlotFileIntoTab(activePlot, fullPath);
    },
  });

  ctx.registerCommandProvider(() => [
    {
      label: tr('cplot.openComparisonBoard', 'Open Complexity Plot Comparison Board'),
      category: tr('cmd.catAction', 'Action'),
      run: () => {
        const boardTitle = tr('cplot.comparePlotsTitle', 'Compare Plots');
        openEditorTab({
          id: `virtual:cplot:${Date.now().toString(36)}`,
          kind: 'virtual',
          title: boardTitle,
          ext: '.json',
          rendererId: RENDERER_ID,
          viewMode: 'preview',
          data: createSinglePlotDoc({ title: boardTitle, plot: null }),
        });
      },
    },
  ]);

  ctx.onLocaleChange(() => {
    const active = api.getActiveEditorTab?.();
    if (active && isPlotTab(active) && active.kind !== 'virtual') {
      api.updateCodeViewPane?.();
    }
  });

  return {
    openLivePlotFromAnalysis,
    addSeriesToActivePlot,
    saveAnalysisAsPlotFile: async ({ name, complexityResult }) => {
      const plot = createSeriesFromAnalysis({ name, complexityResult });
      const savedPath = await saveSinglePlotAsNewFile(plot, { title: plot.name });
      if (savedPath) openPlotFileTab(savedPath);
      return savedPath;
    },
    drawMiniPreview(canvas, { name, complexityResult }) {
      const plot = createSeriesFromAnalysis({ name, complexityResult });
      drawComplexityChart(
        canvas,
        { axisScale: 'linear', xMetric: 'auto', showReferences: false, series: [plot] },
        { compact: true }
      );
    },
  };
}