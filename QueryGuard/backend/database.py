"""PostgreSQL database connection, schema inspection, and read-only query executor."""

from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal
import time
from typing import Any, Dict, Iterator, List, Tuple

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from backend.config import get_settings
from backend.models.schemas import (
    ColumnSchema,
    RelationshipSchema,
    SchemaResponse,
    TableSchema,
)


# Canonical fallback schema metadata matching database/schema.sql.
# Used for fast schema grounding and offline unit testing when PostgreSQL is unavailable.
CANONICAL_SCHEMA_TABLES: List[TableSchema] = [
    TableSchema(
        table_name="customers",
        description="Registered e-commerce customers and their geographic/segment attributes.",
        columns=[
            ColumnSchema(name="customer_id", data_type="integer", is_nullable=False, is_primary_key=True),
            ColumnSchema(name="full_name", data_type="character varying", is_nullable=False),
            ColumnSchema(name="email", data_type="character varying", is_nullable=False),
            ColumnSchema(name="city", data_type="character varying", is_nullable=False),
            ColumnSchema(name="country", data_type="character varying", is_nullable=False),
            ColumnSchema(name="segment", data_type="character varying", is_nullable=False),
            ColumnSchema(name="created_at", data_type="timestamp without time zone", is_nullable=False),
        ],
    ),
    TableSchema(
        table_name="products",
        description="Catalog of products sold in the store with category, pricing, and inventory.",
        columns=[
            ColumnSchema(name="product_id", data_type="integer", is_nullable=False, is_primary_key=True),
            ColumnSchema(name="product_name", data_type="character varying", is_nullable=False),
            ColumnSchema(name="category", data_type="character varying", is_nullable=False),
            ColumnSchema(name="sku", data_type="character varying", is_nullable=False),
            ColumnSchema(name="unit_price", data_type="numeric", is_nullable=False),
            ColumnSchema(name="stock_quantity", data_type="integer", is_nullable=False),
            ColumnSchema(name="is_active", data_type="boolean", is_nullable=False),
            ColumnSchema(name="created_at", data_type="timestamp without time zone", is_nullable=False),
        ],
    ),
    TableSchema(
        table_name="orders",
        description="Customer purchase orders with timestamp, status, shipping city, and total amount.",
        columns=[
            ColumnSchema(name="order_id", data_type="integer", is_nullable=False, is_primary_key=True),
            ColumnSchema(
                name="customer_id",
                data_type="integer",
                is_nullable=False,
                is_foreign_key=True,
                references="customers.customer_id",
            ),
            ColumnSchema(name="order_date", data_type="timestamp without time zone", is_nullable=False),
            ColumnSchema(name="status", data_type="character varying", is_nullable=False),
            ColumnSchema(name="shipping_city", data_type="character varying", is_nullable=False),
            ColumnSchema(name="total_amount", data_type="numeric", is_nullable=False),
        ],
    ),
    TableSchema(
        table_name="order_items",
        description="Line items inside each order linking orders to products with quantity and discount.",
        columns=[
            ColumnSchema(name="order_item_id", data_type="integer", is_nullable=False, is_primary_key=True),
            ColumnSchema(
                name="order_id",
                data_type="integer",
                is_nullable=False,
                is_foreign_key=True,
                references="orders.order_id",
            ),
            ColumnSchema(
                name="product_id",
                data_type="integer",
                is_nullable=False,
                is_foreign_key=True,
                references="products.product_id",
            ),
            ColumnSchema(name="quantity", data_type="integer", is_nullable=False),
            ColumnSchema(name="unit_price", data_type="numeric", is_nullable=False),
            ColumnSchema(name="discount_percent", data_type="numeric", is_nullable=False),
            ColumnSchema(name="line_total", data_type="numeric", is_nullable=False),
        ],
    ),
]

CANONICAL_RELATIONSHIPS: List[RelationshipSchema] = [
    RelationshipSchema(
        from_table="orders",
        from_column="customer_id",
        to_table="customers",
        to_column="customer_id",
        relationship_type="many-to-one",
    ),
    RelationshipSchema(
        from_table="order_items",
        from_column="order_id",
        to_table="orders",
        to_column="order_id",
        relationship_type="many-to-one",
    ),
    RelationshipSchema(
        from_table="order_items",
        from_column="product_id",
        to_table="products",
        to_column="product_id",
        relationship_type="many-to-one",
    ),
]


class DatabaseError(Exception):
    """Sanitized database exception safe to surface to route handlers."""


class DatabaseManager:
    """Manages lazy PostgreSQL connection pooling and strict read-only query execution."""

    def __init__(self) -> None:
        self._pool: ConnectionPool | None = None

    def _build_conninfo(self) -> str:
        settings = get_settings()
        return (
            f"host={settings.db_host} "
            f"port={settings.db_port} "
            f"dbname={settings.db_name} "
            f"user={settings.db_user} "
            f"password={settings.db_password} "
            f"connect_timeout=5"
        )

    def _get_pool(self) -> ConnectionPool:
        if self._pool is None:
            self._pool = ConnectionPool(
                conninfo=self._build_conninfo(),
                min_size=1,
                max_size=5,
                open=False,
            )
            self._pool.open(wait=True, timeout=5.0)
        return self._pool

    def close(self) -> None:
        if self._pool is not None:
            self._pool.close()
            self._pool = None

    @contextmanager
    def _connection(self) -> Iterator[psycopg.Connection]:
        try:
            pool = self._get_pool()
            with pool.connection(timeout=5.0) as conn:
                yield conn
        except Exception as exc:
            raise DatabaseError(f"PostgreSQL connection failed: {exc}") from exc

    def check_connection(self) -> bool:
        """Return True if PostgreSQL responds to a lightweight read-only check."""
        try:
            with self._connection() as conn:
                with conn.cursor() as cur:
                    cur.execute("SELECT 1;")
                    cur.fetchone()
            return True
        except Exception:
            return False

    def get_schema_metadata(self) -> SchemaResponse:
        """Fetch live PostgreSQL schema metadata, falling back to canonical schema if DB is offline."""
        settings = get_settings()
        try:
            with self._connection() as conn:
                with conn.cursor(row_factory=dict_row) as cur:
                    cur.execute(
                        """
                        SELECT table_name, column_name, data_type, is_nullable
                        FROM information_schema.columns
                        WHERE table_schema = 'public'
                        ORDER BY table_name, ordinal_position;
                        """
                    )
                    col_rows = cur.fetchall()

                    cur.execute(
                        """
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
                        LEFT JOIN information_schema.constraint_column_usage AS ccu
                            ON ccu.constraint_name = tc.constraint_name
                           AND ccu.table_schema = tc.table_schema
                        WHERE tc.table_schema = 'public'
                          AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY');
                        """
                    )
                    constraint_rows = cur.fetchall()

            if not col_rows:
                return SchemaResponse(
                    database_name=settings.db_name,
                    tables=CANONICAL_SCHEMA_TABLES,
                    relationships=CANONICAL_RELATIONSHIPS,
                )

            pk_map = set()
            fk_map: Dict[Tuple[str, str], str] = {}
            relationships: List[RelationshipSchema] = []

            for row in constraint_rows:
                key = (row["table_name"], row["column_name"])
                if row["constraint_type"] == "PRIMARY KEY":
                    pk_map.add(key)
                elif row["constraint_type"] == "FOREIGN KEY" and row["foreign_table_name"]:
                    ref = f"{row['foreign_table_name']}.{row['foreign_column_name']}"
                    fk_map[key] = ref
                    relationships.append(
                        RelationshipSchema(
                            from_table=row["table_name"],
                            from_column=row["column_name"],
                            to_table=row["foreign_table_name"],
                            to_column=row["foreign_column_name"],
                            relationship_type="many-to-one",
                        )
                    )

            descriptions = {t.table_name: t.description for t in CANONICAL_SCHEMA_TABLES}
            grouped: Dict[str, List[ColumnSchema]] = {}
            for row in col_rows:
                tname = row["table_name"]
                cname = row["column_name"]
                grouped.setdefault(tname, []).append(
                    ColumnSchema(
                        name=cname,
                        data_type=row["data_type"],
                        is_nullable=(row["is_nullable"] == "YES"),
                        is_primary_key=(tname, cname) in pk_map,
                        is_foreign_key=(tname, cname) in fk_map,
                        references=fk_map.get((tname, cname)),
                    )
                )

            tables = [
                TableSchema(
                    table_name=tname,
                    description=descriptions.get(tname, "Database table."),
                    columns=cols,
                )
                for tname, cols in grouped.items()
            ]
            return SchemaResponse(
                database_name=settings.db_name,
                tables=tables,
                relationships=relationships or CANONICAL_RELATIONSHIPS,
            )
        except Exception:
            return SchemaResponse(
                database_name=settings.db_name,
                tables=CANONICAL_SCHEMA_TABLES,
                relationships=CANONICAL_RELATIONSHIPS,
            )

    def get_schema_dict(self) -> Dict[str, List[str]]:
        """Return {table_name: [column_names]} map for SQLGlot schema compatibility validation."""
        schema = self.get_schema_metadata()
        return {
            table.table_name: [col.name for col in table.columns]
            for table in schema.tables
        }

    def get_schema_prompt_text(self) -> str:
        """Render schema + relationships as concise DDL-like text for Gemini prompts."""
        schema = self.get_schema_metadata()
        lines: List[str] = ["PostgreSQL Database Schema:"]
        for table in schema.tables:
            lines.append(f"\nTable {table.table_name} ({table.description}):")
            for col in table.columns:
                flags = []
                if col.is_primary_key:
                    flags.append("PK")
                if col.is_foreign_key and col.references:
                    flags.append(f"FK -> {col.references}")
                if not col.is_nullable:
                    flags.append("NOT NULL")
                flag_str = f" [{', '.join(flags)}]" if flags else ""
                lines.append(f"  - {col.name}: {col.data_type}{flag_str}")

        lines.append("\nTable Relationships:")
        for rel in schema.relationships:
            lines.append(
                f"  - {rel.from_table}.{rel.from_column} -> {rel.to_table}.{rel.to_column} ({rel.relationship_type})"
            )
        return "\n".join(lines)

    @staticmethod
    def _serialize_value(value: Any) -> Any:
        if isinstance(value, Decimal):
            return float(value)
        if isinstance(value, (datetime, date)):
            return value.isoformat()
        return value

    def execute_readonly_query(self, sql: str) -> Tuple[List[str], List[Dict[str, Any]], float]:
        """
        Execute a pre-validated SELECT query inside a strict READ ONLY PostgreSQL transaction
        with statement_timeout protection.
        """
        settings = get_settings()
        timeout_ms = int(settings.sql_statement_timeout_ms)
        start_time = time.perf_counter()

        try:
            with self._connection() as conn:
                with conn.transaction():
                    with conn.cursor(row_factory=dict_row) as cur:
                        # Enforce read-only transaction and query timeout at the DB session level
                        cur.execute("SET LOCAL TRANSACTION READ ONLY;")
                        cur.execute(f"SET LOCAL statement_timeout = {timeout_ms};")
                        cur.execute(sql)
                        raw_rows = cur.fetchmany(settings.max_result_rows)
                        columns = [desc.name for desc in cur.description] if cur.description else []
                        serialized_rows = [
                            {k: self._serialize_value(v) for k, v in dict(row).items()}
                            for row in raw_rows
                        ]
            elapsed_ms = round((time.perf_counter() - start_time) * 1000, 2)
            return columns, serialized_rows, elapsed_ms
        except DatabaseError:
            raise
        except Exception as exc:
            raise DatabaseError(f"Query execution error: {exc}") from exc


db_manager = DatabaseManager()
