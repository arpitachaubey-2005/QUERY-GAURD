"""End-to-end FastAPI pipeline tests using dependency-injected fake LLM and DB stubs."""

from typing import Any, Dict, Optional
from fastapi.testclient import TestClient

from backend.main import app
from backend.routes import query_routes
from backend.services.llm_provider import LLMProvider


class FakeLLMProvider(LLMProvider):
    """Deterministic test double simulating Gemini JSON responses."""

    def __init__(self, first_sql: str, regenerated_sql: Optional[str] = None) -> None:
        self.first_sql = first_sql
        self.regenerated_sql = regenerated_sql
        self.gen_calls = 0

    def generate_json(
        self,
        system_instruction: str,
        user_prompt: str,
        schema_hint: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        if "SQL Generator" in system_instruction:
            self.gen_calls += 1
            sql = self.first_sql
            if self.gen_calls > 1 and self.regenerated_sql:
                sql = self.regenerated_sql
            return {
                "sql": sql,
                "interpretation": "Test interpretation",
                "explanation": "Test explanation",
                "tables_used": ["customers", "orders"],
            }
        if "Intent Verifier" in system_instruction:
            return {"is_match": True, "reason": "Matches clarified intent."}
        if "Ambiguity Detector" in system_instruction:
            return {"is_ambiguous": False}
        return {"summary": "Test intent"}


def test_empty_and_short_input_rejected():
    client = TestClient(app)
    res_empty = client.post("/query", json={"question": "   "})
    assert res_empty.status_code == 422

    res_short = client.post("/query", json={"question": "hi"})
    assert res_short.status_code == 422


def test_full_clarification_and_regeneration_flow(monkeypatch):
    fake_llm = FakeLLMProvider(
        # Attempt 1: wrongly uses COUNT instead of SUM for "highest total spending"
        first_sql=(
            "SELECT c.full_name, COUNT(o.order_id) AS metric "
            "FROM customers c JOIN orders o ON c.customer_id = o.customer_id "
            "GROUP BY c.customer_id, c.full_name ORDER BY metric DESC LIMIT 5"
        ),
        # Attempt 2 (after IntentVerifier feedback): correctly uses SUM
        regenerated_sql=(
            "SELECT c.full_name, SUM(o.total_amount) AS total_spending "
            "FROM customers c JOIN orders o ON c.customer_id = o.customer_id "
            "WHERE o.status <> 'cancelled' "
            "GROUP BY c.customer_id, c.full_name ORDER BY total_spending DESC LIMIT 5"
        ),
    )

    monkeypatch.setattr(query_routes.sql_generator, "_llm", fake_llm)
    monkeypatch.setattr(query_routes.intent_verifier, "_llm", fake_llm)
    monkeypatch.setattr(
        query_routes.db_manager,
        "execute_readonly_query",
        lambda _sql: (["full_name", "total_spending"], [{"full_name": "Aarav Sharma", "total_spending": 4653.48}], 4.2),
    )

    client = TestClient(app)

    # Step 1: Ambiguous question returns clarification prompt
    q_res = client.post("/query", json={"question": "Show me the best customers"})
    assert q_res.status_code == 200
    q_data = q_res.json()
    assert q_data["status"] == "needs_clarification"

    # Step 2: Select "Highest total spending" -> catches wrong COUNT SQL -> regenerates SUM SQL -> succeeds
    c_res = client.post(
        "/clarify",
        json={
            "session_id": q_data["session_id"],
            "clarification_id": q_data["clarification_id"],
            "selected_option_id": "cust_spending",
        },
    )
    assert c_res.status_code == 200
    c_data = c_res.json()
    assert c_data["status"] == "success"
    assert c_data["regenerated"] is True
    assert c_data["validation_status"] == "PASSED"
    assert c_data["verification_status"] == "VERIFIED"
    assert c_data["row_count"] == 1


def test_execute_endpoint_rejects_write_sql():
    client = TestClient(app)
    res = client.post(
        "/execute",
        json={"sql": "DELETE FROM customers", "clarified_intent": "Delete all customers"},
    )
    assert res.status_code == 200
    data = res.json()
    assert data["status"] == "rejected"
    assert data["validation_status"] == "REJECTED"
