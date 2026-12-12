import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
  tables: TableSchema[];
  relationships: RelationshipSchema[];
}

export const SCHEMA_METADATA: SchemaResponse = {
  database_name: 'queryguard_db (Preview Mirror)',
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

  // Extract INSERT statements from the canonical PostgreSQL seed.sql so preview data matches 1:1
  const insertMatches = rawSeed.match(/INSERT INTO[\s\S]*?;/gi) ?? [];
  for (const stmt of insertMatches) {
    const normalizedStmt = stmt
      .replace(/\bTRUE\b/g, '1')
      .replace(/\bFALSE\b/g, '0');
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

  // Enforce strict read-only mode on the preview SQLite engine
  db.exec('PRAGMA query_only = ON;');
  dbInstance = db;
  return db;
}

export function getSchemaDict(): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  for (const t of SCHEMA_METADATA.tables) {
    map[t.table_name] = t.columns.map((c) => c.name);
  }
  return map;
}

export function getSchemaPromptText(): string {
  const lines: string[] = ['PostgreSQL Database Schema:'];
  for (const table of SCHEMA_METADATA.tables) {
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
  for (const rel of SCHEMA_METADATA.relationships) {
    lines.push(`  - ${rel.from_table}.${rel.from_column} -> ${rel.to_table}.${rel.to_column} (${rel.relationship_type})`);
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

export function executeReadOnlySql(
  pgSql: string,
  maxRows = 200
): { columns: string[]; rows: Record<string, unknown>[]; executionTimeMs: number } {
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
