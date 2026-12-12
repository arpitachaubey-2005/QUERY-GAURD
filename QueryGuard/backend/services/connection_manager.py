"""Session-scoped custom PostgreSQL connection manager with SSRF checks and read-only enforcement."""

from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
import ipaddress
import re
import socket
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
import uuid

import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

from backend.config import get_settings
from backend.database import DatabaseError, db_manager
from backend.models.schemas import (
    ConnectDatabaseResponse,
    DatabaseConnectionRequest,
    DatabaseStatusResponse,
    DisconnectDatabaseResponse,
    SchemaResponse,
    TestConnectionResponse,
)
from backend.services.schema_inspector import SchemaInspector, schema_inspector


class ConnectionValidationError(Exception):
    """Raised when connection parameters fail format or SSRF network safety validation."""


@dataclass
class CustomConnectionContext:
    """Isolated runtime context for one active user-connected PostgreSQL database."""

    session_id: str
    connection_name: Optional[str]
    database_name: str
    host_display: str
    pool: ConnectionPool
    schema_response: SchemaResponse
    is_readonly_account: bool
    security_warning: Optional[str]
    created_at_ts: float = field(default_factory=time.time)
    last_accessed_ts: float = field(default_factory=time.time)


class ConnectionManager:
    """
    Manages custom PostgreSQL connections isolated per session_id.
    Credentials are never returned to the frontend, written to disk, or logged.
    """

    def __init__(self, inspector: Optional[SchemaInspector] = None) -> None:
        self._inspector = inspector or schema_inspector
        self._contexts: Dict[str, CustomConnectionContext] = {}
        self._lock = threading.RLock()

    # ------------------------------------------------------------------
    # Host Validation, SSRF Guard & Error Sanitization
    # ------------------------------------------------------------------

    @staticmethod
    def _is_ip_literal(value: str) -> Optional[ipaddress.IPv4Address | ipaddress.IPv6Address]:
        try:
            return ipaddress.ip_address(value)
        except ValueError:
            return None

    def validate_connection_target(self, host: str, port: int) -> None:
        """Validate host syntax, port range, allowlist rules, and block unsafe internal/metadata IPs."""
        if port < 1 or port > 65535:
            raise ConnectionValidationError("Port must be between 1 and 65535.")

        cleaned_host = host.strip()
        if not cleaned_host or len(cleaned_host) > 255:
            raise ConnectionValidationError("Database host is invalid.")

        # Reject URL-style strings or control characters
        if any(ch in cleaned_host for ch in ("/", "\\", "@", "?", "#", " ", "\t", "\n", "\r")):
            raise ConnectionValidationError(
                "Host must be a valid hostname or IP address without URL schemes, paths, or credentials."
            )

        ip_literal = self._is_ip_literal(cleaned_host)
        if ":" in cleaned_host and ip_literal is None:
            raise ConnectionValidationError("Enter host and port in their separate fields (do not include ':port' in Host).")

        settings = get_settings()
        host_lower = cleaned_host.lower()
        allowlist = settings.allowed_custom_db_hosts

        if allowlist and host_lower not in allowlist:
            raise ConnectionValidationError(
                f"Host '{cleaned_host}' is not permitted by ALLOWED_CUSTOM_DB_HOSTS."
            )

        is_explicit_loopback_name = host_lower in {"localhost", "127.0.0.1", "::1"}
        if is_explicit_loopback_name and not settings.allow_local_custom_db and host_lower not in allowlist:
            raise ConnectionValidationError(
                "Localhost database connections are disabled by server policy (ALLOW_LOCAL_CUSTOM_DB=false)."
            )

        resolved_ips: List[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        if ip_literal is not None:
            resolved_ips.append(ip_literal)
        else:
            try:
                addr_info = socket.getaddrinfo(cleaned_host, port, type=socket.SOCK_STREAM)
                for info in addr_info:
                    raw_ip = info[4][0].split("%")[0]
                    parsed = self._is_ip_literal(raw_ip)
                    if parsed is not None:
                        resolved_ips.append(parsed)
            except socket.gaierror as exc:
                raise ConnectionValidationError(f"Could not resolve database host '{cleaned_host}'.") from exc

        for ip_obj in resolved_ips:
            if ip_obj.is_loopback:
                if not settings.allow_local_custom_db and host_lower not in allowlist:
                    raise ConnectionValidationError(
                        "Loopback database targets are disabled by server policy."
                    )
                continue

            if settings.block_private_network_custom_db and host_lower not in allowlist:
                if (
                    ip_obj.is_private
                    or ip_obj.is_link_local
                    or ip_obj.is_multicast
                    or ip_obj.is_reserved
                    or ip_obj.is_unspecified
                ):
                    raise ConnectionValidationError(
                        f"Connection to private or internal network address '{cleaned_host}' is blocked by security policy."
                    )

    @staticmethod
    def sanitize_error_message(exc: Exception, password: str = "") -> str:
        """Return a helpful database error message with zero credential leakage."""
        raw = str(exc)
        if password:
            raw = raw.replace(password, "***")
        raw = re.sub(r"password\s*=\s*\S+", "password=***", raw, flags=re.IGNORECASE)
        raw = re.sub(r"(postgres(?:ql)?://[^:\s]+:)([^@\s]+)(@)", r"\1***\3", raw, flags=re.IGNORECASE)

        lower = raw.lower()
        if "password authentication failed" in lower or "authentication failed" in lower:
            return "Authentication failed: check your PostgreSQL username and password."
        if "does not exist" in lower and "database" in lower:
            return "The specified PostgreSQL database does not exist on that server."
        if "connection refused" in lower:
            return "Connection refused: verify PostgreSQL is running and accepting connections on that host and port."
        if "timeout" in lower or "timed out" in lower:
            return "Connection timed out: the PostgreSQL server did not respond in time."
        return f"PostgreSQL connection failed: {raw}"

    @staticmethod
    def _build_conn_kwargs(req: DatabaseConnectionRequest) -> Dict[str, Any]:
        return {
            "host": req.host,
            "port": int(req.port),
            "dbname": req.database_name,
            "user": req.username,
            "password": req.password,
            "connect_timeout": 5,
        }

    # ------------------------------------------------------------------
    # Privilege Checking
    # ------------------------------------------------------------------

    @staticmethod
    def check_readonly_privileges(conn: psycopg.Connection) -> Tuple[bool, Optional[str]]:
        """
        Inspect whether the connected PostgreSQL role holds write or elevated privileges.
        Returns (is_readonly_account, security_warning).
        """
        has_elevated = False
        has_write = False

        try:
            with conn.cursor() as cur:
                cur.execute(
                    "SELECT r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user;"
                )
                role_row = cur.fetchone()
                if role_row and (bool(role_row[0]) or bool(role_row[1])):
                    has_elevated = True

                cur.execute(
                    """
                    SELECT EXISTS (
                        SELECT 1
                        FROM information_schema.tables t
                        WHERE t.table_schema = 'public'
                          AND t.table_type = 'BASE TABLE'
                          AND (
                              has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'INSERT')
                              OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'UPDATE')
                              OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'DELETE')
                              OR has_table_privilege(current_user, format('%I.%I', t.table_schema, t.table_name), 'TRUNCATE')
                          )
                    );
                    """
                )
                priv_row = cur.fetchone()
                if priv_row and bool(priv_row[0]):
                    has_write = True
        except Exception:
            # Fail safely without breaking connection if catalog lookup is restricted
            return True, None

        if has_elevated or has_write:
            warning = (
                "Security notice: The connected database account has write or elevated privileges. "
                "QueryGuard enforces read-only transactions and SQLGlot SELECT-only validation, "
                "but we strongly recommend creating and using a dedicated read-only PostgreSQL user."
            )
            return False, warning

        return True, None

    # ------------------------------------------------------------------
    # Connection Lifecycle & Session Isolation
    # ------------------------------------------------------------------

    def _purge_expired_locked(self) -> None:
        ttl = get_settings().custom_db_ttl_seconds
        now = time.time()
        expired_ids = [
            sid
            for sid, ctx in self._contexts.items()
            if (now - ctx.last_accessed_ts) > ttl
        ]
        for sid in expired_ids:
            ctx = self._contexts.pop(sid, None)
            if ctx is not None:
                try:
                    ctx.pool.close()
                except Exception:
                    pass

    def _open_ephemeral_connection(self, req: DatabaseConnectionRequest) -> psycopg.Connection:
        self.validate_connection_target(req.host, req.port)
        kwargs = self._build_conn_kwargs(req)
        try:
            conn = psycopg.connect(**kwargs)
            with conn.cursor() as cur:
                cur.execute("SELECT 1;")
                cur.fetchone()
            return conn
        except ConnectionValidationError:
            raise
        except Exception as exc:
            raise DatabaseError(self.sanitize_error_message(exc, req.password)) from exc

    def test_connection(self, req: DatabaseConnectionRequest) -> TestConnectionResponse:
        """Verify database reachability, inspect table count, and check account privileges."""
        conn: Optional[psycopg.Connection] = None
        try:
            conn = self._open_ephemeral_connection(req)
            is_readonly, security_warning = self.check_readonly_privileges(conn)
            schema = self._inspector.inspect_connection(conn, database_name=req.database_name, mode="custom")
            table_count = len(schema.tables)
            msg = f"Connection successful! Discovered {table_count} table{'s' if table_count != 1 else ''} in '{req.database_name}'."
            return TestConnectionResponse(
                success=True,
                message=msg,
                database_name=req.database_name,
                is_readonly_account=is_readonly,
                security_warning=security_warning,
                table_count=table_count,
            )
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass

    def connect(self, req: DatabaseConnectionRequest) -> ConnectDatabaseResponse:
        """Connect, inspect schema, create a session-isolated pool, and store context in memory."""
        self.validate_connection_target(req.host, req.port)
        session_id = (req.session_id or "").strip() or str(uuid.uuid4())
        kwargs = self._build_conn_kwargs(req)

        # Verify connection & inspect schema before creating pool
        ephemeral_conn: Optional[psycopg.Connection] = None
        try:
            ephemeral_conn = self._open_ephemeral_connection(req)
            is_readonly, security_warning = self.check_readonly_privileges(ephemeral_conn)
            schema = self._inspector.inspect_connection(
                ephemeral_conn,
                database_name=req.database_name,
                mode="custom",
            )
        finally:
            if ephemeral_conn is not None:
                try:
                    ephemeral_conn.close()
                except Exception:
                    pass

        try:
            pool = ConnectionPool(
                kwargs=kwargs,
                min_size=1,
                max_size=3,
                open=False,
            )
            pool.open(wait=True, timeout=5.0)
        except Exception as exc:
            raise DatabaseError(self.sanitize_error_message(exc, req.password)) from exc

        ctx = CustomConnectionContext(
            session_id=session_id,
            connection_name=req.connection_name,
            database_name=req.database_name,
            host_display=f"{req.host}:{req.port}",
            pool=pool,
            schema_response=schema,
            is_readonly_account=is_readonly,
            security_warning=security_warning,
        )

        with self._lock:
            self._purge_expired_locked()
            existing = self._contexts.pop(session_id, None)
            if existing is not None:
                try:
                    existing.pool.close()
                except Exception:
                    pass
            self._contexts[session_id] = ctx

        table_count = len(schema.tables)
        label = req.connection_name or req.database_name
        return ConnectDatabaseResponse(
            success=True,
            message=f"Connected to '{label}' ({table_count} table{'s' if table_count != 1 else ''} inspected).",
            session_id=session_id,
            mode="custom",
            connection_name=req.connection_name,
            database_name=req.database_name,
            is_readonly_account=is_readonly,
            security_warning=security_warning,
            schema=schema,
        )

    def disconnect(self, session_id: Optional[str]) -> DisconnectDatabaseResponse:
        """Close the active custom pool for session_id and switch session back to sample mode."""
        sid = (session_id or "").strip() or str(uuid.uuid4())
        with self._lock:
            ctx = self._contexts.pop(sid, None)
        if ctx is not None:
            try:
                ctx.pool.close()
            except Exception:
                pass
            return DisconnectDatabaseResponse(
                success=True,
                message=f"Disconnected from '{ctx.connection_name or ctx.database_name}'. Reverted to Sample Database.",
                session_id=sid,
                mode="sample",
            )
        return DisconnectDatabaseResponse(
            success=True,
            message="No active custom database connection. Using Sample Database.",
            session_id=sid,
            mode="sample",
        )

    def has_custom_connection(self, session_id: Optional[str]) -> bool:
        if not session_id:
            return False
        with self._lock:
            self._purge_expired_locked()
            return session_id in self._contexts

    def _get_context(self, session_id: Optional[str]) -> Optional[CustomConnectionContext]:
        if not session_id:
            return None
        with self._lock:
            self._purge_expired_locked()
            ctx = self._contexts.get(session_id)
            if ctx is not None:
                ctx.last_accessed_ts = time.time()
            return ctx

    def get_status(self, session_id: Optional[str]) -> DatabaseStatusResponse:
        """Return safe connection metadata for the active session (never returns credentials)."""
        sid = (session_id or "").strip()
        ctx = self._get_context(sid)
        if ctx is not None:
            return DatabaseStatusResponse(
                session_id=ctx.session_id,
                mode="custom",
                connected=True,
                connection_name=ctx.connection_name,
                database_name=ctx.database_name,
                host_display=ctx.host_display,
                is_readonly_account=ctx.is_readonly_account,
                security_warning=ctx.security_warning,
                table_count=len(ctx.schema_response.tables),
            )

        sample_schema = db_manager.get_schema_metadata()
        return DatabaseStatusResponse(
            session_id=sid or "default",
            mode="sample",
            connected=db_manager.check_connection(),
            connection_name="Sample E-Commerce Database",
            database_name=sample_schema.database_name,
            host_display=None,
            is_readonly_account=True,
            security_warning=None,
            table_count=len(sample_schema.tables),
        )

    # ------------------------------------------------------------------
    # Active Schema & Read-Only Execution Routing
    # ------------------------------------------------------------------

    def get_schema_for_session(self, session_id: Optional[str], refresh: bool = False) -> SchemaResponse:
        """Return custom schema when session is connected to a custom DB, else Sample DB schema."""
        ctx = self._get_context(session_id)
        if ctx is None:
            return db_manager.get_schema_metadata()

        if refresh:
            try:
                with ctx.pool.connection(timeout=5.0) as conn:
                    ctx.schema_response = self._inspector.inspect_connection(
                        conn,
                        database_name=ctx.database_name,
                        mode="custom",
                    )
            except Exception as exc:
                raise DatabaseError(self.sanitize_error_message(exc)) from exc

        return ctx.schema_response

    def get_schema_dict(self, session_id: Optional[str]) -> Dict[str, List[str]]:
        ctx = self._get_context(session_id)
        if ctx is None:
            return db_manager.get_schema_dict()
        return self._inspector.to_schema_dict(ctx.schema_response)

    def get_schema_prompt_text(self, session_id: Optional[str]) -> str:
        ctx = self._get_context(session_id)
        if ctx is None:
            return db_manager.get_schema_prompt_text()
        return self._inspector.to_schema_prompt_text(ctx.schema_response)

    @staticmethod
    def _serialize_value(value: Any) -> Any:
        if isinstance(value, Decimal):
            return float(value)
        if isinstance(value, (datetime, date)):
            return value.isoformat()
        return value

    def execute_readonly_query(
        self, sql: str, session_id: Optional[str] = None
    ) -> Tuple[List[str], List[Dict[str, Any]], float]:
        """Execute a validated SELECT query against the session's custom DB or Sample DB."""
        ctx = self._get_context(session_id)
        if ctx is None:
            return db_manager.execute_readonly_query(sql)

        settings = get_settings()
        timeout_ms = int(settings.sql_statement_timeout_ms)
        start_time = time.perf_counter()

        try:
            with ctx.pool.connection(timeout=5.0) as conn:
                with conn.transaction():
                    with conn.cursor(row_factory=dict_row) as cur:
                        cur.execute("SET LOCAL TRANSACTION READ ONLY;")
                        cur.execute(f"SET LOCAL statement_timeout = {timeout_ms};")
                        cur.execute(sql)
                        raw_rows = cur.fetchmany(settings.max_result_rows)
                        columns = [desc.name for desc in cur.description] if cur.description else []
                        serialized_rows = [
                            {k: self._serialize_value(v) for k, v in dict(row).items()}
                            for row in raw_rows
                        ]
            elapsed_ms = round((time.perf_counter() - start_time) * 1000, 2)
            return columns, serialized_rows, elapsed_ms
        except DatabaseError:
            raise
        except Exception as exc:
            raise DatabaseError(f"Query execution error: {self.sanitize_error_message(exc)}") from exc

    def close_all(self) -> None:
        """Close all custom connection pools cleanly on app shutdown."""
        with self._lock:
            contexts = list(self._contexts.values())
            self._contexts.clear()
        for ctx in contexts:
            try:
                ctx.pool.close()
            except Exception:
                pass


connection_manager = ConnectionManager()
