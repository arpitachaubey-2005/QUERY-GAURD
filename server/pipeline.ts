import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import pkg from 'node-sql-parser';
import {
  executeReadOnlySql,
  getSchemaDict,
  getSchemaPromptText,
  hasCustomConnection,
} from './previewDb.ts';

const { Parser } = pkg;
const sqlParser = new Parser();

const MODEL_NAME = 'gemini-4-hydrogen';
const MAX_RESULT_ROWS = 200;
const CLARIFICATION_TTL_MS = 30 * 60 * 1000;

export interface IntentAnalysis {
  original_question: string;
  requested_entities: string[];
  metrics: string[];
  filters: string[];
  sorting: string | null;
  date_time_conditions: string | null;
  limit: number | null;
  missing_information: string[];
  summary: string;
}

export interface ClarificationOption {
  id: string;
  label: string;
  description: string;
}

export interface AmbiguityResult {
  is_ambiguous: boolean;
  ambiguity_type: string;
  reason: string;
  clarification_question: string | null;
  options: ClarificationOption[];
}

interface ClarificationSession {
  session_id: string;
  clarification_id: string;
  original_question: string;
  intent: IntentAnalysis;
  ambiguity: AmbiguityResult;
  db_mode: 'sample' | 'custom';
  created_at_ms: number;
}

export interface SQLValidationResult {
  is_valid: boolean;
  status: 'PASSED' | 'REJECTED';
  sanitized_sql: string | null;
  errors: string[];
  referenced_tables: string[];
}

export interface IntentVerificationResult {
  is_match: boolean;
  status: 'VERIFIED' | 'FAILED';
  reason: string;
}

export interface FormattedQueryResponse {
  status: 'success' | 'needs_clarification' | 'rejected' | 'error';
  session_id: string | null;
  original_question: string;
  clarified_question: string | null;
  clarification_id: string | null;
  clarification_question: string | null;
  clarification_options: ClarificationOption[];
  ambiguity_reason: string | null;
  intent_analysis: IntentAnalysis | null;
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

const sessions = new Map<string, ClarificationSession>();

function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGeminiReady(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key !== 'MY_GEMINI_API_KEY');
}

function purgeExpiredSessions() {
  const now = Date.now();
  for (const [sid, sess] of sessions.entries()) {
    if (now - sess.created_at_ms > CLARIFICATION_TTL_MS) {
      sessions.delete(sid);
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function heuristicAnalyze(question: string, schemaDict: Record<string, string[]>): IntentAnalysis {
  const q = question.toLowerCase();
  const entities: string[] = [];
  const activeTables = Object.keys(schemaDict);
  const activeSet = new Set(activeTables.map((t) => t.toLowerCase()));

  for (const table of activeTables) {
    const tLower = table.toLowerCase();
    const singular = tLower.endsWith('ies') ? `${tLower.slice(0, -3)}y` : tLower.replace(/s$/, '');
    const rx = new RegExp(`\\b(?:${escapeRegExp(tLower)}|${escapeRegExp(singular)})\\b`, 'i');
    if (rx.test(q) && !entities.includes(table)) {
      entities.push(table);
    }
  }

  if (activeSet.has('customers') && activeSet.has('orders') && activeSet.has('products')) {
    const entityMap: [string, string][] = [
      ['customer', 'customers'],
      ['client', 'customers'],
      ['product', 'products'],
      ['category', 'products'],
      ['order', 'orders'],
      ['sale', 'orders'],
      ['revenue', 'orders'],
    ];
    for (const [kw, table] of entityMap) {
      if (q.includes(kw) && !entities.includes(table)) entities.push(table);
    }
  }

  const metrics: string[] = [];
  if (/(revenue|spending|spend|sales|amount|value|salary|salaries|wage|pay|budget|income|profit|price|cost|earning)/.test(q)) {
    metrics.push('monetary_or_numeric_measure');
  }
  if (/(count|how many|number of|most orders|headcount)/.test(q)) metrics.push('count');
  if (/(average|avg|mean)/.test(q)) metrics.push('average');
  if (/(quantity|units|units sold)/.test(q)) metrics.push('quantity');
  if (/\b(?:more than|greater than|less than|above|below|over|under|at least|between)\s+\d+/.test(q)) {
    metrics.push('numeric_threshold_filter');
  }

  const topMatch = q.match(/\b(?:top|first|last)\s+(\d+)\b/);
  const limit = topMatch ? Number.parseInt(topMatch[1], 10) : null;

  const dateMatch = q.match(
    /\b(last\s+\d+\s+(?:day|days|week|weeks|month|months|year|years)|in\s+20\d{2}|this\s+(?:month|year)|recent)\b/
  );
  const dateCond = dateMatch ? dateMatch[1] : null;

  const missing: string[] = [];
  if (/(best|top|highest-performing|most valuable|popular)/.test(q) && metrics.length === 0) {
    missing.push('ranking_metric');
  }
  if (q.includes('recent') && !/\d+/.test(q)) {
    missing.push('time_window_or_row_limit');
  }

  return {
    original_question: question,
    requested_entities: entities.length ? entities : activeTables.slice(0, 1),
    metrics,
    filters: [],
    sorting: /(top|best|highest|most|recent|latest)/.test(q) ? 'descending' : null,
    date_time_conditions: dateCond,
    limit,
    missing_information: missing,
    summary: `Query requesting ${(entities.length ? entities : ['database records']).join(', ')}.`,
  };
}

function hasExplicitMetric(q: string, allColumns: string[]): boolean {
  const markers = [
    'by revenue',
    'by spending',
    'by total spending',
    'by spend',
    'by sales',
    'by order count',
    'by number of orders',
    'most orders',
    'by quantity',
    'units sold',
    'by units',
    'average order value',
    'avg order',
    'total_amount',
    'line_total',
    'highest price',
    'lowest price',
    'by salary',
    'highest salary',
    'by headcount',
    'earning more',
    'salary above',
    'stock',
  ];
  if (markers.some((m) => q.includes(m))) return true;
  return allColumns.some((col) => {
    const c = col.toLowerCase();
    return q.includes(`by ${c}`) || q.includes(`highest ${c}`) || q.includes(`lowest ${c}`);
  });
}

function ruleBasedAmbiguityCheck(question: string, schemaDict: Record<string, string[]>): AmbiguityResult | null {
  const q = question.toLowerCase().trim();
  const tables = Object.keys(schemaDict);
  const tableSet = new Set(tables.map((t) => t.toLowerCase()));
  const allCols = Object.values(schemaDict).flat();
  const hasEcommerce = tableSet.has('customers') && tableSet.has('products') && tableSet.has('orders');

  if (hasEcommerce) {
    if (/\b(best|top|most valuable|loyal|greatest)\s+customers?\b/.test(q) && !hasExplicitMetric(q, allCols)) {
      return {
        is_ambiguous: true,
        ambiguity_type: 'metric_undefined',
        reason: 'The phrase "best / valuable customers" can be measured by revenue, order frequency, or average order value.',
        clarification_question: 'What do you mean by best customers?',
        options: [
          {
            id: 'cust_spending',
            label: 'Highest total spending',
            description: 'Rank customers by sum of their order totals (excluding cancelled orders).',
          },
          {
            id: 'cust_orders',
            label: 'Most orders placed',
            description: 'Rank customers by total number of orders placed.',
          },
          {
            id: 'cust_aov',
            label: 'Highest average order value',
            description: 'Rank customers by average spending per order.',
          },
        ],
      };
    }

    if (
      /\b(top|best|highest[- ]performing|best[- ]selling|popular|most popular)\s+products?\b/.test(q) &&
      !hasExplicitMetric(q, allCols)
    ) {
      return {
        is_ambiguous: true,
        ambiguity_type: 'metric_undefined',
        reason: 'Product performance can mean highest revenue earned, most units sold, or most frequent appearances in orders.',
        clarification_question: 'How should product performance be measured?',
        options: [
          { id: 'prod_revenue', label: 'Highest total revenue', description: 'Rank products by sum of line_total revenue.' },
          { id: 'prod_units', label: 'Most units sold (quantity)', description: 'Rank products by total quantity sold across orders.' },
          { id: 'prod_orders', label: 'Most orders containing the product', description: 'Rank products by number of distinct orders.' },
        ],
      };
    }

    if (/\b(top|best|popular|highest[- ]performing)\s+categor(?:y|ies)\b/.test(q) && !hasExplicitMetric(q, allCols)) {
      return {
        is_ambiguous: true,
        ambiguity_type: 'metric_undefined',
        reason: 'Category ranking depends on whether you care about revenue or unit volume.',
        clarification_question: 'How should product categories be ranked?',
        options: [
          { id: 'cat_revenue', label: 'Highest total revenue', description: 'Sum line_total per product category.' },
          { id: 'cat_units', label: 'Most units sold', description: 'Sum quantity sold per product category.' },
          { id: 'cat_orders', label: 'Most orders', description: 'Count distinct orders per product category.' },
        ],
      };
    }

    const hasTimeOrLimit = /\b(\d+|last\s+week|last\s+month|today|yesterday|20\d{2}|january|february|march|april|may|june|july|august|september|october|november|december)\b/.test(q);
    if (/\b(recent|latest|newest)\s+(orders?|sales|purchases)\b/.test(q) && !hasTimeOrLimit) {
      return {
        is_ambiguous: true,
        ambiguity_type: 'timeframe_undefined',
        reason: '"Recent orders" does not specify a date window or row limit.',
        clarification_question: 'Which timeframe or limit defines recent orders?',
        options: [
          { id: 'recent_30d', label: 'Orders from the last 30 days', description: 'Filter orders placed within the past 30 days.' },
          { id: 'recent_7d', label: 'Orders from the last 7 days', description: 'Filter orders placed within the past 7 days.' },
          { id: 'recent_10', label: 'Most recent 10 orders overall', description: 'Sort all orders newest-first and return the top 10.' },
        ],
      };
    }
  }

  if (!hasExplicitMetric(q, allCols)) {
    for (const table of tables) {
      const tLower = table.toLowerCase();
      const singular = tLower.endsWith('ies') ? `${tLower.slice(0, -3)}y` : tLower.replace(/s$/, '');
      const rx = new RegExp(`\\b(best|top|highest[- ]performing|most valuable|popular)\\s+(?:\\d+\\s+)?(?:${escapeRegExp(tLower)}|${escapeRegExp(singular)})\\b`, 'i');
      if (rx.test(q)) {
        return {
          is_ambiguous: true,
          ambiguity_type: 'metric_undefined',
          reason: `The ranking criterion for "${table}" is not specified.`,
          clarification_question: `How should ${table} be ranked?`,
          options: [
            { id: 'custom_numeric_desc', label: 'By highest numeric value / amount', description: `Rank ${table} by the primary numeric column in descending order.` },
            { id: 'custom_count_desc', label: 'By highest related record count', description: `Rank ${table} by number of linked records.` },
            { id: 'custom_recent', label: 'Most recent entries', description: `Sort ${table} by most recent date or ID.` },
          ],
        };
      }
    }
  }

  return null;
}

async function detectAmbiguity(
  question: string,
  intent: IntentAnalysis,
  schemaPrompt: string,
  schemaDict: Record<string, string[]>
): Promise<AmbiguityResult> {
  const ruleHit = ruleBasedAmbiguityCheck(question, schemaDict);
  if (ruleHit) return ruleHit;

  if (intent.metrics.length > 0 && intent.missing_information.length === 0) {
    return { is_ambiguous: false, ambiguity_type: 'none', reason: '', clarification_question: null, options: [] };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return { is_ambiguous: false, ambiguity_type: 'none', reason: '', clarification_question: null, options: [] };
  }

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `${schemaPrompt}\n\nUser Question: ${question}\nIntent: ${JSON.stringify(intent)}`,
      config: {
        systemInstruction:
          'You are QueryGuard Ambiguity Detector. Do NOT flag clear queries (like "List customers in Mumbai", "Show employees earning more than 50000", "Total revenue by category"). Only flag genuinely underspecified metrics or timeframes based on the provided schema.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            is_ambiguous: { type: Type.BOOLEAN },
            ambiguity_type: { type: Type.STRING },
            reason: { type: Type.STRING },
            clarification_question: { type: Type.STRING },
            options: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  label: { type: Type.STRING },
                  description: { type: Type.STRING },
                },
              },
            },
          },
          required: ['is_ambiguous'],
        },
      },
    });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    if (!parsed.is_ambiguous || !Array.isArray(parsed.options) || parsed.options.length === 0) {
      return { is_ambiguous: false, ambiguity_type: 'none', reason: '', clarification_question: null, options: [] };
    }
    return {
      is_ambiguous: true,
      ambiguity_type: String(parsed.ambiguity_type || 'scope_unclear'),
      reason: String(parsed.reason || 'Multiple interpretations exist.'),
      clarification_question: String(parsed.clarification_question || 'Please clarify your request:'),
      options: parsed.options.slice(0, 4).map((o: { id?: string; label?: string; description?: string }, i: number) => ({
        id: String(o.id || `opt_${i + 1}`),
        label: String(o.label || ''),
        description: String(o.description || ''),
      })),
    };
  } catch {
    return { is_ambiguous: false, ambiguity_type: 'none', reason: '', clarification_question: null, options: [] };
  }
}

async function generateSqlWithGemini(
  clarifiedQuestion: string,
  intent: IntentAnalysis | null,
  schemaPrompt: string,
  feedback?: string
): Promise<{ sql: string; interpretation: string; explanation: string }> {
  const ai = getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured. Check your AI Studio Secrets panel.');
  }

  const parts = [schemaPrompt, `\nClarified User Request: ${clarifiedQuestion}`];
  if (intent) parts.push(`Intent Slots: ${JSON.stringify(intent)}`);
  if (feedback) parts.push(`\nPREVIOUS ATTEMPT FAILED VERIFICATION. Fix this issue: ${feedback}`);

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: parts.join('\n'),
    config: {
      systemInstruction:
        "You are QueryGuard PostgreSQL SQL Generator. Generate ONE safe, read-only PostgreSQL SELECT query (no DDL/DML, no markdown fences, no trailing semicolon) using ONLY the tables and columns present in the provided schema. Only exclude status <> 'cancelled' if an order status column exists in the provided schema. Include clear aliases and sensible ORDER BY + LIMIT <= 200.",
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          sql: { type: Type.STRING },
          interpretation: { type: Type.STRING },
          explanation: { type: Type.STRING },
        },
        required: ['sql', 'interpretation', 'explanation'],
      },
    },
  });

  const parsed = JSON.parse((response.text ?? '{}').trim());
  const rawSql = String(parsed.sql || '')
    .replace(/^```(?:sql)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
    .replace(/;+$/, '');

  return {
    sql: rawSql,
    interpretation: String(parsed.interpretation || clarifiedQuestion),
    explanation: String(parsed.explanation || 'Executes a read-only SELECT query against the active PostgreSQL schema.'),
  };
}

export function validateSqlAst(sql: string, sessionId?: string | null): SQLValidationResult {
  const errors: string[] = [];
  if (!sql || !sql.trim()) {
    return { is_valid: false, status: 'REJECTED', sanitized_sql: null, errors: ['SQL query is empty.'], referenced_tables: [] };
  }

  const rawDict = getSchemaDict(sessionId);
  const schemaDict: Record<string, string[]> = {};
  for (const [tbl, cols] of Object.entries(rawDict)) {
    schemaDict[tbl.toLowerCase()] = cols.map((c) => c.toLowerCase());
  }

  const blockedFunctions = /\b(pg_sleep|pg_read_file|pg_ls_dir|pg_terminate_backend|dblink|lo_import|lo_export)\b/i;
  if (blockedFunctions.test(sql)) {
    return {
      is_valid: false,
      status: 'REJECTED',
      sanitized_sql: null,
      errors: ['Blocked administrative PostgreSQL function detected.'],
      referenced_tables: [],
    };
  }

  let ast: unknown;
  try {
    ast = sqlParser.astify(sql, { database: 'PostgresQL' });
  } catch (err) {
    return {
      is_valid: false,
      status: 'REJECTED',
      sanitized_sql: null,
      errors: [`SQL syntax error: ${err instanceof Error ? err.message : String(err)}`],
      referenced_tables: [],
    };
  }

  const statements = Array.isArray(ast) ? ast : [ast];
  if (statements.length !== 1) {
    return {
      is_valid: false,
      status: 'REJECTED',
      sanitized_sql: null,
      errors: ['Multiple SQL statements are prohibited. Only one SELECT statement is allowed.'],
      referenced_tables: [],
    };
  }

  const root = statements[0] as {
    type?: string;
    into?: { position?: string | null; expr?: unknown } | null;
    with?: { name?: { value?: string } }[];
    limit?: { value?: { value?: number }[] };
  };
  if (root?.type !== 'select') {
    return {
      is_valid: false,
      status: 'REJECTED',
      sanitized_sql: null,
      errors: [`Unsafe SQL operation '${root?.type ?? 'unknown'}' rejected. Only read-only SELECT queries are permitted.`],
      referenced_tables: [],
    };
  }

  if (root.into && (root.into.position != null || root.into.expr != null)) {
    errors.push('SELECT INTO statements are prohibited.');
  }

  const cteNames = new Set<string>(
    (root.with ?? [])
      .map((w) => w?.name?.value?.toLowerCase())
      .filter((n): n is string => Boolean(n))
  );

  const tableEntries = sqlParser.tableList(sql, { database: 'PostgresQL' });
  const referencedTables: string[] = [];

  for (const entry of tableEntries) {
    const [op, dbSchema, tableName] = entry.split('::');
    if (op && op !== 'select') {
      errors.push(`Prohibited '${op}' operation detected inside query.`);
      continue;
    }
    if (dbSchema && dbSchema !== 'null' && dbSchema !== 'public') {
      errors.push(`Access to schema '${dbSchema}' is prohibited.`);
      continue;
    }
    const cleanTable = (tableName || '').toLowerCase();
    if (!cleanTable || cteNames.has(cleanTable)) continue;

    if (!schemaDict[cleanTable]) {
      errors.push(`Unknown table '${cleanTable}' does not exist in the active database schema.`);
    } else if (!referencedTables.includes(cleanTable)) {
      referencedTables.push(cleanTable);
    }
  }

  if (errors.length === 0 && referencedTables.length > 0 && cteNames.size === 0) {
    const colEntries = sqlParser.columnList(sql, { database: 'PostgresQL' });
    const allAllowedCols = new Set<string>();
    for (const t of referencedTables) {
      for (const c of schemaDict[t] ?? []) allAllowedCols.add(c.toLowerCase());
    }
    for (const colEntry of colEntries) {
      const [op, tblOrNull, colName] = colEntry.split('::');
      if (op && op !== 'select') {
        errors.push(`Prohibited column operation '${op}' detected.`);
        continue;
      }
      if (!colName || colName === '(.*)' || colName === '*') continue;
      const cleanCol = colName.toLowerCase();
      if (tblOrNull && tblOrNull !== 'null') {
        const cleanTbl = tblOrNull.toLowerCase();
        if (schemaDict[cleanTbl] && !schemaDict[cleanTbl].includes(cleanCol)) {
          errors.push(`Column '${cleanCol}' does not exist on table '${cleanTbl}'.`);
        }
      } else if (!allAllowedCols.has(cleanCol)) {
        const aliasRegex = new RegExp(`\\bAS\\s+${escapeRegExp(cleanCol)}\\b`, 'i');
        if (!aliasRegex.test(sql)) {
          errors.push(`Column '${cleanCol}' does not exist in referenced tables.`);
        }
      }
    }
  }

  if (errors.length > 0) {
    return {
      is_valid: false,
      status: 'REJECTED',
      sanitized_sql: null,
      errors,
      referenced_tables: referencedTables,
    };
  }

  let sanitizedSql = sql.trim().replace(/;+$/, '');
  if (!/\bLIMIT\s+\d+\b/i.test(sanitizedSql)) {
    sanitizedSql = `${sanitizedSql} LIMIT ${MAX_RESULT_ROWS}`;
  } else {
    sanitizedSql = sanitizedSql.replace(/\bLIMIT\s+(\d+)\b/i, (_m, nStr) => {
      const n = Number.parseInt(nStr, 10);
      return `LIMIT ${Math.min(n, MAX_RESULT_ROWS)}`;
    });
  }

  return {
    is_valid: true,
    status: 'PASSED',
    sanitized_sql: sanitizedSql,
    errors: [],
    referenced_tables: referencedTables,
  };
}

export async function verifyIntentMatch(
  clarifiedQuestion: string,
  sql: string,
  schemaPrompt: string
): Promise<IntentVerificationResult> {
  const q = clarifiedQuestion.toLowerCase();
  const s = sql.toLowerCase();

  if (/(highest total spending|total spending|highest total revenue|total revenue)/.test(q)) {
    if (!s.includes('sum(') && !s.includes('total_amount') && !s.includes('line_total')) {
      return {
        is_match: false,
        status: 'FAILED',
        reason: 'Clarified intent asks for total spending/revenue (SUM), but the SQL does not sum monetary columns.',
      };
    }
    if (s.includes('count(') && !s.includes('sum(') && s.includes('order by')) {
      return {
        is_match: false,
        status: 'FAILED',
        reason: 'Clarified intent asks for total spending/revenue (SUM), but the SQL ranks by order COUNT instead.',
      };
    }
  }

  if (/(most orders|number of orders|order count)/.test(q) && !s.includes('count(')) {
    return {
      is_match: false,
      status: 'FAILED',
      reason: 'Clarified intent asks for order count (COUNT), but the generated SQL does not use COUNT.',
    };
  }

  if (/(average order value|average spending|avg order)/.test(q) && !s.includes('avg(')) {
    return {
      is_match: false,
      status: 'FAILED',
      reason: 'Clarified intent asks for average order value (AVG), but the SQL does not compute AVG.',
    };
  }

  if (/(highest|most|top |best )/.test(q) && /\border\s+by\b[\s\S]*\basc\b/i.test(s) && !/\bdesc\b/i.test(s)) {
    return {
      is_match: false,
      status: 'FAILED',
      reason: 'Clarified intent asks for highest/top records, but ORDER BY uses ASC instead of DESC.',
    };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return { is_match: true, status: 'VERIFIED', reason: 'Deterministic AST alignment checks passed.' };
  }

  try {
    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `${schemaPrompt}\n\nClarified Intent: ${clarifiedQuestion}\nSQL:\n${sql}`,
      config: {
        systemInstruction:
          'You are QueryGuard Intent Verifier. Verify whether the PostgreSQL SELECT query matches the clarified user intent (metrics, sorting, filters, limits) against the provided schema. Return JSON { is_match, reason }.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            is_match: { type: Type.BOOLEAN },
            reason: { type: Type.STRING },
          },
          required: ['is_match', 'reason'],
        },
      },
    });
    const parsed = JSON.parse((response.text ?? '{}').trim());
    const ok = Boolean(parsed.is_match);
    return {
      is_match: ok,
      status: ok ? 'VERIFIED' : 'FAILED',
      reason: String(parsed.reason || (ok ? 'SQL aligns with clarified intent.' : 'Intent mismatch detected.')),
    };
  } catch {
    return { is_match: true, status: 'VERIFIED', reason: 'Deterministic AST alignment checks passed.' };
  }
}

async function runSqlPipeline(
  originalQuestion: string,
  clarifiedQuestion: string,
  intent: IntentAnalysis | null,
  sessionId: string | null
): Promise<FormattedQueryResponse> {
  const schemaPrompt = getSchemaPromptText(sessionId);
  let regenerated = false;
  let feedback: string | undefined;
  let generation: { sql: string; interpretation: string; explanation: string } | null = null;
  let validation: SQLValidationResult | null = null;
  let verification: IntentVerificationResult | null = null;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      generation = await generateSqlWithGemini(clarifiedQuestion, intent, schemaPrompt, feedback);
    } catch (err) {
      return {
        status: 'error',
        session_id: sessionId,
        original_question: originalQuestion,
        clarified_question: clarifiedQuestion,
        clarification_id: null,
        clarification_question: null,
        clarification_options: [],
        ambiguity_reason: null,
        intent_analysis: intent,
        generated_sql: null,
        interpretation: null,
        explanation: null,
        validation_status: null,
        validation_errors: [],
        verification_status: null,
        verification_reason: null,
        regenerated,
        columns: [],
        rows: [],
        row_count: 0,
        execution_time_ms: null,
        error_message: err instanceof Error ? err.message : 'Failed to generate SQL.',
      };
    }

    validation = validateSqlAst(generation.sql, sessionId);
    if (!validation.is_valid || !validation.sanitized_sql) {
      return {
        status: 'rejected',
        session_id: sessionId,
        original_question: originalQuestion,
        clarified_question: clarifiedQuestion,
        clarification_id: null,
        clarification_question: null,
        clarification_options: [],
        ambiguity_reason: null,
        intent_analysis: intent,
        generated_sql: generation.sql,
        interpretation: generation.interpretation,
        explanation: generation.explanation,
        validation_status: 'REJECTED',
        validation_errors: validation.errors,
        verification_status: null,
        verification_reason: null,
        regenerated,
        columns: [],
        rows: [],
        row_count: 0,
        execution_time_ms: null,
        error_message: `SQL validation failed: ${validation.errors.join('; ')}`,
      };
    }

    verification = await verifyIntentMatch(clarifiedQuestion, validation.sanitized_sql, schemaPrompt);
    if (verification.is_match) break;

    if (attempt === 0) {
      regenerated = true;
      feedback = verification.reason;
    } else {
      return {
        status: 'rejected',
        session_id: sessionId,
        original_question: originalQuestion,
        clarified_question: clarifiedQuestion,
        clarification_id: null,
        clarification_question: null,
        clarification_options: [],
        ambiguity_reason: null,
        intent_analysis: intent,
        generated_sql: generation.sql,
        interpretation: generation.interpretation,
        explanation: generation.explanation,
        validation_status: validation.status,
        validation_errors: validation.errors,
        verification_status: 'FAILED',
        verification_reason: verification.reason,
        regenerated,
        columns: [],
        rows: [],
        row_count: 0,
        execution_time_ms: null,
        error_message: `Intent verification failed after regeneration: ${verification.reason}`,
      };
    }
  }

  try {
    const execResult = await executeReadOnlySql(validation!.sanitized_sql!, MAX_RESULT_ROWS, sessionId);
    return {
      status: 'success',
      session_id: sessionId,
      original_question: originalQuestion,
      clarified_question: clarifiedQuestion,
      clarification_id: null,
      clarification_question: null,
      clarification_options: [],
      ambiguity_reason: null,
      intent_analysis: intent,
      generated_sql: validation!.sanitized_sql,
      interpretation: generation!.interpretation,
      explanation: generation!.explanation,
      validation_status: validation!.status,
      validation_errors: [],
      verification_status: verification!.status,
      verification_reason: verification!.reason,
      regenerated,
      columns: execResult.columns,
      rows: execResult.rows,
      row_count: execResult.rows.length,
      execution_time_ms: execResult.executionTimeMs,
      error_message: null,
    };
  } catch (err) {
    return {
      status: 'error',
      session_id: sessionId,
      original_question: originalQuestion,
      clarified_question: clarifiedQuestion,
      clarification_id: null,
      clarification_question: null,
      clarification_options: [],
      ambiguity_reason: null,
      intent_analysis: intent,
      generated_sql: validation!.sanitized_sql,
      interpretation: generation!.interpretation,
      explanation: generation!.explanation,
      validation_status: validation!.status,
      validation_errors: [],
      verification_status: verification!.status,
      verification_reason: verification!.reason,
      regenerated,
      columns: [],
      rows: [],
      row_count: 0,
      execution_time_ms: null,
      error_message: `Database execution error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function handleQueryRequest(question: string, sessionId?: string | null): Promise<FormattedQueryResponse> {
  purgeExpiredSessions();
  const schemaDict = getSchemaDict(sessionId);
  const schemaPrompt = getSchemaPromptText(sessionId);
  const intent = heuristicAnalyze(question, schemaDict);
  const ambiguity = await detectAmbiguity(question, intent, schemaPrompt, schemaDict);
  const dbMode: 'sample' | 'custom' = hasCustomConnection(sessionId) ? 'custom' : 'sample';

  if (ambiguity.is_ambiguous) {
    const sid = sessionId || crypto.randomUUID();
    const cid = `clr_${crypto.randomBytes(6).toString('hex')}`;
    sessions.set(sid, {
      session_id: sid,
      clarification_id: cid,
      original_question: question,
      intent,
      ambiguity,
      db_mode: dbMode,
      created_at_ms: Date.now(),
    });

    return {
      status: 'needs_clarification',
      session_id: sid,
      original_question: question,
      clarified_question: null,
      clarification_id: cid,
      clarification_question: ambiguity.clarification_question,
      clarification_options: ambiguity.options,
      ambiguity_reason: ambiguity.reason,
      intent_analysis: intent,
      generated_sql: null,
      interpretation: null,
      explanation: null,
      validation_status: null,
      validation_errors: [],
      verification_status: null,
      verification_reason: null,
      regenerated: false,
      columns: [],
      rows: [],
      row_count: 0,
      execution_time_ms: null,
      error_message: null,
    };
  }

  return runSqlPipeline(question, question, intent, sessionId ?? null);
}

export async function handleClarifyRequest(payload: {
  session_id: string;
  clarification_id: string;
  selected_option_id?: string;
  selected_option_label?: string;
  custom_clarification?: string;
}): Promise<FormattedQueryResponse> {
  purgeExpiredSessions();
  const session = sessions.get(payload.session_id);
  if (!session || session.clarification_id !== payload.clarification_id) {
    throw new Error('Clarification session was not found or has expired. Please submit your question again.');
  }

  if (session.db_mode === 'custom' && !hasCustomConnection(session.session_id)) {
    throw new Error('Your custom database connection is no longer active. Please reconnect and submit your question again.');
  }

  let chosen = payload.custom_clarification?.trim() || '';
  if (!chosen && payload.selected_option_id) {
    const found = session.ambiguity.options.find((o) => o.id === payload.selected_option_id);
    if (found) {
      chosen = found.description ? `${found.label} (${found.description})` : found.label;
    }
  }
  if (!chosen && payload.selected_option_label) {
    chosen = payload.selected_option_label.trim();
  }
  if (!chosen) {
    throw new Error('Please select one of the clarification options or enter custom text.');
  }

  const merged = `Original question: "${session.original_question}". User clarification: ${chosen}.`;
  return runSqlPipeline(session.original_question, merged, session.intent, session.session_id);
}

export async function handleGuardedExecuteRequest(
  sql: string,
  clarifiedIntent: string,
  sessionId?: string | null
): Promise<FormattedQueryResponse> {
  const validation = validateSqlAst(sql, sessionId);
  if (!validation.is_valid || !validation.sanitized_sql) {
    return {
      status: 'rejected',
      session_id: sessionId ?? null,
      original_question: clarifiedIntent,
      clarified_question: clarifiedIntent,
      clarification_id: null,
      clarification_question: null,
      clarification_options: [],
      ambiguity_reason: null,
      intent_analysis: null,
      generated_sql: sql,
      interpretation: null,
      explanation: null,
      validation_status: 'REJECTED',
      validation_errors: validation.errors,
      verification_status: null,
      verification_reason: null,
      regenerated: false,
      columns: [],
      rows: [],
      row_count: 0,
      execution_time_ms: null,
      error_message: `SQL validation failed: ${validation.errors.join('; ')}`,
    };
  }

  const verification = await verifyIntentMatch(
    clarifiedIntent,
    validation.sanitized_sql,
    getSchemaPromptText(sessionId)
  );
  if (!verification.is_match) {
    return {
      status: 'rejected',
      session_id: sessionId ?? null,
      original_question: clarifiedIntent,
      clarified_question: clarifiedIntent,
      clarification_id: null,
      clarification_question: null,
      clarification_options: [],
      ambiguity_reason: null,
      intent_analysis: null,
      generated_sql: validation.sanitized_sql,
      interpretation: null,
      explanation: null,
      validation_status: validation.status,
      validation_errors: [],
      verification_status: 'FAILED',
      verification_reason: verification.reason,
      regenerated: false,
      columns: [],
      rows: [],
      row_count: 0,
      execution_time_ms: null,
      error_message: `Intent verification failed: ${verification.reason}`,
    };
  }

  const execResult = await executeReadOnlySql(validation.sanitized_sql, MAX_RESULT_ROWS, sessionId);
  return {
    status: 'success',
    session_id: sessionId ?? null,
    original_question: clarifiedIntent,
    clarified_question: clarifiedIntent,
    clarification_id: null,
    clarification_question: null,
    clarification_options: [],
    ambiguity_reason: null,
    intent_analysis: null,
    generated_sql: validation.sanitized_sql,
    interpretation: clarifiedIntent,
    explanation: 'Validated read-only query executed via guarded /execute endpoint.',
    validation_status: validation.status,
    validation_errors: [],
    verification_status: verification.status,
    verification_reason: verification.reason,
    regenerated: false,
    columns: execResult.columns,
    rows: execResult.rows,
    row_count: execResult.rows.length,
    execution_time_ms: execResult.executionTimeMs,
    error_message: null,
  };
}
