"""Centralized environment and application configuration for QueryGuard."""

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parent.parent
ENV_FILE = PROJECT_ROOT / ".env"


class Settings(BaseSettings):
    """Application settings loaded from environment variables and .env file."""

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE) if ENV_FILE.exists() else ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Application
    app_name: str = "QueryGuard"
    app_env: str = Field(default="development", alias="APP_ENV")
    api_host: str = Field(default="127.0.0.1", alias="API_HOST")
    api_port: int = Field(default=8000, alias="API_PORT")
    allowed_origins_raw: str = Field(
        default="http://127.0.0.1:5500,http://localhost:5500,http://127.0.0.1:8000,http://localhost:8000",
        alias="ALLOWED_ORIGINS",
    )

    # Google Gemini API (Backend only)
    gemini_api_key: str = Field(default="", alias="GEMINI_API_KEY")
    gemini_model: str = Field(default="gemini-2.5-flash", alias="GEMINI_MODEL")

    # PostgreSQL (Read-Only Execution Role)
    db_host: str = Field(default="localhost", alias="DB_HOST")
    db_port: int = Field(default=5432, alias="DB_PORT")
    db_name: str = Field(default="queryguard_db", alias="DB_NAME")
    db_user: str = Field(default="queryguard_readonly", alias="DB_USER")
    db_password: str = Field(default="", alias="DB_PASSWORD")

    # Query Safety & Session Controls
    max_result_rows: int = Field(default=200, alias="MAX_RESULT_ROWS", ge=1, le=1000)
    sql_statement_timeout_ms: int = Field(
        default=5000, alias="SQL_STATEMENT_TIMEOUT_MS", ge=500, le=30000
    )
    clarification_ttl_seconds: int = Field(
        default=1800, alias="CLARIFICATION_TTL_SECONDS", ge=60, le=86400
    )

    # Stage 2: Custom PostgreSQL Connection Security Controls
    allow_local_custom_db: bool = Field(default=True, alias="ALLOW_LOCAL_CUSTOM_DB")
    block_private_network_custom_db: bool = Field(default=True, alias="BLOCK_PRIVATE_NETWORK_CUSTOM_DB")
    allowed_custom_db_hosts_raw: str = Field(default="", alias="ALLOWED_CUSTOM_DB_HOSTS")
    custom_db_ttl_seconds: int = Field(
        default=3600, alias="CUSTOM_DB_TTL_SECONDS", ge=300, le=86400
    )

    @property
    def allowed_custom_db_hosts(self) -> List[str]:
        return [h.strip().lower() for h in self.allowed_custom_db_hosts_raw.split(",") if h.strip()]

    @property
    def allowed_origins(self) -> List[str]:
        origins = [item.strip() for item in self.allowed_origins_raw.split(",") if item.strip()]
        return origins or ["http://127.0.0.1:8000", "http://localhost:8000"]

    @property
    def is_gemini_configured(self) -> bool:
        return bool(self.gemini_api_key and self.gemini_api_key != "your_gemini_api_key_here")


@lru_cache
def get_settings() -> Settings:
    """Return cached Settings instance."""
    return Settings()
