"""Schema inspection route exposing tables, columns, and foreign key relationships."""

from typing import Optional

from fastapi import APIRouter, Header, Query

from backend.database import db_manager
from backend.models.schemas import SchemaResponse
from backend.services.connection_manager import connection_manager

router = APIRouter(tags=["Schema"])


@router.get("/schema", response_model=SchemaResponse, summary="Get database schema")
def get_database_schema(
    session_id: Optional[str] = Query(default=None),
    x_session_id: Optional[str] = Header(default=None, alias="X-Session-ID"),
) -> SchemaResponse:
    """Return tables, columns, and relationships for the active session's database."""
    sid = session_id or x_session_id
    if sid and connection_manager.has_custom_connection(sid):
        return connection_manager.get_schema_for_session(sid)
    return db_manager.get_schema_metadata()
