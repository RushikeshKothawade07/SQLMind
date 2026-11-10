import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Database,
  Download,
  FileCode2,
  FileSpreadsheet,
  GitBranch,
  History,
  Layers,
  Link2,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Table2,
  Trash2,
  Trophy,
  Upload,
  Wand2,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  AutoChart,
  CopySqlButton,
  SqlCodeBlock,
  detectChartConfig,
} from './components/SqlAndChart.jsx';

const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '');
const apiUrl = (path) => `${API_BASE}${path}`;

const STEP_NODES = [
  { key: 'schema_linker', num: 1, title: 'Schema & Value Link', icon: GitBranch },
  { key: 'sql_generator', num: 2, title: 'Multi-Candidate Gen', icon: Code2 },
  { key: 'ast_guardrail', num: 3, title: 'sqlglot AST Audit', icon: ShieldCheck },
  { key: 'execution_repair', num: 4, title: 'SQL Exec & Repair', icon: Wrench },
  { key: 'consensus_selector', num: 5, title: 'Consensus Winner', icon: Trophy },
];

const INGESTION_STAGES = [
  {
    num: '01',
    title: 'Relational Staging & Normalization',
    badge: 'CSV · XLSX · SQLite',
    desc: 'Uploaded CSV files and multi-sheet Excel workbooks compile into clean snake_case relational tables with normalized column headers; existing SQLite files attach directly for inspection.',
  },
  {
    num: '02',
    title: 'Schema & Categorical Value Profiling',
    badge: '5 samples/col · 2–500 unique',
    desc: 'Extracts row counts, primary keys, column SQL types, and 5 sample values per column. Indexes categorical text literals with cardinality 2..500 and string length < 50 chars into value vectors.',
  },
  {
    num: '03',
    title: 'Foreign-Key Graph Discovery',
    badge: 'Explicit FKs + >75% overlap',
    desc: 'Reads declared foreign keys when present; for spreadsheets or flat CSV tables, infers join edges across compatible key columns when set overlap exceeds 75%, building the join graph.',
  },
  {
    num: '04',
    title: 'Semantic Enrichment & Suggested Questions',
    badge: 'Descriptions + 5 starter queries',
    desc: 'Generates concise semantic summaries for tables and columns, plus 5 grounded natural-language starter questions tailored to the schemas, joins, and sample cell values.',
  },
  {
    num: '05',
    title: 'Scoped Dense Vector Indexing',
    badge: 'BAAI/bge-small-en-v1.5 · scoped by db_id',
    desc: 'Upserts enriched table/column DDLs into schema_index and distinct categorical values into value_index so retrieval filters strictly to the active dataset.',
  },
];

function formatTableDdl(tbl, fkRels = []) {
  const quoteId = (name) => `"${String(name || '').replace(/"/g, '""')}"`;
  const lines = [];
  const pks = (tbl.columns || []).filter((c) => c.pk).map((c) => quoteId(c.name));
  for (const col of tbl.columns || []) {
    const colType = col.type || 'TEXT';
    const comment = col.description ? ` -- ${col.description.replace(/\s+/g, ' ').trim()}` : '';
    lines.push(`  ${quoteId(col.name)} ${colType},${comment}`);
  }
  if (pks.length > 0) {
    lines.push(`  PRIMARY KEY (${pks.join(', ')}),`);
  }
  for (const rel of fkRels) {
    lines.push(
      `  FOREIGN KEY (${quoteId(rel.from_col)}) REFERENCES ${quoteId(rel.to_table)}(${quoteId(rel.to_col)}),`
    );
  }
  if (lines.length > 0) {
    const lastIdx = lines.length - 1;
    lines[lastIdx] = lines[lastIdx].replace(/,(\s*--.*)?$/, '$1');
  }
  const summaryComment = tbl.table_summary
    ? `-- ${tbl.table_summary.replace(/\s+/g, ' ').trim()} (${(tbl.row_count || 0).toLocaleString()} rows)\n`
    : '';
  return `${summaryComment}CREATE TABLE ${quoteId(tbl.table_name)} (\n${lines.join('\n')}\n);`;
}

function SqlMindLogo() {
  return (
    <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-cyan-500/35 bg-gradient-to-br from-cyan-500/15 via-[#111114] to-emerald-500/15 shadow-inner shadow-cyan-500/10">
      <svg viewBox="0 0 32 32" className="h-5 w-5" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="sqlmindGrad" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#22D3EE" />
            <stop offset="100%" stopColor="#10B981" />
          </linearGradient>
        </defs>
        <path
          d="M16 3L27 9.2V22.8L16 29L5 22.8V9.2L16 3Z"
          stroke="url(#sqlmindGrad)"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <ellipse cx="16" cy="11.5" rx="6.2" ry="2.2" stroke="#22D3EE" strokeWidth="1.5" />
        <path
          d="M9.8 11.5V16C9.8 17.2 12.6 18.2 16 18.2C19.4 18.2 22.2 17.2 22.2 16V11.5"
          stroke="#10B981"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M11.5 21.3L16 23.8L20.5 21.3"
          stroke="#67E8F9"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="16" cy="15" r="1.4" fill="#34D399" />
      </svg>
    </div>
  );
}

function downloadCsv(columns, rows, dbId) {
  if (!columns?.length) return;
  const esc = (v) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [columns.map(esc).join(','), ...(rows || []).map((r) => r.map(esc).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${dbId || 'query'}_result.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function safeReadPayload(res) {
  const raw = await res.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { detail: raw.slice(0, 300) || `HTTP ${res.status} ${res.statusText}` };
  }
}

function ErrorAlert({ title = 'Request Error', message, onDismiss, onRetry }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
        <div className="space-y-0.5 min-w-0">
          <div className="font-semibold text-rose-300">{title}</div>
          <div className="font-mono text-xs break-words text-rose-200/90">{message}</div>
        </div>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md border border-rose-400/30 bg-rose-500/15 px-2.5 py-1 font-mono text-[0.68rem] font-semibold text-rose-200 hover:bg-rose-500/25"
          >
            Retry
          </button>
        )}
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="rounded p-1 text-rose-300 hover:bg-rose-500/20"
            aria-label="Dismiss error"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

function DiffBlock({ diffText }) {
  if (!diffText) return null;
  return (
    <pre className="overflow-x-auto rounded-lg border border-white/[0.08] bg-[#09090B] p-3 font-mono text-xs leading-relaxed">
      {diffText.split('\n').map((line, i) => {
        let cls = 'text-zinc-400';
        if (line.startsWith('+') && !line.startsWith('+++')) {
          cls = 'bg-emerald-500/10 text-emerald-300';
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          cls = 'bg-rose-500/10 text-rose-300';
        } else if (line.startsWith('@@')) {
          cls = 'text-cyan-400';
        }
        return (
          <div key={i} className={`px-1.5 ${cls}`}>
            {line || '\u00A0'}
          </div>
        );
      })}
    </pre>
  );
}

function ForeignKeyGraph({ prunedTables, seedTables, bridgingTables, subgraphEdges, title = 'NetworkX Join Graph (cutoff=2)' }) {
  const layout = useMemo(() => {
    const n = prunedTables.length;
    if (n === 0) return { nodes: [], edges: [], width: 560, height: 170 };
    const width = 560;
    const height = n <= 2 ? 140 : 225;
    const cx = width / 2;
    const cy = height / 2;
    const rx = Math.min(205, Math.max(125, n * 34));
    const ry = n <= 2 ? 0 : Math.min(75, Math.max(46, n * 12));

    const pos = {};
    const nodes = prunedTables.map((tbl, idx) => {
      const angle = n === 1 ? 0 : (2 * Math.PI * idx) / n - Math.PI / 2;
      const x = n === 1 ? cx : n === 2 ? cx + (idx === 0 ? -135 : 135) : cx + rx * Math.cos(angle);
      const y = n <= 2 ? cy : cy + ry * Math.sin(angle);
      pos[tbl] = { x, y };
      const kind = bridgingTables.includes(tbl)
        ? 'bridge'
        : seedTables.includes(tbl)
          ? 'seed'
          : 'linked';
      return { name: tbl, x, y, kind };
    });

    const edges = (subgraphEdges || [])
      .filter((e) => pos[e.from_table] && pos[e.to_table])
      .map((e, idx) => {
        const a = pos[e.from_table];
        const b = pos[e.to_table];
        const rels = e.relations || [];
        const label = rels.map((r) => `${r.from_col}=${r.to_col}`).slice(0, 2).join(', ');
        const inferred = Boolean(e.inferred || rels.some((r) => r.kind === 'inferred'));
        return {
          id: `${e.from_table}-${e.to_table}-${idx}`,
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
          mx: (a.x + b.x) / 2,
          my: (a.y + b.y) / 2,
          label,
          inferred,
        };
      });

    return { nodes, edges, width, height };
  }, [prunedTables, seedTables, bridgingTables, subgraphEdges]);

  if (!layout.nodes.length) return null;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-3.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span className="font-mono font-semibold uppercase tracking-wider text-zinc-300">
          {title}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-cyan-400" /> Seed
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> Bridge
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 border-t-2 border-cyan-500" /> Explicit
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 border-t-2 border-dashed border-amber-400" /> Inferred
          </span>
        </div>
      </div>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="w-full max-h-56 overflow-visible">
        {layout.edges.map((edge) => (
          <g key={edge.id}>
            <line
              x1={edge.x1}
              y1={edge.y1}
              x2={edge.x2}
              y2={edge.y2}
              stroke={edge.inferred ? '#F59E0B' : '#06B6D4'}
              strokeOpacity="0.6"
              strokeWidth="1.75"
              strokeDasharray={edge.inferred ? '5 3' : undefined}
            />
            {edge.label && (
              <g>
                <rect
                  x={edge.mx - Math.min(72, edge.label.length * 3.4 + 8)}
                  y={edge.my - 9}
                  width={Math.min(144, edge.label.length * 6.8 + 16)}
                  height="16"
                  rx="4"
                  fill="#111114"
                  stroke="rgba(255,255,255,0.12)"
                />
                <text
                  x={edge.mx}
                  y={edge.my + 2}
                  textAnchor="middle"
                  fill={edge.inferred ? '#FCD34D' : '#67E8F9'}
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {edge.label.length > 22 ? `${edge.label.slice(0, 20)}..` : edge.label}
                </text>
              </g>
            )}
          </g>
        ))}

        {layout.nodes.map((node) => {
          const boxW = Math.min(156, Math.max(92, node.name.length * 7.6 + 22));
          const isBridge = node.kind === 'bridge';
          const isSeed = node.kind === 'seed';
          return (
            <g key={node.name}>
              <rect
                x={node.x - boxW / 2}
                y={node.y - 16}
                width={boxW}
                height="32"
                rx="8"
                fill="#111114"
                stroke={isBridge ? '#F59E0B' : isSeed ? '#06B6D4' : '#3F3F46'}
                strokeWidth={isBridge || isSeed ? '1.75' : '1'}
              />
              <text
                x={node.x}
                y={node.y + 4}
                textAnchor="middle"
                fill="#F4F4F5"
                fontSize="11"
                fontWeight="600"
                fontFamily="JetBrains Mono, monospace"
              >
                {node.name.length > 18 ? `${node.name.slice(0, 16)}..` : node.name}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function ErSchemaDiagram({ dbMeta, fkColumnsByTable, selectedTable, onSelectTable }) {
  const layout = useMemo(() => {
    const tables = (dbMeta?.schema_preview || []).slice(0, 12);
    if (!tables.length) return null;

    const colsPerRow = tables.length <= 2 ? 2 : tables.length <= 6 ? 3 : 4;
    const cardW = 220;
    const headerH = 28;
    const rowH = 19;
    const maxColsShown = 6;
    const gapX = 56;
    const gapY = 42;
    const padX = 24;
    const padY = 24;

    const boxes = [];
    const posByTable = {};
    const rowHeights = [];

    for (let i = 0; i < tables.length; i++) {
      const r = Math.floor(i / colsPerRow);
      const colCount = Math.min(tables[i].columns.length, maxColsShown) + (tables[i].columns.length > maxColsShown ? 1 : 0);
      const h = headerH + Math.max(1, colCount) * rowH + 8;
      rowHeights[r] = Math.max(rowHeights[r] || 0, h);
    }

    const rowYStarts = [padY];
    for (let r = 1; r < rowHeights.length; r++) {
      rowYStarts[r] = rowYStarts[r - 1] + rowHeights[r - 1] + gapY;
    }

    for (let i = 0; i < tables.length; i++) {
      const tbl = tables[i];
      const r = Math.floor(i / colsPerRow);
      const c = i % colsPerRow;
      const x = padX + c * (cardW + gapX);
      const y = rowYStarts[r];
      const colSlice = tbl.columns.slice(0, maxColsShown);
      const extraCount = Math.max(0, tbl.columns.length - maxColsShown);
      const colCount = colSlice.length + (extraCount > 0 ? 1 : 0);
      const h = headerH + Math.max(1, colCount) * rowH + 8;
      const box = {
        name: tbl.table_name,
        rowCount: tbl.row_count,
        x,
        y,
        w: cardW,
        h,
        cx: x + cardW / 2,
        cy: y + h / 2,
        columns: colSlice,
        extraCount,
      };
      boxes.push(box);
      posByTable[tbl.table_name] = box;
    }

    const edges = [];
    for (const edge of dbMeta?.fk_edges || []) {
      const a = posByTable[edge.from_table];
      const b = posByTable[edge.to_table];
      if (!a || !b) continue;
      const rels = edge.relations || [];
      const inferred = Boolean(edge.inferred || rels.some((r) => r.kind === 'inferred'));
      const label = rels.map((r) => `${r.from_col}=${r.to_col}`).slice(0, 1).join(', ');
      const mx = (a.cx + b.cx) / 2;
      const my = (a.cy + b.cy) / 2 - 14;
      edges.push({
        id: `${edge.from_table}-${edge.to_table}-${edges.length}`,
        d: `M ${a.cx} ${a.cy} Q ${mx} ${my} ${b.cx} ${b.cy}`,
        labelX: mx,
        labelY: (a.cy + b.cy) / 2 - 7,
        label,
        inferred,
      });
    }

    const totalCols = Math.min(tables.length, colsPerRow);
    const width = padX * 2 + totalCols * cardW + Math.max(0, totalCols - 1) * gapX;
    const lastRow = rowHeights.length - 1;
    const height = rowYStarts[lastRow] + rowHeights[lastRow] + padY;
    return { boxes, edges, width, height, headerH, rowH };
  }, [dbMeta]);

  if (!layout) return null;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-3.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
        <span className="font-mono font-semibold uppercase tracking-wider text-zinc-300">
          ER Schema Diagram (Click any table entity to preview rows)
        </span>
        <div className="flex flex-wrap items-center gap-3 font-mono text-[0.68rem]">
          <span className="inline-flex items-center gap-1">
            <span className="rounded bg-emerald-500/20 px-1 font-bold text-emerald-300">PK</span> Primary Key
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="rounded bg-cyan-500/20 px-1 font-bold text-cyan-300">FK</span> Foreign Key
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 border-t-2 border-cyan-500" /> Explicit
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 border-t-2 border-dashed border-amber-400" /> Inferred
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={{ minWidth: `${Math.min(layout.width, 640)}px` }}
          className="w-full max-h-[340px]"
        >
          {/* Relationship lines drawn behind entity cards */}
          {layout.edges.map((e) => (
            <g key={e.id}>
              <path
                d={e.d}
                fill="none"
                stroke={e.inferred ? '#F59E0B' : '#06B6D4'}
                strokeOpacity="0.55"
                strokeWidth="1.6"
                strokeDasharray={e.inferred ? '5 3' : undefined}
              />
            </g>
          ))}

          {/* Entity Table Cards */}
          {layout.boxes.map((box) => {
            const isSelected = selectedTable === box.name;
            const fkCols = fkColumnsByTable[box.name] || new Set();
            return (
              <g
                key={box.name}
                onClick={() => onSelectTable(box.name)}
                className="cursor-pointer"
              >
                <rect
                  x={box.x}
                  y={box.y}
                  width={box.w}
                  height={box.h}
                  rx="8"
                  fill="#111114"
                  stroke={isSelected ? '#22D3EE' : 'rgba(255,255,255,0.14)'}
                  strokeWidth={isSelected ? '1.8' : '1'}
                />
                <rect
                  x={box.x}
                  y={box.y}
                  width={box.w}
                  height={layout.headerH}
                  rx="8"
                  fill={isSelected ? 'rgba(6,182,212,0.18)' : 'rgba(255,255,255,0.04)'}
                />
                <line
                  x1={box.x}
                  y1={box.y + layout.headerH}
                  x2={box.x + box.w}
                  y2={box.y + layout.headerH}
                  stroke="rgba(255,255,255,0.08)"
                />
                <text
                  x={box.x + 10}
                  y={box.y + 18}
                  fill="#67E8F9"
                  fontSize="11"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {box.name.length > 18 ? `${box.name.slice(0, 16)}..` : box.name}
                </text>
                <text
                  x={box.x + box.w - 10}
                  y={box.y + 18}
                  textAnchor="end"
                  fill="#71717A"
                  fontSize="9"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {box.rowCount.toLocaleString()}r
                </text>

                {box.columns.map((col, cIdx) => {
                  const rowY = box.y + layout.headerH + (cIdx + 1) * layout.rowH;
                  const isFk = fkCols.has(col.name);
                  const badge = col.pk ? 'PK' : isFk ? 'FK' : '';
                  return (
                    <g key={col.name}>
                      {badge && (
                        <text
                          x={box.x + 10}
                          y={rowY - 2}
                          fill={col.pk ? '#34D399' : '#22D3EE'}
                          fontSize="8.5"
                          fontWeight="700"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {badge}
                        </text>
                      )}
                      <text
                        x={box.x + (badge ? 30 : 10)}
                        y={rowY - 2}
                        fill="#E4E4E7"
                        fontSize="10"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {col.name.length > 16 ? `${col.name.slice(0, 14)}..` : col.name}
                      </text>
                      <text
                        x={box.x + box.w - 10}
                        y={rowY - 2}
                        textAnchor="end"
                        fill="#71717A"
                        fontSize="8.5"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {String(col.type || '').slice(0, 8)}
                      </text>
                    </g>
                  );
                })}

                {box.extraCount > 0 && (
                  <text
                    x={box.x + 10}
                    y={box.y + layout.headerH + (box.columns.length + 1) * layout.rowH - 2}
                    fill="#71717A"
                    fontSize="9"
                    fontStyle="italic"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    +{box.extraCount} more columns...
                  </text>
                )}
              </g>
            );
          })}

          {/* Edge labels on top */}
          {layout.edges.map((e) =>
            e.label ? (
              <g key={`${e.id}-lbl`} pointerEvents="none">
                <rect
                  x={e.labelX - Math.min(72, e.label.length * 3.2 + 8)}
                  y={e.labelY - 8}
                  width={Math.min(144, e.label.length * 6.4 + 16)}
                  height="14"
                  rx="4"
                  fill="#09090B"
                  stroke={e.inferred ? 'rgba(245,158,11,0.45)' : 'rgba(6,182,212,0.45)'}
                />
                <text
                  x={e.labelX}
                  y={e.labelY + 2}
                  textAnchor="middle"
                  fill={e.inferred ? '#FCD34D' : '#67E8F9'}
                  fontSize="8.5"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {e.label.length > 22 ? `${e.label.slice(0, 20)}..` : e.label}
                </text>
              </g>
            ) : null
          )}
        </svg>
      </div>
    </div>
  );
}

function SchemaExplorerPanel({ dbMeta, fkColumnsByTable, prunedTables, bridgeTables, onClose }) {
  const [expanded, setExpanded] = useState({});
  if (!dbMeta) return null;

  const prunedSet = prunedTables?.length ? new Set(prunedTables) : null;
  const bridgeSet = new Set(bridgeTables || []);

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-[#111114] p-5 shadow-2xl shadow-black/40 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <Database className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-white">
            Schema &amp; Join Map — <code className="font-mono text-cyan-300">{dbMeta.db_id}</code>
          </h2>
          <span className="rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 font-mono text-[0.68rem] text-zinc-400">
            {dbMeta.table_count} tables · {dbMeta.explicit_fk_edges || 0} explicit / {dbMeta.inferred_fk_edges || 0} inferred FKs
          </span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(dbMeta.schema_preview || []).map((tbl) => {
          const isOpen = expanded[tbl.table_name] ?? (dbMeta.schema_preview.length <= 6);
          const isPruned = prunedSet ? prunedSet.has(tbl.table_name) : null;
          const isBridge = bridgeSet.has(tbl.table_name);
          const fkCols = fkColumnsByTable[tbl.table_name] || new Set();

          return (
            <div
              key={tbl.table_name}
              className={`rounded-xl border p-3 transition ${
                isPruned === true
                  ? 'border-cyan-500/40 bg-[#09090B]'
                  : isPruned === false
                    ? 'border-white/[0.04] bg-[#09090B]/50 opacity-55'
                    : 'border-white/[0.08] bg-[#09090B]'
              }`}
            >
              <button
                type="button"
                onClick={() =>
                  setExpanded((prev) => ({
                    ...prev,
                    [tbl.table_name]: !isOpen,
                  }))
                }
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )}
                  <span className="truncate font-mono text-xs font-semibold text-cyan-200">
                    {tbl.table_name}
                  </span>
                  {isBridge && (
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[0.64rem] font-semibold text-amber-300">
                      BRIDGE
                    </span>
                  )}
                </div>
                <span className="shrink-0 font-mono text-[0.68rem] text-zinc-500">
                  {tbl.row_count.toLocaleString()} rows
                </span>
              </button>

              {isOpen && (
                <div className="mt-2.5 flex flex-wrap gap-1 border-t border-white/[0.06] pt-2">
                  {tbl.columns.map((c) => {
                    const isFk = fkCols.has(c.name);
                    return (
                      <span
                        key={c.name}
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[0.68rem] ${
                          c.pk
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                            : isFk
                              ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
                              : 'border-white/[0.06] bg-[#111114] text-zinc-300'
                        }`}
                        title={`${c.name} (${c.type})`}
                      >
                        {c.pk && <span className="text-[0.6rem] font-bold text-emerald-400">PK</span>}
                        {isFk && <span className="text-[0.6rem] font-bold text-cyan-400">FK</span>}
                        <span>{c.name}</span>
                        <span className="text-[0.64rem] text-zinc-500">{c.type}</span>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {dbMeta.fk_edges?.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
          <span className="font-mono text-[0.68rem] uppercase tracking-wider text-zinc-500">
            Foreign Keys:
          </span>
          {dbMeta.fk_edges.flatMap((edge, ei) =>
            (edge.relations || []).map((rel, ri) => (
              <span
                key={`${ei}-${ri}`}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[0.68rem] ${
                  rel.kind === 'inferred'
                    ? 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                    : 'border-cyan-500/30 bg-cyan-500/10 text-cyan-200'
                }`}
              >
                <Link2 className="h-3 w-3" />
                {rel.from_table}.{rel.from_col} ↔ {rel.to_table}.{rel.to_col}
                <span className="opacity-75">
                  {rel.kind === 'inferred' ? `(${rel.overlap_pct}%)` : '(FK)'}
                </span>
              </span>
            ))
          )}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const initialVisitor = useMemo(() => {
    try {
      const raw = localStorage.getItem('sqlmind_visitor');
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.name && parsed?.email) return parsed;
    } catch {
      // ignore storage errors
    }
    return null;
  }, []);

  const [visitor, setVisitor] = useState(initialVisitor);
  const [visitorModalOpen, setVisitorModalOpen] = useState(!initialVisitor);
  const [visitorNameInput, setVisitorNameInput] = useState(initialVisitor?.name || '');
  const [visitorEmailInput, setVisitorEmailInput] = useState(initialVisitor?.email || '');
  const [visitorError, setVisitorError] = useState('');
  const [savingVisitor, setSavingVisitor] = useState(false);

  const [databases, setDatabases] = useState([]);
  const [sourceScope, setSourceScope] = useState('bird'); // 'bird' | 'upload'
  const [selectedDb, setSelectedDb] = useState('');
  const [question, setQuestion] = useState('');

  const [loadingDbs, setLoadingDbs] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  const [traceData, setTraceData] = useState(null);
  const [traceHistory, setTraceHistory] = useState([]);
  const [activeNodeKey, setActiveNodeKey] = useState('schema_linker');
  const [pipelineInspectorOpen, setPipelineInspectorOpen] = useState(false);
  const [repairDiffMode, setRepairDiffMode] = useState('side'); // 'side' | 'diff'
  const [resultViewMode, setResultViewMode] = useState('both'); // 'both' | 'chart' | 'table'
  const [showWinningSql, setShowWinningSql] = useState(true);
  const [rowFilter, setRowFilter] = useState('');
  const [showPrunedDdl, setShowPrunedDdl] = useState(false);

  // Drawers / Modals
  const [datasetDrawerOpen, setDatasetDrawerOpen] = useState(true);
  const [schemaDrawerOpen, setSchemaDrawerOpen] = useState(false);
  const [schemaViewMode, setSchemaViewMode] = useState('tables'); // 'tables' | 'er'
  const [expandedHubTable, setExpandedHubTable] = useState('');
  const [tableHeadCache, setTableHeadCache] = useState({});
  const [ingestionModalOpen, setIngestionModalOpen] = useState(false);
  const [schemaModalOpen, setSchemaModalOpen] = useState(false);
  const [schemaModalTab, setSchemaModalTab] = useState('columns'); // 'columns' | 'ddl'
  const [schemaModalSearch, setSchemaModalSearch] = useState('');
  const [benchmarkModalOpen, setBenchmarkModalOpen] = useState(false);
  const [benchmarkData, setBenchmarkData] = useState(null);
  const [loadingBenchmark, setLoadingBenchmark] = useState(false);

  // Upload state
  const [uploadDbId, setUploadDbId] = useState('');
  const [uploadFiles, setUploadFiles] = useState([]);
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [ingestionSummary, setIngestionSummary] = useState(null);

  // Live timers & estimates
  const [recentLatenciesMs, setRecentLatenciesMs] = useState([]);
  const [elapsedQuerySec, setElapsedQuerySec] = useState(0);
  const [elapsedUploadSec, setElapsedUploadSec] = useState(0);

  const triggerToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 2200);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setBenchmarkModalOpen(false);
        setPipelineInspectorOpen(false);
        setIngestionModalOpen(false);
        setSchemaModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!running) {
      setElapsedQuerySec(0);
      return;
    }
    const t0 = performance.now();
    const id = setInterval(() => setElapsedQuerySec((performance.now() - t0) / 1000), 100);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    if (!uploading) {
      setElapsedUploadSec(0);
      return;
    }
    const t0 = performance.now();
    const id = setInterval(() => setElapsedUploadSec((performance.now() - t0) / 1000), 100);
    return () => clearInterval(id);
  }, [uploading]);

  const fetchDatabases = async (preferredDbId = '') => {
    setLoadingDbs(true);
    try {
      const res = await fetch(apiUrl('/api/databases'));
      const data = await safeReadPayload(res);
      if (!res.ok) throw new Error(data.detail || `Failed to load databases (HTTP ${res.status})`);
      const list = data.databases || [];
      setDatabases(list);
      if (preferredDbId && list.some((d) => d.db_id === preferredDbId)) {
        const picked = list.find((d) => d.db_id === preferredDbId);
        setSelectedDb(preferredDbId);
        setSourceScope(picked?.source === 'upload' ? 'upload' : 'bird');
      } else if (list.length > 0) {
        const defaultDb =
          list.find((d) => d.db_id === 'bollywood_movies' && d.indexed) ||
          list.find((d) => d.db_id === 'bollywood_full_github' && d.indexed) ||
          list.find((d) => d.db_id === 'bollywood_movies') ||
          list.find((d) => d.db_id === 'bollywood_full_github') ||
          list.find((d) => d.indexed) ||
          list[0];
        setSelectedDb((prev) => (prev && list.some((d) => d.db_id === prev) ? prev : defaultDb.db_id));
        if (!selectedDb || !list.some((d) => d.db_id === selectedDb)) {
          setSourceScope(defaultDb?.source === 'upload' ? 'upload' : 'bird');
        }
      } else {
        setSelectedDb('');
      }
    } catch (err) {
      setError(err.message || 'Could not connect to backend API.');
    } finally {
      setLoadingDbs(false);
    }
  };

  const fetchBenchmarkResults = async () => {
    setLoadingBenchmark(true);
    try {
      const res = await fetch(apiUrl('/api/benchmark-results'));
      const data = await res.json();
      setBenchmarkData(data);
    } catch {
      setBenchmarkData({ available: false, message: 'Could not reach /api/benchmark-results' });
    } finally {
      setLoadingBenchmark(false);
    }
  };

  useEffect(() => {
    fetchDatabases();
    fetchBenchmarkResults();
  }, []);

  const birdDbs = useMemo(() => databases.filter((d) => d.source !== 'upload'), [databases]);
  const uploadedDbs = useMemo(() => databases.filter((d) => d.source === 'upload'), [databases]);
  const scopedDbs = sourceScope === 'upload' ? uploadedDbs : birdDbs;

  const handleScopeSwitch = (nextScope) => {
    setSourceScope(nextScope);
    const pool = nextScope === 'upload' ? uploadedDbs : birdDbs;
    if (pool.length > 0 && !pool.some((d) => d.db_id === selectedDb)) {
      setSelectedDb(pool[0].db_id);
    }
    if (nextScope === 'upload' && pool.length === 0) {
      setDatasetDrawerOpen(true);
    }
  };

  const currentDbMeta = useMemo(
    () => databases.find((d) => d.db_id === selectedDb) || null,
    [databases, selectedDb]
  );

  const fkColumnsByTable = useMemo(() => {
    const map = {};
    for (const edge of currentDbMeta?.fk_edges || []) {
      for (const rel of edge.relations || []) {
        map[rel.from_table] = map[rel.from_table] || new Set();
        map[rel.to_table] = map[rel.to_table] || new Set();
        map[rel.from_table].add(rel.from_col);
        map[rel.to_table].add(rel.to_col);
      }
    }
    return map;
  }, [currentDbMeta]);

  const currentTotalRows = useMemo(() => {
    if (!currentDbMeta?.schema_preview?.length) return 0;
    return currentDbMeta.schema_preview.reduce((acc, t) => acc + (t.row_count || 0), 0);
  }, [currentDbMeta]);

  const estimatedQuerySec = useMemo(() => {
    if (recentLatenciesMs.length > 0) {
      const avg = recentLatenciesMs.reduce((a, b) => a + b, 0) / recentLatenciesMs.length;
      return Math.max(4, Math.round(avg / 1000));
    }
    const tables = currentDbMeta?.table_count || 3;
    return Math.min(45, Math.max(8, Math.round(7 + tables * 1.5)));
  }, [recentLatenciesMs, currentDbMeta]);

  const estimatedUploadSec = useMemo(() => {
    if (!uploadFiles.length) return 6;
    const totalKb = uploadFiles.reduce((acc, f) => acc + f.size / 1024, 0);
    return Math.min(45, Math.max(5, Math.round(5 + uploadFiles.length * 1.5 + totalKb / 1500)));
  }, [uploadFiles]);

  const activeRunningNodeIdx = useMemo(() => {
    if (!running) return -1;
    const ratio = Math.min(0.99, elapsedQuerySec / Math.max(1, estimatedQuerySec));
    return Math.min(STEP_NODES.length - 1, Math.floor(ratio * STEP_NODES.length));
  }, [running, elapsedQuerySec, estimatedQuerySec]);

  const handleFilesSelected = (fileList) => {
    const picked = Array.from(fileList || []);
    if (!picked.length) return;
    setUploadFiles(picked);
    if (!uploadDbId.trim()) {
      const stem = picked[0].name.replace(/\.[^.]+$/, '');
      setUploadDbId(
        stem
          .replace(/[^A-Za-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .toLowerCase()
      );
    }
  };

  const handleVisitorSubmit = async (e) => {
    e.preventDefault();
    const cleanName = visitorNameInput.trim();
    const cleanEmail = visitorEmailInput.trim().toLowerCase();
    if (!cleanName) {
      setVisitorError('Please enter your name.');
      return;
    }
    if (!/^\S+@\S+\.\S+$/.test(cleanEmail)) {
      setVisitorError('Please enter a valid email address.');
      return;
    }
    setSavingVisitor(true);
    setVisitorError('');
    try {
      const res = await fetch(apiUrl('/api/session'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cleanName, email: cleanEmail }),
      });
      const data = await safeReadPayload(res);
      if (!res.ok) throw new Error(data.detail || `Could not save session (HTTP ${res.status})`);
      const nextVisitor = { name: cleanName, email: cleanEmail };
      setVisitor(nextVisitor);
      try {
        localStorage.setItem('sqlmind_visitor', JSON.stringify(nextVisitor));
      } catch {
        // ignore storage errors
      }
      setVisitorModalOpen(false);
      triggerToast(`Hey ${cleanName}, welcome to SQLMind!`);
    } catch (err) {
      setVisitorError(err.message || 'Could not register session.');
    } finally {
      setSavingVisitor(false);
    }
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (!uploadFiles.length) {
      setUploadError('Please select or drop at least one .csv, .xlsx, .sqlite, or .db file.');
      return;
    }
    setUploading(true);
    setUploadError('');
    setError('');
    try {
      const formData = new FormData();
      formData.append('db_id', uploadDbId.trim());
      formData.append('user_name', visitor?.name || '');
      formData.append('user_email', visitor?.email || '');
      for (const file of uploadFiles) {
        formData.append('files', file);
      }
      const res = await fetch(apiUrl('/api/upload'), {
        method: 'POST',
        body: formData,
      });
      const data = await safeReadPayload(res);
      if (!res.ok) {
        throw new Error(data.detail || `Upload failed with HTTP ${res.status}`);
      }
      setIngestionSummary(data);
      setUploadFiles([]);
      setUploadDbId('');
      setExpandedHubTable('');
      await fetchDatabases(data.db_id);
      triggerToast(`Indexed "${data.db_id}" into SQL & Vector Store`);
      if (data.suggested_questions?.length > 0 && !question.trim()) {
        setQuestion(data.suggested_questions[0].question);
      }
    } catch (err) {
      setUploadError(err.message || 'Upload and indexing failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteUploadedDb = async (dbId) => {
    setError('');
    setUploadError('');
    try {
      const qs = new URLSearchParams({
        user_name: visitor?.name || '',
        user_email: visitor?.email || '',
      }).toString();
      const res = await fetch(apiUrl(`/api/databases/${encodeURIComponent(dbId)}?${qs}`), {
        method: 'DELETE',
      });
      const data = await safeReadPayload(res);
      if (!res.ok) throw new Error(data.detail || `Delete failed (HTTP ${res.status})`);
      if (traceData?.db_id === dbId) setTraceData(null);
      if (ingestionSummary?.db_id === dbId) setIngestionSummary(null);
      setTraceHistory((prev) => prev.filter((item) => item.db_id !== dbId));
      await fetchDatabases();
      triggerToast(`Deleted uploaded dataset "${dbId}"`);
    } catch (err) {
      setError(err.message || 'Could not delete dataset.');
    }
  };

  const handleInspectHubTable = async (dbId, tableName) => {
    if (!dbId || !tableName) return;
    if (expandedHubTable === tableName) {
      setExpandedHubTable('');
      return;
    }
    setExpandedHubTable(tableName);
    const cacheKey = `${dbId}::${tableName}`;
    if (tableHeadCache[cacheKey]?.columns || tableHeadCache[cacheKey]?.loading) return;

    setTableHeadCache((prev) => ({
      ...prev,
      [cacheKey]: { loading: true, columns: [], rows: [], error: '' },
    }));
    try {
      const res = await fetch(
        apiUrl(
          `/api/databases/${encodeURIComponent(dbId)}/preview?table=${encodeURIComponent(tableName)}&limit=5`
        )
      );
      const data = await safeReadPayload(res);
      if (!res.ok) throw new Error(data.detail || `Preview failed (HTTP ${res.status})`);
      setTableHeadCache((prev) => ({
        ...prev,
        [cacheKey]: {
          loading: false,
          columns: data.columns || [],
          rows: data.rows || [],
          error: '',
        },
      }));
    } catch (err) {
      setTableHeadCache((prev) => ({
        ...prev,
        [cacheKey]: {
          loading: false,
          columns: [],
          rows: [],
          error: err.message || 'Could not preview table rows.',
        },
      }));
    }
  };

  const applyTraceData = (data) => {
    setTraceData(data);
    setRowFilter('');
    const detected = detectChartConfig(data.result?.columns, data.result?.rows, data.question);
    setResultViewMode(detected ? 'both' : 'table');
    setShowWinningSql(true);
    setDatasetDrawerOpen(false);
    setPipelineInspectorOpen(false);
    if (data.kpis?.repair_loops_used > 0) {
      setActiveNodeKey('execution_repair');
    } else if (!data.final_sql) {
      setActiveNodeKey('execution_repair');
    } else {
      setActiveNodeKey('sql_generator');
    }
  };

  const executeQuery = async (targetDb, targetQ, targetEv = '') => {
    if (!targetDb || !targetQ.trim()) return;
    setRunning(true);
    setError('');
    setTraceData(null);
    setRowFilter('');
    setPipelineInspectorOpen(false);
    setDatasetDrawerOpen(false);
    try {
      const res = await fetch(apiUrl('/api/query'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          db_id: targetDb,
          question: targetQ.trim(),
          evidence: (targetEv || '').trim(),
          user_name: visitor?.name || '',
          user_email: visitor?.email || '',
        }),
      });
      const data = await safeReadPayload(res);
      if (!res.ok) throw new Error(data.detail || `Query failed with HTTP ${res.status}`);

      applyTraceData(data);
      setTraceHistory((prev) => [data, ...prev.filter((h) => h.question !== data.question || h.db_id !== data.db_id)].slice(0, 5));
      if (data?.kpis?.total_latency_ms) {
        setRecentLatenciesMs((prev) => [...prev.slice(-4), data.kpis.total_latency_ms]);
      }
    } catch (err) {
      setError(err.message || 'Pipeline execution failed. Check backend connectivity and try again.');
    } finally {
      setRunning(false);
    }
  };

  const handleRunQuery = (e) => {
    e.preventDefault();
    executeQuery(selectedDb, question);
  };

  // Derived trace telemetry
  const kpis = traceData?.kpis;
  const schemaLinking = traceData?.telemetry?.schema_linking;
  const candidates = traceData?.telemetry?.candidates || [];
  const consensus = traceData?.telemetry?.consensus;
  const nodesTelemetry = traceData?.telemetry?.nodes || {};
  const result = traceData?.result;

  const latencyBreakdown = useMemo(() => {
    if (!nodesTelemetry || !kpis) return null;
    const retrieval = Number(nodesTelemetry.schema_linker?.duration_ms || 0);
    const llmGen = Number(nodesTelemetry.sql_generator?.duration_ms || 0);
    const exec =
      Number(nodesTelemetry.ast_guardrail?.duration_ms || 0) +
      Number(nodesTelemetry.execution_repair?.duration_ms || 0) +
      Number(nodesTelemetry.consensus_selector?.duration_ms || 0);
    const sum = Math.max(1, retrieval + llmGen + exec);
    return {
      retrieval,
      llmGen,
      exec,
      retrievalPct: Math.max(2, (retrieval / sum) * 100),
      llmGenPct: Math.max(2, (llmGen / sum) * 100),
      execPct: Math.max(2, (exec / sum) * 100),
    };
  }, [nodesTelemetry, kpis]);

  const chartConfig = useMemo(
    () => detectChartConfig(result?.columns, result?.rows, traceData?.question),
    [result, traceData?.question]
  );

  const filteredRows = useMemo(() => {
    const rows = result?.rows || [];
    const q = rowFilter.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => r.some((cell) => String(cell ?? '').toLowerCase().includes(q)));
  }, [result, rowFilter]);

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100">
      {/* 1. TOP COMMAND HEADER */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#09090B]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <SqlMindLogo />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-bold tracking-tight text-white">
                  SQLMind
                </span>
                <span className="inline-flex items-center rounded-md border border-cyan-500/30 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-xs font-semibold text-cyan-300">
                  Text2SQL
                </span>
              </div>
              <p className="text-xs text-zinc-400">Think Data. Speak SQL.</p>
            </div>
          </div>

          {/* Center Quick Switcher + Active DB Pill */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111114] p-0.5 text-xs">
              <button
                type="button"
                onClick={() => handleScopeSwitch('bird')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  sourceScope === 'bird'
                    ? 'bg-zinc-800 text-cyan-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Ingested DB ({birdDbs.length})
              </button>
              <button
                type="button"
                onClick={() => handleScopeSwitch('upload')}
                className={`rounded-md px-2.5 py-1 font-medium transition ${
                  sourceScope === 'upload'
                    ? 'bg-zinc-800 text-emerald-300'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Uploaded ({uploadedDbs.length})
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <select
                value={selectedDb}
                onChange={(e) => setSelectedDb(e.target.value)}
                disabled={loadingDbs || scopedDbs.length === 0}
                className="rounded-lg border border-white/[0.08] bg-[#111114] px-2.5 py-1.5 font-mono text-xs text-zinc-100 focus:border-cyan-500 focus:outline-none"
              >
                {scopedDbs.length === 0 ? (
                  <option value="">
                    {sourceScope === 'upload' ? 'No uploads yet' : 'No Ingested DBs'}
                  </option>
                ) : (
                  scopedDbs.map((db) => (
                    <option key={db.db_id} value={db.db_id}>
                      {db.db_id}
                    </option>
                  ))
                )}
              </select>

              {currentDbMeta && (
                <button
                  type="button"
                  onClick={() => setSchemaDrawerOpen((v) => !v)}
                  title="Inspect Database Tables & FK Graph"
                  className={`hidden md:inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition ${
                    schemaDrawerOpen
                      ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                      : 'border-white/[0.08] bg-[#111114] text-zinc-300 hover:border-white/20'
                  }`}
                >
                  <span>{currentDbMeta.table_count} tbl</span>
                  <span className="text-zinc-600">·</span>
                  <span>{currentTotalRows.toLocaleString()} rows</span>
                  <span className="text-zinc-600">·</span>
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[0.68rem] font-semibold text-emerald-300">
                    Indexed
                  </span>
                </button>
              )}

              {currentDbMeta?.source === 'upload' && (
                <button
                  type="button"
                  onClick={() => handleDeleteUploadedDb(currentDbMeta.db_id)}
                  title={`Delete ${currentDbMeta.db_id}`}
                  className="rounded-lg border border-white/[0.08] bg-[#111114] p-1.5 text-zinc-400 transition hover:border-rose-500/40 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Drawer & Benchmark Triggers */}
          <div className="flex items-center gap-2">
            {currentDbMeta && (
              <button
                type="button"
                onClick={() => setSchemaDrawerOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition md:hidden ${
                  schemaDrawerOpen
                    ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                    : 'border-white/[0.08] bg-[#111114] text-zinc-200 hover:border-white/20'
                }`}
              >
                <Database className="h-3.5 w-3.5 text-cyan-400" />
                Schema
              </button>
            )}
            <button
              type="button"
              onClick={() => setIngestionModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-emerald-500/40 hover:text-emerald-200"
              title="Inspect how uploaded and benchmark data is ingested and indexed"
            >
              <Layers className="h-3.5 w-3.5 text-emerald-400" />
              <span className="hidden sm:inline"></span>
              <span className="sm:hidden">Indexing</span>
            </button>
            <button
              type="button"
              onClick={() => setDatasetDrawerOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                datasetDrawerOpen
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                  : 'border-white/[0.08] bg-[#111114] text-zinc-200 hover:border-white/20'
              }`}
            >
              <Upload className="h-3.5 w-3.5 text-cyan-400" />
              Upload Data
            </button>
            <button
              type="button"
              onClick={() => {
                setVisitorNameInput(visitor?.name || '');
                setVisitorEmailInput(visitor?.email || '');
                setVisitorError('');
                setVisitorModalOpen(true);
              }}
              title={visitor ? `${visitor.name} (${visitor.email}) — Click to update` : 'Enter Name & Email'}
              className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:border-cyan-400 hover:bg-cyan-500/20"
            >
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              {visitor ? `Hey, ${visitor.name}` : 'Introduce Yourself'}
            </button>
            {benchmarkData?.available && (
              <button
                type="button"
                onClick={() => {
                  setBenchmarkModalOpen(true);
                  fetchBenchmarkResults();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111114] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-white/20"
              >
                <BarChart3 className="h-3.5 w-3.5 text-emerald-400" />
                Leaderboard
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
        {/* EXPANDABLE ACTIVE DATABASE SCHEMA & FK DRAWER */}
        {schemaDrawerOpen && currentDbMeta && (
          <SchemaExplorerPanel
            dbMeta={currentDbMeta}
            fkColumnsByTable={fkColumnsByTable}
            prunedTables={traceData?.db_id === currentDbMeta.db_id ? schemaLinking?.pruned_tables : null}
            bridgeTables={traceData?.db_id === currentDbMeta.db_id ? schemaLinking?.bridging_tables : null}
            onClose={() => setSchemaDrawerOpen(false)}
          />
        )}

        {/* 1. FIRST SCREEN DATA HUB: INGESTED DATABASES + UPLOAD + DETAILS & SUGGESTED QUESTIONS */}
        {datasetDrawerOpen ? (
          <section className="rounded-2xl border border-white/[0.08] bg-[#111114] p-5 shadow-2xl shadow-black/50 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-5 w-5 items-center justify-center rounded-md bg-cyan-500/15 font-mono text-xs font-bold text-cyan-300">
                  1
                </span>
                <h2 className="text-sm font-semibold text-white">
                  Choose an Ingested Database or Upload New Data
                </h2>
                <span className="hidden sm:inline-block rounded-full border border-white/10 bg-zinc-900 px-2 py-0.5 font-mono text-[0.68rem] text-zinc-400">
                  .sqlite · .db · multi-sheet .xlsx · .csv
                </span>
              </div>
              {traceData && (
                <button
                  type="button"
                  onClick={() => setDatasetDrawerOpen(false)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  title="Collapse Data Hub"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: Ingested Databases */}
              <div className="lg:col-span-6 rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-cyan-400" />
                    <span className="text-xs font-semibold text-zinc-200">
                      Ingested Databases ({databases.length})
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 font-mono text-[0.68rem]">
                    <button
                      type="button"
                      onClick={() => handleScopeSwitch('bird')}
                      className={`rounded px-2 py-0.5 transition ${
                        sourceScope === 'bird'
                          ? 'bg-zinc-800 text-cyan-300'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      Ingested DB ({birdDbs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => handleScopeSwitch('upload')}
                      className={`rounded px-2 py-0.5 transition ${
                        sourceScope === 'upload'
                          ? 'bg-zinc-800 text-emerald-300'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      Uploads ({uploadedDbs.length})
                    </button>
                  </div>
                </div>

                {loadingDbs ? (
                  <div className="flex items-center justify-center gap-2 py-8 font-mono text-xs text-zinc-400">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                    Loading ingested databases...
                  </div>
                ) : scopedDbs.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-white/10 p-6 text-center text-xs text-zinc-500">
                    {sourceScope === 'upload'
                      ? 'No uploaded datasets yet. Drop a .csv, .xlsx, or .sqlite file on the right.'
                      : 'No ingested databases discovered yet. Upload a dataset on the right to start.'}
                  </div>
                ) : (
                  <div className="grid max-h-56 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                    {scopedDbs.map((db) => {
                      const isPicked = selectedDb === db.db_id;
                      const rowsCount = (db.schema_preview || []).reduce(
                        (acc, t) => acc + (t.row_count || 0),
                        0
                      );
                      return (
                        <div
                          key={db.db_id}
                          onClick={() => {
                            setSelectedDb(db.db_id);
                            setExpandedHubTable('');
                          }}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedDb(db.db_id);
                              setExpandedHubTable('');
                            }
                          }}
                          className={`group flex cursor-pointer items-start justify-between gap-2 rounded-lg border p-2.5 text-left transition ${
                            isPicked
                              ? 'border-cyan-500/60 bg-cyan-500/10 ring-1 ring-cyan-500/20'
                              : 'border-white/[0.06] bg-[#111114] hover:border-white/20'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`truncate font-mono text-xs font-semibold ${
                                  isPicked ? 'text-cyan-200' : 'text-zinc-200'
                                }`}
                              >
                                {db.db_id}
                              </span>
                            </div>
                            <div className="mt-1 font-mono text-[0.68rem] text-zinc-400">
                              {db.table_count} tbl · {rowsCount.toLocaleString()} rows · {db.fk_edge_count || 0} FKs
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[0.64rem] font-semibold ${
                                db.indexed
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : 'bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {db.indexed ? 'Ready' : 'Unindexed'}
                            </span>
                            {db.source === 'upload' && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteUploadedDb(db.db_id);
                                }}
                                title={`Delete ${db.db_id}`}
                                className="rounded p-1 text-zinc-500 opacity-75 hover:bg-rose-500/15 hover:text-rose-400 hover:opacity-100"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Right: Upload & Index New Dataset */}
              <form
                onSubmit={handleUploadSubmit}
                className="lg:col-span-6 flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-zinc-200">
                      Upload &amp; Index Your Dataset
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIngestionModalOpen(true)}
                      className="font-mono text-xs text-cyan-400 underline decoration-cyan-500/40 underline-offset-2 hover:text-cyan-300"
                    >
                      How it's indexed
                    </button>
                    <span className="font-mono text-xs text-zinc-500">Est. ~{estimatedUploadSec}s</span>
                  </div>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    setUploadError('');
                    handleFilesSelected(e.dataTransfer.files);
                  }}
                  className={`rounded-xl border border-dashed p-4 text-center transition ${
                    isDragging
                      ? 'border-cyan-400 bg-cyan-500/10'
                      : 'border-white/15 bg-[#111114]/80 hover:border-white/25'
                  }`}
                >
                  <Upload className="mx-auto h-5 w-5 text-cyan-400" />
                  <p className="mt-1.5 text-xs font-medium text-zinc-200">
                    Drop <code className="font-mono text-cyan-300">.csv</code>,{' '}
                    <code className="font-mono text-cyan-300">.xlsx</code>,{' '}
                    <code className="font-mono text-cyan-300">.sqlite</code>, or{' '}
                    <code className="font-mono text-cyan-300">.db</code> files here
                  </p>
                  <p className="mt-0.5 text-xs text-zinc-500">
                    Auto-infers joins (&gt;75% value overlap) and generates starter questions.
                  </p>
                  <label className="mt-2.5 inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-white/10 bg-[#09090B] px-3 py-1 text-xs font-medium text-zinc-200 hover:border-cyan-500/40">
                    Browse Files
                    <input
                      type="file"
                      multiple
                      accept=".sqlite,.sqlite3,.db,.xlsx,.csv"
                      onChange={(e) => {
                        setUploadError('');
                        handleFilesSelected(e.target.files);
                      }}
                      className="hidden"
                    />
                  </label>

                  {uploadFiles.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
                      {uploadFiles.map((f, idx) => (
                        <span
                          key={idx}
                          className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-mono text-[0.68rem] text-cyan-200"
                        >
                          {f.name} ({Math.max(1, Math.round(f.size / 1024))} KB)
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <input
                    type="text"
                    value={uploadDbId}
                    onChange={(e) => setUploadDbId(e.target.value)}
                    placeholder="Dataset ID (e.g., retail_orders)"
                    className="flex-1 rounded-lg border border-white/10 bg-[#111114] px-3 py-2 font-mono text-xs text-zinc-100 placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={uploading || uploadFiles.length === 0}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                  >
                    {uploading ? (
                      <>
                        <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        Indexing {elapsedUploadSec.toFixed(1)}s...
                      </>
                    ) : (
                      <>
                        <Upload className="h-3.5 w-3.5" />
                        Upload &amp; Index
                      </>
                    )}
                  </button>
                </div>

                {uploading && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-200"
                      style={{
                        width: `${Math.min(95, Math.round((elapsedUploadSec / Math.max(1, estimatedUploadSec)) * 100))}%`,
                      }}
                    />
                  </div>
                )}

                <ErrorAlert
                  title="Upload & Indexing Error"
                  message={uploadError}
                  onDismiss={() => setUploadError('')}
                />
              </form>
            </div>

            {/* Selected / Newly Indexed Dataset Details & Suggested Questions */}
            {currentDbMeta && (
              <div className="rounded-xl border border-emerald-500/20 bg-[#09090B] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-semibold text-white">
                      {ingestionSummary?.db_id === currentDbMeta.db_id
                        ? 'Newly Indexed Dataset'
                        : 'Selected Dataset Details'}{' '}
                      — <code className="font-mono text-cyan-300">{currentDbMeta.db_id}</code>
                    </span>
                    <span className="rounded bg-zinc-900 px-2 py-0.5 font-mono text-[0.68rem] text-zinc-400">
                      {currentDbMeta.table_count} tables · {currentTotalRows.toLocaleString()} rows
                      {ingestionSummary?.db_id === currentDbMeta.db_id && ingestionSummary?.stats
                        ? ` · indexed in ${(ingestionSummary.duration_ms / 1000).toFixed(1)}s (${ingestionSummary.stats.schema_points} schema vecs, ${ingestionSummary.stats.value_points} values)`
                        : ''}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSchemaModalSearch('');
                        setSchemaModalTab('columns');
                        setSchemaModalOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 font-mono text-[0.68rem] font-semibold text-cyan-300 transition hover:bg-cyan-500/20"
                    >
                      <FileCode2 className="h-3.5 w-3.5" />
                      View Schema
                    </button>
                    <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111114] p-0.5 font-mono text-[0.68rem]">
                      <button
                        type="button"
                        onClick={() => setSchemaViewMode('tables')}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                          schemaViewMode === 'tables'
                            ? 'bg-zinc-800 text-cyan-300'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <Table2 className="h-3 w-3" />
                        Tables &amp; Head
                      </button>
                      <button
                        type="button"
                        onClick={() => setSchemaViewMode('er')}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                          schemaViewMode === 'er'
                            ? 'bg-zinc-800 text-emerald-300'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        <GitBranch className="h-3 w-3" />
                        ER Diagram
                      </button>
                    </div>
                  </div>
                </div>

                {/* ER Diagram View */}
                {schemaViewMode === 'er' && currentDbMeta.schema_preview?.length > 0 && (
                  <ErSchemaDiagram
                    dbMeta={currentDbMeta}
                    fkColumnsByTable={fkColumnsByTable}
                    selectedTable={expandedHubTable}
                    onSelectTable={(tblName) => handleInspectHubTable(currentDbMeta.db_id, tblName)}
                  />
                )}

                {/* Table Pills View (and clickable pills in both views) */}
                {currentDbMeta.schema_preview?.length > 0 && (
                  <div className="space-y-2">
                    {schemaViewMode === 'tables' && (
                      <div className="flex flex-wrap gap-2">
                        {currentDbMeta.schema_preview.map((tbl) => {
                          const isOpen = expandedHubTable === tbl.table_name;
                          return (
                            <button
                              key={tbl.table_name}
                              type="button"
                              onClick={() =>
                                handleInspectHubTable(currentDbMeta.db_id, tbl.table_name)
                              }
                              className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition ${
                                isOpen
                                  ? 'border-cyan-400/60 bg-cyan-500/15 text-cyan-100'
                                  : 'border-white/[0.08] bg-[#111114] text-cyan-200 hover:border-cyan-500/40'
                              }`}
                            >
                              <Table2 className="h-3.5 w-3.5 text-cyan-400" />
                              <span className="font-semibold">{tbl.table_name}</span>
                              <span className="text-[0.68rem] text-zinc-400">
                                {tbl.columns.length} cols · {tbl.row_count.toLocaleString()}r
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Expanded Table Columns + Live Head Preview (First 5 Rows) */}
                    {expandedHubTable && (() => {
                      const pickedTbl = currentDbMeta.schema_preview.find(
                        (t) => t.table_name === expandedHubTable
                      );
                      if (!pickedTbl) return null;
                      const fkCols = fkColumnsByTable[pickedTbl.table_name] || new Set();
                      const previewEntry =
                        tableHeadCache[`${currentDbMeta.db_id}::${pickedTbl.table_name}`];
                      return (
                        <div className="rounded-lg border border-white/[0.08] bg-[#111114] p-3 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                            <span className="font-semibold text-cyan-300">
                              {pickedTbl.table_name} · {pickedTbl.columns.length} columns ·{' '}
                              {pickedTbl.row_count.toLocaleString()} rows
                            </span>
                            <div className="flex items-center gap-2">
                              {pickedTbl.table_summary && (
                                <span className="text-zinc-400 truncate max-w-md">
                                  {pickedTbl.table_summary}
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => setExpandedHubTable('')}
                                className="rounded p-0.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                                title="Close table preview"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-wrap gap-1.5">
                            {pickedTbl.columns.map((c) => {
                              const isFk = fkCols.has(c.name);
                              return (
                                <span
                                  key={c.name}
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[0.68rem] ${
                                    c.pk
                                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                                      : isFk
                                        ? 'border-cyan-500/35 bg-cyan-500/10 text-cyan-200'
                                        : 'border-white/[0.06] bg-[#09090B] text-zinc-300'
                                  }`}
                                >
                                  {c.pk && <span className="text-[0.6rem] font-bold text-emerald-400">PK</span>}
                                  {isFk && <span className="text-[0.6rem] font-bold text-cyan-400">FK</span>}
                                  <span>{c.name}</span>
                                  <span className="text-[0.64rem] text-zinc-500">{c.type}</span>
                                </span>
                              );
                            })}
                          </div>

                          {/* First 5 Rows Head Preview */}
                          <div className="border-t border-white/[0.06] pt-2.5 space-y-1.5">
                            <div className="font-mono text-[0.68rem] font-semibold uppercase tracking-wider text-zinc-400">
                              Table Head Preview (First 5 Rows)
                            </div>
                            {previewEntry?.loading ? (
                              <div className="flex items-center gap-2 py-2 font-mono text-xs text-zinc-400">
                                <RefreshCw className="h-3 w-3 animate-spin text-cyan-400" />
                                Loading sample rows...
                              </div>
                            ) : previewEntry?.error ? (
                              <div className="font-mono text-xs text-rose-300">
                                Preview unavailable: {previewEntry.error}
                              </div>
                            ) : previewEntry?.columns?.length > 0 ? (
                              <div className="max-h-52 overflow-auto rounded-lg border border-white/[0.06] bg-[#09090B]">
                                <table className="w-full text-left font-mono text-xs">
                                  <thead className="sticky top-0 border-b border-white/[0.06] bg-[#111114] text-zinc-300">
                                    <tr>
                                      {previewEntry.columns.map((col, cIdx) => (
                                        <th key={cIdx} className="px-3 py-1.5 font-semibold whitespace-nowrap">
                                          {col}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-white/[0.04]">
                                    {previewEntry.rows.length === 0 ? (
                                      <tr>
                                        <td
                                          colSpan={previewEntry.columns.length}
                                          className="px-3 py-3 text-center text-zinc-500"
                                        >
                                          Table has 0 rows.
                                        </td>
                                      </tr>
                                    ) : (
                                      previewEntry.rows.map((row, rIdx) => (
                                        <tr key={rIdx} className="hover:bg-white/[0.02]">
                                          {row.map((val, cIdx) => (
                                            <td
                                              key={cIdx}
                                              className="max-w-[200px] truncate px-3 py-1.5 text-zinc-300 whitespace-nowrap"
                                              title={val === null ? 'NULL' : String(val)}
                                            >
                                              {val === null ? (
                                                <span className="rounded bg-zinc-800 px-1 py-0.5 text-[0.64rem] italic text-zinc-500">
                                                  NULL
                                                </span>
                                              ) : (
                                                String(val)
                                              )}
                                            </td>
                                          ))}
                                        </tr>
                                      ))
                                    )}
                                  </tbody>
                                </table>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Foreign Key Connectors */}
                {schemaViewMode === 'tables' && currentDbMeta.fk_edges?.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <span className="font-mono text-[0.68rem] uppercase tracking-wider text-zinc-500">
                      Detected Joins:
                    </span>
                    {currentDbMeta.fk_edges.flatMap((edge, ei) =>
                      (edge.relations || []).map((rel, ri) => (
                        <span
                          key={`${ei}-${ri}`}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[0.68rem] ${
                            rel.kind === 'inferred'
                              ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                          }`}
                        >
                          <Link2 className="h-3 w-3" />
                          {rel.from_table}.{rel.from_col} ↔ {rel.to_table}.{rel.to_col}
                          <span className="opacity-75">
                            {rel.kind === 'inferred' ? `(${rel.overlap_pct}%)` : '(FK)'}
                          </span>
                        </span>
                      ))
                    )}
                  </div>
                )}

                {/* Suggested Questions right after dataset details */}
                {currentDbMeta.sample_questions?.length > 0 && (
                  <div className="space-y-2 border-t border-white/[0.06] pt-3">
                    <div className="flex items-center gap-1.5 font-mono text-[0.68rem] font-semibold uppercase tracking-wider text-emerald-400">
                      <Wand2 className="h-3.5 w-3.5" />
                      Suggested Questions for {currentDbMeta.db_id} (Click to run)
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                      {currentDbMeta.sample_questions.slice(0, 5).map((sq, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setQuestion(sq.question);
                            executeQuery(currentDbMeta.db_id, sq.question, sq.evidence || '');
                          }}
                          className="flex flex-col justify-between rounded-lg border border-white/[0.08] bg-[#111114] p-2.5 text-left transition hover:border-cyan-500/50 hover:bg-cyan-500/5"
                        >
                          <span className="text-xs font-medium text-zinc-200 line-clamp-2">
                            {sq.question}
                          </span>
                          <span className="mt-1.5 inline-flex items-center gap-1 font-mono text-[0.68rem] text-cyan-400">
                            <Play className="h-2.5 w-2.5 fill-current" /> Run query
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        ) : (
          currentDbMeta && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#111114]/80 px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-mono">
                <Database className="h-3.5 w-3.5 text-cyan-400" />
                <span className="text-zinc-400">Active Dataset:</span>
                <span className="font-semibold text-white">{currentDbMeta.db_id}</span>
                <span className="text-zinc-500">
                  ({currentDbMeta.table_count} tbl · {currentTotalRows.toLocaleString()} rows ·{' '}
                  {currentDbMeta.fk_edge_count || 0} FKs)
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSchemaModalSearch('');
                    setSchemaModalTab('columns');
                    setSchemaModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 font-mono text-xs text-cyan-300 transition hover:bg-cyan-500/20"
                >
                  <FileCode2 className="h-3 w-3" />
                  View Schema
                </button>
                <button
                  type="button"
                  onClick={() => setDatasetDrawerOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#09090B] px-2.5 py-1 font-mono text-xs text-cyan-300 transition hover:border-cyan-500/40"
                >
                  <Upload className="h-3 w-3" />
                  Switch / Upload Dataset
                </button>
              </div>
            </div>
          )
        )}

        {/* 2. HERO COMMAND BAR */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#111114] p-4 shadow-2xl shadow-black/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-zinc-200">
              {visitor ? (
                <>
                  Hey <span className="font-semibold text-emerald-300">{visitor.name}</span> —{' '}
                </>
              ) : null}
              Your Data. Your Questions. <span className="text-cyan-400">Instant SQL.</span>
            </span>
            <span className="font-mono text-[0.68rem] text-zinc-500">
              Text2SQL Natural Language Query Engine
            </span>
          </div>
          <form onSubmit={handleRunQuery} className="space-y-3">
            <div className="relative flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-cyan-400" />
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      executeQuery(selectedDb, question);
                    }
                  }}
                  placeholder={
                    currentDbMeta
                      ? `Ask ${currentDbMeta.db_id} a natural language question...`
                      : 'Select or upload a database above, then ask a question...'
                  }
                  className="w-full rounded-xl border border-white/10 bg-[#09090B] py-3 pl-10 pr-28 text-sm text-white placeholder-zinc-500 transition focus:border-cyan-500/70 focus:outline-none focus:ring-2 focus:ring-cyan-500/20"
                />
                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 hidden sm:inline-flex items-center gap-1 rounded border border-white/10 bg-[#111114] px-2 py-0.5 font-mono text-[0.68rem] text-zinc-400">
                  ⌘/Ctrl + ↵
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={running || !selectedDb || !question.trim() || !currentDbMeta?.indexed}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-5 py-3 text-xs font-semibold text-zinc-950 shadow-lg shadow-cyan-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:from-zinc-800 disabled:to-zinc-800 disabled:text-zinc-500 disabled:shadow-none"
                >
                  {running ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {elapsedQuerySec.toFixed(1)}s / ~{estimatedQuerySec}s
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      Run Trace
                      <span className="font-mono text-[0.68rem] opacity-75">~{estimatedQuerySec}s</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {running && (
              <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-800/80">
                <div
                  className="h-full bg-gradient-to-r from-cyan-400 via-emerald-400 to-cyan-400 transition-all duration-200"
                  style={{
                    width: `${Math.min(96, Math.max(6, Math.round((elapsedQuerySec / Math.max(1, estimatedQuerySec)) * 100)))}%`,
                  }}
                />
              </div>
            )}

            {/* 5 One-Click Sample Query Chips */}
            {currentDbMeta?.sample_questions?.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <span className="inline-flex items-center gap-1 font-mono text-[0.68rem] uppercase tracking-wider text-zinc-500">
                  <Wand2 className="h-3 w-3 text-cyan-400" />
                  {currentDbMeta.source === 'upload' ? 'Suggested:' : 'Samples:'}
                </span>
                {currentDbMeta.sample_questions.slice(0, 5).map((sq, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      setQuestion(sq.question);
                    }}
                    className="max-w-xs truncate rounded-full border border-white/[0.08] bg-[#09090B] px-3 py-1 text-xs text-zinc-300 transition hover:border-cyan-500/40 hover:text-cyan-200"
                    title={sq.question}
                  >
                    {sq.question}
                  </button>
                ))}
              </div>
            )}

            {/* Session Recent Traces */}
            {traceHistory.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2">
                <span className="inline-flex items-center gap-1 font-mono text-[0.68rem] uppercase tracking-wider text-zinc-500">
                  <History className="h-3 w-3 text-zinc-400" />
                  Recent:
                </span>
                {traceHistory.map((item, idx) => {
                  const active = traceData === item;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        setSelectedDb(item.db_id);
                        setQuestion(item.question);
                        applyTraceData(item);
                      }}
                      className={`max-w-[220px] truncate rounded-md border px-2 py-0.5 font-mono text-[0.68rem] transition ${
                        active
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                          : 'border-white/[0.06] bg-[#09090B] text-zinc-400 hover:border-white/20 hover:text-zinc-200'
                      }`}
                      title={`${item.db_id}: ${item.question}`}
                    >
                      [{item.db_id}] {item.question}
                    </button>
                  );
                })}
              </div>
            )}
          </form>

          <ErrorAlert
            title="Pipeline / API Error"
            message={error}
            onDismiss={() => setError('')}
            onRetry={question.trim() && selectedDb ? () => executeQuery(selectedDb, question) : () => fetchDatabases()}
          />
        </section>

        {/* 3. COMPACT LATENCY BAR + SINGLE BACKEND STEPS TRIGGER */}
        {(running || traceData) && (
          <section className="flex flex-col gap-3 rounded-2xl border border-white/[0.08] bg-[#111114] px-5 py-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2.5">
                <Clock className="h-4 w-4 text-cyan-400" />
                <div>
                  <div className="text-[0.68rem] font-medium uppercase tracking-wider text-zinc-400">
                    End-to-End Latency
                  </div>
                  <div className="font-mono text-lg font-bold text-white">
                    {running
                      ? `${elapsedQuerySec.toFixed(1)}s`
                      : kpis
                        ? `${Math.round(kpis.total_latency_ms).toLocaleString()} ms`
                        : '—'}
                  </div>
                </div>
              </div>

              {running ? (
                <span className="font-mono text-xs text-cyan-300">
                  Executing pipeline (Est. ~{estimatedQuerySec}s)
                </span>
              ) : latencyBreakdown ? (
                <div className="flex flex-col gap-1 min-w-[210px]">
                  <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                    <div
                      style={{ width: `${latencyBreakdown.retrievalPct}%` }}
                      className="bg-cyan-400"
                      title={`Retrieval: ${latencyBreakdown.retrieval.toFixed(1)} ms`}
                    />
                    <div
                      style={{ width: `${latencyBreakdown.llmGenPct}%` }}
                      className="bg-violet-400"
                      title={`LLM Gen: ${latencyBreakdown.llmGen.toFixed(1)} ms`}
                    />
                    <div
                      style={{ width: `${latencyBreakdown.execPct}%` }}
                      className="bg-emerald-400"
                      title={`SQL Exec & AST: ${latencyBreakdown.exec.toFixed(1)} ms`}
                    />
                  </div>
                  <div className="flex justify-between gap-3 font-mono text-[0.68rem] text-zinc-400">
                    <span className="text-cyan-400">Ret {latencyBreakdown.retrieval.toFixed(0)}ms</span>
                    <span className="text-violet-400">LLM {(latencyBreakdown.llmGen / 1000).toFixed(1)}s</span>
                    <span className="text-emerald-400">Exec {latencyBreakdown.exec.toFixed(0)}ms</span>
                  </div>
                </div>
              ) : null}
            </div>

            {traceData && (
              <button
                type="button"
                onClick={() => setPipelineInspectorOpen(true)}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-4 py-2 font-mono text-xs font-semibold text-cyan-200 transition hover:bg-cyan-500/20 hover:border-cyan-400"
              >
                <GitBranch className="h-3.5 w-3.5 text-cyan-400" />
                Inspect Backend Steps (5)
              </button>
            )}
          </section>
        )}

        {/* Live executing status banner when first running */}
        {running && !traceData && (
          <section className="flex items-center justify-between rounded-2xl border border-cyan-500/30 bg-[#111114] px-5 py-4">
            <div className="flex items-center gap-3">
              <RefreshCw className="h-4 w-4 animate-spin text-cyan-400" />
              <div>
                <div className="text-xs font-semibold text-white">
                  Generating SQL &amp; Running Verification Pipeline
                </div>
                <div className="font-mono text-xs text-zinc-400">
                  Stage 0{Math.max(1, activeRunningNodeIdx + 1)}/05 ·{' '}
                  {STEP_NODES[Math.max(0, activeRunningNodeIdx)]?.title}
                </div>
              </div>
            </div>
            <span className="font-mono text-xs text-cyan-300">
              {elapsedQuerySec.toFixed(1)}s / ~{estimatedQuerySec}s
            </span>
          </section>
        )}

        {/* 4. GENERATED QUERY & PLOTS (Directly below Latency / KPI boxes) */}
        {traceData && (
          <section className="rounded-2xl border border-white/[0.08] bg-[#111114] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <h2 className="text-sm font-semibold text-white">Query &amp; Visual Output</h2>
                <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[0.68rem] font-semibold text-emerald-300">
                  {result?.row_count ?? 0} row{result?.row_count === 1 ? '' : 's'}
                </span>
                <span className="rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 font-mono text-[0.68rem] text-zinc-300">
                  {consensus?.consensus_ratio || '0/0'} consensus
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {traceData.final_sql && (
                  <button
                    type="button"
                    onClick={() => setShowWinningSql((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                      showWinningSql
                        ? 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                        : 'border-white/[0.08] bg-[#09090B] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    {showWinningSql ? 'Hide SQL' : 'Show SQL'}
                  </button>
                )}

                {chartConfig && (
                  <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setResultViewMode('both')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                        resultViewMode === 'both'
                          ? 'bg-zinc-800 text-cyan-300'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <BarChart3 className="h-3.5 w-3.5" />
                      Plot + Table
                    </button>
                    <button
                      type="button"
                      onClick={() => setResultViewMode('chart')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                        resultViewMode === 'chart'
                          ? 'bg-zinc-800 text-cyan-300'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Plot
                    </button>
                    <button
                      type="button"
                      onClick={() => setResultViewMode('table')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                        resultViewMode === 'table'
                          ? 'bg-zinc-800 text-emerald-300'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" />
                      Table
                    </button>
                  </div>
                )}

                {result?.columns?.length > 0 && (
                  <button
                    type="button"
                    onClick={() => downloadCsv(result.columns, result.rows, traceData.db_id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#09090B] px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-cyan-500/40"
                  >
                    <Download className="h-3.5 w-3.5 text-cyan-400" />
                    Export CSV
                  </button>
                )}
              </div>
            </div>

            {/* 4a. Generated SQL Query first (or Failure Diagnostics if no candidate succeeded) */}
            {traceData.final_sql ? (
              showWinningSql && (
                <div className="rounded-xl border border-emerald-500/25 bg-[#09090B] p-3">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 font-mono text-[0.68rem] font-semibold uppercase tracking-wider text-emerald-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      Generated SQL Query
                    </span>
                    <CopySqlButton text={traceData.final_sql} onCopied={triggerToast} label="Copy SQL" />
                  </div>
                  <SqlCodeBlock
                    sql={traceData.final_sql}
                    onCopied={triggerToast}
                    showCopy={false}
                    maxHeightClass="max-h-52"
                  />
                </div>
              )
            ) : (
              <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-rose-300">
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                    No SQL candidate succeeded verification/execution
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveNodeKey(
                        kpis?.ast_candidates_passed === 0 ? 'ast_guardrail' : 'execution_repair'
                      );
                      setPipelineInspectorOpen(true);
                    }}
                    className="rounded-md border border-rose-400/35 bg-rose-500/15 px-2.5 py-1 font-mono text-[0.68rem] font-semibold text-rose-200 hover:bg-rose-500/25"
                  >
                    Inspect Failed Backend Step ↓
                  </button>
                </div>
                <div className="space-y-1 font-mono text-xs text-rose-200/90">
                  {candidates.map((cand) => {
                    const reason = !cand.ast?.passed
                      ? cand.ast?.error_reason
                      : cand.execution?.error;
                    if (!reason) return null;
                    return (
                      <div key={cand.id} className="truncate">
                        <span className="text-rose-300">[{cand.strategy_label}]</span> {reason}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {traceData.final_sql && result?.row_count === 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-xs text-amber-200">
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                Query executed cleanly and returned 0 matching rows for the current filters.
              </div>
            )}

            {/* 4b. Followed immediately by Plots */}
            {chartConfig && (resultViewMode === 'both' || resultViewMode === 'chart') && (
              <AutoChart
                columns={result.columns}
                rows={result.rows}
                config={chartConfig}
                question={traceData?.question}
                onExported={triggerToast}
              />
            )}

            {/* 4c. Data Table */}
            {(resultViewMode !== 'chart' || !chartConfig) && (
              result?.columns?.length > 0 ? (
                <div className="space-y-2.5">
                  {result.rows.length > 8 && (
                    <div className="flex items-center justify-between gap-2">
                      <div className="relative max-w-xs flex-1">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                        <input
                          type="text"
                          value={rowFilter}
                          onChange={(e) => setRowFilter(e.target.value)}
                          placeholder="Filter returned rows..."
                          className="w-full rounded-lg border border-white/[0.08] bg-[#09090B] py-1.5 pl-8 pr-3 font-mono text-xs text-zinc-200 placeholder-zinc-500 focus:border-cyan-500/60 focus:outline-none"
                        />
                      </div>
                      {rowFilter && (
                        <span className="font-mono text-xs text-zinc-400">
                          {filteredRows.length} of {result.rows.length} rows
                        </span>
                      )}
                    </div>
                  )}

                  <div className="max-h-96 overflow-auto rounded-xl border border-white/[0.08] bg-[#09090B]">
                    <table className="w-full text-left font-mono text-xs">
                      <thead className="sticky top-0 border-b border-white/[0.08] bg-[#111114] text-zinc-300">
                        <tr>
                          <th className="w-10 px-3 py-2.5 text-zinc-500">#</th>
                          {result.columns.map((col, idx) => (
                            <th key={idx} className="px-4 py-2.5 font-semibold whitespace-nowrap">
                              {col}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05]">
                        {filteredRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={result.columns.length + 1}
                              className="px-4 py-8 text-center text-zinc-500"
                            >
                              {result.rows.length === 0 ? '0 rows returned.' : 'No rows match filter.'}
                            </td>
                          </tr>
                        ) : (
                          filteredRows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-white/[0.02]">
                              <td className="px-3 py-2 text-zinc-600">{rIdx + 1}</td>
                              {row.map((val, cIdx) => (
                                <td key={cIdx} className="px-4 py-2 text-zinc-200 whitespace-nowrap">
                                  {val === null ? (
                                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[0.68rem] italic text-zinc-400">
                                      NULL
                                    </span>
                                  ) : typeof val === 'number' && !Number.isInteger(val) ? (
                                    val.toLocaleString(undefined, { maximumFractionDigits: 4 })
                                  ) : (
                                    String(val)
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-6 text-center text-xs text-zinc-500">
                  No tabular output available.
                </div>
              )
            )}
          </section>
        )}
      </main>

      {/* BACKEND INTERMEDIATE STEPS & RESULTS MODAL (Opens only on clicking Inspect Backend Steps) */}
      {pipelineInspectorOpen && traceData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-white/10 bg-[#111114] p-5 shadow-2xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] pb-3">
              <div>
                <div className="flex items-center gap-2">
                  <GitBranch className="h-4 w-4 text-cyan-400" />
                  <h2 className="text-sm font-semibold text-white">
                    Backend Pipeline Steps &amp; Intermediate Results
                  </h2>
                </div>
                <p className="mt-1 font-mono text-xs text-zinc-400 truncate max-w-2xl">
                  {traceData.question}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {kpis && (
                  <div className="hidden sm:flex items-center gap-2 font-mono text-[0.68rem]">
                    <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-1 text-cyan-300">
                      -{kpis.prompt_tokens_saved_pct}% ctx ({kpis.tables_kept}/{kpis.tables_total} tbl)
                    </span>
                    <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-1 text-emerald-300">
                      AST {kpis.ast_candidates_passed}/{kpis.ast_candidates_total}
                    </span>
                    <span className="rounded border border-white/[0.08] bg-[#09090B] px-2 py-1 text-zinc-300">
                      {(kpis.total_llm_input_tokens + kpis.total_llm_output_tokens).toLocaleString()} tok
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setPipelineInspectorOpen(false)}
                  className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                  aria-label="Close backend steps modal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
              {STEP_NODES.map((node) => {
                const Icon = node.icon;
                const nt = nodesTelemetry[node.key];
                const isSelected = activeNodeKey === node.key;
                const hasWarning =
                  (node.key === 'ast_guardrail' &&
                    kpis &&
                    kpis.ast_candidates_passed < kpis.ast_candidates_total) ||
                  (node.key === 'execution_repair' && kpis && kpis.repair_loops_used > 0);

                return (
                  <button
                    key={node.key}
                    type="button"
                    onClick={() => setActiveNodeKey(node.key)}
                    className={`relative flex flex-col rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? 'border-cyan-500/60 bg-[#09090B] ring-1 ring-cyan-500/25'
                        : 'border-white/[0.06] bg-[#09090B]/70 hover:border-white/15'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[0.68rem] text-zinc-400">
                        <Icon
                          className={`h-3.5 w-3.5 ${
                            hasWarning
                              ? 'text-amber-400'
                              : nt
                                ? 'text-emerald-400'
                                : 'text-zinc-500'
                          }`}
                        />
                        0{node.num}
                      </span>
                      <span className="font-mono text-[0.68rem] text-zinc-400">
                        {nt ? `${nt.duration_ms.toFixed(0)}ms` : '—'}
                      </span>
                    </div>
                    <div className="mt-1.5 text-xs font-semibold text-zinc-100">{node.title}</div>
                    <div className="mt-0.5 font-mono text-[0.68rem] text-zinc-500">
                      {nt
                        ? nt.input_tokens > 0 || nt.output_tokens > 0
                          ? `${nt.input_tokens} in / ${nt.output_tokens} out`
                          : 'Deterministic'
                        : 'Pending'}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4">
              {activeNodeKey === 'schema_linker' && (
                <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                  <div className="space-y-4 lg:col-span-6">
                    <div>
                      <h4 className="mb-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Matched Categorical Cell Values ({schemaLinking?.matched_values?.length || 0})
                      </h4>
                      {schemaLinking?.matched_values?.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {schemaLinking.matched_values.map((mv, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/25 bg-cyan-500/10 px-2.5 py-1 font-mono text-xs text-cyan-200"
                            >
                              <span className="text-zinc-400">"{mv.matched_query}" →</span>
                              <span className="font-semibold text-emerald-300">
                                {mv.table_name}.{mv.column_name} = {JSON.stringify(mv.value)}
                              </span>
                            </span>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-zinc-500">No categorical values linked above threshold.</p>
                      )}
                    </div>

                    <div>
                      <h4 className="mb-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
                        Join Path Chains &amp; Table Pruning
                      </h4>
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {(schemaLinking?.pruned_tables || []).map((tbl) => {
                          const isBridge = schemaLinking?.bridging_tables?.includes(tbl);
                          return (
                            <span
                              key={tbl}
                              className={`rounded-md border px-2 py-0.5 font-mono text-xs ${
                                isBridge
                                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                  : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-200'
                              }`}
                            >
                              {tbl} {isBridge ? '(bridge)' : ''}
                            </span>
                          );
                        })}
                        {(schemaLinking?.dropped_tables || []).map((tbl) => (
                          <span
                            key={tbl}
                            className="rounded-md border border-white/[0.06] bg-zinc-900 px-2 py-0.5 font-mono text-xs text-zinc-500 line-through"
                          >
                            {tbl}
                          </span>
                        ))}
                      </div>

                      {schemaLinking?.subgraph_edges?.length > 0 && (
                        <div className="space-y-1">
                          {schemaLinking.subgraph_edges.flatMap((edge, ei) =>
                            (edge.relations || []).map((rel, ri) => (
                              <div
                                key={`${ei}-${ri}`}
                                className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-[#111114] px-3 py-1.5 font-mono text-xs"
                              >
                                <span className="text-zinc-200">
                                  {rel.from_table} ──[{rel.from_col}={rel.to_col}]── {rel.to_table}
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[0.68rem] ${
                                    rel.kind === 'inferred'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-cyan-500/15 text-cyan-300'
                                  }`}
                                >
                                  {rel.kind === 'inferred' ? `INFERRED ${rel.overlap_pct}%` : 'EXPLICIT FK'}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() => setShowPrunedDdl((v) => !v)}
                        className="inline-flex items-center gap-1.5 font-mono text-xs text-cyan-400 hover:text-cyan-300"
                      >
                        <FileCode2 className="h-3.5 w-3.5" />
                        {showPrunedDdl ? 'Hide Pruned DDL' : 'Inspect Pruned DDL'} ({schemaLinking?.pruned_schema_tokens} tok)
                      </button>
                      {showPrunedDdl && (
                        <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-white/[0.08] bg-[#111114] p-3 font-mono text-xs text-zinc-300">
                          {schemaLinking?.pruned_ddl}
                        </pre>
                      )}
                    </div>
                  </div>

                  <div className="lg:col-span-6">
                    <ForeignKeyGraph
                      prunedTables={schemaLinking?.pruned_tables || []}
                      seedTables={schemaLinking?.seed_tables || []}
                      bridgingTables={schemaLinking?.bridging_tables || []}
                      subgraphEdges={schemaLinking?.subgraph_edges || []}
                    />
                  </div>
                </div>
              )}

              {(activeNodeKey === 'sql_generator' || activeNodeKey === 'ast_guardrail') && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  {candidates.map((cand) => {
                    const passed = Boolean(cand.ast?.passed);
                    const isWinner = cand.id === result?.winning_candidate_id;
                    return (
                      <div
                        key={cand.id}
                        className={`flex flex-col rounded-xl border bg-[#111114] p-3.5 ${
                          isWinner
                            ? 'border-emerald-500/50'
                            : passed
                              ? 'border-white/[0.08]'
                              : 'border-rose-500/40'
                        }`}
                      >
                        <div className="mb-2.5 flex items-start justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">
                                {cand.strategy_label}
                              </span>
                              {isWinner && (
                                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[0.68rem] font-semibold text-emerald-300">
                                  WINNER
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 font-mono text-[0.68rem] text-zinc-500">
                              {cand.latency_ms} ms · {cand.input_tokens}/{cand.output_tokens} tok
                            </div>
                          </div>

                          {passed ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[0.68rem] font-semibold text-emerald-300">
                              <ShieldCheck className="h-3 w-3" />
                              AST PASS
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono text-[0.68rem] font-semibold text-rose-300">
                              <ShieldAlert className="h-3 w-3" />
                              BLOCKED
                            </span>
                          )}
                        </div>

                        <SqlCodeBlock sql={cand.sql} onCopied={triggerToast} maxHeightClass="max-h-48" />

                        {!passed && cand.ast?.error_reason && (
                          <div className="mt-2.5 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 font-mono text-xs text-rose-200">
                            {cand.ast.error_reason}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {activeNodeKey === 'execution_repair' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      SQL Execution &amp; Self-Repair Log
                    </span>
                    <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#111114] p-0.5 font-mono text-[0.68rem]">
                      <button
                        type="button"
                        onClick={() => setRepairDiffMode('side')}
                        className={`rounded-md px-2.5 py-1 transition ${
                          repairDiffMode === 'side' ? 'bg-zinc-800 text-cyan-300' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Side-by-Side
                      </button>
                      <button
                        type="button"
                        onClick={() => setRepairDiffMode('diff')}
                        className={`rounded-md px-2.5 py-1 transition ${
                          repairDiffMode === 'diff' ? 'bg-zinc-800 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        Unified Diff
                      </button>
                    </div>
                  </div>

                  {candidates.map((cand) => {
                    const exec = cand.execution || {};
                    const attempts = exec.attempts || [];
                    const hasRepair = attempts.length > 1;
                    return (
                      <div key={cand.id} className="rounded-xl border border-white/[0.08] bg-[#111114] p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-white">{cand.strategy_label}</span>
                            <span
                              className={`rounded-full px-2 py-0.5 font-mono text-[0.68rem] font-semibold ${
                                exec.status === 'success'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : exec.status === 'zero_rows'
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-rose-500/15 text-rose-300'
                              }`}
                            >
                              {exec.status?.toUpperCase()}
                            </span>
                          </div>
                          <span className="font-mono text-xs text-zinc-400">
                            Retries: {exec.retries_used ?? 0} · Rows: {exec.row_count ?? 0}
                          </span>
                        </div>

                        {!exec.passed_ast ? (
                          <p className="font-mono text-xs text-rose-300">Skipped: {exec.error}</p>
                        ) : hasRepair ? (
                          <div className="space-y-3">
                            {attempts[0]?.error && (
                              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 font-mono text-xs text-amber-200">
                                <span className="font-semibold text-amber-300">Caught Trigger: </span>
                                {attempts[0].error}
                              </div>
                            )}
                            {repairDiffMode === 'diff' ? (
                              <div className="space-y-2">
                                {attempts.slice(1).map((att, idx) => (
                                  <div key={idx} className="space-y-1">
                                    <div className="flex items-center justify-between font-mono text-[0.68rem] text-zinc-400">
                                      <span>Repair Attempt #{att.attempt}</span>
                                      <span className="text-emerald-300">
                                        {att.status?.toUpperCase()} · {att.row_count} rows · {att.elapsed_ms} ms
                                      </span>
                                    </div>
                                    {att.diff ? (
                                      <DiffBlock diffText={att.diff} />
                                    ) : (
                                      <SqlCodeBlock sql={att.sql} onCopied={triggerToast} maxHeightClass="max-h-40" />
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                                <div>
                                  <div className="mb-1 flex items-center justify-between font-mono text-[0.68rem] uppercase text-rose-300">
                                    <span>Before (Initial Attempt)</span>
                                    <span>{attempts[0]?.elapsed_ms} ms</span>
                                  </div>
                                  <SqlCodeBlock
                                    sql={attempts[0]?.sql}
                                    onCopied={triggerToast}
                                    maxHeightClass="max-h-44"
                                  />
                                </div>
                                <div>
                                  <div className="mb-1 flex items-center justify-between font-mono text-[0.68rem] uppercase text-emerald-300">
                                    <span>After (Repaired · Attempt #{attempts.length - 1})</span>
                                    <span>
                                      {attempts[attempts.length - 1]?.elapsed_ms} ms ·{' '}
                                      {attempts[attempts.length - 1]?.row_count} rows
                                    </span>
                                  </div>
                                  <SqlCodeBlock
                                    sql={attempts[attempts.length - 1]?.sql}
                                    onCopied={triggerToast}
                                    maxHeightClass="max-h-44"
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between rounded-lg border border-white/[0.06] bg-[#09090B] px-3 py-2 font-mono text-xs">
                            <span className="text-emerald-300">
                              Executed cleanly on first attempt ({attempts[0]?.row_count ?? 0} rows)
                            </span>
                            <span className="text-zinc-400">{attempts[0]?.elapsed_ms ?? 0} ms</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {activeNodeKey === 'consensus_selector' && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                  <div className="space-y-2 lg:col-span-5">
                    <h4 className="font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Execution Result Clusters
                    </h4>
                    {(consensus?.clusters || []).map((cl) => (
                      <div
                        key={cl.cluster_id}
                        className={`rounded-xl border p-3 ${
                          cl.cluster_id === 1
                            ? 'border-emerald-500/40 bg-emerald-500/10'
                            : 'border-white/[0.08] bg-[#111114]'
                        }`}
                      >
                        <div className="flex items-center justify-between font-mono text-xs">
                          <span className="font-semibold text-white">Cluster #{cl.cluster_id}</span>
                          <span className="text-emerald-300">
                            {cl.vote_count} vote{cl.vote_count > 1 ? 's' : ''} · {cl.row_count} rows
                          </span>
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {cl.strategies.map((s, i) => (
                            <span
                              key={i}
                              className="rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[0.68rem] text-zinc-300"
                            >
                              {s}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="lg:col-span-7">
                    <h4 className="mb-2 font-mono text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Node Timing &amp; Token Telemetry
                    </h4>
                    <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#111114]">
                      <table className="w-full text-left font-mono text-xs">
                        <thead className="border-b border-white/[0.08] text-zinc-400">
                          <tr>
                            <th className="px-3 py-2">Node</th>
                            <th className="px-3 py-2">Duration</th>
                            <th className="px-3 py-2">Input Tok</th>
                            <th className="px-3 py-2">Output Tok</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/[0.05]">
                          {STEP_NODES.map((n) => {
                            const nt = nodesTelemetry[n.key];
                            return (
                              <tr key={n.key}>
                                <td className="px-3 py-2 text-zinc-200">{n.key}</td>
                                <td className="px-3 py-2 text-cyan-300">
                                  {nt ? `${nt.duration_ms.toFixed(1)} ms` : '—'}
                                </td>
                                <td className="px-3 py-2 text-zinc-300">
                                  {nt ? nt.input_tokens.toLocaleString() : 0}
                                </td>
                                <td className="px-3 py-2 text-zinc-300">
                                  {nt ? nt.output_tokens.toLocaleString() : 0}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* VISITOR WELCOME MODAL (Simple Name & Email — No Login/Auth) */}
      {visitorModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <SqlMindLogo />
                <div>
                  <h2 className="text-base font-bold text-white">Welcome to SQLMind</h2>
                  <p className="text-xs text-zinc-400">Think Data. Speak SQL.</p>
                </div>
              </div>
              {visitor && (
                <button
                  type="button"
                  onClick={() => setVisitorModalOpen(false)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <p className="text-xs leading-relaxed text-zinc-300">
              Enter your name and email so we can personalize your session and keep track of your queries and uploaded datasets. No password or sign-up needed.
            </p>

            <form onSubmit={handleVisitorSubmit} className="space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Your Name
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={visitorNameInput}
                  onChange={(e) => setVisitorNameInput(e.target.value)}
                  placeholder="e.g., Rushikesh"
                  className="w-full rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Email Address
                </label>
                <input
                  type="email"
                  required
                  value={visitorEmailInput}
                  onChange={(e) => setVisitorEmailInput(e.target.value)}
                  placeholder="e.g., name@domain.com"
                  className="w-full rounded-xl border border-white/10 bg-[#09090B] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <ErrorAlert
                title="Please check your details"
                message={visitorError}
                onDismiss={() => setVisitorError('')}
              />

              <button
                type="submit"
                disabled={savingVisitor}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:brightness-110 disabled:opacity-60"
              >
                {savingVisitor ? (
                  <>
                    <RefreshCw className="h-4 w-4 animate-spin" />
                    Starting Session...
                  </>
                ) : (
                  <>
                    Start Exploring
                    <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* DATA INGESTION & INDEXING PIPELINE MODAL */}
      {ingestionModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-3.5">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-emerald-400" />
                  <h2 className="text-base font-semibold text-white">
                    How Data Is Ingested &amp; Indexed
                  </h2>
                </div>
                <p className="text-xs text-zinc-400">
                  Every uploaded dataset or preloaded database goes through this 5-stage indexing pipeline before natural-language querying.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIngestionModalOpen(false)}
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                aria-label="Close ingestion modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {currentDbMeta && (
              <div className="rounded-xl border border-cyan-500/25 bg-[#09090B] p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Database className="h-4 w-4 text-cyan-400" />
                    <span className="text-xs font-semibold text-white">
                      Active Dataset Snapshot —{' '}
                      <code className="font-mono text-cyan-300">{currentDbMeta.db_id}</code>
                    </span>
                  </div>
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                    {currentDbMeta.indexed ? 'Indexed & Queryable' : 'Not Indexed'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3 font-mono text-xs text-zinc-300">
                  <span>{currentDbMeta.table_count} Tables</span>
                  <span className="text-zinc-600">·</span>
                  <span>{currentTotalRows.toLocaleString()} Total Rows</span>
                  <span className="text-zinc-600">·</span>
                  <span>
                    {currentDbMeta.explicit_fk_edges || 0} Explicit /{' '}
                    {currentDbMeta.inferred_fk_edges || 0} Inferred FKs
                  </span>
                  {ingestionSummary?.db_id === currentDbMeta.db_id && ingestionSummary?.stats && (
                    <>
                      <span className="text-zinc-600">·</span>
                      <span className="text-emerald-300">
                        {ingestionSummary.stats.schema_points} Schema Vectors ·{' '}
                        {ingestionSummary.stats.value_points} Indexed Cell Values (
                        {(ingestionSummary.duration_ms / 1000).toFixed(1)}s)
                      </span>
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="space-y-2.5">
              {INGESTION_STAGES.map((st) => (
                <div
                  key={st.num}
                  className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="space-y-1 sm:max-w-2xl">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-cyan-500/15 px-2 py-0.5 font-mono text-xs font-bold text-cyan-300">
                        {st.num}
                      </span>
                      <h3 className="text-sm font-semibold text-white">{st.title}</h3>
                    </div>
                    <p className="text-xs leading-relaxed text-zinc-400">{st.desc}</p>
                  </div>
                  <span className="shrink-0 self-start rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-medium text-emerald-300">
                    {st.badge}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ABLATION BENCHMARK LEADERBOARD MODAL */}
      {benchmarkModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="max-h-[88vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-white/10 bg-[#111114] p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-white/[0.08] pb-3">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Ablation Benchmark Leaderboard
                </h2>
                <p className="text-xs text-zinc-400">
                  Naive Full-Schema Prompting vs. Full 5-Node LangGraph Pipeline
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={fetchBenchmarkResults}
                  disabled={loadingBenchmark}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#09090B] px-2.5 py-1 text-xs text-zinc-300 hover:text-white"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingBenchmark ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                <button
                  type="button"
                  onClick={() => setBenchmarkModalOpen(false)}
                  className="rounded-lg p-1 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {!benchmarkData?.available ? (
              <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-8 text-center">
                <BarChart3 className="mx-auto h-9 w-9 text-zinc-600" />
                <p className="mt-3 text-sm font-medium text-zinc-200">
                  No Benchmark Report Generated Yet
                </p>
                <p className="mt-1 font-mono text-xs text-zinc-400">
                  {benchmarkData?.message || 'Run python -m backend.benchmark -n 20'}
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                    <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Execution Accuracy (EX %)
                    </div>
                    {[
                      {
                        label: 'LangGraph Pipeline',
                        pct: benchmarkData.summary.langgraph_pipeline.execution_accuracy_pct,
                        color: 'bg-emerald-400',
                      },
                      {
                        label: 'Naive Full-Schema',
                        pct: benchmarkData.summary.naive_full_schema.execution_accuracy_pct,
                        color: 'bg-zinc-500',
                      },
                    ].map((row) => (
                      <div key={row.label} className="space-y-1">
                        <div className="flex justify-between font-mono text-xs">
                          <span className="text-zinc-300">{row.label}</span>
                          <span className="font-bold text-white">{row.pct}%</span>
                        </div>
                        <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-800">
                          <div className={`h-full ${row.color}`} style={{ width: `${row.pct}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="rounded-xl border border-white/[0.08] bg-[#09090B] p-4 space-y-3">
                    <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Schema Token Compression &amp; Latency
                    </div>
                    <div className="grid grid-cols-2 gap-3 font-mono text-xs">
                      <div className="rounded-lg border border-white/[0.06] bg-[#111114] p-2.5">
                        <div className="text-[0.68rem] text-zinc-500">Avg Schema Saved</div>
                        <div className="mt-0.5 text-lg font-bold text-cyan-400">
                          -{benchmarkData.summary.avg_schema_token_reduction_pct}%
                        </div>
                      </div>
                      <div className="rounded-lg border border-white/[0.06] bg-[#111114] p-2.5">
                        <div className="text-[0.68rem] text-zinc-500">P50 / P95 Latency</div>
                        <div className="mt-0.5 text-sm font-bold text-white">
                          {Math.round(benchmarkData.summary.langgraph_pipeline.p50_latency_ms)} /{' '}
                          {Math.round(benchmarkData.summary.langgraph_pipeline.p95_latency_ms)} ms
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {benchmarkData.results?.length > 0 && (
                  <div className="max-h-72 overflow-auto rounded-xl border border-white/[0.08] bg-[#09090B]">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-white/[0.08] bg-[#111114] text-zinc-400">
                        <tr>
                          <th className="px-4 py-2">DB / ID</th>
                          <th className="px-4 py-2">Question</th>
                          <th className="px-4 py-2">Naive</th>
                          <th className="px-4 py-2">Pipeline</th>
                          <th className="px-4 py-2">Saved</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/[0.05] font-mono">
                        {benchmarkData.results.map((r, i) => (
                          <tr key={i}>
                            <td className="px-4 py-2 text-zinc-300 whitespace-nowrap">
                              {r.db_id} #{r.question_id}
                            </td>
                            <td className="px-4 py-2 font-sans text-zinc-200 max-w-md truncate">
                              {r.question}
                            </td>
                            <td className="px-4 py-2">
                              <span className={r.naive?.ex_correct ? 'text-emerald-400' : 'text-rose-400'}>
                                {r.naive?.ex_correct ? 'PASS' : 'FAIL'}
                              </span>
                            </td>
                            <td className="px-4 py-2">
                              <span className={r.pipeline?.ex_correct ? 'text-emerald-400' : 'text-rose-400'}>
                                {r.pipeline?.ex_correct ? 'PASS' : 'FAIL'}
                              </span>
                            </td>
                            <td className="px-4 py-2 text-cyan-300">{r.pipeline?.token_reduction_pct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* SCHEMA VIEWER MODAL */}
      {schemaModalOpen && currentDbMeta && (() => {
        const schemaTables = currentDbMeta.schema_preview || [];
        const allFkRels = (currentDbMeta.fk_edges || []).flatMap((edge) =>
          (edge.relations || []).map((rel) => ({
            ...rel,
            inferred: Boolean(edge.inferred ?? rel.inferred),
          }))
        );
        const searchTerm = schemaModalSearch.trim().toLowerCase();
        const filteredTables = schemaTables
          .map((tbl) => {
            if (!searchTerm) return tbl;
            const tableMatch = tbl.table_name.toLowerCase().includes(searchTerm);
            const matchingCols = (tbl.columns || []).filter(
              (c) =>
                c.name.toLowerCase().includes(searchTerm) ||
                (c.type || '').toLowerCase().includes(searchTerm) ||
                (c.description || '').toLowerCase().includes(searchTerm)
            );
            if (tableMatch) return tbl;
            if (matchingCols.length > 0) return { ...tbl, columns: matchingCols };
            return null;
          })
          .filter(Boolean);

        const totalCols = schemaTables.reduce((acc, t) => acc + (t.columns?.length || 0), 0);
        const fullSchemaDdl = schemaTables
          .map((tbl) =>
            formatTableDdl(
              tbl,
              allFkRels.filter((r) => r.from_table === tbl.table_name)
            )
          )
          .join('\n\n');

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#111114] shadow-2xl shadow-black">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <FileCode2 className="h-4 w-4 text-cyan-400" />
                    <h2 className="text-sm font-semibold text-white">
                      Schema Explorer — <code className="font-mono text-cyan-300">{currentDbMeta.db_id}</code>
                    </h2>
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-[0.65rem] ${
                        currentDbMeta.source === 'upload'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-cyan-500/15 text-cyan-300'
                      }`}
                    >
                      {currentDbMeta.source === 'upload' ? 'Uploaded Dataset' : 'Ingested DB'}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-zinc-400">
                    {schemaTables.length} tables · {totalCols} columns · {currentTotalRows.toLocaleString()} rows ·{' '}
                    {allFkRels.length} foreign keys
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {fullSchemaDdl && (
                    <CopySqlButton
                      text={fullSchemaDdl}
                      onCopied={triggerToast}
                      label="Copy Full DDL"
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => setSchemaModalOpen(false)}
                    className="rounded-lg border border-white/[0.08] p-1.5 text-zinc-400 transition hover:text-white"
                    aria-label="Close schema modal"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Modal Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#09090B]/60 px-5 py-2.5">
                <div className="inline-flex rounded-lg border border-white/[0.08] bg-[#09090B] p-0.5 font-mono text-xs">
                  <button
                    type="button"
                    onClick={() => setSchemaModalTab('columns')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition ${
                      schemaModalTab === 'columns'
                        ? 'bg-zinc-800 text-cyan-300'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Table2 className="h-3.5 w-3.5" />
                    Tables &amp; Columns
                  </button>
                  <button
                    type="button"
                    onClick={() => setSchemaModalTab('ddl')}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition ${
                      schemaModalTab === 'ddl'
                        ? 'bg-zinc-800 text-emerald-300'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <FileCode2 className="h-3.5 w-3.5" />
                    CREATE TABLE DDL
                  </button>
                </div>

                {schemaModalTab === 'columns' && (
                  <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      value={schemaModalSearch}
                      onChange={(e) => setSchemaModalSearch(e.target.value)}
                      placeholder="Filter tables or columns..."
                      className="w-full rounded-lg border border-white/[0.08] bg-[#09090B] py-1.5 pl-8 pr-3 text-xs text-zinc-200 placeholder-zinc-500 focus:border-cyan-500/50 focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-4">
                {schemaModalTab === 'ddl' ? (
                  fullSchemaDdl ? (
                    <SqlCodeBlock
                      sql={fullSchemaDdl}
                      maxHeightClass="max-h-[62vh]"
                      onCopied={triggerToast}
                    />
                  ) : (
                    <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-6 text-center text-xs text-zinc-400">
                      No indexed schema DDL available yet for this dataset.
                    </div>
                  )
                ) : (
                  <>
                    {allFkRels.length > 0 && (
                      <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3 space-y-2">
                        <div className="flex items-center gap-1.5 font-mono text-[0.68rem] font-semibold uppercase tracking-wider text-emerald-300">
                          <Link2 className="h-3.5 w-3.5" />
                          Join Relationships ({allFkRels.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {allFkRels.map((rel, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 rounded-md border border-white/[0.08] bg-[#09090B] px-2 py-0.5 font-mono text-[0.7rem] text-zinc-200"
                            >
                              <span className="text-cyan-300">
                                {rel.from_table}.{rel.from_col}
                              </span>
                              <ArrowRight className="h-2.5 w-2.5 text-zinc-500" />
                              <span className="text-emerald-300">
                                {rel.to_table}.{rel.to_col}
                              </span>
                              {rel.inferred && (
                                <span className="text-[0.6rem] text-amber-300">(inferred)</span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {filteredTables.length === 0 ? (
                      <div className="rounded-xl border border-white/[0.06] bg-[#09090B] p-6 text-center text-xs text-zinc-400">
                        No tables or columns match "{schemaModalSearch}".
                      </div>
                    ) : (
                      filteredTables.map((tbl) => {
                        const fkCols = fkColumnsByTable[tbl.table_name] || new Set();
                        const tableFkRels = allFkRels.filter((r) => r.from_table === tbl.table_name);
                        const tableDdl = formatTableDdl(tbl, tableFkRels);
                        return (
                          <div
                            key={tbl.table_name}
                            className="overflow-hidden rounded-xl border border-white/[0.08] bg-[#09090B]"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-900/50 px-4 py-2.5">
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Table2 className="h-3.5 w-3.5 text-cyan-400" />
                                  <span className="font-mono text-xs font-semibold text-white">
                                    {tbl.table_name}
                                  </span>
                                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[0.65rem] text-zinc-300">
                                    {tbl.columns?.length || 0} cols · {(tbl.row_count || 0).toLocaleString()} rows
                                  </span>
                                </div>
                                {tbl.table_summary && (
                                  <p className="text-xs text-zinc-400">{tbl.table_summary}</p>
                                )}
                              </div>
                              <CopySqlButton
                                text={tableDdl}
                                onCopied={triggerToast}
                                label="Copy DDL"
                              />
                            </div>

                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="border-b border-white/[0.06] font-mono text-[0.65rem] uppercase tracking-wider text-zinc-500">
                                  <tr>
                                    <th className="px-4 py-2">Column</th>
                                    <th className="px-4 py-2">Type</th>
                                    <th className="px-4 py-2">Key</th>
                                    <th className="px-4 py-2">Description</th>
                                    <th className="px-4 py-2">Sample Values</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-white/[0.04]">
                                  {(tbl.columns || []).map((col) => {
                                    const isFk = fkCols.has(col.name);
                                    const samples = col.sample_values || [];
                                    return (
                                      <tr key={col.name} className="hover:bg-white/[0.02]">
                                        <td className="px-4 py-2 font-mono font-medium text-cyan-200 whitespace-nowrap">
                                          {col.name}
                                        </td>
                                        <td className="px-4 py-2 font-mono text-[0.7rem] text-zinc-400 whitespace-nowrap">
                                          {col.type || 'TEXT'}
                                        </td>
                                        <td className="px-4 py-2 whitespace-nowrap">
                                          <div className="flex items-center gap-1 font-mono text-[0.65rem]">
                                            {col.pk && (
                                              <span className="rounded border border-amber-500/35 bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-300">
                                                PK
                                              </span>
                                            )}
                                            {isFk && (
                                              <span className="rounded border border-emerald-500/35 bg-emerald-500/15 px-1.5 py-0.5 font-semibold text-emerald-300">
                                                FK
                                              </span>
                                            )}
                                            {!col.pk && !isFk && (
                                              <span className="text-zinc-600">—</span>
                                            )}
                                          </div>
                                        </td>
                                        <td className="px-4 py-2 text-zinc-300 min-w-[180px]">
                                          {col.description || <span className="text-zinc-600">—</span>}
                                        </td>
                                        <td className="px-4 py-2">
                                          {samples.length > 0 ? (
                                            <div className="flex flex-wrap gap-1">
                                              {samples.map((sv, sIdx) => (
                                                <span
                                                  key={sIdx}
                                                  className="max-w-[160px] truncate rounded bg-zinc-900 px-1.5 py-0.5 font-mono text-[0.68rem] text-zinc-300 border border-white/[0.06]"
                                                  title={String(sv)}
                                                >
                                                  {String(sv)}
                                                </span>
                                              ))}
                                            </div>
                                          ) : (
                                            <span className="text-zinc-600">—</span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* COPY TOAST FEEDBACK */}
      {toastMsg && (
        <div className="fixed bottom-5 right-5 z-50 inline-flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-[#111114]/95 px-3.5 py-2 text-xs font-medium text-emerald-300 shadow-2xl shadow-black">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          {toastMsg}
        </div>
      )}
    </div>
  );
}
