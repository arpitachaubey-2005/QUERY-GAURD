"""Query, Clarification, and Guarded Execution routes for QueryGuard."""

from typing import Any, Callable, Dict, List, Optional, Tuple

from fastapi import APIRouter, HTTPException

from backend.database import DatabaseError, db_manager
from backend.models.schemas import (
    ClarifyRequest,
    ExecuteRequest,
    FormattedQueryResponse,
    IntentAnalysis,
    QueryRequest,
    SQLGenerationResult,
)
from backend.services.ambiguity_detector import AmbiguityDetector
from backend.services.clarification_manager import ClarificationError, clarification_manager
from backend.services.connection_manager import connection_manager
from backend.services.intent_analyzer import IntentAnalyzer
from backend.services.intent_verifier import IntentVerifier
from backend.services.llm_provider import LLMServiceError
from backend.services.result_formatter import ResultFormatter
from backend.services.sql_generator import SQLGenerator
from backend.services.sql_validator import SQLValidator

router = APIRouter(tags=["Query Pipeline"])

intent_analyzer = IntentAnalyzer()
ambiguity_detector = AmbiguityDetector()
sql_generator = SQLGenerator()
sql_validator = SQLValidator()
intent_verifier = IntentVerifier()


def _resolve_database_context(
    session_id: Optional[str],
) -> Tuple[str, Dict[str, List[str]], Callable[[str], Tuple[List[str], List[Dict[str, Any]], float]], str]:
    """Return (schema_prompt, schema_dict, executor_fn, mode) for the active session."""
    if session_id and connection_manager.has_custom_connection(session_id):
        return (
            connection_manager.get_schema_prompt_text(session_id),
            connection_manager.get_schema_dict(session_id),
            lambda sql: connection_manager.execute_readonly_query(sql, session_id=session_id),
            "custom",
        )
    return (
        db_manager.get_schema_prompt_text(),
        db_manager.get_schema_dict(),
        db_manager.execute_readonly_query,
        "sample",
    )


def run_sql_pipeline(
    original_question: str,
    clarified_question: str,
    intent: Optional[IntentAnalysis],
    session_id: Optional[str] = None,
) -> FormattedQueryResponse:
    """Generate -> Validate (SQLGlot) -> Verify Intent (with 1 retry) -> Execute Read-Only."""
    schema_prompt, schema_dict, execute_fn, _mode = _resolve_database_context(session_id)

    regenerated = False
    feedback: Optional[str] = None
    generation = None
    validation = None
    verification = None

    # Allow at most 2 attempts (initial generation + 1 guarded regeneration on verification failure)
    for attempt in range(2):
        try:
            generation = sql_generator.generate(
                clarified_question=clarified_question,
                intent=intent,
                schema_prompt=schema_prompt,
                verification_feedback=feedback,
            )
        except LLMServiceError as exc:
            return ResultFormatter.format_error(
                original_question=original_question,
                error_message=str(exc),
                session_id=session_id,
            )

        validation = sql_validator.validate(generation.sql, schema_dict)
        if not validation.is_valid or not validation.sanitized_sql:
            return ResultFormatter.format_rejection(
                session_id=session_id,
                original_question=original_question,
                clarified_question=clarified_question,
                intent=intent,
                generation=generation,
                validation=validation,
                verification=None,
                error_message="SQL validation failed: " + "; ".join(validation.errors),
                regenerated=regenerated,
            )

        verification = intent_verifier.verify(
            clarified_question=clarified_question,
            sql=validation.sanitized_sql,
            schema_prompt=schema_prompt,
        )
        if verification.is_match:
            break

        if attempt == 0:
            regenerated = True
            feedback = verification.reason
        else:
            return ResultFormatter.format_rejection(
                session_id=session_id,
                original_question=original_question,
                clarified_question=clarified_question,
                intent=intent,
                generation=generation,
                validation=validation,
                verification=verification,
                error_message=f"Intent verification failed after regeneration: {verification.reason}",
                regenerated=regenerated,
            )

    assert generation is not None and validation is not None and verification is not None
    assert validation.sanitized_sql is not None

    try:
        columns, rows, elapsed_ms = execute_fn(validation.sanitized_sql)
    except DatabaseError as exc:
        return ResultFormatter.format_error(
            original_question=original_question,
            error_message=str(exc),
            session_id=session_id,
        )

    return ResultFormatter.format_success(
        session_id=session_id,
        original_question=original_question,
        clarified_question=clarified_question,
        intent=intent,
        generation=generation,
        validation=validation,
        verification=verification,
        columns=columns,
        rows=rows,
        execution_time_ms=elapsed_ms,
        regenerated=regenerated,
    )


@router.post("/query", response_model=FormattedQueryResponse, summary="Analyze and execute NL question")
def submit_query(request: QueryRequest) -> FormattedQueryResponse:
    """
    Analyze natural-language question intent, detect ambiguity, and either ask a focused
    clarification question or generate, validate, verify, and execute SQL directly.
    """
    schema_prompt, schema_dict, _execute_fn, mode = _resolve_database_context(request.session_id)
    intent = intent_analyzer.analyze(request.question, schema_prompt, schema_dict=schema_dict)
    ambiguity = ambiguity_detector.detect(request.question, intent, schema_prompt, schema_dict=schema_dict)

    if ambiguity.is_ambiguous:
        session = clarification_manager.create_session(
            original_question=request.question,
            intent=intent,
            ambiguity=ambiguity,
            session_id=request.session_id,
            db_mode=mode,
        )
        return ResultFormatter.format_clarification(
            session_id=session.session_id,
            clarification_id=session.clarification_id,
            original_question=request.question,
            intent=intent,
            ambiguity=ambiguity,
        )

    return run_sql_pipeline(
        original_question=request.question,
        clarified_question=request.question,
        intent=intent,
        session_id=request.session_id,
    )


@router.post("/clarify", response_model=FormattedQueryResponse, summary="Resolve ambiguity and run query")
def submit_clarification(request: ClarifyRequest) -> FormattedQueryResponse:
    """Combine user clarification with stored original question and execute guarded SQL pipeline."""
    try:
        session, merged_question = clarification_manager.resolve_clarification(request)
    except ClarificationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    if session.db_mode == "custom" and not connection_manager.has_custom_connection(session.session_id):
        raise HTTPException(
            status_code=400,
            detail="Your custom database connection is no longer active. Please reconnect and submit your question again.",
        )

    return run_sql_pipeline(
        original_question=session.original_question,
        clarified_question=merged_question,
        intent=session.intent,
        session_id=session.session_id,
    )


@router.post("/execute", response_model=FormattedQueryResponse, summary="Guarded read-only SQL execution")
def execute_guarded_sql(request: ExecuteRequest) -> FormattedQueryResponse:
    """
    Execute an explicit SQL query ONLY after passing SQLGlot AST validation and IntentVerifier.
    Never executes arbitrary or write SQL.
    """
    schema_prompt, schema_dict, execute_fn, _mode = _resolve_database_context(request.session_id)

    validation = sql_validator.validate(request.sql, schema_dict)
    if not validation.is_valid or not validation.sanitized_sql:
        return ResultFormatter.format_rejection(
            session_id=request.session_id,
            original_question=request.clarified_intent,
            clarified_question=request.clarified_intent,
            intent=None,
            generation=None,
            validation=validation,
            verification=None,
            error_message="SQL validation failed: " + "; ".join(validation.errors),
        )

    verification = intent_verifier.verify(
        clarified_question=request.clarified_intent,
        sql=validation.sanitized_sql,
        schema_prompt=schema_prompt,
    )
    if not verification.is_match:
        return ResultFormatter.format_rejection(
            session_id=request.session_id,
            original_question=request.clarified_intent,
            clarified_question=request.clarified_intent,
            intent=None,
            generation=None,
            validation=validation,
            verification=verification,
            error_message=f"Intent verification failed: {verification.reason}",
        )

    try:
        columns, rows, elapsed_ms = execute_fn(validation.sanitized_sql)
    except DatabaseError as exc:
        return ResultFormatter.format_error(
            original_question=request.clarified_intent,
            error_message=str(exc),
            session_id=request.session_id,
        )

    return ResultFormatter.format_success(
        session_id=request.session_id,
        original_question=request.clarified_intent,
        clarified_question=request.clarified_intent,
        intent=None,
        generation=SQLGenerationResult(
            sql=validation.sanitized_sql,
            interpretation=request.clarified_intent,
            explanation="Validated read-only query executed via guarded /execute endpoint.",
            tables_used=validation.referenced_tables,
        ),
        validation=validation,
        verification=verification,
        columns=columns,
        rows=rows,
        execution_time_ms=elapsed_ms,
    )
