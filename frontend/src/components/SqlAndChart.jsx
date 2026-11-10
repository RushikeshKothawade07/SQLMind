import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BarChart3,
  BarChartHorizontal,
  Check,
  Copy,
  Download,
  Hash,
  PieChart,
  ScatterChart,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
} from 'lucide-react';

const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'FULL',
  'CROSS', 'ON', 'AS', 'WITH', 'GROUP', 'BY', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET',
  'UNION', 'ALL', 'INTERSECT', 'EXCEPT', 'DISTINCT', 'AND', 'OR', 'NOT', 'IN',
  'EXISTS', 'BETWEEN', 'LIKE', 'ILIKE', 'IS', 'NULL', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'CAST', 'TRY_CAST', 'NULLIF', 'COALESCE', 'ASC', 'DESC', 'OVER',
  'PARTITION', 'ROWS', 'RANGE', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'STRFTIME',
  'SUBSTR', 'YEAR', 'MONTH', 'DOUBLE', 'VARCHAR', 'BIGINT', 'INTEGER', 'REAL',
]);

function tokenizeSqlLine(line) {
  const regex = /('(?:[^']|'')*'|"(?:[^"]|"")*"|--.*$|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const parts = [];
  let lastIdx = 0;
  let match;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIdx) {
      parts.push({ text: line.slice(lastIdx, match.index), kind: 'plain' });
    }
    const tok = match[0];
    if (tok.startsWith('--')) {
      parts.push({ text: tok, kind: 'comment' });
    } else if (tok.startsWith("'")) {
      parts.push({ text: tok, kind: 'string' });
    } else if (tok.startsWith('"')) {
      parts.push({ text: tok, kind: 'ident' });
    } else if (/^\d/.test(tok)) {
      parts.push({ text: tok, kind: 'number' });
    } else if (SQL_KEYWORDS.has(tok.toUpperCase())) {
      parts.push({ text: tok, kind: 'keyword' });
    } else {
      parts.push({ text: tok, kind: 'plain' });
    }
    lastIdx = regex.lastIndex;
  }
  if (lastIdx < line.length) {
    parts.push({ text: line.slice(lastIdx), kind: 'plain' });
  }
  return parts;
}

export function CopySqlButton({ text, onCopied, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (onCopied) onCopied('Copied SQL to clipboard');
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-zinc-900/90 px-2.5 py-1 text-xs font-medium text-zinc-300 transition hover:border-cyan-500/40 hover:text-white"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
      {copied ? 'Copied' : label}
    </button>
  );
}

export function SqlCodeBlock({
  sql,
  onCopied,
  maxHeightClass = 'max-h-56',
  showCopy = true,
  className = '',
}) {
  const lines = useMemo(() => (sql || '').split('\n'), [sql]);

  return (
    <div className={`relative group ${className}`}>
      {showCopy && sql && (
        <div className="absolute right-2.5 top-2.5 z-10">
          <CopySqlButton text={sql} onCopied={onCopied} />
        </div>
      )}
      <pre
        className={`${maxHeightClass} overflow-auto rounded-lg border border-white/[0.08] bg-[#09090B] p-3.5 ${
          showCopy ? 'pr-20' : ''
        } font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words`}
      >
        {lines.map((line, lIdx) => (
          <div key={lIdx} className="flex">
            <span className="mr-3 inline-block w-5 shrink-0 select-none text-right text-[11px] text-zinc-600">
              {lIdx + 1}
            </span>
            <span className="flex-1">
              {tokenizeSqlLine(line).map((part, pIdx) => {
                const cls =
                  part.kind === 'keyword'
                    ? 'text-cyan-400 font-semibold'
                    : part.kind === 'string'
                      ? 'text-emerald-400'
                      : part.kind === 'ident'
                        ? 'text-sky-200'
                        : part.kind === 'number'
                          ? 'text-amber-300'
                          : part.kind === 'comment'
                            ? 'text-zinc-500 italic'
                            : 'text-zinc-200';
                return (
                  <span key={pIdx} className={cls}>
                    {part.text}
                  </span>
                );
              })}
              {line === '' ? '\u00A0' : null}
            </span>
          </div>
        ))}
      </pre>
    </div>
  );
}

const SERIES_PALETTE = [
  { hex: '#06b6d4', fill: 'rgba(6, 182, 212, 0.82)', soft: 'rgba(6, 182, 212, 0.16)', text: 'text-cyan-300', dot: 'bg-cyan-400' },
  { hex: '#10b981', fill: 'rgba(16, 185, 129, 0.82)', soft: 'rgba(16, 185, 129, 0.16)', text: 'text-emerald-300', dot: 'bg-emerald-400' },
  { hex: '#f59e0b', fill: 'rgba(245, 158, 11, 0.82)', soft: 'rgba(245, 158, 11, 0.16)', text: 'text-amber-300', dot: 'bg-amber-400' },
  { hex: '#a78bfa', fill: 'rgba(167, 139, 250, 0.82)', soft: 'rgba(167, 139, 250, 0.16)', text: 'text-violet-300', dot: 'bg-violet-400' },
  { hex: '#f472b6', fill: 'rgba(244, 114, 182, 0.82)', soft: 'rgba(244, 114, 182, 0.16)', text: 'text-pink-300', dot: 'bg-pink-400' },
  { hex: '#38bdf8', fill: 'rgba(56, 189, 248, 0.82)', soft: 'rgba(56, 189, 248, 0.16)', text: 'text-sky-300', dot: 'bg-sky-400' },
];

const CHART_META = {
  kpi: { label: 'KPI Summary', icon: Hash },
  bar: { label: 'Bar', icon: BarChart3 },
  hbar: { label: 'Horizontal', icon: BarChartHorizontal },
  grouped_bar: { label: 'Grouped Bar', icon: BarChart3 },
  line: { label: 'Trend Line', icon: TrendingUp },
  donut: { label: 'Donut Share', icon: PieChart },
  scatter: { label: 'Scatter', icon: ScatterChart },
  histogram: { label: 'Distribution', icon: BarChart3 },
};

const MONTH_MAP = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9,
  september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s || /^0\d+$/.test(s)) return null;
  if (!/^-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(s)) return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function parseTemporalSortKey(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    return val >= 1800 && val <= 2200 ? val : null;
  }
  const s = String(val).trim();
  if (!s) return null;
  if (/^\d{4}$/.test(s)) return Number(s) * 10000;
  const ym = s.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) return Number(ym[1]) * 10000 + Number(ym[2]) * 100;
  const yq = s.match(/^(\d{4})[-\s]?Q([1-4])$/i);
  if (yq) return Number(yq[1]) * 10000 + Number(yq[2]) * 300;
  const mOnly = MONTH_MAP[s.toLowerCase()];
  if (mOnly) return mOnly;
  const mYr = s.match(/^([A-Za-z]+)[-\s,]+(\d{2,4})$/);
  if (mYr && MONTH_MAP[mYr[1].toLowerCase()]) {
    const yr = mYr[2].length === 2 ? 2000 + Number(mYr[2]) : Number(mYr[2]);
    return yr * 10000 + MONTH_MAP[mYr[1].toLowerCase()] * 100;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    const ts = Date.parse(s);
    if (!Number.isNaN(ts)) return ts;
  }
  return null;
}

function formatAxisNum(val) {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1_000_000_000) return `${(val / 1_000_000_000).toFixed(1)}B`;
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  if (Number.isInteger(val)) return String(val);
  return Math.abs(val) < 0.01 && val !== 0 ? val.toExponential(1) : val.toFixed(2).replace(/\.00$/, '');
}

function formatValueFull(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'NULL';
  return val.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

function niceAxisBounds(rawMin, rawMax, includeZero = true, targetTicks = 5) {
  let min = includeZero ? Math.min(0, rawMin) : rawMin;
  let max = includeZero ? Math.max(0, rawMax) : rawMax;
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
  }
  if (min === max) {
    if (min === 0) return { min: 0, max: 1, ticks: [0, 0.25, 0.5, 0.75, 1] };
    const pad = Math.abs(min) * 0.2 || 1;
    min = includeZero && min > 0 ? 0 : min - pad;
    max = includeZero && max < 0 ? 0 : max + pad;
  }
  const span = max - min;
  const roughStep = span / Math.max(2, targetTicks - 1);
  const mag = 10 ** Math.floor(Math.log10(roughStep));
  const norm = roughStep / mag;
  const niceMult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceMult * mag;
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = niceMin; v <= niceMax + step * 0.001 && ticks.length < 10; v += step) {
    ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10)));
  }
  return { min: ticks[0] ?? niceMin, max: ticks[ticks.length - 1] ?? niceMax, ticks };
}

function profileColumns(columns, rows) {
  return columns.map((name, idx) => {
    const colName = String(name ?? `col_${idx}`);
    const nameLower = colName.toLowerCase();
    const nonNull = rows.map((r) => r[idx]).filter((v) => v !== null && v !== undefined && v !== '');
    const numericVals = nonNull.map(toFiniteNumber).filter((n) => n !== null);
    const isNumeric = nonNull.length > 0 && numericVals.length === nonNull.length;
    const distinctCount = new Set(nonNull.map((v) => String(v))).size;
    const lengths = nonNull.map((v) => String(v).length);
    const avgLabelLen = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
    const maxLabelLen = lengths.length ? Math.max(...lengths) : 0;

    const tokens = new Set(nameLower.split(/[^a-z0-9]+/).filter(Boolean));
    const isTemporalName =
      ['date', 'time', 'year', 'yr', 'month', 'mon', 'day', 'week', 'wk', 'quarter', 'qtr', 'season', 'period', 'timestamp'].some((k) => tokens.has(k)) ||
      nameLower.endsWith('_at') ||
      nameLower.endsWith('_date');
    const temporalParseHits = nonNull.filter((v) => parseTemporalSortKey(v) !== null).length;
    const isTemporalValues = nonNull.length > 0 && temporalParseHits === nonNull.length && (
      !isNumeric || numericVals.every((n) => Number.isInteger(n) && n >= 1900 && n <= 2100)
    );
    const isTemporal = isTemporalName || isTemporalValues;

    const isIdLike = !isTemporal && (
      ['id', 'cds', 'cdscode', 'zipcode', 'postal', 'phone', 'ssn', 'code'].some((k) => tokens.has(k)) ||
      (['zip', 'num', 'key'].some((k) => tokens.has(k)) && isNumeric && distinctCount === nonNull.length)
    );
    const isRateLike =
      colName.includes('%') ||
      ['pct', 'percent', 'percentage', 'rate', 'ratio', 'share', 'margin', 'avg', 'average', 'mean', 'score', 'index', 'median'].some((k) => tokens.has(k));

    return {
      idx,
      name: colName,
      isNumeric,
      isTemporal,
      isIdLike,
      isRateLike,
      distinctCount,
      nonNullCount: nonNull.length,
      avgLabelLen,
      maxLabelLen,
      allNonNegative: isNumeric && numericVals.every((n) => n >= 0),
    };
  });
}

function inferQuestionIntent(question = '') {
  const q = String(question || '').toLowerCase();
  return {
    wantsShare: /\b(share|proportion|percentage|percent\s+of|breakdown|composition|split\s+by|ratio\s+of|makeup)\b/i.test(q),
    wantsTrend: /\b(trend|over\s+time|timeline|by\s+(?:year|month|day|week|quarter)|monthly|yearly|annual|daily|growth|trajectory|progression|history)\b/i.test(q),
    wantsScatter: /\b(correlation|correlate|relationship|scatter|versus|\bvs\.?\b|against)\b/i.test(q),
    wantsRanking: /\b(top\s*\d*|bottom\s*\d*|highest|lowest|largest|smallest|most|least|best|worst|rank(?:ing)?|leaders?)\b/i.test(q),
    wantsDist: /\b(distribution|histogram|spread|range\s+of|frequencies?)\b/i.test(q),
  };
}

function detectPivotOption(profiles, rows) {
  if (rows.length < 3 || rows.length > 200) return null;
  const metrics = profiles.filter((p) => p.isNumeric && !p.isIdLike && !p.isTemporal);
  const allDims = profiles.filter((p) => !metrics.some((m) => m.idx === p.idx) && p.distinctCount >= 2);
  const nonIdDims = allDims.filter((d) => !d.isIdLike);
  const dims = nonIdDims.length >= 2 ? nonIdDims : allDims;
  if (metrics.length !== 1 || dims.length < 2) return null;

  const temporalDim = dims.find((d) => d.isTemporal);
  let xCol;
  let seriesCol;
  if (temporalDim) {
    xCol = temporalDim;
    seriesCol = dims
      .filter((d) => d.idx !== xCol.idx)
      .sort((a, b) => a.distinctCount - b.distinctCount)[0];
  } else {
    const sortedByCard = [...dims].sort((a, b) => a.distinctCount - b.distinctCount);
    seriesCol = sortedByCard[0];
    xCol = sortedByCard.find((d) => d.idx !== seriesCol.idx);
  }

  if (!xCol || !seriesCol || seriesCol.distinctCount < 2 || seriesCol.distinctCount > 6 || xCol.distinctCount < 2) {
    return null;
  }
  const seenPairs = new Set(rows.map((r) => `${r[xCol.idx]}__${r[seriesCol.idx]}`));
  if (seenPairs.size < rows.length * 0.85) return null;

  return { xCol, seriesCol, metricCol: metrics[0] };
}

export function detectChartConfig(columns, rows, question = '') {
  if (!columns?.length || !rows?.length) return null;

  const profiles = profileColumns(columns, rows);
  const intent = inferQuestionIntent(question);

  // 1. Single-row KPI Summary (if at least one finite numeric value exists)
  if (rows.length === 1) {
    const numericCols = profiles.filter((p) => toFiniteNumber(rows[0][p.idx]) !== null);
    if (numericCols.length === 0) return null;
    return {
      chartType: 'kpi',
      reason: numericCols.length > 1 ? `Summary across ${numericCols.length} metrics` : 'Single-value scalar summary',
      profiles,
      labelIdx: profiles.find((p) => !numericCols.includes(p))?.idx ?? null,
      metricIndices: numericCols.map((p) => p.idx),
      pivotSeriesIdx: null,
      availableTypes: ['kpi'],
      defaultSort: 'query',
      defaultLimit: 0,
      rowCount: 1,
    };
  }

  // Classify usable numeric metrics vs dimension labels
  let metricCols = profiles.filter((p) => p.isNumeric && !p.isIdLike && !p.isTemporal);
  if (metricCols.length === 0) {
    metricCols = profiles.filter((p) => p.isNumeric && !p.isTemporal);
  }
  if (metricCols.length === 0) {
    metricCols = profiles.filter((p) => p.isNumeric);
  }
  if (metricCols.length === 0) return null;

  const metricIdxSet = new Set(metricCols.map((m) => m.idx));
  const dimCols = profiles.filter((p) => !metricIdxSet.has(p.idx));

  // 2. Single numeric distribution (no usable label dimension) -> Auto-Histogram
  if (dimCols.length === 0 && metricCols.length === 1) {
    if (rows.length < 6) return null;
    return {
      chartType: 'histogram',
      reason: `Distribution binned across ${rows.length} values`,
      profiles,
      labelIdx: null,
      metricIndices: [metricCols[0].idx],
      pivotSeriesIdx: null,
      availableTypes: ['histogram'],
      defaultSort: 'query',
      defaultLimit: 0,
      rowCount: rows.length,
    };
  }

  // 3. Multi-dimensional Pivot check: (xCol, seriesCol, singleMetric)
  const pivot = detectPivotOption(profiles, rows);

  // Choose best primary label dimension
  let labelCol =
    pivot?.xCol ||
    (intent.wantsTrend ? dimCols.find((d) => d.isTemporal) : null) ||
    dimCols.find((d) => !d.isIdLike && d.distinctCount >= 2) ||
    dimCols.find((d) => !d.isIdLike) ||
    dimCols[0];

  if (!labelCol && metricCols.length >= 2) {
    // Fallback: two numeric cols without explicit string label (scatter or first-as-label)
    const tempNumeric = profiles.find((p) => p.isTemporal);
    labelCol = tempNumeric || profiles[0];
    metricCols = metricCols.filter((m) => m.idx !== labelCol.idx);
  }
  if (!labelCol || metricCols.length === 0) return null;

  const primaryMetric = metricCols[0];
  const metricIndices = metricCols.map((m) => m.idx);

  // Determine available interactive chart types for this result shape
  const availableTypes = ['bar', 'hbar', 'line'];
  if (pivot || metricIndices.length >= 2) {
    availableTypes.push('grouped_bar');
  }
  if (primaryMetric.allNonNegative && rows.length <= 50) {
    availableTypes.push('donut');
  }
  if (metricIndices.length >= 2 && rows.length >= 3) {
    availableTypes.push('scatter');
  }
  if (rows.length >= 6) {
    availableTypes.push('histogram');
  }

  // Smart Recommendation Engine
  let chartType = 'bar';
  let reason = `Comparing ${primaryMetric.name} across ${rows.length} groups`;
  let defaultSort = 'query';
  const defaultLimit = rows.length > 20 ? 20 : 0;

  if (pivot) {
    chartType = pivot.xCol.isTemporal || intent.wantsTrend ? 'line' : 'grouped_bar';
    reason = `Multi-series by ${pivot.seriesCol.name} across ${pivot.xCol.name}`;
    defaultSort = pivot.xCol.isTemporal ? 'chrono' : 'query';
  } else if (
    metricIndices.length >= 2 &&
    rows.length >= 5 &&
    (intent.wantsScatter ||
      (metricIndices.length === 2 && rows.length >= 12 && !labelCol.isTemporal && !intent.wantsRanking && labelCol.distinctCount === rows.length))
  ) {
    chartType = 'scatter';
    reason = `Correlation between ${metricCols[0].name} & ${metricCols[1].name}`;
  } else if (intent.wantsDist && rows.length >= 8 && metricIndices.length === 1 && labelCol.distinctCount === rows.length) {
    chartType = 'histogram';
    reason = `Value distribution across ${rows.length} rows`;
  } else if ((labelCol.isTemporal || intent.wantsTrend) && rows.length >= 2) {
    chartType = 'line';
    reason = `Trend over ${labelCol.name} (${rows.length} points)`;
    defaultSort = labelCol.isTemporal ? 'chrono' : 'query';
  } else if (
    metricIndices.length === 1 &&
    !labelCol.isTemporal &&
    rows.length >= 2 &&
    rows.length <= 7 &&
    primaryMetric.allNonNegative &&
    (intent.wantsShare || (!primaryMetric.isRateLike && !intent.wantsRanking && rows.length <= 5))
  ) {
    chartType = 'donut';
    reason = `Proportional share across ${rows.length} categories`;
    defaultSort = 'desc';
  } else if (metricIndices.length >= 2 && rows.length <= 20) {
    chartType = 'grouped_bar';
    reason = `Side-by-side comparison of ${Math.min(3, metricIndices.length)} metrics`;
    defaultSort = intent.wantsRanking || rows.length > 10 ? 'desc' : 'query';
  } else if (
    rows.length > 8 ||
    labelCol.maxLabelLen > 14 ||
    labelCol.avgLabelLen > 10 ||
    (intent.wantsRanking && rows.length >= 4)
  ) {
    chartType = 'hbar';
    reason = rows.length > 20
      ? `Top 20 of ${rows.length} ranked for label readability`
      : 'Horizontal layout avoids label crowding';
    defaultSort = rows.length > 20 ? 'desc' : 'query';
  }

  return {
    chartType,
    reason,
    profiles,
    labelIdx: labelCol.idx,
    metricIndices,
    pivotSeriesIdx: pivot ? pivot.seriesCol.idx : null,
    availableTypes,
    defaultSort,
    defaultLimit,
    rowCount: rows.length,
  };
}

function buildHistogramBins(values, maxBins = 10) {
  if (!values.length) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) {
    return [{ label: formatValueFull(min), min, max, count: values.length }];
  }
  const binCount = Math.max(4, Math.min(maxBins, Math.ceil(Math.log2(values.length) + 1)));
  const span = max - min;
  const step = span / binCount;
  const bins = Array.from({ length: binCount }, (_, i) => {
    const lo = min + i * step;
    const hi = i === binCount - 1 ? max : min + (i + 1) * step;
    return {
      min: lo,
      max: hi,
      label: `${formatAxisNum(lo)}–${formatAxisNum(hi)}`,
      count: 0,
    };
  });
  for (const v of values) {
    const rawIdx = Math.floor((v - min) / step);
    const idx = Math.min(binCount - 1, Math.max(0, rawIdx));
    bins[idx].count += 1;
  }
  return bins;
}

function KpiCardsView({ columns, rows, profiles }) {
  const row = rows[0] || [];
  const contextCols = profiles.filter((p) => toFiniteNumber(row[p.idx]) === null && row[p.idx] !== null);
  const numericCols = profiles.filter((p) => toFiniteNumber(row[p.idx]) !== null).slice(0, 6);

  return (
    <div className="space-y-3">
      {contextCols.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {contextCols.map((c) => (
            <span
              key={c.idx}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111114] px-2.5 py-1 text-xs"
            >
              <span className="font-mono text-[10px] uppercase text-zinc-500">{c.name}:</span>
              <span className="font-medium text-zinc-200">{String(row[c.idx])}</span>
            </span>
          ))}
        </div>
      )}
      <div className={`grid grid-cols-1 gap-3 ${numericCols.length === 1 ? 'sm:grid-cols-1 max-w-sm' : numericCols.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
        {numericCols.map((col, idx) => {
          const val = toFiniteNumber(row[col.idx]);
          const palette = SERIES_PALETTE[idx % SERIES_PALETTE.length];
          return (
            <div
              key={col.idx}
              className="rounded-xl border border-white/[0.08] bg-[#111114] px-4 py-3.5"
            >
              <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                <span className={`h-2 w-2 rounded-full ${palette.dot}`} />
                <span className="truncate" title={columns[col.idx]}>{columns[col.idx]}</span>
              </div>
              <div className={`mt-1.5 font-mono text-2xl font-bold tracking-tight ${palette.text}`}>
                {formatValueFull(val)}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function HorizontalBarView({ items, seriesMeta, showMeanLine, hoverIdx, setHoverIdx, svgRef }) {
  const allVals = items.flatMap((d) => d.values.filter((v) => v !== null));
  const maxLabelChars = Math.min(26, Math.max(8, ...items.map((d) => d.label.length)));
  const padLeft = Math.min(215, Math.max(96, Math.round(maxLabelChars * 6.8 + 18)));
  const width = 760;
  const subCount = Math.max(1, seriesMeta.length);
  const subBarH = subCount === 1 ? 18 : Math.max(7, Math.min(13, Math.floor(26 / subCount)));
  const rowH = subCount === 1 ? 30 : Math.max(32, subCount * (subBarH + 2) + 10);
  const pad = { top: 20, right: 70, bottom: 32, left: padLeft };
  const height = Math.max(150, pad.top + items.length * rowH + pad.bottom);
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const bounds = niceAxisBounds(
    allVals.length ? Math.min(0, ...allVals) : 0,
    allVals.length ? Math.max(0, ...allVals) : 1,
    true,
    5
  );
  const range = bounds.max - bounds.min || 1;
  const xScale = (v) => pad.left + ((v - bounds.min) / range) * plotW;
  const zeroX = xScale(0);
  const singleVals = subCount === 1 ? items.map((d) => d.values[0]).filter((v) => v !== null) : [];
  const meanVal = singleVals.length >= 2 ? singleVals.reduce((a, b) => a + b, 0) / singleVals.length : null;
  const grandTotal = subCount === 1 && singleVals.every((v) => v >= 0) ? singleVals.reduce((a, b) => a + b, 0) : 0;

  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className="w-full overflow-visible">
      {bounds.ticks.map((tk, i) => {
        const x = xScale(tk);
        return (
          <g key={i}>
            <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
            <text
              x={x}
              y={height - 12}
              textAnchor="middle"
              fill="#71717a"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {formatAxisNum(tk)}
            </text>
          </g>
        );
      })}
      <line x1={zeroX} y1={pad.top} x2={zeroX} y2={pad.top + plotH} stroke="rgba(255,255,255,0.18)" />

      {showMeanLine && meanVal !== null && (
        <g>
          <line
            x1={xScale(meanVal)}
            y1={pad.top - 4}
            x2={xScale(meanVal)}
            y2={pad.top + plotH}
            stroke="#f59e0b"
            strokeOpacity="0.6"
            strokeDasharray="4 4"
          />
          <text
            x={xScale(meanVal)}
            y={pad.top - 8}
            textAnchor="middle"
            fill="#fbbf24"
            fontSize="9.5"
            fontFamily="JetBrains Mono, monospace"
          >
            Avg {formatAxisNum(meanVal)}
          </text>
        </g>
      )}

      {items.map((d, i) => {
        const yCenter = pad.top + rowH * (i + 0.5);
        const totalGroupH = subCount * subBarH + Math.max(0, subCount - 1) * 2;
        const startY = yCenter - totalGroupH / 2;
        const isHover = hoverIdx === i;
        const lbl = d.label.length > 26 ? `${d.label.slice(0, 24)}..` : d.label;

        return (
          <g
            key={i}
            onMouseEnter={() => setHoverIdx(i)}
            onMouseLeave={() => setHoverIdx(null)}
            className="cursor-pointer"
          >
            <rect
              x={4}
              y={yCenter - rowH / 2 + 1}
              width={width - 8}
              height={rowH - 2}
              rx={4}
              fill={isHover ? 'rgba(255,255,255,0.035)' : 'transparent'}
            />
            <text
              x={pad.left - 10}
              y={yCenter}
              textAnchor="end"
              dominantBaseline="central"
              fill={isHover ? '#ffffff' : '#d4d4d8'}
              fontSize="11"
              fontFamily="JetBrains Mono, monospace"
            >
              {lbl}
            </text>
            {seriesMeta.map((s, sIdx) => {
              const val = d.values[sIdx];
              if (val === null) return null;
              const xVal = xScale(val);
              const rx = Math.min(xVal, zeroX);
              const rw = Math.max(2, Math.abs(xVal - zeroX));
              const by = startY + sIdx * (subBarH + 2);
              const barColor = subCount === 1 && isHover ? '#10b981' : s.color.hex;
              const pct = grandTotal > 0 ? ` (${((val / grandTotal) * 100).toFixed(1)}%)` : '';
              return (
                <g key={sIdx}>
                  <title>{`${d.label} (${s.name}): ${formatValueFull(val)}${pct}`}</title>
                  <rect
                    x={rx}
                    y={by}
                    width={rw}
                    height={subBarH}
                    rx={subCount === 1 ? 4 : 2.5}
                    fill={barColor}
                    fillOpacity={isHover ? 0.96 : 0.78}
                  />
                  {subCount === 1 && (
                    <text
                      x={val >= 0 ? rx + rw + 6 : zeroX + 6}
                      y={yCenter}
                      textAnchor="start"
                      dominantBaseline="central"
                      fill={isHover ? '#34d399' : '#a1a1aa'}
                      fontSize="10"
                      fontWeight={isHover ? '600' : '400'}
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {formatAxisNum(val)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function VerticalCartesianView({ chartType, items, seriesMeta, showMeanLine, hoverIdx, setHoverIdx, svgRef }) {
  const allVals = items.flatMap((d) => d.values.filter((v) => v !== null));
  const rawMin = allVals.length ? Math.min(...allVals) : 0;
  const rawMax = allVals.length ? Math.max(...allVals) : 1;
  const includeZero = chartType !== 'line' || rawMin >= 0;
  const bounds = niceAxisBounds(rawMin, rawMax, includeZero, 5);

  const maxLabelLen = Math.max(0, ...items.map((d) => d.label.length));
  const rotateLabels = items.length > 7 || maxLabelLen > 10;
  const width = 760;
  const height = rotateLabels ? 310 : 282;
  const pad = { top: 24, right: 24, bottom: rotateLabels ? 72 : 44, left: 62 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const range = bounds.max - bounds.min || 1;
  const yScale = (v) => pad.top + plotH - ((v - bounds.min) / range) * plotH;
  const zeroY = yScale(Math.max(bounds.min, Math.min(bounds.max, 0)));
  const stepW = plotW / Math.max(1, items.length);

  const singleSeriesVals = seriesMeta.length === 1 ? items.map((d) => d.values[0]).filter((v) => v !== null) : [];
  const meanVal = singleSeriesVals.length >= 2
    ? singleSeriesVals.reduce((a, b) => a + b, 0) / singleSeriesVals.length
    : null;

  const groupSpan = Math.min(54, stepW * 0.72);
  const subBarW = Math.max(6, Math.min(38, groupSpan / Math.max(1, seriesMeta.length) - 2));

  return (
    <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className="w-full overflow-visible">
      <defs>
        {seriesMeta.map((s, sIdx) => (
          <linearGradient key={sIdx} id={`area-grad-${sIdx}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={s.color.hex} stopOpacity="0.32" />
            <stop offset="100%" stopColor={s.color.hex} stopOpacity="0.02" />
          </linearGradient>
        ))}
      </defs>

      {bounds.ticks.map((tk, idx) => {
        const y = yScale(tk);
        return (
          <g key={idx}>
            <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
            <text
              x={pad.left - 8}
              y={y}
              textAnchor="end"
              dominantBaseline="central"
              fill="#71717a"
              fontSize="10"
              fontFamily="JetBrains Mono, monospace"
            >
              {formatAxisNum(tk)}
            </text>
          </g>
        );
      })}

      <line x1={pad.left} y1={zeroY} x2={width - pad.right} y2={zeroY} stroke="rgba(255,255,255,0.16)" />

      {showMeanLine && meanVal !== null && (
        <g>
          <line
            x1={pad.left}
            y1={yScale(meanVal)}
            x2={width - pad.right}
            y2={yScale(meanVal)}
            stroke="#f59e0b"
            strokeOpacity="0.6"
            strokeDasharray="4 4"
          />
          <text
            x={width - pad.right}
            y={yScale(meanVal) - 5}
            textAnchor="end"
            fill="#fbbf24"
            fontSize="9.5"
            fontFamily="JetBrains Mono, monospace"
          >
            Avg {formatAxisNum(meanVal)}
          </text>
        </g>
      )}

      {chartType === 'line' ? (
        <>
          {hoverIdx !== null && items[hoverIdx] && (
            <line
              x1={pad.left + stepW * (hoverIdx + 0.5)}
              y1={pad.top}
              x2={pad.left + stepW * (hoverIdx + 0.5)}
              y2={pad.top + plotH}
              stroke="rgba(255,255,255,0.18)"
              strokeDasharray="3 3"
            />
          )}

          {seriesMeta.map((s, sIdx) => {
            const validPts = items
              .map((d, i) => (d.values[sIdx] === null ? null : { x: pad.left + stepW * (i + 0.5), y: yScale(d.values[sIdx]), val: d.values[sIdx], idx: i }))
              .filter(Boolean);
            if (!validPts.length) return null;
            const polylinePts = validPts.map((p) => `${p.x},${p.y}`).join(' ');
            const areaPath =
              seriesMeta.length === 1 && validPts.length >= 2
                ? `M ${validPts[0].x},${zeroY} ` +
                  validPts.map((p) => `L ${p.x},${p.y}`).join(' ') +
                  ` L ${validPts[validPts.length - 1].x},${zeroY} Z`
                : null;

            return (
              <g key={sIdx}>
                {areaPath && <path d={areaPath} fill={`url(#area-grad-${sIdx})`} />}
                <polyline
                  fill="none"
                  stroke={s.color.hex}
                  strokeWidth="2.3"
                  strokeLinejoin="round"
                  points={polylinePts}
                />
                {validPts.map((p) => {
                  const isHover = hoverIdx === p.idx;
                  return (
                    <circle
                      key={p.idx}
                      cx={p.x}
                      cy={p.y}
                      r={isHover ? 5.5 : 3.4}
                      fill={s.color.hex}
                      stroke="#09090b"
                      strokeWidth="1.5"
                    />
                  );
                })}
              </g>
            );
          })}

          {items.map((_, i) => (
            <rect
              key={i}
              x={pad.left + stepW * i}
              y={pad.top}
              width={stepW}
              height={plotH}
              fill="transparent"
              className="cursor-pointer"
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            />
          ))}
        </>
      ) : (
        items.map((d, i) => {
          const cx = pad.left + stepW * (i + 0.5);
          const totalGroupW = seriesMeta.length * subBarW + Math.max(0, seriesMeta.length - 1) * 2;
          const groupStart = cx - totalGroupW / 2;
          const isHover = hoverIdx === i;

          return (
            <g
              key={i}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={pad.left + stepW * i + 2}
                y={pad.top}
                width={Math.max(4, stepW - 4)}
                height={plotH}
                rx={4}
                fill={isHover ? 'rgba(255,255,255,0.035)' : 'transparent'}
              />
              {seriesMeta.map((s, sIdx) => {
                const v = d.values[sIdx];
                if (v === null) return null;
                const yVal = yScale(v);
                const rectY = Math.min(yVal, zeroY);
                const rectH = Math.max(2, Math.abs(zeroY - yVal));
                const bx = groupStart + sIdx * (subBarW + 2);
                return (
                  <rect
                    key={sIdx}
                    x={bx}
                    y={rectY}
                    width={subBarW}
                    height={rectH}
                    rx={3}
                    fill={s.color.hex}
                    fillOpacity={isHover ? 0.98 : 0.78}
                  />
                );
              })}
              {isHover && seriesMeta.length === 1 && d.values[0] !== null && (
                <text
                  x={cx}
                  y={Math.max(12, Math.min(yScale(d.values[0]), zeroY) - 7)}
                  textAnchor="middle"
                  fill="#34d399"
                  fontSize="10"
                  fontWeight="600"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {formatAxisNum(d.values[0])}
                </text>
              )}
            </g>
          );
        })
      )}

      {items.map((d, i) => {
        const skipEvery = items.length > 16 ? Math.ceil(items.length / 12) : 1;
        if (i % skipEvery !== 0) return null;
        const cx = pad.left + stepW * (i + 0.5);
        const maxChars = rotateLabels ? 16 : 12;
        const lbl = d.label.length > maxChars ? `${d.label.slice(0, maxChars - 2)}..` : d.label;
        const yPos = pad.top + plotH + 16;
        return (
          <text
            key={i}
            x={cx}
            y={yPos}
            textAnchor={rotateLabels ? 'end' : 'middle'}
            fill={hoverIdx === i ? '#ffffff' : '#a1a1aa'}
            fontSize="10"
            fontFamily="JetBrains Mono, monospace"
            transform={rotateLabels ? `rotate(-28 ${cx} ${yPos})` : undefined}
          >
            {lbl}
          </text>
        );
      })}
    </svg>
  );
}

function DonutChartView({ items, metricName, hoverIdx, setHoverIdx, svgRef }) {
  const positiveItems = items
    .map((d, i) => ({ label: d.label, value: Math.max(0, d.values[0] ?? 0), idx: i }))
    .filter((d) => d.value > 0);
  const total = positiveItems.reduce((sum, d) => sum + d.value, 0);

  if (!positiveItems.length || total <= 0) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#111114] px-4 py-6 text-center font-mono text-xs text-zinc-400">
        Donut view requires positive metric values. Switch to Bar or Horizontal chart above.
      </div>
    );
  }

  const sorted = [...positiveItems].sort((a, b) => b.value - a.value);
  const slices =
    sorted.length > 7
      ? [
          ...sorted.slice(0, 6),
          {
            label: `Other (${sorted.length - 6})`,
            value: sorted.slice(6).reduce((s, d) => s + d.value, 0),
          },
        ]
      : sorted;

  const size = 240;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = 96;
  const innerR = 58;
  let angle = -Math.PI / 2;

  const arcs = slices.map((sl, i) => {
    const frac = sl.value / total;
    const sweep = frac * Math.PI * 2;
    const start = angle;
    const end = angle + sweep;
    angle = end;
    const color = SERIES_PALETTE[i % SERIES_PALETTE.length];

    if (frac >= 0.9999) {
      return { ...sl, frac, color, isFull: true };
    }
    const largeArc = sweep > Math.PI ? 1 : 0;
    const x1o = cx + outerR * Math.cos(start);
    const y1o = cy + outerR * Math.sin(start);
    const x2o = cx + outerR * Math.cos(end);
    const y2o = cy + outerR * Math.sin(end);
    const x2i = cx + innerR * Math.cos(end);
    const y2i = cy + innerR * Math.sin(end);
    const x1i = cx + innerR * Math.cos(start);
    const y1i = cy + innerR * Math.sin(start);
    const dPath = `M ${x1o} ${y1o} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2o} ${y2o} L ${x2i} ${y2i} A ${innerR} ${innerR} 0 ${largeArc} 0 ${x1i} ${y1i} Z`;
    return { ...sl, frac, color, dPath, isFull: false };
  });

  const activeSlice = hoverIdx !== null && arcs[hoverIdx] ? arcs[hoverIdx] : null;

  return (
    <div className="flex flex-col items-center gap-6 sm:flex-row sm:justify-around">
      <div className="relative h-60 w-60 shrink-0">
        <svg ref={svgRef} viewBox={`0 0 ${size} ${size}`} className="h-full w-full">
          {arcs.map((arc, i) => {
            const isHover = hoverIdx === i;
            const dim = hoverIdx !== null && !isHover;
            return arc.isFull ? (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={(outerR + innerR) / 2}
                fill="none"
                stroke={arc.color.hex}
                strokeWidth={outerR - innerR}
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                className="cursor-pointer transition-opacity"
                opacity={dim ? 0.45 : 0.92}
              />
            ) : (
              <path
                key={i}
                d={arc.dPath}
                fill={arc.color.hex}
                stroke="#09090B"
                strokeWidth="2"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx(null)}
                className="cursor-pointer transition-all"
                opacity={dim ? 0.35 : 0.92}
                transform={isHover ? `scale(1.03)` : undefined}
                style={{ transformOrigin: `${cx}px ${cy}px` }}
              />
            );
          })}
          <text x={cx} y={cy - 8} textAnchor="middle" fill="#a1a1aa" fontSize="10" fontFamily="JetBrains Mono, monospace">
            {activeSlice
              ? (activeSlice.label.length > 14 ? `${activeSlice.label.slice(0, 12)}..` : activeSlice.label)
              : (metricName.length > 16 ? `${metricName.slice(0, 14)}..` : metricName)}
          </text>
          <text x={cx} y={cy + 12} textAnchor="middle" fill="#ffffff" fontSize="16" fontWeight="700" fontFamily="JetBrains Mono, monospace">
            {activeSlice ? `${(activeSlice.frac * 100).toFixed(1)}%` : formatAxisNum(total)}
          </text>
          <text x={cx} y={cy + 28} textAnchor="middle" fill="#34d399" fontSize="10" fontFamily="JetBrains Mono, monospace">
            {activeSlice ? formatAxisNum(activeSlice.value) : 'TOTAL'}
          </text>
        </svg>
      </div>

      <div className="w-full max-w-md space-y-1.5">
        {arcs.map((arc, i) => {
          const isHover = hoverIdx === i;
          return (
            <div
              key={i}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className={`flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-1.5 text-xs transition ${
                isHover
                  ? 'border-cyan-500/40 bg-white/[0.05]'
                  : 'border-white/[0.06] bg-[#111114]/70'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: arc.color.hex }} />
                <span className="truncate text-zinc-200" title={arc.label}>{arc.label}</span>
              </div>
              <div className="shrink-0 font-mono text-[11px]">
                <span className="text-zinc-300">{formatValueFull(arc.value)}</span>
                <span className="ml-2 text-cyan-400">{(arc.frac * 100).toFixed(1)}%</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ScatterPlotView({ points, xName, yName, hoverIdx, setHoverIdx, svgRef }) {
  if (points.length < 2) {
    return (
      <div className="rounded-lg border border-white/[0.06] bg-[#111114] px-4 py-6 text-center font-mono text-xs text-zinc-400">
        Scatter view requires at least 2 points with two numeric metrics.
      </div>
    );
  }

  const width = 760;
  const height = 295;
  const pad = { top: 24, right: 26, bottom: 52, left: 66 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const xBounds = niceAxisBounds(Math.min(...xs), Math.max(...xs), false, 5);
  const yBounds = niceAxisBounds(Math.min(...ys), Math.max(...ys), false, 5);
  const xRange = xBounds.max - xBounds.min || 1;
  const yRange = yBounds.max - yBounds.min || 1;
  const xScale = (v) => pad.left + ((v - xBounds.min) / xRange) * plotW;
  const yScale = (v) => pad.top + plotH - ((v - yBounds.min) / yRange) * plotH;

  // Pearson correlation r & OLS trendline
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < points.length; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const r = dx2 > 0 && dy2 > 0 ? num / Math.sqrt(dx2 * dy2) : null;
  const slope = dx2 > 0 ? num / dx2 : null;
  const intercept = slope !== null ? my - slope * mx : null;

  return (
    <div className="space-y-2">
      {r !== null && (
        <div className="flex items-center justify-between font-mono text-[11px] text-zinc-400">
          <span>
            Correlation (Pearson r):{' '}
            <span className={Math.abs(r) >= 0.6 ? 'font-semibold text-emerald-400' : 'text-cyan-300'}>
              {r >= 0 ? '+' : ''}{r.toFixed(2)}
            </span>
          </span>
          <span className="text-zinc-500">Dashed line shows linear trend</span>
        </div>
      )}
      <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} className="w-full overflow-visible">
        {yBounds.ticks.map((tk, i) => {
          const y = yScale(tk);
          return (
            <g key={`y-${i}`}>
              <line x1={pad.left} y1={y} x2={width - pad.right} y2={y} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
              <text x={pad.left - 8} y={y} textAnchor="end" dominantBaseline="central" fill="#71717a" fontSize="10" fontFamily="JetBrains Mono, monospace">
                {formatAxisNum(tk)}
              </text>
            </g>
          );
        })}
        {xBounds.ticks.map((tk, i) => {
          const x = xScale(tk);
          return (
            <g key={`x-${i}`}>
              <line x1={x} y1={pad.top} x2={x} y2={pad.top + plotH} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 3" />
              <text x={x} y={pad.top + plotH + 16} textAnchor="middle" fill="#71717a" fontSize="10" fontFamily="JetBrains Mono, monospace">
                {formatAxisNum(tk)}
              </text>
            </g>
          );
        })}

        <text x={pad.left + plotW / 2} y={height - 8} textAnchor="middle" fill="#a1a1aa" fontSize="10" fontFamily="JetBrains Mono, monospace">
          {xName}
        </text>
        <text
          x={14}
          y={pad.top + plotH / 2}
          textAnchor="middle"
          fill="#a1a1aa"
          fontSize="10"
          fontFamily="JetBrains Mono, monospace"
          transform={`rotate(-90 14 ${pad.top + plotH / 2})`}
        >
          {yName}
        </text>

        {slope !== null && intercept !== null && (
          <line
            x1={xScale(xBounds.min)}
            y1={Math.max(pad.top, Math.min(pad.top + plotH, yScale(slope * xBounds.min + intercept)))}
            x2={xScale(xBounds.max)}
            y2={Math.max(pad.top, Math.min(pad.top + plotH, yScale(slope * xBounds.max + intercept)))}
            stroke="#f59e0b"
            strokeOpacity="0.55"
            strokeWidth="1.6"
            strokeDasharray="5 4"
          />
        )}

        {points.map((pt, i) => {
          const px = xScale(pt.x);
          const py = yScale(pt.y);
          const isHover = hoverIdx === i;
          return (
            <g
              key={i}
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
              className="cursor-pointer"
            >
              <title>{`${pt.label}\n${xName}: ${formatValueFull(pt.x)}\n${yName}: ${formatValueFull(pt.y)}`}</title>
              <circle
                cx={px}
                cy={py}
                r={isHover ? 7 : 4.6}
                fill={isHover ? '#10b981' : '#06b6d4'}
                fillOpacity={isHover ? 1 : 0.78}
                stroke="#09090b"
                strokeWidth="1.5"
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function sortChartItems(items, sortMode, multiSum = false) {
  const rowScore = (d) =>
    multiSum ? d.values.reduce((acc, v) => acc + (v ?? 0), 0) : (d.values[0] ?? null);

  if (sortMode === 'chrono') {
    items.sort((a, b) => {
      const ka = parseTemporalSortKey(a.rawX);
      const kb = parseTemporalSortKey(b.rawX);
      if (ka !== null && kb !== null) return ka - kb;
      return a.label.localeCompare(b.label);
    });
  } else if (sortMode === 'desc') {
    items.sort((a, b) => (rowScore(b) ?? -Infinity) - (rowScore(a) ?? -Infinity));
  } else if (sortMode === 'asc') {
    items.sort((a, b) => (rowScore(a) ?? Infinity) - (rowScore(b) ?? Infinity));
  }
}

export function AutoChart({ columns = [], rows = [], config, question = '', onExported }) {
  const [chartType, setChartType] = useState(config?.chartType || 'bar');
  const [labelIdx, setLabelIdx] = useState(config?.labelIdx ?? 0);
  const [activeMetrics, setActiveMetrics] = useState(config?.metricIndices?.slice(0, 1) || []);
  const [sortMode, setSortMode] = useState(config?.defaultSort || 'query');
  const [limitN, setLimitN] = useState(config?.defaultLimit ?? 0);
  const [showMeanLine, setShowMeanLine] = useState(true);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [hoverIdx, setHoverIdx] = useState(null);
  const svgRef = useRef(null);

  useEffect(() => {
    if (!config) return;
    setChartType(config.chartType);
    setLabelIdx(config.labelIdx);
    const initialMetrics =
      config.chartType === 'grouped_bar' || config.chartType === 'scatter'
        ? config.metricIndices.slice(0, 2)
        : config.metricIndices.slice(0, 1);
    setActiveMetrics(initialMetrics);
    setSortMode(config.defaultSort || 'query');
    setLimitN(config.defaultLimit ?? 0);
    setHoverIdx(null);
  }, [config]);

  const effectiveCols = useMemo(
    () => (columns.length ? columns : (config?.profiles || []).map((p) => p.name)),
    [columns, config]
  );

  const prepared = useMemo(() => {
    if (!config || !rows?.length) return null;

    if (chartType === 'kpi') {
      return { kind: 'kpi' };
    }

    if (chartType === 'histogram') {
      const mIdx = activeMetrics[0] ?? config.metricIndices[0];
      const vals = rows.map((r) => toFiniteNumber(r[mIdx])).filter((v) => v !== null);
      const sorted = [...vals].sort((a, b) => a - b);
      const bins = buildHistogramBins(vals);
      const mid = Math.floor(sorted.length / 2);
      const median = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
      const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
      return {
        kind: 'histogram',
        items: bins.map((b, i) => ({ idx: i, label: b.label, values: [b.count] })),
        seriesMeta: [{ name: `${effectiveCols[mIdx] || 'Value'} (Count)`, color: SERIES_PALETTE[0] }],
        stats: { count: vals.length, min: sorted[0], median, mean, max: sorted[sorted.length - 1] },
      };
    }

    if (chartType === 'scatter') {
      const xIdx = activeMetrics[0] ?? config.metricIndices[0];
      const yIdx = activeMetrics[1] ?? config.metricIndices[1] ?? xIdx;
      const pts = rows
        .map((r, i) => {
          const x = toFiniteNumber(r[xIdx]);
          const y = toFiniteNumber(r[yIdx]);
          if (x === null || y === null) return null;
          return {
            idx: i,
            label: labelIdx !== null && r[labelIdx] !== undefined ? String(r[labelIdx]) : `Row ${i + 1}`,
            x,
            y,
          };
        })
        .filter(Boolean);
      const capped = limitN > 0 ? pts.slice(0, limitN) : pts;
      return {
        kind: 'scatter',
        points: capped,
        xName: effectiveCols[xIdx] || 'X',
        yName: effectiveCols[yIdx] || 'Y',
      };
    }

    // Pivot mode when dataset has a native series column and user kept default single metric
    const usePivot =
      config.pivotSeriesIdx !== null &&
      labelIdx === config.labelIdx &&
      activeMetrics.length === 1 &&
      activeMetrics[0] === config.metricIndices[0] &&
      chartType !== 'donut';

    if (usePivot) {
      const seriesColIdx = config.pivotSeriesIdx;
      const metricIdx = activeMetrics[0];
      const xBuckets = new Map();
      const seriesOrder = [];
      const seenSeries = new Set();

      for (const r of rows) {
        const xRaw = r[labelIdx];
        const xKey = xRaw === null || xRaw === undefined ? 'NULL' : String(xRaw);
        const sRaw = r[seriesColIdx];
        const sKey = sRaw === null || sRaw === undefined ? 'NULL' : String(sRaw);
        const val = toFiniteNumber(r[metricIdx]);
        if (!seenSeries.has(sKey)) {
          seenSeries.add(sKey);
          seriesOrder.push(sKey);
        }
        if (!xBuckets.has(xKey)) {
          xBuckets.set(xKey, { rawX: xRaw, map: new Map() });
        }
        const cellMap = xBuckets.get(xKey).map;
        cellMap.set(sKey, (cellMap.get(sKey) ?? 0) + (val ?? 0));
      }

      const topSeries = seriesOrder.slice(0, 6);
      const seriesMeta = topSeries.map((name, i) => ({
        name,
        color: SERIES_PALETTE[i % SERIES_PALETTE.length],
      }));
      let items = Array.from(xBuckets.entries()).map(([xKey, obj], idx) => ({
        idx,
        label: xKey,
        rawX: obj.rawX,
        values: topSeries.map((s) => (obj.map.has(s) ? obj.map.get(s) : null)),
      }));

      sortChartItems(items, sortMode, topSeries.length > 1);
      if (limitN > 0) items = items.slice(0, limitN);
      return { kind: 'cartesian', items, seriesMeta };
    }

    // Standard flat items (1 to 3 active metrics)
    const chosenMetrics = activeMetrics.length ? activeMetrics.slice(0, 3) : config.metricIndices.slice(0, 1);
    const seriesMeta = chosenMetrics.map((mIdx, i) => ({
      name: effectiveCols[mIdx] || `Metric ${i + 1}`,
      idx: mIdx,
      color: SERIES_PALETTE[i % SERIES_PALETTE.length],
    }));

    let items = rows.map((r, i) => ({
      idx: i,
      rawX: labelIdx !== null ? r[labelIdx] : i + 1,
      label: labelIdx === null || r[labelIdx] === null || r[labelIdx] === undefined ? `Row ${i + 1}` : String(r[labelIdx]),
      values: chosenMetrics.map((mIdx) => toFiniteNumber(r[mIdx])),
    }));

    sortChartItems(items, sortMode, false);

    if (limitN > 0) items = items.slice(0, limitN);

    // Quick stats for primary metric
    const pVals = items.map((d) => d.values[0]).filter((v) => v !== null);
    const primaryProfile = config.profiles.find((p) => p.idx === chosenMetrics[0]);
    const stats =
      pVals.length >= 2 && chosenMetrics.length === 1
        ? {
            min: Math.min(...pVals),
            max: Math.max(...pVals),
            mean: pVals.reduce((a, b) => a + b, 0) / pVals.length,
            total: primaryProfile?.isRateLike ? null : pVals.reduce((a, b) => a + b, 0),
          }
        : null;

    return { kind: chartType === 'donut' ? 'donut' : 'cartesian', items, seriesMeta, stats };
  }, [config, rows, chartType, labelIdx, activeMetrics, sortMode, limitN, effectiveCols]);

  if (!config || !prepared) return null;

  const handleDownloadSvg = () => {
    if (!svgRef.current) return;
    const clone = svgRef.current.cloneNode(true);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bgRect.setAttribute('width', '100%');
    bgRect.setAttribute('height', '100%');
    bgRect.setAttribute('fill', '#09090B');
    clone.insertBefore(bgRect, clone.firstChild);
    const svgText = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sqlmind_${chartType}.svg`;
    a.click();
    URL.revokeObjectURL(url);
    onExported?.('Exported chart SVG');
  };

  const handleTypeSwitch = (nextType) => {
    setChartType(nextType);
    setHoverIdx(null);
    if ((nextType === 'grouped_bar' || nextType === 'scatter') && activeMetrics.length < 2 && config.metricIndices.length >= 2) {
      setActiveMetrics(config.metricIndices.slice(0, 2));
    } else if (nextType === 'donut' && activeMetrics.length > 1) {
      setActiveMetrics([activeMetrics[0]]);
    }
  };

  const toggleMetric = (mIdx) => {
    setActiveMetrics((prev) => {
      if (prev.includes(mIdx)) {
        return prev.length > 1 ? prev.filter((id) => id !== mIdx) : prev;
      }
      if (chartType === 'donut' || chartType === 'histogram') return [mIdx];
      return [...prev, mIdx].slice(-3);
    });
  };

  const activeItems = prepared.items || [];
  const hoveredItem = hoverIdx !== null && activeItems[hoverIdx] ? activeItems[hoverIdx] : null;
  const hoveredPoint = hoverIdx !== null && prepared.points?.[hoverIdx] ? prepared.points[hoverIdx] : null;
  const positiveSum =
    prepared.seriesMeta?.length === 1 && activeItems.every((d) => (d.values[0] ?? 0) >= 0)
      ? activeItems.reduce((acc, d) => acc + (d.values[0] ?? 0), 0)
      : 0;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
      {/* Header Row: Smart Pick Badge + Chart Type Switcher + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
            <Sparkles className="h-3 w-3" />
            Smart {CHART_META[chartType]?.label || chartType}
          </span>
          <span className="font-mono text-[11px] text-zinc-400" title={question || config.reason}>
            {config.reason}
          </span>
          {limitN > 0 && rows.length > limitN && (
            <span className="rounded bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
              Showing {limitN} of {rows.length} rows
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {config.availableTypes.length > 1 && (
            <div className="inline-flex flex-wrap rounded-lg border border-white/[0.08] bg-[#111114] p-0.5">
              {config.availableTypes.map((t) => {
                const MetaIcon = CHART_META[t]?.icon || BarChart3;
                const active = chartType === t;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleTypeSwitch(t)}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] transition ${
                      active ? 'bg-zinc-800 text-cyan-300' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <MetaIcon className="h-3 w-3" />
                    {CHART_META[t]?.label || t}
                  </button>
                );
              })}
            </div>
          )}

          {chartType !== 'kpi' && (
            <button
              type="button"
              onClick={() => setControlsOpen((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[10px] transition ${
                controlsOpen
                  ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                  : 'border-white/[0.08] bg-[#111114] text-zinc-400 hover:text-zinc-200'
              }`}
              title="Customize axes, sorting & Top-N"
            >
              <SlidersHorizontal className="h-3 w-3" />
              Axes
            </button>
          )}

          {chartType !== 'kpi' && (
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#111114] px-2 py-1 font-mono text-[10px] text-zinc-400 transition hover:border-cyan-500/40 hover:text-zinc-200"
              title="Download chart SVG"
            >
              <Download className="h-3 w-3" />
              SVG
            </button>
          )}
        </div>
      </div>

      {/* Expandable Axes / Sort / Metric Controls */}
      {controlsOpen && chartType !== 'kpi' && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/[0.07] bg-[#111114] px-3 py-2 text-[11px]">
          {config.profiles.some((p) => !p.isNumeric || p.isTemporal) && chartType !== 'histogram' && (
            <label className="flex items-center gap-1.5 font-mono text-zinc-400">
              Category:
              <select
                value={labelIdx ?? ''}
                onChange={(e) => setLabelIdx(Number(e.target.value))}
                className="rounded border border-white/10 bg-[#09090B] px-2 py-1 text-zinc-200 focus:border-cyan-500/60 focus:outline-none"
              >
                {config.profiles.map((p) => (
                  <option key={p.idx} value={p.idx}>{p.name}</option>
                ))}
              </select>
            </label>
          )}

          {config.metricIndices.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-zinc-400">
              <span>Metrics:</span>
              {config.metricIndices.map((mIdx) => {
                const selected = activeMetrics.includes(mIdx);
                return (
                  <button
                    key={mIdx}
                    type="button"
                    onClick={() => toggleMetric(mIdx)}
                    className={`rounded border px-2 py-0.5 text-[10px] transition ${
                      selected
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-white/10 bg-[#09090B] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {effectiveCols[mIdx]}
                  </button>
                );
              })}
            </div>
          )}

          {chartType !== 'histogram' && chartType !== 'scatter' && (
            <div className="flex items-center gap-1 font-mono text-zinc-400">
              <ArrowUpDown className="h-3 w-3" />
              <select
                value={sortMode}
                onChange={(e) => setSortMode(e.target.value)}
                className="rounded border border-white/10 bg-[#09090B] px-2 py-1 text-zinc-200 focus:border-cyan-500/60 focus:outline-none"
              >
                <option value="query">Query Order</option>
                <option value="desc">Highest First</option>
                <option value="asc">Lowest First</option>
                <option value="chrono">Chronological</option>
              </select>
            </div>
          )}

          {rows.length > 10 && chartType !== 'histogram' && (
            <label className="flex items-center gap-1.5 font-mono text-zinc-400">
              Limit:
              <select
                value={limitN}
                onChange={(e) => setLimitN(Number(e.target.value))}
                className="rounded border border-white/10 bg-[#09090B] px-2 py-1 text-zinc-200 focus:border-cyan-500/60 focus:outline-none"
              >
                <option value={10}>Top 10</option>
                <option value={20}>Top 20</option>
                {rows.length > 20 && <option value={50}>Top 50</option>}
                {rows.length <= 80 && <option value={0}>All ({rows.length})</option>}
              </select>
            </label>
          )}

          {(chartType === 'bar' || chartType === 'hbar' || chartType === 'line') && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-mono text-zinc-300">
              <input
                type="checkbox"
                checked={showMeanLine}
                onChange={(e) => setShowMeanLine(e.target.checked)}
                className="rounded border-white/20 bg-[#09090B] accent-amber-400"
              />
              Avg Line
            </label>
          )}
        </div>
      )}

      {/* Legend + Quick Stats + Hover Readout */}
      {chartType !== 'kpi' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-white/[0.05] py-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
            {prepared.seriesMeta?.map((s, idx) => (
              <span key={idx} className="inline-flex items-center gap-1.5 text-zinc-300">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color.hex }} />
                {s.name}
              </span>
            ))}

            {prepared.stats && (
              <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500">
                {prepared.stats.total !== null && (
                  <span>Sum: <strong className="text-zinc-300">{formatAxisNum(prepared.stats.total)}</strong></span>
                )}
                <span>Avg: <strong className="text-amber-300">{formatAxisNum(prepared.stats.mean)}</strong></span>
                {prepared.stats.median !== undefined && (
                  <span>Med: <strong className="text-zinc-300">{formatAxisNum(prepared.stats.median)}</strong></span>
                )}
                <span>Min: <strong className="text-zinc-300">{formatAxisNum(prepared.stats.min)}</strong></span>
                <span>Max: <strong className="text-emerald-300">{formatAxisNum(prepared.stats.max)}</strong></span>
              </div>
            )}
          </div>

          {hoveredItem ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-500/30 bg-[#111114] px-2.5 py-1 font-mono text-[11px] text-zinc-100">
              <span className="text-zinc-400">{hoveredItem.label}:</span>
              {prepared.seriesMeta.map((s, idx) => {
                const v = hoveredItem.values[idx];
                const pct = positiveSum > 0 && idx === 0 && v !== null ? ` (${((v / positiveSum) * 100).toFixed(1)}%)` : '';
                return (
                  <span key={idx} className="font-semibold" style={{ color: s.color.hex }}>
                    {prepared.seriesMeta.length > 1 ? `${s.name}: ` : ''}{formatValueFull(v)}{pct}
                  </span>
                );
              })}
            </div>
          ) : hoveredPoint ? (
            <div className="rounded-md border border-emerald-500/30 bg-[#111114] px-2.5 py-1 font-mono text-[11px] text-zinc-100">
              <span className="text-zinc-400">{hoveredPoint.label} · </span>
              <span className="text-cyan-300">{prepared.xName}: {formatValueFull(hoveredPoint.x)}</span>
              <span className="text-zinc-500"> | </span>
              <span className="text-emerald-400">{prepared.yName}: {formatValueFull(hoveredPoint.y)}</span>
            </div>
          ) : (
            <span className="font-mono text-[10px] text-zinc-500">
              {chartType === 'donut' ? 'Hover slice for exact share' : 'Hover chart for exact values'}
            </span>
          )}
        </div>
      )}

      {/* Plot Canvas */}
      {prepared.kind === 'kpi' && (
        <KpiCardsView columns={effectiveCols} rows={rows} profiles={config.profiles} />
      )}
      {prepared.kind === 'donut' && (
        <DonutChartView
          items={prepared.items}
          metricName={prepared.seriesMeta?.[0]?.name || 'Share'}
          hoverIdx={hoverIdx}
          setHoverIdx={setHoverIdx}
          svgRef={svgRef}
        />
      )}
      {prepared.kind === 'scatter' && (
        <ScatterPlotView
          points={prepared.points}
          xName={prepared.xName}
          yName={prepared.yName}
          hoverIdx={hoverIdx}
          setHoverIdx={setHoverIdx}
          svgRef={svgRef}
        />
      )}
      {(prepared.kind === 'cartesian' || prepared.kind === 'histogram') && (
        chartType === 'hbar' ? (
          <HorizontalBarView
            items={prepared.items}
            seriesMeta={prepared.seriesMeta}
            showMeanLine={showMeanLine}
            hoverIdx={hoverIdx}
            setHoverIdx={setHoverIdx}
            svgRef={svgRef}
          />
        ) : (
          <VerticalCartesianView
            chartType={chartType === 'histogram' ? 'bar' : chartType}
            items={prepared.items}
            seriesMeta={prepared.seriesMeta}
            showMeanLine={chartType !== 'histogram' && showMeanLine}
            hoverIdx={hoverIdx}
            setHoverIdx={setHoverIdx}
            svgRef={svgRef}
          />
        )
      )}
    </div>
  );
}
