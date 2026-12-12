import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

const { Client, Pool } = pg;

export interface ColumnSchema {
  name: string;
  data_type: string;
  is_nullable: boolean;
  is_primary_key: boolean;
  is_foreign_key: boolean;
  references: string | null;
}

export interface TableSchema {
  table_name: string;
  description: string;
  columns: ColumnSchema[];
}

export interface RelationshipSchema {
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
  relationship_type: string;
}

export interface SchemaResponse {
  database_name: string;
  mode: 'sample' | 'custom';
  tables: TableSchema[];
  relationships: RelationshipSchema[];
}

export interface DatabaseConnectionRequest {
  session_id?: string | null;
  connection_name?: string | null;
  db_type?: 'postgresql';
  host: string;
  port: number;
  database_name: string;
  username: string;
  password: string;
}

interface CustomConnectionContext {
  session_id: string;
  connection_name: string | null;
  database_name: string;
  host_display: string;
  pool: pg.Pool;
  schema: SchemaResponse;
  is_readonly_account: boolean;
  security_warning: string | null;
  last_accessed_ms: number;
}

const CUSTOM_DB_TTL_MS =
  Number.parseInt(process.env.CUSTOM_DB_TTL_SECONDS || '3600', 10) * 1000 || 3600 * 1000;

export const SCHEMA_METADATA: SchemaResponse = {
  database_name: 'queryguard_db (Preview Mirror)',
  mode: 'sample',
  tables: [
    {
      table_name: 'customers',
      description: 'Registered e-commerce customers and their geographic/segment attributes.',
      columns: [
        { name: 'customer_id', data_type: 'integer', is_nullable: false, is_primary_key: true, is_foreign_key: false, references: null },
        { name: 'full_name', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'email', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'city', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'country', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'segment', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'created_at', data_type: 'timestamp without time zone', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
      ],
    },
    {
      table_name: 'products',
      description: 'Catalog of products sold in the store with category, pricing, and inventory.',
      columns: [
        { name: 'product_id', data_type: 'integer', is_nullable: false, is_primary_key: true, is_foreign_key: false, references: null },
        { name: 'product_name', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'category', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'sku', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'unit_price', data_type: 'numeric', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'stock_quantity', data_type: 'integer', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'is_active', data_type: 'boolean', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'created_at', data_type: 'timestamp without time zone', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
      ],
    },
    {
      table_name: 'orders',
      description: 'Customer purchase orders with timestamp, status, shipping city, and total amount.',
      columns: [
        { name: 'order_id', data_type: 'integer', is_nullable: false, is_primary_key: true, is_foreign_key: false, references: null },
        { name: 'customer_id', data_type: 'integer', is_nullable: false, is_primary_key: false, is_foreign_key: true, references: 'customers.customer_id' },
        { name: 'order_date', data_type: 'timestamp without time zone', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'status', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'shipping_city', data_type: 'character varying', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'total_amount', data_type: 'numeric', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
      ],
    },
    {
      table_name: 'order_items',
      description: 'Line items inside each order linking orders to products with quantity and discount.',
      columns: [
        { name: 'order_item_id', data_type: 'integer', is_nullable: false, is_primary_key: true, is_foreign_key: false, references: null },
        { name: 'order_id', data_type: 'integer', is_nullable: false, is_primary_key: false, is_foreign_key: true, references: 'orders.order_id' },
        { name: 'product_id', data_type: 'integer', is_nullable: false, is_primary_key: false, is_foreign_key: true, references: 'products.product_id' },
        { name: 'quantity', data_type: 'integer', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'unit_price', data_type: 'numeric', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'discount_percent', data_type: 'numeric', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
        { name: 'line_total', data_type: 'numeric', is_nullable: false, is_primary_key: false, is_foreign_key: false, references: null },
      ],
    },
  ],
  relationships: [
    { from_table: 'orders', from_column: 'customer_id', to_table: 'customers', to_column: 'customer_id', relationship_type: 'many-to-one' },
    { from_table: 'order_items', from_column: 'order_id', to_table: 'orders', to_column: 'order_id', relationship_type: 'many-to-one' },
    { from_table: 'order_items', from_column: 'product_id', to_table: 'products', to_column: 'product_id', relationship_type: 'many-to-one' },
  ],
};

let dbInstance: DatabaseSync | null = null;
const customConnections = new Map<string, CustomConnectionContext>();

function initPreviewDatabase(): DatabaseSync {
  if (dbInstance) return dbInstance;

  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE customers (
      customer_id INTEGER PRIMARY KEY AUTOINCREMENT,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      city TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT 'India',
      segment TEXT NOT NULL CHECK (segment IN ('Retail', 'Corporate', 'VIP')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE products (
      product_id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_name TEXT NOT NULL,
      category TEXT NOT NULL,
      sku TEXT NOT NULL UNIQUE,
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      stock_quantity INTEGER NOT NULL CHECK (stock_quantity >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE orders (
      order_id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(customer_id),
      order_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'shipped', 'delivered', 'cancelled')),
      shipping_city TEXT NOT NULL,
      total_amount REAL NOT NULL DEFAULT 0.00 CHECK (total_amount >= 0)
    );

    CREATE TABLE order_items (
      order_item_id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(product_id),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      discount_percent REAL NOT NULL DEFAULT 0.00,
      line_total REAL NOT NULL CHECK (line_total >= 0)
    );
  `);

  const seedPath = path.resolve(process.cwd(), 'QueryGuard', 'database', 'seed.sql');
  const rawSeed = fs.readFileSync(seedPath, 'utf-8');

  const insertMatches = rawSeed.match(/INSERT INTO[\s\S]*?;/gi) ?? [];
  for (const stmt of insertMatches) {
    const normalizedStmt = stmt.replace(/\bTRUE\b/g, '1').replace(/\bFALSE\b/g, '0');
    db.exec(normalizedStmt);
  }

  db.exec(`
    UPDATE orders
    SET total_amount = COALESCE(
      (SELECT ROUND(SUM(oi.line_total), 2)
       FROM order_items oi
       WHERE oi.order_id = orders.order_id),
      0.00
    );
  `);

  db.exec('PRAGMA query_only = ON;');
  dbInstance = db;
  return db;
}

function purgeExpiredCustomConnections() {
  const now = Date.now();
  for (const [sid, ctx] of customConnections.entries()) {
    if (now - ctx.last_accessed_ms > CUSTOM_DB_TTL_MS) {
      customConnections.delete(sid);
      ctx.pool.end().catch(() => {});
    }
  }
}

function isLoopbackIp(ip: string): boolean {
  const lower = ip.toLowerCase();
  return lower === '127.0.0.1' || lower === '::1' || lower.startsWith('127.') || lower === '::ffff:127.0.0.1';
}

function isPrivateOrRestrictedIp(ip: string): boolean {
  const clean = ip.toLowerCase().replace(/^::ffff:/, '');
  if (isLoopbackIp(clean)) return false;

  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map((p) => Number.parseInt(p, 10));
    if (parts[0] === 10) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] >= 224) return true;
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80') || clean.startsWith('ff')) {
      return true;
    }
  }
  return false;
}

export async function validateConnectionTarget(host: string, port: number): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be between 1 and 65535.');
  }
  const cleanedHost = host.trim();
  if (!cleanedHost || cleanedHost.length > 255) {
    throw new Error('Database host is invalid.');
  }
  if (/[/\\@?#\s]/.test(cleanedHost)) {
    throw new Error('Host must be a valid hostname or IP address without URL schemes, paths, or credentials.');
  }
  if (cleanedHost.includes(':') && net.isIPv6(cleanedHost) === false) {
    throw new Error("Enter host and port in their separate fields (do not include ':port' in Host).");
  }

  const allowLocal = (process.env.ALLOW_LOCAL_CUSTOM_DB ?? 'true').toLowerCase() !== 'false';
  const blockPrivate = (process.env.BLOCK_PRIVATE_NETWORK_CUSTOM_DB ?? 'true').toLowerCase() !== 'false';
  const allowlist = (process.env.ALLOWED_CUSTOM_DB_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const hostLower = cleanedHost.toLowerCase();

  if (allowlist.length > 0 && !allowlist.includes(hostLower)) {
    throw new Error(`Host '${cleanedHost}' is not permitted by ALLOWED_CUSTOM_DB_HOSTS.`);
  }

  const isExplicitLoopback = hostLower === 'localhost' || hostLower === '127.0.0.1' || hostLower === '::1';
  if (isExplicitLoopback && !allowLocal && !allowlist.includes(hostLower)) {
    throw new Error('Localhost database connections are disabled by server policy.');
  }

  const resolvedIps: string[] = [];
  if (net.isIP(cleanedHost)) {
    resolvedIps.push(cleanedHost);
  } else {
    try {
      const records = await dns.lookup(cleanedHost, { all: true });
      for (const rec of records) resolvedIps.push(rec.address);
    } catch {
      throw new Error(`Could not resolve database host '${cleanedHost}'.`);
    }
  }

  for (const ip of resolvedIps) {
    if (isLoopbackIp(ip)) {
      if (!allowLocal && !allowlist.includes(hostLower)) {
        throw new Error('Loopback database targets are disabled by server policy.');
      }
      continue;
    }
    if (blockPrivate && !allowlist.includes(hostLower) && isPrivateOrRestrictedIp(ip)) {
      throw new Error(`Connection to private or internal network address '${cleanedHost}' is blocked by security policy.`);
    }
  }
}

function sanitizeConnectionError(err: unknown, password = ''): string {
  let raw = err instanceof Error ? err.message : String(err);
  if (password) raw = raw.split(password).join('***');
  raw = raw.replace(/password\s*=\s*\S+/gi, 'password=***');
  raw = raw.replace(/(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi, '$1***$3');

  const lower = raw.toLowerCase();
  if (lower.includes('password authentication failed') || lower.includes('authentication failed')) {
    return 'Authentication failed: check your PostgreSQL username and password.';
  }
  if (lower.includes('does not exist') && lower.includes('database')) {
    return 'The specified PostgreSQL database does not exist on that server.';
  }
  if (lower.includes('econnrefused') || lower.includes('connection refused')) {
    return 'Connection refused: verify PostgreSQL is running and publicly reachable from this preview host (note: localhost points to the preview cloud container, whereas your Windows QueryGuard backend connects to your local PostgreSQL).';
  }
  if (lower.includes('timeout') || lower.includes('etimedout')) {
    return 'Connection timed out: the PostgreSQL server did not respond in time.';
  }
  return `PostgreSQL connection failed: ${raw}`;
}

function buildPgConfig(req: DatabaseConnectionRequest): pg.ClientConfig {
  const hostLower = req.host.trim().toLowerCase();
  const isLocal = hostLower === 'localhost' || hostLower === '127.0.0.1' || hostLower === '::1';
  return {
    host: req.host.trim(),
    port: req.port,
    database: req.database_name.trim(),
    user: req.username.trim(),
    password: req.password,
    connectionTimeoutMillis: 5000,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  };
}

async function inspectPgSchema(client: pg.Client, databaseName: string): Promise<SchemaResponse> {
  const colsRes = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(`
    SELECT table_name, column_name, data_type, is_nullable
    FROM information_schema.columns
    WHERE table_schema = 'public'
    ORDER BY table_name, ordinal_position;
  `);

  const constraintsRes = await client.query<{
    table_name: string;
    column_name: string;
    constraint_type: string;
    foreign_table_name: string | null;
    foreign_column_name: string | null;
  }>(`
    SELECT
      tc.table_name,
      kcu.column_name,
      tc.constraint_type,
      ccu.table_name AS foreign_table_name,
      ccu.column_name AS foreign_column_name
    FROM information_schema.table_constraints AS tc
    JOIN information_schema.key_column_usage AS kcu
      ON tc.constraint_name = kcu.constraint_name
     AND tc.table_schema = kcu.table_schema
     AND tc.table_name = kcu.table_name
    LEFT JOIN information_schema.constraint_column_usage AS ccu
      ON ccu.constraint_name = tc.constraint_name
     AND ccu.table_schema = tc.table_schema
    WHERE tc.table_schema = 'public'
      AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY');
  `);

  const pkSet = new Set<string>();
  const fkMap = new Map<string, string>();
  const seenRels = new Set<string>();
  const relationships: RelationshipSchema[] = [];

  for (const row of constraintsRes.rows) {
    const key = `${row.table_name}.${row.column_name}`;
    if (row.constraint_type === 'PRIMARY KEY') {
      pkSet.add(key);
    } else if (row.constraint_type === 'FOREIGN KEY' && row.foreign_table_name && row.foreign_column_name) {
      fkMap.set(key, `${row.foreign_table_name}.${row.foreign_column_name}`);
      const relKey = `${key}->${row.foreign_table_name}.${row.foreign_column_name}`;
      if (!seenRels.has(relKey)) {
        seenRels.add(relKey);
        relationships.push({
          from_table: row.table_name,
          from_column: row.column_name,
          to_table: row.foreign_table_name,
          to_column: row.foreign_column_name,
          relationship_type: 'many-to-one',
        });
      }
    }
  }

  const grouped = new Map<string, ColumnSchema[]>();
  for (const row of colsRes.rows) {
    const cols = grouped.get(row.table_name) ?? [];
    const key = `${row.table_name}.${row.column_name}`;
    cols.push({
      name: row.column_name,
      data_type: row.data_type,
      is_nullable: row.is_nullable.toUpperCase() === 'YES',
      is_primary_key: pkSet.has(key),
      is_foreign_key: fkMap.has(key),
      references: fkMap.get(key) ?? null,
    });
    grouped.set(row.table_name, cols);
  }

  const tables: TableSchema[] = Array.from(grouped.entries()).map(([table_name, columns]) => ({
    table_name,
    description: `PostgreSQL table with ${columns.length} columns.`,
    columns,
  }));

  return {
    database_name: databaseName,
    mode: 'custom',
    tables,
    relationships,
  };
}

async function checkPgReadonlyPrivileges(client: pg.Client): Promise<{
  is_readonly_account: boolean;
  security_warning: string | null;
}> {
  try {
    const roleRes = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      'SELECT r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user;'
    );
    const hasElevated = Boolean(roleRes.rows[0]?.rolsuper || roleRes.rows[0]?.rolbypassrls);

    const privRes = await client.query<{ has_write: boolean }>(`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.tables t
        WHERE t.table_schema = 'public'
          AND t.table_type = 'BASE TABLE'
          AND (
            has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'INSERT')
            OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'UPDATE')
            OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'DELETE')
            OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'TRUNCATE')
          )
      ) AS has_write;
    `);
    const hasWrite = Boolean(privRes.rows[0]?.has_write);

    if (hasElevated || hasWrite) {
      return {
        is_readonly_account: false,
        security_warning:
          'Security notice: The connected database account has write or elevated privileges. QueryGuard enforces read-only transactions and AST SELECT-only validation, and strongly recommends connecting with a dedicated read-only PostgreSQL user.',
      };
    }
    return { is_readonly_account: true, security_warning: null };
  } catch {
    return { is_readonly_account: true, security_warning: null };
  }
}

export async function testCustomConnection(req: DatabaseConnectionRequest) {
  await validateConnectionTarget(req.host, req.port);
  const client = new Client(buildPgConfig(req));
  try {
    await client.connect();
    await client.query('SELECT 1;');
    const priv = await checkPgReadonlyPrivileges(client);
    const schema = await inspectPgSchema(client, req.database_name.trim());
    return {
      success: true,
      message: `Connection successful! Discovered ${schema.tables.length} table${schema.tables.length === 1 ? '' : 's'} in '${req.database_name.trim()}'.`,
      database_name: req.database_name.trim(),
      is_readonly_account: priv.is_readonly_account,
      security_warning: priv.security_warning,
      table_count: schema.tables.length,
    };
  } catch (err) {
    throw new Error(sanitizeConnectionError(err, req.password));
  } finally {
    await client.end().catch(() => {});
  }
}

export async function connectCustomDatabase(req: DatabaseConnectionRequest) {
  await validateConnectionTarget(req.host, req.port);
  const sessionId = (req.session_id || '').trim() || crypto.randomUUID();
  const cfg = buildPgConfig(req);
  const client = new Client(cfg);

  let schema: SchemaResponse;
  let priv: { is_readonly_account: boolean; security_warning: string | null };

  try {
    await client.connect();
    await client.query('SELECT 1;');
    priv = await checkPgReadonlyPrivileges(client);
    schema = await inspectPgSchema(client, req.database_name.trim());
  } catch (err) {
    throw new Error(sanitizeConnectionError(err, req.password));
  } finally {
    await client.end().catch(() => {});
  }

  const pool = new Pool({ ...cfg, max: 3 });
  purgeExpiredCustomConnections();
  const prev = customConnections.get(sessionId);
  if (prev) {
    customConnections.delete(sessionId);
    prev.pool.end().catch(() => {});
  }

  customConnections.set(sessionId, {
    session_id: sessionId,
    connection_name: req.connection_name?.trim() || null,
    database_name: req.database_name.trim(),
    host_display: `${req.host.trim()}:${req.port}`,
    pool,
    schema,
    is_readonly_account: priv.is_readonly_account,
    security_warning: priv.security_warning,
    last_accessed_ms: Date.now(),
  });

  const label = req.connection_name?.trim() || req.database_name.trim();
  return {
    success: true,
    message: `Connected to '${label}' (${schema.tables.length} table${schema.tables.length === 1 ? '' : 's'} inspected).`,
    session_id: sessionId,
    mode: 'custom' as const,
    connection_name: req.connection_name?.trim() || null,
    database_name: req.database_name.trim(),
    is_readonly_account: priv.is_readonly_account,
    security_warning: priv.security_warning,
    schema,
  };
}

export async function disconnectCustomDatabase(sessionId?: string | null) {
  const sid = (sessionId || '').trim() || crypto.randomUUID();
  const ctx = customConnections.get(sid);
  if (ctx) {
    customConnections.delete(sid);
    await ctx.pool.end().catch(() => {});
    return {
      success: true,
      message: `Disconnected from '${ctx.connection_name || ctx.database_name}'. Reverted to Sample Database.`,
      session_id: sid,
      mode: 'sample' as const,
    };
  }
  return {
    success: true,
    message: 'No active custom database connection. Using Sample Database.',
    session_id: sid,
    mode: 'sample' as const,
  };
}

export function hasCustomConnection(sessionId?: string | null): boolean {
  if (!sessionId) return false;
  purgeExpiredCustomConnections();
  return customConnections.has(sessionId);
}

export function getDatabaseStatus(sessionId?: string | null) {
  purgeExpiredCustomConnections();
  const sid = (sessionId || '').trim();
  const ctx = sid ? customConnections.get(sid) : undefined;
  if (ctx) {
    ctx.last_accessed_ms = Date.now();
    return {
      session_id: ctx.session_id,
      mode: 'custom' as const,
      connected: true,
      connection_name: ctx.connection_name,
      database_name: ctx.database_name,
      host_display: ctx.host_display,
      is_readonly_account: ctx.is_readonly_account,
      security_warning: ctx.security_warning,
      table_count: ctx.schema.tables.length,
    };
  }
  return {
    session_id: sid || 'default',
    mode: 'sample' as const,
    connected: checkPreviewDbReady(),
    connection_name: 'Sample E-Commerce Database',
    database_name: SCHEMA_METADATA.database_name,
    host_display: null,
    is_readonly_account: true,
    security_warning: null,
    table_count: SCHEMA_METADATA.tables.length,
  };
}

export function getActiveSchema(sessionId?: string | null): SchemaResponse {
  purgeExpiredCustomConnections();
  const ctx = sessionId ? customConnections.get(sessionId) : undefined;
  if (ctx) {
    ctx.last_accessed_ms = Date.now();
    return ctx.schema;
  }
  return SCHEMA_METADATA;
}

export function getSchemaDict(sessionId?: string | null): Record<string, string[]> {
  const active = getActiveSchema(sessionId);
  const map: Record<string, string[]> = {};
  for (const t of active.tables) {
    map[t.table_name] = t.columns.map((c) => c.name);
  }
  return map;
}

export function getSchemaPromptText(sessionId?: string | null): string {
  const active = getActiveSchema(sessionId);
  const lines: string[] = [`PostgreSQL Database Schema (${active.database_name}):`];
  if (active.tables.length === 0) {
    lines.push('  (No public tables found in this database.)');
    return lines.join('\n');
  }
  for (const table of active.tables) {
    lines.push(`\nTable ${table.table_name} (${table.description}):`);
    for (const col of table.columns) {
      const flags: string[] = [];
      if (col.is_primary_key) flags.push('PK');
      if (col.is_foreign_key && col.references) flags.push(`FK -> ${col.references}`);
      if (!col.is_nullable) flags.push('NOT NULL');
      const flagStr = flags.length ? ` [${flags.join(', ')}]` : '';
      lines.push(`  - ${col.name}: ${col.data_type}${flagStr}`);
    }
  }
  lines.push('\nTable Relationships:');
  if (active.relationships.length === 0) {
    lines.push('  - None declared via foreign key constraints.');
  } else {
    for (const rel of active.relationships) {
      lines.push(`  - ${rel.from_table}.${rel.from_column} -> ${rel.to_table}.${rel.to_column} (${rel.relationship_type})`);
    }
  }
  return lines.join('\n');
}

function adaptPostgresSqlForSqlitePreview(pgSql: string): string {
  return pgSql
    .replace(/::\s*(?:numeric|integer|int|bigint|text|varchar|date|timestamp|float|double precision)\b/gi, '')
    .replace(/\bILIKE\b/gi, 'LIKE')
    .replace(/CURRENT_DATE\s*-\s*INTERVAL\s*'(\d+)\s+days?'/gi, "date('now', '-$1 days')")
    .replace(/NOW\(\)\s*-\s*INTERVAL\s*'(\d+)\s+days?'/gi, "datetime('now', '-$1 days')")
    .replace(/CURRENT_DATE\s*-\s*INTERVAL\s*'(\d+)\s+months?'/gi, "date('now', '-$1 months')")
    .replace(/DATE_TRUNC\s*\(\s*'month'\s*,\s*([^)]+)\)/gi, "strftime('%Y-%m', $1)")
    .replace(/DATE_TRUNC\s*\(\s*'year'\s*,\s*([^)]+)\)/gi, "strftime('%Y', $1)")
    .replace(/EXTRACT\s*\(\s*YEAR\s+FROM\s+([^)]+)\)/gi, "CAST(strftime('%Y', $1) AS INTEGER)")
    .replace(/EXTRACT\s*\(\s*MONTH\s+FROM\s+([^)]+)\)/gi, "CAST(strftime('%m', $1) AS INTEGER)")
    .replace(/\bis_active\s*=\s*TRUE\b/gi, 'is_active = 1')
    .replace(/\bis_active\s*=\s*FALSE\b/gi, 'is_active = 0');
}

export async function executeReadOnlySql(
  pgSql: string,
  maxRows = 200,
  sessionId?: string | null
): Promise<{ columns: string[]; rows: Record<string, unknown>[]; executionTimeMs: number }> {
  purgeExpiredCustomConnections();
  const ctx = sessionId ? customConnections.get(sessionId) : undefined;
  if (ctx) {
    ctx.last_accessed_ms = Date.now();
    const start = performance.now();
    const client = await ctx.pool.connect();
    try {
      await client.query('BEGIN TRANSACTION READ ONLY;');
      await client.query('SET LOCAL statement_timeout = 5000;');
      const res = await client.query(pgSql);
      await client.query('COMMIT;');
      const columns = res.fields.map((f) => f.name);
      const rows = (res.rows as Record<string, unknown>[]).slice(0, maxRows).map((row) => {
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(row)) {
          if (v instanceof Date) clean[k] = v.toISOString();
          else clean[k] = v;
        }
        return clean;
      });
      const executionTimeMs = Math.round((performance.now() - start) * 100) / 100;
      return { columns, rows, executionTimeMs };
    } catch (err) {
      await client.query('ROLLBACK;').catch(() => {});
      throw new Error(sanitizeConnectionError(err));
    } finally {
      client.release();
    }
  }

  const db = initPreviewDatabase();
  const executableSql = adaptPostgresSqlForSqlitePreview(pgSql);
  const start = performance.now();

  const stmt = db.prepare(executableSql);
  const rawRows = stmt.all() as Record<string, unknown>[];
  const limitedRows = rawRows.slice(0, maxRows).map((row) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      clean[k] = typeof v === 'number' && !Number.isInteger(v) ? Number(v.toFixed(4)) : v;
    }
    return clean;
  });
  const columns = limitedRows.length > 0 ? Object.keys(limitedRows[0]) : [];
  const executionTimeMs = Math.round((performance.now() - start) * 100) / 100;

  return { columns, rows: limitedRows, executionTimeMs };
}

export function checkPreviewDbReady(): boolean {
  try {
    const db = initPreviewDatabase();
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM customers').get() as { cnt: number };
    return row.cnt > 0;
  } catch {
    return false;
  }
}
