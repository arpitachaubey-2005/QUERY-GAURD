"""Custom PostgreSQL database connection, status, and schema inspection endpoints."""

from typing import Optional

from fastapi import APIRouter, Body, Header, HTTPException, Query
from pydantic import BaseModel

from backend.database import DatabaseError
from backend.models.schemas import (
    ConnectDatabaseResponse,
    DatabaseConnectionRequest,
    DatabaseStatusResponse,
    DisconnectDatabaseResponse,
    SchemaResponse,
    TestConnectionResponse,
)
from backend.services.connection_manager import ConnectionValidationError, connection_manager

router = APIRouter(prefix="/api/database", tags=["Database Connection"])


class DisconnectRequest(BaseModel):
    session_id: Optional[str] = None


@router.post(
    "/test-connection",
    response_model=TestConnectionResponse,
    summary="Test custom PostgreSQL database credentials without persisting",
)
def test_database_connection(request: DatabaseConnectionRequest) -> TestConnectionResponse:
    """Verify PostgreSQL connectivity, table count, and role privilege status."""
    try:
        return connection_manager.test_connection(request)
    except (ConnectionValidationError, DatabaseError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post(
    "/connect",
    response_model=ConnectDatabaseResponse,
    summary="Connect custom PostgreSQL database and inspect schema",
)
def connect_database(request: DatabaseConnectionRequest) -> ConnectDatabaseResponse:
    """Establish a session-isolated PostgreSQL pool and return the inspected schema."""
    try:
        return connection_manager.connect(request)
    except (ConnectionValidationError, DatabaseError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post(
    "/disconnect",
    response_model=DisconnectDatabaseResponse,
    summary="Disconnect custom PostgreSQL database for active session",
)
def disconnect_database(
    request: Optional[DisconnectRequest] = Body(default=None),
    session_id: Optional[str] = Query(default=None),
    x_session_id: Optional[str] = Header(default=None, alias="X-Session-ID"),
) -> DisconnectDatabaseResponse:
    """Close session-scoped pool and revert the session to the Sample Database."""
    sid = (request.session_id if request else None) or session_id or x_session_id
    return connection_manager.disconnect(sid)


@router.get(
    "/schema",
    response_model=SchemaResponse,
    summary="Get inspected schema for active session database",
)
def get_active_database_schema(
    session_id: Optional[str] = Query(default=None),
    refresh: bool = Query(default=False),
    x_session_id: Optional[str] = Header(default=None, alias="X-Session-ID"),
) -> SchemaResponse:
    """Return the active custom DB schema if connected, or the Sample Database schema."""
    sid = session_id or x_session_id
    try:
        return connection_manager.get_schema_for_session(sid, refresh=refresh)
    except DatabaseError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get(
    "/status",
    response_model=DatabaseStatusResponse,
    summary="Get current database mode and connection status",
)
def get_database_status(
    session_id: Optional[str] = Query(default=None),
    x_session_id: Optional[str] = Header(default=None, alias="X-Session-ID"),
) -> DatabaseStatusResponse:
    """Return safe connection metadata without exposing credentials."""
    sid = session_id or x_session_id
    return connection_manager.get_status(sid)
