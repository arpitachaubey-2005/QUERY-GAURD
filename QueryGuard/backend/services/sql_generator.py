"""SQL Generator service calling the modular LLM provider with schema & clarification context."""

import re
from typing import Optional

from backend.models.schemas import IntentAnalysis, SQLGenerationResult
from backend.services.llm_provider import LLMProvider, get_default_llm_provider


SQL_GEN_SYSTEM_INSTRUCTION = """
You are QueryGuard's PostgreSQL SQL Generator.
Generate ONE safe, read-only PostgreSQL SELECT query (or WITH CTE + SELECT) that answers
the user's clarified question using ONLY the tables and columns in the provided schema.

Strict Rules:
1. Read-only ONLY: Never generate INSERT, UPDATE, DELETE, DROP, ALTER, TRUNCATE, CREATE, or multiple statements.
2. PostgreSQL dialect ONLY: Use standard PostgreSQL functions (e.g., CURRENT_DATE - INTERVAL '30 days', DATE_TRUNC, COALESCE, ROUND).
3. Exclude cancelled orders (`status <> 'cancelled'`) when calculating customer spending or product revenue unless the user specifically asks for cancelled orders.
4. Use exact column names from the schema (`full_name`, `product_name`, `total_amount`, `line_total`, `order_date`, etc.).
5. Include clear column aliases (e.g., AS total_spending, AS order_count) and sensible ORDER BY + LIMIT (<= 200).
6. Return ONLY valid JSON with:
   - sql: string (valid PostgreSQL SELECT statement, no markdown fences)
   - interpretation: 1-sentence statement of how the question was interpreted
   - explanation: 1-2 sentence beginner-friendly explanation of tables joined, filters, and aggregations
   - tables_used: list of table names used
""".strip()


class SQLGenerator:
    """Generates structured PostgreSQL queries from clarified natural-language intent."""

    def __init__(self, llm_provider: Optional[LLMProvider] = None) -> None:
        self._llm = llm_provider

    def _get_llm(self) -> LLMProvider:
        return self._llm if self._llm is not None else get_default_llm_provider()

    @staticmethod
    def _clean_sql(raw_sql: str) -> str:
        cleaned = raw_sql.strip()
        cleaned = re.sub(r"^```(?:sql)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
        return cleaned.strip().rstrip(";")

    def generate(
        self,
        clarified_question: str,
        intent: Optional[IntentAnalysis],
        schema_prompt: str,
        verification_feedback: Optional[str] = None,
    ) -> SQLGenerationResult:
        """Generate SQL + interpretation + explanation using the active LLM provider."""
        llm = self._get_llm()

        prompt_parts = [
            schema_prompt,
            f"\nClarified User Request: {clarified_question}",
        ]
        if intent is not None:
            prompt_parts.append(f"Extracted Intent Slots: {intent.model_dump_json()}")
        if verification_feedback:
            prompt_parts.append(
                "\nPREVIOUS ATTEMPT FAILED INTENT VERIFICATION. Fix this exact issue:\n"
                f"{verification_feedback}"
            )

        data = llm.generate_json(SQL_GEN_SYSTEM_INSTRUCTION, "\n".join(prompt_parts))
        raw_sql = str(data.get("sql") or "").strip()
        cleaned_sql = self._clean_sql(raw_sql)

        return SQLGenerationResult(
            sql=cleaned_sql,
            interpretation=str(data.get("interpretation") or clarified_question),
            explanation=str(data.get("explanation") or "Executes a read-only SELECT query against the e-commerce schema."),
            tables_used=[str(t) for t in (data.get("tables_used") or [])],
        )
