"""Tests for SQLGlot AST validation, schema checking, and write-query rejection."""

import pytest

from backend.database import db_manager
from backend.services.sql_validator import SQLValidator


@pytest.fixture
def validator() -> SQLValidator:
    return SQLValidator(max_rows=200)


@pytest.fixture
def schema_dict():
    return db_manager.get_schema_dict()


def test_allows_valid_join_and_aggregation_select(validator: SQLValidator, schema_dict):
    sql = """
    SELECT c.full_name, SUM(o.total_amount) AS total_spending
    FROM customers c
    JOIN orders o ON c.customer_id = o.customer_id
    WHERE o.status <> 'cancelled'
    GROUP BY c.customer_id, c.full_name
    ORDER BY total_spending DESC
    LIMIT 10
    """
    result = validator.validate(sql, schema_dict)
    assert result.is_valid is True
    assert result.status == "PASSED"
    assert "customers" in result.referenced_tables
    assert "orders" in result.referenced_tables


def test_allows_read_only_cte_and_date_filter(validator: SQLValidator, schema_dict):
    sql = """
    WITH recent_orders AS (
        SELECT order_id, customer_id, total_amount
        FROM orders
        WHERE order_date >= CURRENT_DATE - INTERVAL '30 days'
    )
    SELECT c.full_name, COUNT(r.order_id) AS order_count
    FROM customers c
    JOIN recent_orders r ON c.customer_id = r.customer_id
    GROUP BY c.customer_id, c.full_name
    """
    result = validator.validate(sql, schema_dict)
    assert result.is_valid is True
    assert result.status == "PASSED"
    assert "LIMIT 200" in (result.sanitized_sql or "").upper()


@pytest.mark.parametrize(
    "unsafe_sql",
    [
        "INSERT INTO customers (full_name, email, city, segment) VALUES ('X', 'x@e.com', 'Delhi', 'Retail')",
        "UPDATE products SET unit_price = 1.00 WHERE product_id = 1",
        "DELETE FROM orders WHERE order_id = 1",
        "DROP TABLE customers",
        "ALTER TABLE orders ADD COLUMN hack TEXT",
        "TRUNCATE TABLE order_items",
        "CREATE TABLE evil (id INT)",
        "SELECT * FROM customers; DROP TABLE orders;",
        "SELECT * INTO temp_copy FROM customers",
        "SELECT pg_sleep(10)",
        "SELECT * FROM pg_catalog.pg_tables",
    ],
)
def test_rejects_unsafe_write_and_stacked_queries(
    validator: SQLValidator, schema_dict, unsafe_sql: str
):
    result = validator.validate(unsafe_sql, schema_dict)
    assert result.is_valid is False
    assert result.status == "REJECTED"
    assert len(result.errors) >= 1


def test_rejects_invalid_sql_syntax(validator: SQLValidator, schema_dict):
    result = validator.validate("SELEC *** FORM customers WHER", schema_dict)
    assert result.is_valid is False
    assert result.status == "REJECTED"


def test_rejects_unknown_table(validator: SQLValidator, schema_dict):
    result = validator.validate("SELECT * FROM payments", schema_dict)
    assert result.is_valid is False
    assert result.status == "REJECTED"
    assert any("payments" in err.lower() for err in result.errors)


def test_rejects_unknown_column(validator: SQLValidator, schema_dict):
    result = validator.validate("SELECT c.phone_number FROM customers c", schema_dict)
    assert result.is_valid is False
    assert result.status == "REJECTED"
    assert any("phone_number" in err.lower() for err in result.errors)
