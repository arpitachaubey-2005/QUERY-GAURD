"""Formats validated query results and pipeline metadata for the frontend."""

from typing import Any, Dict, List, Optional

from backend.models.schemas import (
    AmbiguityResult,
    FormattedQueryResponse,
    IntentAnalysis,
    IntentVerificationResult,
    SQLGenerationResult,
    SQLValidationResult,
)


class ResultFormatter:
    """Builds consistent API responses for every outcome of the QueryGuard pipeline."""

    @staticmethod
    def format_clarification(
        session_id: str,
        clarification_id: str,
        original_question: str,
        intent: IntentAnalysis,
        ambiguity: AmbiguityResult,
    ) -> FormattedQueryResponse:
        return FormattedQueryResponse(
            status="needs_clarification",
            session_id=session_id,
            original_question=original_question,
            clarification_id=clarification_id,
            clarification_question=ambiguity.clarification_question,
            clarification_options=ambiguity.options,
            ambiguity_reason=ambiguity.reason,
            intent_analysis=intent,
        )

    @staticmethod
    def format_success(
        session_id: Optional[str],
        original_question: str,
        clarified_question: str,
        intent: Optional[IntentAnalysis],
        generation: SQLGenerationResult,
        validation: SQLValidationResult,
        verification: IntentVerificationResult,
        columns: List[str],
        rows: List[Dict[str, Any]],
        execution_time_ms: float,
        regenerated: bool = False,
    ) -> FormattedQueryResponse:
        return FormattedQueryResponse(
            status="success",
            session_id=session_id,
            original_question=original_question,
            clarified_question=clarified_question,
            intent_analysis=intent,
            generated_sql=validation.sanitized_sql or generation.sql,
            interpretation=generation.interpretation,
            explanation=generation.explanation,
            validation_status=validation.status,
            validation_errors=validation.errors,
            verification_status=verification.status,
            verification_reason=verification.reason,
            regenerated=regenerated,
            columns=columns,
            rows=rows,
            row_count=len(rows),
            execution_time_ms=execution_time_ms,
        )

    @staticmethod
    def format_rejection(
        session_id: Optional[str],
        original_question: str,
        clarified_question: str,
        intent: Optional[IntentAnalysis],
        generation: Optional[SQLGenerationResult],
        validation: Optional[SQLValidationResult],
        verification: Optional[IntentVerificationResult],
        error_message: str,
        regenerated: bool = False,
    ) -> FormattedQueryResponse:
        return FormattedQueryResponse(
            status="rejected",
            session_id=session_id,
            original_question=original_question,
            clarified_question=clarified_question,
            intent_analysis=intent,
            generated_sql=generation.sql if generation else None,
            interpretation=generation.interpretation if generation else None,
            explanation=generation.explanation if generation else None,
            validation_status=validation.status if validation else "REJECTED",
            validation_errors=validation.errors if validation else [error_message],
            verification_status=verification.status if verification else None,
            verification_reason=verification.reason if verification else None,
            regenerated=regenerated,
            error_message=error_message,
        )

    @staticmethod
    def format_error(
        original_question: str,
        error_message: str,
        session_id: Optional[str] = None,
    ) -> FormattedQueryResponse:
        return FormattedQueryResponse(
            status="error",
            session_id=session_id,
            original_question=original_question,
            error_message=error_message,
        )
