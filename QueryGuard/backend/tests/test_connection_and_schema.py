"""Stage 2 tests covering custom PostgreSQL connection management, SSRF checks, schema inspection, and session isolation."""

from contextlib import contextmanager
from typing import Any, Dict, List, Optional

from fastapi.testclient import TestClient

from backend.config import get_settings
from backend.main import app
from backend.models.schemas import DatabaseConnectionRequest
from backend.routes import query_routes
from backend.services import connection_manager as cm_module
from backend.services.ambiguity_detector import AmbiguityDetector
from backend.services.connection_manager import ConnectionManager, ConnectionValidationError
from backend.services.intent_analyzer import IntentAnalyzer
from backend.services.llm_provider import LLMProvider
from backend.services.schema_inspector import SchemaInspector
from backend.services.sql_validator import SQLValidator


HR_COLUMNS_ROWS = [
    {"table_name": "departments", "column_name": "department_id", "data_type": "integer", "is_nullable": "NO"},
    {"table_name": "departments", "column_name": "department_name", "data_type": "character varying", "is_nullable": "NO"},
    {"table_name": "employees", "column_name": "employee_id", "data_type": "integer", "is_nullable": "NO"},
    {"table_name": "employees", "column_name": "full_name", "data_type": "character varying", "is_nullable": "NO"},
    {"table_name": "employees", "column_name": "salary", "data_type": "numeric", "is_nullable": "NO"},
    {"table_name": "employees", "column_name": "department_id", "data_type": "integer", "is_nullable": "NO"},
]

HR_CONSTRAINTS_ROWS = [
    {
        "table_name": "departments",
        "column_name": "department_id",
        "constraint_type": "PRIMARY KEY",
        "foreign_table_name": None,
        "foreign_column_name": None,
    },
    {
        "table_name": "employees",
        "column_name": "employee_id",
        "constraint_type": "PRIMARY KEY",
        "foreign_table_name": None,
        "foreign_column_name": None,
    },
    {
        "table_name": "employees",
        "column_name": "department_id",
        "constraint_type": "FOREIGN KEY",
        "foreign_table_name": "departments",
        "foreign_column_name": "department_id",
    },
]


class FakeDesc:
    def __init__(self, name: str) -> None:
        self.name = name


class FakeCursor:
    def __init__(self, write_capable: bool = False, row_factory: Any = None) -> None:
        self.write_capable = write_capable
        self.row_factory = row_factory
        self._last_sql = ""
        self.description: List[FakeDesc] = []
        self.executed_sql: List[str] = []

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False

    def execute(self, sql: str) -> None:
        self._last_sql = sql
        self.executed_sql.append(sql)
        if "from employees" in sql.lower():
            self.description = [FakeDesc("employee_id"), FakeDesc("full_name"), FakeDesc("salary")]

    def fetchone(self):
        lower = self._last_sql.lower()
        if "pg_roles" in lower:
            return (False, False)
        if "has_table_privilege" in lower:
            return (self.write_capable,)
        return (1,)

    def fetchall(self):
        lower = self._last_sql.lower()
        if "information_schema.columns" in lower:
            return HR_COLUMNS_ROWS
        if "information_schema.table_constraints" in lower:
            return HR_CONSTRAINTS_ROWS
        return []

    def fetchmany(self, _limit: int):
        return [
            {"employee_id": 1, "full_name": "Priya Nair", "salary": 72000},
            {"employee_id": 2, "full_name": "Rohan Verma", "salary": 64000},
        ]


class FakePGConnection:
    def __init__(self, write_capable: bool = False) -> None:
        self.write_capable = write_capable
        self.closed = False

    def cursor(self, row_factory: Any = None) -> FakeCursor:
        return FakeCursor(write_capable=self.write_capable, row_factory=row_factory)

    @contextmanager
    def transaction(self):
        yield

    def close(self) -> None:
        self.closed = True


class FakePGPool:
    def __init__(self, write_capable: bool = False, **_kwargs) -> None:
        self.write_capable = write_capable
        self.closed = False

    def open(self, wait: bool = True, timeout: float = 5.0) -> None:
        return None

    @contextmanager
    def connection(self, timeout: float = 5.0):
        yield FakePGConnection(write_capable=self.write_capable)

    def close(self) -> None:
        self.closed = True


class FakeCustomLLM(LLMProvider):
    def generate_json(
        self,
        system_instruction: str,
        user_prompt: str,
        schema_hint: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        if "SQL Generator" in system_instruction:
            return {
                "sql": "SELECT employee_id, full_name, salary FROM employees WHERE salary > 50000 ORDER BY salary DESC LIMIT 50",
                "interpretation": "Find employees whose salary exceeds 50000.",
                "explanation": "Filters the employees table for salary > 50000 sorted highest first.",
                "tables_used": ["employees"],
            }
        if "Intent Verifier" in system_instruction:
            return {"is_match": True, "reason": "Query filters employees by salary > 50000 as requested."}
        if "Ambiguity Detector" in system_instruction:
            return {"is_ambiguous": False}
        return {"summary": "Query employees salary"}


def test_schema_inspector_discovers_tables_columns_and_fks():
    inspector = SchemaInspector()
    conn = FakePGConnection()
    schema = inspector.inspect_connection(conn, database_name="company_hr", mode="custom")

    assert schema.database_name == "company_hr"
    assert schema.mode == "custom"
    table_names = [t.table_name for t in schema.tables]
    assert "departments" in table_names
    assert "employees" in table_names

    assert len(schema.relationships) == 1
    rel = schema.relationships[0]
    assert rel.from_table == "employees"
    assert rel.from_column == "department_id"
    assert rel.to_table == "departments"
    assert rel.to_column == "department_id"

    schema_dict = inspector.to_schema_dict(schema)
    assert set(schema_dict["employees"]) == {"employee_id", "full_name", "salary", "department_id"}
    prompt_text = inspector.to_schema_prompt_text(schema)
    assert "employees.department_id -> departments.department_id" in prompt_text


def test_ssrf_and_invalid_host_validation(monkeypatch):
    manager = ConnectionManager()

    for bad_host in ("http://localhost/db", "user@localhost", "localhost:5432", "   "):
        try:
            manager.validate_connection_target(bad_host, 5432)
            assert False, f"Expected failure for invalid host '{bad_host}'"
        except ConnectionValidationError:
            pass

    for blocked_ip in ("169.254.169.254", "10.0.0.5", "192.168.1.25", "172.16.0.10"):
        try:
            manager.validate_connection_target(blocked_ip, 5432)
            assert False, f"Expected private/metadata IP block for '{blocked_ip}'"
        except ConnectionValidationError:
            pass

    # Localhost allowed by default, blocked when ALLOW_LOCAL_CUSTOM_DB=false
    manager.validate_connection_target("127.0.0.1", 5432)
    monkeypatch.setenv("ALLOW_LOCAL_CUSTOM_DB", "false")
    get_settings.cache_clear()
    try:
        try:
            manager.validate_connection_target("127.0.0.1", 5432)
            assert False, "Expected localhost block when ALLOW_LOCAL_CUSTOM_DB=false"
        except ConnectionValidationError:
            pass
    finally:
        monkeypatch.delenv("ALLOW_LOCAL_CUSTOM_DB", raising=False)
        get_settings.cache_clear()


def test_failed_connection_never_leaks_password(monkeypatch):
    secret = "SuperSecretPass!99"

    def failing_connect(**_kwargs):
        raise RuntimeError(f"connection failed for password={secret} on host")

    monkeypatch.setattr(cm_module.psycopg, "connect", failing_connect)
    client = TestClient(app)

    res = client.post(
        "/api/database/test-connection",
        json={
            "host": "localhost",
            "port": 5432,
            "database_name": "company_hr",
            "username": "postgres",
            "password": secret,
        },
    )
    assert res.status_code == 400
    assert secret not in res.text


def test_privilege_warning_for_write_user():
    ro_conn = FakePGConnection(write_capable=False)
    is_ro, warn = ConnectionManager.check_readonly_privileges(ro_conn)
    assert is_ro is True
    assert warn is None

    rw_conn = FakePGConnection(write_capable=True)
    is_ro_2, warn_2 = ConnectionManager.check_readonly_privileges(rw_conn)
    assert is_ro_2 is False
    assert warn_2 is not None and "read-only" in warn_2.lower()


def test_custom_db_connect_query_validation_session_isolation_and_disconnect(monkeypatch):
    monkeypatch.setattr(cm_module.psycopg, "connect", lambda **_kwargs: FakePGConnection(write_capable=True))
    monkeypatch.setattr(cm_module, "ConnectionPool", lambda **kwargs: FakePGPool(write_capable=True, **kwargs))

    fake_llm = FakeCustomLLM()
    monkeypatch.setattr(query_routes.sql_generator, "_llm", fake_llm)
    monkeypatch.setattr(query_routes.intent_verifier, "_llm", fake_llm)

    client = TestClient(app)

    # 1. Connect Session A to custom HR DB
    conn_res = client.post(
        "/api/database/connect",
        json={
            "session_id": "session-A",
            "connection_name": "HR Analytics",
            "host": "localhost",
            "port": 5432,
            "database_name": "company_hr",
            "username": "hr_user",
            "password": "my_hidden_password",
        },
    )
    assert conn_res.status_code == 200
    conn_data = conn_res.json()
    assert conn_data["mode"] == "custom"
    assert conn_data["is_readonly_account"] is False
    assert conn_data["security_warning"] is not None
    assert "my_hidden_password" not in conn_res.text
    assert [t["table_name"] for t in conn_data["schema"]["tables"]] == ["departments", "employees"]

    # 2. Session isolation: Session B still sees Sample Database
    status_b = client.get("/api/database/status?session_id=session-B")
    assert status_b.status_code == 200
    assert status_b.json()["mode"] == "sample"

    schema_b = client.get("/api/database/schema?session_id=session-B")
    assert schema_b.status_code == 200
    assert "customers" in [t["table_name"] for t in schema_b.json()["tables"]]

    # 3. Session A queries its custom HR DB
    q_res = client.post(
        "/query",
        json={"question": "Show employees earning more than 50000", "session_id": "session-A"},
    )
    assert q_res.status_code == 200
    q_data = q_res.json()
    assert q_data["status"] == "success"
    assert q_data["validation_status"] == "PASSED"
    assert q_data["verification_status"] == "VERIFIED"
    assert q_data["row_count"] == 2
    assert q_data["rows"][0]["full_name"] == "Priya Nair"

    # 4. Guarded /execute rejects sample table 'customers' & unsafe DELETE on Session A's custom schema
    reject_sample_table = client.post(
        "/execute",
        json={
            "session_id": "session-A",
            "sql": "SELECT full_name FROM customers",
            "clarified_intent": "List customers",
        },
    )
    assert reject_sample_table.status_code == 200
    assert reject_sample_table.json()["validation_status"] == "REJECTED"

    reject_delete = client.post(
        "/execute",
        json={
            "session_id": "session-A",
            "sql": "DELETE FROM employees",
            "clarified_intent": "Delete all employees",
        },
    )
    assert reject_delete.status_code == 200
    assert reject_delete.json()["validation_status"] == "REJECTED"

    # 5. Disconnect Session A -> reverts cleanly to Sample Database
    disc_res = client.post("/api/database/disconnect", json={"session_id": "session-A"})
    assert disc_res.status_code == 200
    assert disc_res.json()["mode"] == "sample"

    status_a_after = client.get("/api/database/status?session_id=session-A")
    assert status_a_after.status_code == 200
    assert status_a_after.json()["mode"] == "sample"


def test_dynamic_ambiguity_and_custom_schema_validation():
    inspector = SchemaInspector()
    hr_schema = inspector.inspect_connection(FakePGConnection(), database_name="company_hr", mode="custom")
    schema_prompt = inspector.to_schema_prompt_text(hr_schema)
    schema_dict = inspector.to_schema_dict(hr_schema)

    analyzer = IntentAnalyzer(llm_provider=None)
    detector = AmbiguityDetector(llm_provider=None)

    ambiguous_q = "Show me the best employees"
    intent_amb = analyzer.analyze(ambiguous_q, schema_prompt, schema_dict=schema_dict)
    amb_res = detector.detect(ambiguous_q, intent_amb, schema_prompt, schema_dict=schema_dict)
    assert amb_res.is_ambiguous is True
    assert "employees" in (amb_res.clarification_question or "").lower()

    clear_q = "Show employees earning more than 50000"
    intent_clear = analyzer.analyze(clear_q, schema_prompt, schema_dict=schema_dict)
    clear_res = detector.detect(clear_q, intent_clear, schema_prompt, schema_dict=schema_dict)
    assert clear_res.is_ambiguous is False

    validator = SQLValidator(max_rows=200)
    ok = validator.validate(
        "SELECT e.full_name, d.department_name, e.salary FROM employees e JOIN departments d ON e.department_id = d.department_id WHERE e.salary > 50000",
        schema_dict,
    )
    assert ok.is_valid is True
    assert set(ok.referenced_tables) == {"employees", "departments"}
