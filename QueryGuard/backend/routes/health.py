"""Health check route for verifying API, PostgreSQL, and Gemini configuration."""

from fastapi import APIRouter

from backend.config import get_settings
from backend.database import db_manager
from backend.models.schemas import HealthResponse

router = APIRouter(tags=["Health"])


@router.get("/health", response_model=HealthResponse, summary="Check system health")
def health_check() -> HealthResponse:
    """Return service status along with PostgreSQL and Gemini API readiness."""
    settings = get_settings()
    db_ok = db_manager.check_connection()
    llm_ok = settings.is_gemini_configured

    status = "ok" if (db_ok and llm_ok) else "degraded"
    issues = []
    if not db_ok:
        issues.append("PostgreSQL not reachable")
    if not llm_ok:
        issues.append("GEMINI_API_KEY not configured")

    message = "All systems operational." if not issues else f"Degraded: {', '.join(issues)}."
    return HealthResponse(
        status=status,
        app_name=settings.app_name,
        database_connected=db_ok,
        llm_configured=llm_ok,
        message=message,
    )
