"""Pydantic request, response, and internal pipeline models for QueryGuard."""

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field, field_validator


# ---------------------------------------------------------------------------
# Health & Schema Models
# ---------------------------------------------------------------------------

class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    app_name: str
    database_connected: bool
    llm_configured: bool
    message: str


class ColumnSchema(BaseModel):
    name: str
    data_type: str
    is_nullable: bool
    is_primary_key: bool = False
    is_foreign_key: bool = False
    references: Optional[str] = None


class TableSchema(BaseModel):
    table_name: str
    description: str
    columns: List[ColumnSchema]


class RelationshipSchema(BaseModel):
    from_table: str
    from_column: str
    to_table: str
    to_column: str
    relationship_type: str


class SchemaResponse(BaseModel):
    database_name: str
    tables: List[TableSchema]
    relationships: List[RelationshipSchema]


# ---------------------------------------------------------------------------
# Intent & Ambiguity Pipeline Models
# ---------------------------------------------------------------------------

class IntentAnalysis(BaseModel):
    original_question: str
    requested_entities: List[str] = Field(default_factory=list)
    metrics: List[str] = Field(default_factory=list)
    filters: List[str] = Field(default_factory=list)
    sorting: Optional[str] = None
    date_time_conditions: Optional[str] = None
    limit: Optional[int] = None
    missing_information: List[str] = Field(default_factory=list)
    summary: str = ""


class ClarificationOption(BaseModel):
    id: str
    label: str
    description: str = ""


class AmbiguityResult(BaseModel):
    is_ambiguous: bool
    ambiguity_type: str = "none"
    reason: str = ""
    clarification_question: Optional[str] = None
    options: List[ClarificationOption] = Field(default_factory=list)


class ClarificationSession(BaseModel):
    session_id: str
    clarification_id: str
    original_question: str
    intent: IntentAnalysis
    ambiguity: AmbiguityResult
    created_at_ts: float
    resolved: bool = False
    selected_clarification: Optional[str] = None


# ---------------------------------------------------------------------------
# SQL Generation, Validation & Verification Models
# ---------------------------------------------------------------------------

class SQLGenerationResult(BaseModel):
    sql: str
    interpretation: str
    explanation: str
    tables_used: List[str] = Field(default_factory=list)


class SQLValidationResult(BaseModel):
    is_valid: bool
    status: Literal["PASSED", "REJECTED"]
    sanitized_sql: Optional[str] = None
    errors: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    referenced_tables: List[str] = Field(default_factory=list)


class IntentVerificationResult(BaseModel):
    is_match: bool
    status: Literal["VERIFIED", "FAILED"]
    reason: str
    checks_performed: List[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# API Request & Response Contracts
# ---------------------------------------------------------------------------

class QueryRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=600)
    session_id: Optional[str] = None

    @field_validator("question")
    @classmethod
    def clean_question(cls, value: str) -> str:
        cleaned = " ".join(value.strip().split())
        if len(cleaned) < 3:
            raise ValueError("Please enter a valid natural-language question (at least 3 characters).")
        return cleaned


class ClarifyRequest(BaseModel):
    session_id: str = Field(..., min_length=4, max_length=128)
    clarification_id: str = Field(..., min_length=4, max_length=128)
    selected_option_id: Optional[str] = None
    selected_option_label: Optional[str] = None
    custom_clarification: Optional[str] = Field(default=None, max_length=300)

    @field_validator("custom_clarification")
    @classmethod
    def clean_custom_clarification(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = " ".join(value.strip().split())
        return cleaned or None


class ExecuteRequest(BaseModel):
    sql: str = Field(..., min_length=6, max_length=4000)
    clarified_intent: str = Field(..., min_length=3, max_length=800)


class FormattedQueryResponse(BaseModel):
    status: Literal["success", "needs_clarification", "rejected", "error"]
    session_id: Optional[str] = None
    original_question: str
    clarified_question: Optional[str] = None
    # Clarification payload (when status == "needs_clarification")
    clarification_id: Optional[str] = None
    clarification_question: Optional[str] = None
    clarification_options: List[ClarificationOption] = Field(default_factory=list)
    ambiguity_reason: Optional[str] = None
    # Analysis & SQL payload
    intent_analysis: Optional[IntentAnalysis] = None
    generated_sql: Optional[str] = None
    interpretation: Optional[str] = None
    explanation: Optional[str] = None
    validation_status: Optional[Literal["PASSED", "REJECTED"]] = None
    validation_errors: List[str] = Field(default_factory=list)
    verification_status: Optional[Literal["VERIFIED", "FAILED"]] = None
    verification_reason: Optional[str] = None
    regenerated: bool = False
    # Execution result payload
    columns: List[str] = Field(default_factory=list)
    rows: List[Dict[str, Any]] = Field(default_factory=list)
    row_count: int = 0
    execution_time_ms: Optional[float] = None
    error_message: Optional[str] = None
