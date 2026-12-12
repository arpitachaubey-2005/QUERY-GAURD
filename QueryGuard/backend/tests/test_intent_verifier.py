"""Tests for IntentVerifier deterministic and semantic checks."""

from backend.database import db_manager
from backend.services.intent_verifier import IntentVerifier


def test_rejects_sql_counting_orders_when_intent_is_total_spending():
    verifier = IntentVerifier(llm_provider=None)
    schema_prompt = db_manager.get_schema_prompt_text()

    clarified_intent = 'Original question: "Show me the best customers". User clarification: Highest total spending.'
    wrong_sql = """
    SELECT c.full_name, COUNT(o.order_id) AS order_count
    FROM customers c
    JOIN orders o ON c.customer_id = o.customer_id
    GROUP BY c.customer_id, c.full_name
    ORDER BY order_count DESC
    LIMIT 10
    """

    result = verifier.verify(clarified_intent, wrong_sql, schema_prompt)
    assert result.is_match is False
    assert result.status == "FAILED"
    assert "SUM" in result.reason or "COUNT" in result.reason


def test_accepts_sql_summing_spending_when_intent_is_total_spending():
    verifier = IntentVerifier(llm_provider=None)
    schema_prompt = db_manager.get_schema_prompt_text()

    clarified_intent = 'Original question: "Show me the best customers". User clarification: Highest total spending.'
    correct_sql = """
    SELECT c.full_name, SUM(o.total_amount) AS total_spending
    FROM customers c
    JOIN orders o ON c.customer_id = o.customer_id
    WHERE o.status <> 'cancelled'
    GROUP BY c.customer_id, c.full_name
    ORDER BY total_spending DESC
    LIMIT 10
    """

    result = verifier.verify(clarified_intent, correct_sql, schema_prompt)
    assert result.is_match is True
    assert result.status == "VERIFIED"


def test_rejects_ascending_sort_for_top_query():
    verifier = IntentVerifier(llm_provider=None)
    schema_prompt = db_manager.get_schema_prompt_text()

    clarified_intent = "Top 5 products by total revenue"
    wrong_sort_sql = """
    SELECT p.product_name, SUM(oi.line_total) AS revenue
    FROM products p
    JOIN order_items oi ON p.product_id = oi.product_id
    GROUP BY p.product_id, p.product_name
    ORDER BY revenue ASC
    LIMIT 5
    """

    result = verifier.verify(clarified_intent, wrong_sort_sql, schema_prompt)
    assert result.is_match is False
    assert result.status == "FAILED"
