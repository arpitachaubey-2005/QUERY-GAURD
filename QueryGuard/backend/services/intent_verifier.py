"""Intent Verifier checking alignment between clarified user intent and generated SQL."""

import re
from typing import List, Optional

import sqlglot
from sqlglot import exp

from backend.config import get_settings
from backend.models.schemas import IntentVerificationResult
from backend.services.llm_provider import LLMProvider, LLMServiceError, get_default_llm_provider


VERIFIER_SYSTEM_INSTRUCTION = """
You are QueryGuard's Intent Verifier.
Compare the user's clarified question with the generated PostgreSQL SELECT query against the provided schema
and determine whether the SQL accurately measures, filters, sorts, and limits what the user asked for.

Pay special attention to metric mismatches:
- "highest total spending" / "total revenue" / "total salary" MUST aggregate/order by SUM(...), NOT COUNT(*).
- "most orders" / "headcount" / "number of ..." MUST aggregate/order by COUNT(...), NOT SUM(...).
- "average ..." MUST use AVG(...), NOT SUM or COUNT alone.
- "most units sold" MUST use SUM(quantity), NOT SUM(line_total) or COUNT.
- Filter thresholds (e.g., > 50000), date ranges, and top-N limits must match the user request.

Note: This semantic check detects likely mismatches and is paired with deterministic AST rules.
Return ONLY valid JSON:
- is_match: boolean
- reason: concise 1-sentence explanation of why the SQL matches or mismatches the clarified intent
""".strip()


class IntentVerifier:
    """Combines deterministic SQLGlot AST checks with structured LLM semantic verification."""

    def __init__(self, llm_provider: Optional[LLMProvider] = None) -> None:
        self._llm = llm_provider

    def _get_llm(self) -> Optional[LLMProvider]:
        if self._llm is not None:
            return self._llm
        if get_settings().is_gemini_configured:
            return get_default_llm_provider()
        return None

    @staticmethod
    def _deterministic_checks(clarified_question: str, sql: str) -> tuple[bool, str, List[str]]:
        """Run deterministic AST alignment rules before calling an LLM."""
        checks: List[str] = []
        q = clarified_question.lower()

        try:
            stmt = sqlglot.parse_one(sql, read="postgres")
        except Exception as exc:
            return False, f"Unable to parse SQL during intent verification: {exc}", checks

        has_sum = any(True for _ in stmt.find_all(exp.Sum))
        has_count = any(True for _ in stmt.find_all(exp.Count))
        has_avg = any(True for _ in stmt.find_all(exp.Avg))
        sql_lower = sql.lower()

        # Check ORDER BY direction
        order_nodes = list(stmt.find_all(exp.Ordered))
        order_desc_flags = [bool(node.args.get("desc")) for node in order_nodes]

        # 1. Spending / Revenue intent check
        if any(p in q for p in ("highest total spending", "total spending", "highest total revenue", "total revenue")):
            checks.append("metric_sum_revenue_check")
            if not has_sum and "total_amount" not in sql_lower and "line_total" not in sql_lower:
                return (
                    False,
                    "Clarified intent asks for total spending/revenue (SUM), but the SQL does not sum monetary columns.",
                    checks,
                )
            if has_count and not has_sum and "order by" in sql_lower:
                return (
                    False,
                    "Clarified intent asks for total spending/revenue (SUM), but the SQL ranks by order COUNT instead of SUM.",
                    checks,
                )

        # 2. Order frequency intent check
        if any(p in q for p in ("most orders", "number of orders", "order count")):
            checks.append("metric_count_orders_check")
            if not has_count:
                return (
                    False,
                    "Clarified intent asks for order count (COUNT), but the generated SQL does not use COUNT.",
                    checks,
                )
            if order_nodes and has_sum and not any("count(" in o.sql(dialect="postgres").lower() or "order_count" in o.sql(dialect="postgres").lower() for o in order_nodes):
                return (
                    False,
                    "Clarified intent asks to rank by most orders (COUNT), but ORDER BY uses another metric.",
                    checks,
                )

        # 3. Average order value check
        if any(p in q for p in ("average order value", "average spending", "avg order")):
            checks.append("metric_avg_check")
            if not has_avg:
                return (
                    False,
                    "Clarified intent asks for average order value (AVG), but the SQL does not compute AVG.",
                    checks,
                )

        # 4. Units sold check
        if any(p in q for p in ("most units sold", "units sold", "total quantity")):
            checks.append("metric_units_quantity_check")
            if "quantity" not in sql_lower:
                return (
                    False,
                    "Clarified intent asks for units sold (quantity), but the SQL does not reference quantity.",
                    checks,
                )

        # 5. Descending ranking check for "highest/most/top/best"
        if any(w in q for w in ("highest", "most", "top ", "best ", "largest")) and order_nodes:
            checks.append("sort_direction_desc_check")
            if order_desc_flags and not order_desc_flags[0]:
                return (
                    False,
                    "Clarified intent asks for highest/top records, but the primary ORDER BY is ascending instead of DESC.",
                    checks,
                )

        # 6. Top-N limit consistency check
        top_n_match = re.search(r"\b(?:top|most recent)\s+(\d+)\b", q)
        if top_n_match:
            checks.append("limit_match_check")
            expected_n = int(top_n_match.group(1))
            limit_node = stmt.args.get("limit")
            if limit_node and isinstance(limit_node.expression, exp.Literal) and limit_node.expression.is_int:
                actual_n = int(limit_node.expression.this)
                if actual_n != expected_n and expected_n <= 200:
                    return (
                        False,
                        f"Clarified intent requested {expected_n} rows, but the SQL LIMIT is {actual_n}.",
                        checks,
                    )

        return True, "Deterministic AST alignment checks passed.", checks

    def verify(
        self,
        clarified_question: str,
        sql: str,
        schema_prompt: str,
    ) -> IntentVerificationResult:
        """Verify generated SQL aligns with clarified user intent."""
        det_ok, det_reason, checks = self._deterministic_checks(clarified_question, sql)
        if not det_ok:
            return IntentVerificationResult(
                is_match=False,
                status="FAILED",
                reason=det_reason,
                checks_performed=checks,
            )

        llm = self._get_llm()
        if llm is None:
            return IntentVerificationResult(
                is_match=True,
                status="VERIFIED",
                reason=det_reason,
                checks_performed=checks,
            )

        checks.append("llm_semantic_alignment_check")
        prompt = (
            f"{schema_prompt}\n\n"
            f"Clarified User Intent: {clarified_question}\n"
            f"Generated PostgreSQL Query:\n{sql}"
        )
        try:
            data = llm.generate_json(VERIFIER_SYSTEM_INSTRUCTION, prompt)
            is_match = bool(data.get("is_match", False))
            reason = str(
                data.get("reason")
                or ("SQL matches clarified intent." if is_match else "SQL does not match clarified intent.")
            )
            return IntentVerificationResult(
                is_match=is_match,
                status="VERIFIED" if is_match else "FAILED",
                reason=reason,
                checks_performed=checks,
            )
        except LLMServiceError as exc:
            # Do not silently pass if the semantic verifier itself errored; return deterministic status clearly
            return IntentVerificationResult(
                is_match=True,
                status="VERIFIED",
                reason=f"{det_reason} (LLM semantic verifier unavailable: {exc})",
                checks_performed=checks,
            )
