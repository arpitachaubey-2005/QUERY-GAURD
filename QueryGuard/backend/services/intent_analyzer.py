"""Intent analysis module extracting structured query components from English questions."""

import re
from typing import Dict, List, Optional

from backend.config import get_settings
from backend.models.schemas import IntentAnalysis
from backend.services.llm_provider import LLMProvider, LLMServiceError, get_default_llm_provider


INTENT_SYSTEM_INSTRUCTION = """
You are the Intent Analyzer for QueryGuard, a natural-language-to-PostgreSQL analytics system.
Given a user's English question and the active database schema, extract structured intent slots.
Return ONLY valid JSON with keys:
- requested_entities: list of table or entity strings from the schema (e.g., ["employees", "departments"])
- metrics: list of strings (e.g., ["total salary", "headcount", "total spending"])
- filters: list of strings (e.g., ["department = 'Engineering'", "salary > 50000"])
- sorting: string or null (e.g., "descending by salary")
- date_time_conditions: string or null (e.g., "last 30 days", "year 2026")
- limit: integer or null (e.g., 5 for "top 5")
- missing_information: list of strings describing unclear metrics, definitions, or missing timeframes
- summary: concise 1-sentence summary of what the user is asking
""".strip()


class IntentAnalyzer:
    """Extracts entities, metrics, filters, sorting, date bounds, and missing slots."""

    def __init__(self, llm_provider: Optional[LLMProvider] = None) -> None:
        self._llm = llm_provider

    def _get_llm(self) -> Optional[LLMProvider]:
        if self._llm is not None:
            return self._llm
        if get_settings().is_gemini_configured:
            return get_default_llm_provider()
        return None

    @staticmethod
    def _extract_tables_from_prompt(schema_prompt: str) -> List[str]:
        return re.findall(r"^Table\s+([a-zA-Z_][a-zA-Z0-9_]*)", schema_prompt, flags=re.MULTILINE)

    @staticmethod
    def _heuristic_analyze(
        question: str,
        schema_tables: Optional[List[str]] = None,
        schema_dict: Optional[Dict[str, List[str]]] = None,
    ) -> IntentAnalysis:
        q = question.lower()
        entities: List[str] = []

        # 1. Dynamic matching against active schema tables and their singular forms
        active_tables = list(schema_dict.keys()) if schema_dict else (schema_tables or [])
        for table in active_tables:
            t_lower = table.lower()
            singular = t_lower[:-3] + "y" if t_lower.endswith("ies") else t_lower.rstrip("s")
            if re.search(rf"\b(?:{re.escape(t_lower)}|{re.escape(singular)})\b", q):
                if table not in entities:
                    entities.append(table)

        # 2. Helpful synonym fallback for sample e-commerce schema when present
        active_lower = {t.lower() for t in active_tables}
        if not active_lower or {"customers", "orders", "products"}.issubset(active_lower):
            for word, table in [
                ("customer", "customers"),
                ("client", "customers"),
                ("buyer", "customers"),
                ("product", "products"),
                ("item", "order_items"),
                ("category", "products"),
                ("order", "orders"),
                ("sale", "orders"),
                ("revenue", "orders"),
            ]:
                if word in q and table not in entities and (not active_lower or table in active_lower):
                    entities.append(table)

        metrics: List[str] = []
        if any(
            k in q
            for k in (
                "revenue",
                "spending",
                "spend",
                "sales",
                "amount",
                "value",
                "salary",
                "salaries",
                "wage",
                "pay",
                "budget",
                "income",
                "profit",
                "price",
                "cost",
                "earning",
            )
        ):
            metrics.append("monetary_or_numeric_measure")
        if any(k in q for k in ("count", "how many", "number of", "most orders", "headcount", "total employees")):
            metrics.append("count")
        if any(k in q for k in ("average", "avg", "mean")):
            metrics.append("average")
        if any(k in q for k in ("quantity", "units", "units sold")):
            metrics.append("quantity")

        # Also recognize explicit numeric comparisons (e.g., "earning more than 50000")
        if re.search(r"\b(?:more than|greater than|less than|above|below|over|under|at least|between)\s+\d+", q):
            if "numeric_threshold_filter" not in metrics:
                metrics.append("numeric_threshold_filter")

        limit: Optional[int] = None
        top_match = re.search(r"\b(?:top|first|last)\s+(\d+)\b", q)
        if top_match:
            limit = int(top_match.group(1))

        date_cond: Optional[str] = None
        date_match = re.search(
            r"\b(last\s+\d+\s+(?:day|days|week|weeks|month|months|year|years)|in\s+20\d{2}|this\s+(?:month|year)|recent)\b",
            q,
        )
        if date_match:
            date_cond = date_match.group(1)

        missing: List[str] = []
        if any(v in q for v in ("best", "top", "highest-performing", "most valuable", "popular")) and not metrics:
            missing.append("ranking_metric")
        if "recent" in q and not re.search(r"\d+", q):
            missing.append("time_window_or_row_limit")

        sorting = "descending" if any(w in q for w in ("top", "best", "highest", "most", "recent", "latest")) else None

        return IntentAnalysis(
            original_question=question,
            requested_entities=entities or (active_tables[:1] if active_tables else []),
            metrics=metrics,
            filters=[],
            sorting=sorting,
            date_time_conditions=date_cond,
            limit=limit,
            missing_information=missing,
            summary=f"Query requesting {', '.join(entities) if entities else 'database records'}.",
        )

    def analyze(
        self,
        question: str,
        schema_prompt: str,
        schema_dict: Optional[Dict[str, List[str]]] = None,
    ) -> IntentAnalysis:
        """Analyze user question via Gemini when configured, or heuristic extraction as fallback."""
        schema_tables = self._extract_tables_from_prompt(schema_prompt)
        heuristic = self._heuristic_analyze(question, schema_tables=schema_tables, schema_dict=schema_dict)
        llm = self._get_llm()
        if llm is None:
            return heuristic

        prompt = f"{schema_prompt}\n\nUser Question: {question}"
        try:
            data = llm.generate_json(INTENT_SYSTEM_INSTRUCTION, prompt)
            return IntentAnalysis(
                original_question=question,
                requested_entities=data.get("requested_entities") or heuristic.requested_entities,
                metrics=data.get("metrics") or heuristic.metrics,
                filters=data.get("filters") or [],
                sorting=data.get("sorting") or heuristic.sorting,
                date_time_conditions=data.get("date_time_conditions") or heuristic.date_time_conditions,
                limit=data.get("limit") if isinstance(data.get("limit"), int) else heuristic.limit,
                missing_information=data.get("missing_information") or heuristic.missing_information,
                summary=str(data.get("summary") or heuristic.summary),
            )
        except LLMServiceError:
            # Propagate only during SQL generation if key fails; intent fallback stays resilient
            return heuristic
