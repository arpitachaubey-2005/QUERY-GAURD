import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, RotateCcw, Search } from 'lucide-react';

interface ColumnSchema {
  name: string;
  data_type: string;
  is_nullable: boolean;
  is_primary_key: boolean;
  is_foreign_key: boolean;
  references: string | null;
}

interface TableSchema {
  table_name: string;
  description: string;
  columns: ColumnSchema[];
}

interface SchemaResponse {
  database_name: string;
  tables: TableSchema[];
}

interface ClarificationOption {
  id: string;
  label: string;
  description: string;
}

interface QueryResponse {
  status: 'success' | 'needs_clarification' | 'rejected' | 'error';
  session_id: string | null;
  original_question: string;
  clarified_question: string | null;
  clarification_id: string | null;
  clarification_question: string | null;
  clarification_options: ClarificationOption[];
  ambiguity_reason: string | null;
  generated_sql: string | null;
  interpretation: string | null;
  explanation: string | null;
  validation_status: 'PASSED' | 'REJECTED' | null;
  validation_errors: string[];
  verification_status: 'VERIFIED' | 'FAILED' | null;
  verification_reason: string | null;
  regenerated: boolean;
  columns: string[];
  rows: Record<string, unknown>[];
  row_count: number;
  execution_time_ms: number | null;
  error_message: string | null;
}

const EXAMPLE_QUESTIONS = [
  'Show me the best customers',
  'What are the top products?',
  'Show recent orders',
  'Show total revenue by product category for delivered orders',
  'List top 5 customers by total spending',
];

function simplifyType(rawType: string): string {
  if (!rawType) return '';
  if (rawType.includes('character')) return 'varchar';
  if (rawType.includes('timestamp')) return 'timestamp';
  return rawType;
}

function formatCellValue(value: unknown, isNumeric: boolean): string {
  if (value === null || value === undefined) return '—';
  if (isNumeric && typeof value === 'number') {
    return Number.isInteger(value)
      ? value.toLocaleString()
      : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }
  return String(value);
}

export default function App() {
  const [schema, setSchema] = useState<SchemaResponse | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [question, setQuestion] = useState('');
  const [customClarification, setCustomClarification] = useState('');
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [loadingText, setLoadingText] = useState<string | null>(null);
  const [response, setResponse] = useState<QueryResponse | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [tableFilter, setTableFilter] = useState('');
  const [copiedSql, setCopiedSql] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/schema')
      .then(async (res) => {
        if (!res.ok) throw new Error('Unable to load database schema.');
        return (await res.json()) as SchemaResponse;
      })
      .then((data) => {
        if (active) setSchema(data);
      })
      .catch((err) => {
        if (active) setSchemaError(err instanceof Error ? err.message : 'Schema unavailable.');
      });
    return () => {
      active = false;
    };
  }, []);

  const numericColumns = useMemo(() => {
    const set = new Set<string>();
    if (!response?.rows?.length) return set;
    for (const col of response.columns) {
      const sample = response.rows.find((r) => r[col] !== null && r[col] !== undefined)?.[col];
      if (typeof sample === 'number') set.add(col);
    }
    return set;
  }, [response]);

  const filteredRows = useMemo(() => {
    if (!response?.rows) return [];
    const needle = tableFilter.trim().toLowerCase();
    if (!needle) return response.rows;
    return response.rows.filter((row) =>
      response.columns.some((col) =>
        String(row[col] ?? '')
          .toLowerCase()
          .includes(needle)
      )
    );
  }, [response, tableFilter]);

  async function submitQuestion(rawText: string) {
    const cleaned = rawText.trim();
    if (cleaned.length < 3) {
      setRequestError('Please enter a natural-language question with at least 3 characters.');
      return;
    }

    setRequestError(null);
    setResponse(null);
    setTableFilter('');
    setCustomClarification('');
    setLoadingText('Analyzing intent and checking for ambiguity...');

    try {
      const res = await fetch('/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: cleaned, session_id: sessionId }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : `HTTP ${res.status}`);
      }
      if (data.session_id) setSessionId(data.session_id);
      setResponse(data as QueryResponse);
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Failed to process question.');
    } finally {
      setLoadingText(null);
    }
  }

  async function submitClarification(payload: {
    selected_option_id?: string;
    selected_option_label?: string;
    custom_clarification?: string;
  }) {
    if (!sessionId || !response?.clarification_id) {
      setRequestError('Clarification session expired. Please submit your question again.');
      return;
    }

    setRequestError(null);
    setLoadingText('Generating, validating, and verifying PostgreSQL query...');

    try {
      const res = await fetch('/clarify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          clarification_id: response.clarification_id,
          ...payload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(typeof data?.detail === 'string' ? data.detail : `HTTP ${res.status}`);
      }
      setResponse(data as QueryResponse);
    } catch (err) {
      setRequestError(err instanceof Error ? err.message : 'Clarification failed.');
    } finally {
      setLoadingText(null);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    submitQuestion(question);
  }

  function handleCustomClarifySubmit(e: FormEvent) {
    e.preventDefault();
    if (!customClarification.trim()) {
      setRequestError('Enter a custom clarification or choose an option above.');
      return;
    }
    submitClarification({ custom_clarification: customClarification.trim() });
  }

  function handleReset() {
    setSessionId(null);
    setQuestion('');
    setCustomClarification('');
    setResponse(null);
    setRequestError(null);
    setTableFilter('');
  }

  async function handleCopySql() {
    if (!response?.generated_sql) return;
    await navigator.clipboard.writeText(response.generated_sql);
    setCopiedSql(true);
    setTimeout(() => setCopiedSql(false), 1500);
  }

  function handleExportCsv() {
    if (!response?.columns?.length) return;
    const escapeCell = (val: unknown) => {
      const text = val === null || val === undefined ? '' : String(val);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const csvLines = [
      response.columns.map(escapeCell).join(','),
      ...response.rows.map((row) => response.columns.map((c) => escapeCell(row[c])).join(',')),
    ];
    const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'queryguard_results.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  const blockedReason =
    requestError ||
    (response && (response.status === 'rejected' || response.status === 'error')
      ? response.error_message ||
        response.validation_errors?.join('; ') ||
        response.verification_reason ||
        'Query could not be executed.'
      : null);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* Top Bar: 3-Zone Contract */}
      <header className="sticky top-0 z-20 flex items-center justify-between gap-8 px-6 py-3.5 bg-white border-b border-slate-200">
        <a href="#workspace" className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          QueryGuard
        </a>

        <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600" aria-label="Primary">
          <a href="#workspace" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
            Workspace
          </a>
          <a href="#sql-panel" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
            SQL &amp; Guardrails
          </a>
          <a href="#results-panel" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
            Results
          </a>
          <a href="#schema-panel" className="hover:text-slate-900 hover:underline underline-offset-4 whitespace-nowrap shrink-0">
            Schema
          </a>
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            New Query
          </button>
        </div>
      </header>

      {/* Main Two-Column Workspace */}
      <div className="max-w-[1440px] w-full mx-auto px-4 md:px-7 py-6 grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)] gap-6">
        {/* Left Sidebar: Live Schema Explorer */}
        <aside
          id="schema-panel"
          className="bg-white border border-slate-200 rounded-xl p-5 lg:sticky lg:top-20 self-start order-2 lg:order-1"
          aria-label="Database Schema"
        >
          <div className="flex items-baseline justify-between gap-2 pb-3 border-b border-slate-200">
            <h2 className="text-sm font-bold text-slate-900">Database Schema</h2>
            <span className="text-xs text-slate-500 truncate">
              {schema?.database_name ?? 'queryguard_db'}
            </span>
          </div>

          {schemaError && <p className="mt-3 text-xs text-red-700">{schemaError}</p>}

          {!schema && !schemaError && (
            <div className="mt-4 space-y-3">
              <div className="h-14 rounded-md bg-slate-100" />
              <div className="h-14 rounded-md bg-slate-100" />
              <div className="h-14 rounded-md bg-slate-100" />
            </div>
          )}

          {schema && (
            <div className="mt-4 space-y-4">
              {schema.tables.map((table) => (
                <div key={table.table_name} className="pb-3 border-b border-slate-100 last:border-b-0 last:pb-0">
                  <h3 className="font-mono text-xs font-semibold text-slate-900 mb-1.5">{table.table_name}</h3>
                  <ul className="space-y-1">
                    {table.columns.map((col) => (
                      <li key={col.name} className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="font-mono text-slate-600 truncate">
                          {col.name}
                          {col.is_primary_key ? ' (PK)' : col.is_foreign_key ? ' (FK)' : ''}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0">{simplifyType(col.data_type)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </aside>

        {/* Main Workspace */}
        <main id="workspace" className="space-y-5 min-w-0 order-1 lg:order-2">
          {/* Question Input Card */}
          <section className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="mb-4">
              <p className="text-xs font-semibold text-blue-600 mb-1">
                Natural Language to PostgreSQL · Read-Only Guarded
              </p>
              <h1 className="text-2xl md:text-[28px] font-bold tracking-tight text-slate-900 leading-snug text-balance">
                Ask questions about your sales data in plain English
              </h1>
              <p className="mt-1.5 text-sm text-slate-600 max-w-[70ch]">
                QueryGuard detects ambiguous wording before writing SQL, validates queries via AST inspection,
                and verifies alignment with your clarified intent.
              </p>
            </div>

            <form onSubmit={handleFormSubmit} className="space-y-3" noValidate>
              <label htmlFor="question-input" className="sr-only">
                Natural language question
              </label>
              <textarea
                id="question-input"
                rows={3}
                maxLength={600}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g., Show me the best customers, or Total revenue by product category for delivered orders"
                className="w-full p-3.5 text-base bg-slate-50 border border-slate-300 rounded-lg focus:bg-white focus:border-blue-600 focus:outline-none resize-y"
              />

              <div className="flex items-center justify-between gap-4 flex-wrap">
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span className="tabular-nums font-mono">{question.length} / 600</span>
                  <span aria-hidden="true">·</span>
                  <span>SELECT-only execution</span>
                </div>
                <button
                  type="submit"
                  disabled={Boolean(loadingText)}
                  className="min-h-[40px] px-5 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Analyze &amp; Run Query
                </button>
              </div>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-200">
              <p className="text-xs font-semibold text-slate-600 mb-2">Try an example:</p>
              <div className="flex flex-wrap gap-2">
                {EXAMPLE_QUESTIONS.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    disabled={Boolean(loadingText)}
                    onClick={() => {
                      setQuestion(ex);
                      submitQuestion(ex);
                    }}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 hover:border-blue-200 rounded-md transition-colors cursor-pointer"
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Loading State */}
          {loadingText && (
            <section className="bg-white border border-slate-200 rounded-xl p-6" aria-live="polite">
              <div className="flex items-center gap-3.5">
                <div className="w-6 h-6 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin shrink-0" />
                <div>
                  <p className="text-sm font-semibold text-slate-900">{loadingText}</p>
                  <p className="text-xs text-slate-500">Checking ambiguity, schema compatibility, and SQL safety</p>
                </div>
              </div>
              <div className="mt-4 space-y-2">
                <div className="h-3.5 rounded bg-slate-100" />
                <div className="h-3.5 w-3/5 rounded bg-slate-100" />
              </div>
            </section>
          )}

          {/* Error / Safety Rejection Banner */}
          {blockedReason && (
            <section className="bg-red-50/70 border border-red-200 rounded-xl p-5" role="alert">
              <div className="flex items-center gap-3 mb-1.5">
                <span className="px-2.5 py-0.5 text-xs font-semibold text-red-700 bg-red-100 border border-red-200 rounded-md">
                  {response?.status === 'rejected' ? 'Query Rejected' : 'Request Error'}
                </span>
                <span className="text-xs text-slate-500">Safety &amp; Verification Guard</span>
              </div>
              <p className="text-sm text-red-800">{blockedReason}</p>
            </section>
          )}

          {/* Clarification Panel */}
          {response?.status === 'needs_clarification' && (
            <section className="bg-blue-50/40 border border-blue-200 rounded-xl p-6" aria-live="polite">
              <div className="flex items-center gap-3 mb-2">
                <span className="px-2.5 py-0.5 text-xs font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-md">
                  Clarification Needed
                </span>
                <span className="text-xs text-slate-500">Ambiguity Detected</span>
              </div>

              <p className="text-sm text-slate-600 mb-1">{response.ambiguity_reason}</p>
              <h2 className="text-lg font-bold text-slate-900 mb-4">{response.clarification_question}</h2>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
                {response.clarification_options.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={Boolean(loadingText)}
                    onClick={() =>
                      submitClarification({
                        selected_option_id: opt.id,
                        selected_option_label: opt.label,
                      })
                    }
                    className="flex flex-col items-start text-left p-4 bg-white border border-slate-300 hover:border-blue-600 hover:bg-blue-50/50 rounded-lg transition-colors cursor-pointer"
                  >
                    <span className="text-sm font-semibold text-slate-900 mb-1">{opt.label}</span>
                    {opt.description && <span className="text-xs text-slate-600">{opt.description}</span>}
                  </button>
                ))}
              </div>

              <form onSubmit={handleCustomClarifySubmit} className="pt-3.5 border-t border-slate-200">
                <label htmlFor="custom-clarify" className="block text-xs font-semibold text-slate-600 mb-1.5">
                  Or specify your own interpretation:
                </label>
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <input
                    id="custom-clarify"
                    type="text"
                    maxLength={300}
                    value={customClarification}
                    onChange={(e) => setCustomClarification(e.target.value)}
                    placeholder="e.g., Rank by total delivered spending in 2026"
                    className="flex-1 min-h-[40px] px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={Boolean(loadingText)}
                    className="min-h-[40px] px-4 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Apply Custom
                  </button>
                </div>
              </form>
            </section>
          )}

          {/* SQL Preview & Explanation Panel */}
          {response?.generated_sql && (
            <section id="sql-panel" className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Generated SQL &amp; Verification</h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {response.clarified_question}
                    {response.regenerated ? ' · Auto-corrected once after verification feedback' : ''}
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md border ${
                      response.validation_status === 'PASSED'
                        ? 'text-green-800 bg-green-50 border-green-200'
                        : 'text-red-800 bg-red-50 border-red-200'
                    }`}
                  >
                    {response.validation_status === 'PASSED' ? 'AST Validation: Passed' : 'AST Validation: Rejected'}
                  </span>

                  <span
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md border ${
                      response.verification_status === 'VERIFIED'
                        ? 'text-green-800 bg-green-50 border-green-200'
                        : response.verification_status === 'FAILED'
                        ? 'text-red-800 bg-red-50 border-red-200'
                        : 'text-amber-800 bg-amber-50 border-amber-200'
                    }`}
                  >
                    {response.verification_status === 'VERIFIED'
                      ? 'Intent: Verified'
                      : response.verification_status === 'FAILED'
                      ? 'Intent: Mismatch'
                      : 'Intent: Pending'}
                  </span>

                  <button
                    type="button"
                    onClick={handleCopySql}
                    className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 text-xs font-semibold text-slate-700 border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer"
                  >
                    {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedSql ? 'Copied' : 'Copy SQL'}
                  </button>
                </div>
              </div>

              <pre className="p-4 rounded-lg bg-slate-900 text-slate-100 font-mono text-xs md:text-sm leading-relaxed overflow-x-auto mb-4">
                <code>{response.generated_sql}</code>
              </pre>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-slate-200">
                <div>
                  <h3 className="text-xs font-semibold text-slate-500 mb-1">Interpreted Question</h3>
                  <p className="text-sm text-slate-800">{response.interpretation || '—'}</p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-500 mb-1">Query Explanation</h3>
                  <p className="text-sm text-slate-800">{response.explanation || '—'}</p>
                </div>
                <div>
                  <h3 className="text-xs font-semibold text-slate-500 mb-1">Intent Verification Note</h3>
                  <p className="text-sm text-slate-800">{response.verification_reason || '—'}</p>
                </div>
              </div>
            </section>
          )}

          {/* Results Table Panel */}
          <section id="results-panel" className="bg-white border border-slate-200 rounded-xl p-6">
            <div className="flex items-start justify-between gap-4 flex-wrap mb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">Query Results</h2>
                <p className="text-xs text-slate-500 tabular-nums mt-0.5">
                  {response?.status === 'success'
                    ? `${response.row_count} row${response.row_count === 1 ? '' : 's'} returned${
                        typeof response.execution_time_ms === 'number' ? ` · ${response.execution_time_ms} ms` : ''
                      }`
                    : 'Submit a question to inspect database records.'}
                </p>
              </div>

              {response?.status === 'success' && response.columns.length > 0 && (
                <div className="flex items-center gap-2.5 flex-wrap">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={tableFilter}
                      onChange={(e) => setTableFilter(e.target.value)}
                      placeholder="Filter visible rows..."
                      aria-label="Filter query results"
                      className="min-h-[40px] pl-8 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:bg-white focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-3.5 py-2 text-sm font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download CSV
                  </button>
                </div>
              )}
            </div>

            {response?.status !== 'success' ? (
              <div className="py-10 px-4 text-center border border-dashed border-slate-300 rounded-lg">
                <p className="text-sm font-semibold text-slate-800 mb-1">No query executed yet</p>
                <p className="text-xs text-slate-500 max-w-[54ch] mx-auto">
                  Enter an English question above or select an example to see ambiguity detection,
                  SQL validation, intent verification, and live database results.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200">
                      {response.columns.map((col) => (
                        <th
                          key={col}
                          className={`px-3.5 py-2.5 text-xs font-bold text-slate-600 whitespace-nowrap ${
                            numericColumns.has(col) ? 'text-right font-mono' : 'text-left'
                          }`}
                        >
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={Math.max(response.columns.length, 1)}
                          className="px-4 py-6 text-center text-sm text-slate-500"
                        >
                          {response.rows.length === 0
                            ? 'Query executed successfully, but returned 0 rows.'
                            : 'No rows match your filter.'}
                        </td>
                      </tr>
                    ) : (
                      filteredRows.map((row, idx) => (
                        <tr key={idx} className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50">
                          {response.columns.map((col) => {
                            const isNum = numericColumns.has(col);
                            return (
                              <td
                                key={col}
                                className={`px-3.5 py-2.5 whitespace-nowrap ${
                                  isNum ? 'text-right font-mono tabular-nums text-slate-800' : 'text-left text-slate-800'
                                }`}
                              >
                                {formatCellValue(row[col], isNum)}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
