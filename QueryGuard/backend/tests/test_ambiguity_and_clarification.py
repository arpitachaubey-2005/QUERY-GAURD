"""Tests for IntentAnalyzer, AmbiguityDetector, and ClarificationManager."""

import pytest

from backend.database import db_manager
from backend.models.schemas import ClarifyRequest
from backend.services.ambiguity_detector import AmbiguityDetector
from backend.services.clarification_manager import ClarificationError, ClarificationManager
from backend.services.intent_analyzer import IntentAnalyzer


@pytest.fixture
def schema_prompt() -> str:
    return db_manager.get_schema_prompt_text()


def test_detects_ambiguous_best_customers(schema_prompt: str):
    analyzer = IntentAnalyzer(llm_provider=None)
    detector = AmbiguityDetector(llm_provider=None)

    question = "Show me the best customers"
    intent = analyzer.analyze(question, schema_prompt)
    ambiguity = detector.detect(question, intent, schema_prompt)

    assert ambiguity.is_ambiguous is True
    assert ambiguity.clarification_question is not None
    assert len(ambiguity.options) >= 3


def test_detects_ambiguous_recent_orders(schema_prompt: str):
    analyzer = IntentAnalyzer(llm_provider=None)
    detector = AmbiguityDetector(llm_provider=None)

    question = "Show recent orders"
    intent = analyzer.analyze(question, schema_prompt)
    ambiguity = detector.detect(question, intent, schema_prompt)

    assert ambiguity.is_ambiguous is True
    assert ambiguity.ambiguity_type == "timeframe_undefined"


def test_clear_question_bypasses_clarification(schema_prompt: str):
    analyzer = IntentAnalyzer(llm_provider=None)
    detector = AmbiguityDetector(llm_provider=None)

    question = "List top 5 customers by total spending in 2026"
    intent = analyzer.analyze(question, schema_prompt)
    ambiguity = detector.detect(question, intent, schema_prompt)

    assert ambiguity.is_ambiguous is False


def test_clarification_manager_preserves_original_question(schema_prompt: str):
    analyzer = IntentAnalyzer(llm_provider=None)
    detector = AmbiguityDetector(llm_provider=None)
    manager = ClarificationManager()

    question = "Show me the best customers"
    intent = analyzer.analyze(question, schema_prompt)
    ambiguity = detector.detect(question, intent, schema_prompt)

    session = manager.create_session(question, intent, ambiguity)
    resolved_session, merged = manager.resolve_clarification(
        ClarifyRequest(
            session_id=session.session_id,
            clarification_id=session.clarification_id,
            selected_option_id="cust_spending",
        )
    )

    assert resolved_session.original_question == question
    assert "Highest total spending" in merged
    assert question in merged


def test_clarification_manager_rejects_unknown_session():
    manager = ClarificationManager()
    with pytest.raises(ClarificationError):
        manager.resolve_clarification(
            ClarifyRequest(
                session_id="missing-session",
                clarification_id="clr_missing",
                selected_option_id="cust_spending",
            )
        )
