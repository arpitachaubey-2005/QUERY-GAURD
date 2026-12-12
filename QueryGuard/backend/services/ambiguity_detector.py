"""Ambiguity detection module identifying underspecified natural-language queries."""

import re
from typing import Dict, List, Optional

from backend.config import get_settings
from backend.models.schemas import AmbiguityResult, ClarificationOption, IntentAnalysis
from backend.services.llm_provider import LLMProvider, LLMServiceError, get_default_llm_provider


AMBIGUITY_SYSTEM_INSTRUCTION = """
You are the Ambiguity Detector for QueryGuard.
Decide whether the user's database question is genuinely ambiguous against the PROVIDED schema
and requires clarification BEFORE generating SQL.

Rules:
1. Do NOT flag clear, specific questions as ambiguous (e.g., "List all customers in Mumbai",
   "Show employees earning more than 50000", "Show total revenue by category", "Top 5 products by units sold").
2. Flag questions as ambiguous ONLY when a key ranking metric, threshold, or timeframe is missing
   (e.g., "best customers", "top products", "best employees", "recent orders", "top departments").
3. Base any clarification options strictly on columns and relationships visible in the provided schema.
4. Return ONLY valid JSON with:
   - is_ambiguous: boolean
   - ambiguity_type: string ("metric_undefined" | "timeframe_undefined" | "scope_unclear" | "none")
   - reason: short 1-sentence explanation
   - clarification_question: focused question string or null
   - options: list of 3 objects with {"id": "opt_1", "label": "...", "description": "..."}
""".strip()


class AmbiguityDetector:
    """Detects ambiguous expressions without over-clarifying well-specified questions."""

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
    def _has_explicit_metric(q: str, active_columns: Optional[List[str]] = None) -> bool:
        explicit_markers = (
            "by revenue",
            "by spending",
            "by total spending",
            "by spend",
            "by sales",
            "by order count",
            "by number of orders",
            "most orders",
            "by quantity",
            "units sold",
            "by units",
            "average order value",
            "avg order",
            "total_amount",
            "line_total",
            "highest price",
            "lowest price",
            "by salary",
            "highest salary",
            "by headcount",
            "earning more",
            "salary above",
            "stock",
        )
        if any(marker in q for marker in explicit_markers):
            return True
        if active_columns:
            for col in active_columns:
                if f"by {col.lower()}" in q or f"highest {col.lower()}" in q or f"lowest {col.lower()}" in q:
                    return True
        return False

    def _rule_based_check(
        self,
        question: str,
        schema_tables: List[str],
        schema_dict: Optional[Dict[str, List[str]]] = None,
    ) -> Optional[AmbiguityResult]:
        q = question.lower().strip()
        table_set = {t.lower() for t in schema_tables}
        all_cols = [col for cols in (schema_dict or {}).values() for col in cols]
        has_ecommerce = {"customers", "products", "orders"}.issubset(table_set) or not table_set

        if has_ecommerce:
            # 1. Ambiguous customer ranking
            if re.search(r"\b(best|top|most valuable|loyal|greatest)\s+customers?\b", q) and not self._has_explicit_metric(q, all_cols):
                return AmbiguityResult(
                    is_ambiguous=True,
                    ambiguity_type="metric_undefined",
                    reason='The phrase "best / valuable customers" can be measured by revenue, order frequency, or average basket size.',
                    clarification_question="What do you mean by best customers?",
                    options=[
                        ClarificationOption(
                            id="cust_spending",
                            label="Highest total spending",
                            description="Rank customers by sum of their order totals (excluding cancelled orders).",
                        ),
                        ClarificationOption(
                            id="cust_orders",
                            label="Most orders placed",
                            description="Rank customers by total number of orders placed.",
                        ),
                        ClarificationOption(
                            id="cust_aov",
                            label="Highest average order value",
                            description="Rank customers by average spending per order.",
                        ),
                    ],
                )

            # 2. Ambiguous product ranking
            if re.search(
                r"\b(top|best|highest[- ]performing|best[- ]selling|popular|most popular)\s+products?\b",
                q,
            ) and not self._has_explicit_metric(q, all_cols):
                return AmbiguityResult(
                    is_ambiguous=True,
                    ambiguity_type="metric_undefined",
                    reason='Product performance can mean highest revenue earned, most units sold, or most frequent appearances in orders.',
                    clarification_question="How should product performance be measured?",
                    options=[
                        ClarificationOption(
                            id="prod_revenue",
                            label="Highest total revenue",
                            description="Rank products by sum of line_total revenue.",
                        ),
                        ClarificationOption(
                            id="prod_units",
                            label="Most units sold (quantity)",
                            description="Rank products by total quantity sold across orders.",
                        ),
                        ClarificationOption(
                            id="prod_orders",
                            label="Most orders containing the product",
                            description="Rank products by number of distinct orders.",
                        ),
                    ],
                )

            # 3. Ambiguous category ranking
            if re.search(r"\b(top|best|popular|highest[- ]performing)\s+categor(?:y|ies)\b", q) and not self._has_explicit_metric(q, all_cols):
                return AmbiguityResult(
                    is_ambiguous=True,
                    ambiguity_type="metric_undefined",
                    reason="Category ranking depends on whether you care about revenue or unit volume.",
                    clarification_question="How should product categories be ranked?",
                    options=[
                        ClarificationOption(
                            id="cat_revenue",
                            label="Highest total revenue",
                            description="Sum line_total per product category.",
                        ),
                        ClarificationOption(
                            id="cat_units",
                            label="Most units sold",
                            description="Sum quantity sold per product category.",
                        ),
                        ClarificationOption(
                            id="cat_orders",
                            label="Most orders",
                            description="Count distinct orders per product category.",
                        ),
                    ],
                )

            # 4. Ambiguous recency ("recent orders", "latest sales") without count or date range
            has_time_or_limit = bool(
                re.search(r"\b(\d+|last\s+week|last\s+month|today|yesterday|20\d{2}|january|february|march|april|may|june|july|august|september|october|november|december)\b", q)
            )
            if re.search(r"\b(recent|latest|newest)\s+(orders?|sales|purchases)\b", q) and not has_time_or_limit:
                return AmbiguityResult(
                    is_ambiguous=True,
                    ambiguity_type="timeframe_undefined",
                    reason='"Recent orders" does not specify a date window or row limit.',
                    clarification_question="Which timeframe or limit defines recent orders?",
                    options=[
                        ClarificationOption(
                            id="recent_30d",
                            label="Orders from the last 30 days",
                            description="Filter orders placed within the past 30 days.",
                        ),
                        ClarificationOption(
                            id="recent_7d",
                            label="Orders from the last 7 days",
                            description="Filter orders placed within the past 7 days.",
                        ),
                        ClarificationOption(
                            id="recent_10",
                            label="Most recent 10 orders overall",
                            description="Sort all orders newest-first and return the top 10.",
                        ),
                    ],
                )

        # Generic dynamic ambiguity rule for any custom schema (when LLM is unavailable or as fast guard)
        if not self._has_explicit_metric(q, all_cols):
            for table in schema_tables:
                t_lower = table.lower()
                singular = t_lower[:-3] + "y" if t_lower.endswith("ies") else t_lower.rstrip("s")
                if re.search(
                    rf"\b(best|top|highest[- ]performing|most valuable|popular)\s+(?:\d+\s+)?(?:{re.escape(t_lower)}|{re.escape(singular)})\b",
                    q,
                ):
                    return AmbiguityResult(
                        is_ambiguous=True,
                        ambiguity_type="metric_undefined",
                        reason=f'The ranking criterion for "{table}" is not specified.',
                        clarification_question=f"How should {table} be ranked?",
                        options=[
                            ClarificationOption(
                                id="custom_numeric_desc",
                                label="By highest numeric value / amount",
                                description=f"Rank {table} by the primary numeric column in descending order.",
                            ),
                            ClarificationOption(
                                id="custom_count_desc",
                                label="By highest related record count",
                                description=f"Rank {table} by number of linked records.",
                            ),
                            ClarificationOption(
                                id="custom_recent",
                                label="Most recent entries",
                                description=f"Sort {table} by most recent date or ID.",
                            ),
                        ],
                    )

        return None

    def detect(
        self,
        question: str,
        intent: IntentAnalysis,
        schema_prompt: str,
        schema_dict: Optional[Dict[str, List[str]]] = None,
    ) -> AmbiguityResult:
        """Return whether clarification is needed along with focused options."""
        schema_tables = list(schema_dict.keys()) if schema_dict else self._extract_tables_from_prompt(schema_prompt)
        rule_hit = self._rule_based_check(question, schema_tables=schema_tables, schema_dict=schema_dict)
        if rule_hit is not None:
            return rule_hit

        # If question already has clear metric & no missing info, skip unnecessary LLM clarification call
        if intent.metrics and not intent.missing_information:
            return AmbiguityResult(is_ambiguous=False)

        llm = self._get_llm()
        if llm is None:
            return AmbiguityResult(is_ambiguous=False)

        prompt = (
            f"{schema_prompt}\n\n"
            f"User Question: {question}\n"
            f"Extracted Intent: {intent.model_dump_json()}"
        )
        try:
            data = llm.generate_json(AMBIGUITY_SYSTEM_INSTRUCTION, prompt)
            is_amb = bool(data.get("is_ambiguous", False))
            if not is_amb:
                return AmbiguityResult(is_ambiguous=False)

            raw_options: List[ClarificationOption] = []
            for idx, item in enumerate(data.get("options") or [], start=1):
                if isinstance(item, dict) and item.get("label"):
                    raw_options.append(
                        ClarificationOption(
                            id=str(item.get("id") or f"opt_{idx}"),
                            label=str(item["label"]),
                            description=str(item.get("description") or ""),
                        )
                    )
            if not raw_options:
                return AmbiguityResult(is_ambiguous=False)

            return AmbiguityResult(
                is_ambiguous=True,
                ambiguity_type=str(data.get("ambiguity_type") or "scope_unclear"),
                reason=str(data.get("reason") or "Multiple interpretations exist for this question."),
                clarification_question=str(
                    data.get("clarification_question") or "Please clarify what you want to measure:"
                ),
                options=raw_options[:4],
            )
        except LLMServiceError:
            return AmbiguityResult(is_ambiguous=False)
