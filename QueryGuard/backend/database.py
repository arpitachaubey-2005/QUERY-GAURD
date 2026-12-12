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
        descriptions = {t.table_name: t.description for t in CANONICAL_SCHEMA_TABLES}
        try:
            from backend.services.schema_inspector import schema_inspector

            with self._connection() as conn:
                schema = schema_inspector.inspect_connection(
                    conn,
                    database_name=settings.db_name,
                    mode="sample",
                    default_descriptions=descriptions,
                )

            if not schema.tables:
                return SchemaResponse(
                    database_name=settings.db_name,
                    mode="sample",
                    tables=CANONICAL_SCHEMA_TABLES,
                    relationships=CANONICAL_RELATIONSHIPS,
                )

            return SchemaResponse(
                database_name=schema.database_name,
                mode="sample",
                tables=schema.tables,
                relationships=schema.relationships or CANONICAL_RELATIONSHIPS,
            )
        except Exception:
            return SchemaResponse(
                database_name=settings.db_name,
                mode="sample",
                tables=CANONICAL_SCHEMA_TABLES,
                relationships=CANONICAL_RELATIONSHIPS,
            )

    def get_schema_dict(self) -> Dict[str, List[str]]:
        """Return {table_name: [column_names]} map for SQLGlot schema compatibility validation."""
        from backend.services.schema_inspector import schema_inspector

        return schema_inspector.to_schema_dict(self.get_schema_metadata())

    def get_schema_prompt_text(self) -> str:
        """Render schema + relationships as concise DDL-like text for Gemini prompts."""
        from backend.services.schema_inspector import schema_inspector

        return schema_inspector.to_schema_prompt_text(self.get_schema_metadata())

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
