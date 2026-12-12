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
    mode: Literal["sample", "custom"] = "sample"
    tables: List[TableSchema]
    relationships: List[RelationshipSchema]


# ---------------------------------------------------------------------------
# Stage 2: Custom Database Connection Models (Credentials Never Returned)
# ---------------------------------------------------------------------------

class DatabaseConnectionRequest(BaseModel):
    session_id: Optional[str] = Field(default=None, max_length=128)
    connection_name: Optional[str] = Field(default=None, max_length=80)
    db_type: Literal["postgresql"] = "postgresql"
    host: str = Field(..., min_length=1, max_length=255)
    port: int = Field(default=5432, ge=1, le=65535)
    database_name: str = Field(..., min_length=1, max_length=128)
    username: str = Field(..., min_length=1, max_length=128)
    password: str = Field(default="", max_length=256)

    @field_validator("host", "database_name", "username")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be empty or whitespace.")
        return cleaned

    @field_validator("connection_name")
    @classmethod
    def strip_optional_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class TestConnectionResponse(BaseModel):
    success: bool
    message: str
    database_name: str
    is_readonly_account: bool = True
    security_warning: Optional[str] = None
    table_count: int = 0


class ConnectDatabaseResponse(BaseModel):
    success: bool
    message: str
    session_id: str
    mode: Literal["sample", "custom"]
    connection_name: Optional[str] = None
    database_name: str
    is_readonly_account: bool = True
    security_warning: Optional[str] = None
    schema_info: SchemaResponse = Field(..., alias="schema")

    model_config = {"populate_by_name": True}


class DisconnectDatabaseResponse(BaseModel):
    success: bool
    message: str
    session_id: str
    mode: Literal["sample"] = "sample"


class DatabaseStatusResponse(BaseModel):
    session_id: str
    mode: Literal["sample", "custom"]
    connected: bool
    connection_name: Optional[str] = None
    database_name: str
    host_display: Optional[str] = None
    is_readonly_account: bool = True
    security_warning: Optional[str] = None
    table_count: int = 0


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
    db_mode: Literal["sample", "custom"] = "sample"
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
    session_id: Optional[str] = None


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
