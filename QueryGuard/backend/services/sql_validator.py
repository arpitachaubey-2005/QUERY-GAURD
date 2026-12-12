"""SQLGlot-powered AST validator enforcing read-only, schema-safe PostgreSQL queries."""

from typing import Dict, List, Set, Tuple
import sqlglot
from sqlglot import exp
from sqlglot.errors import ParseError

from backend.config import get_settings
from backend.models.schemas import SQLValidationResult


def _optional_exp(*names: str) -> Tuple[type, ...]:
    classes = []
    for name in names:
        cls = getattr(exp, name, None)
        if isinstance(cls, type):
            classes.append(cls)
    return tuple(classes)


FORBIDDEN_AST_TYPES: Tuple[type, ...] = _optional_exp(
    "Insert",
    "Update",
    "Delete",
    "Drop",
    "Alter",
    "Create",
    "TruncateTable",
    "Truncate",
    "Command",
    "Merge",
    "Grant",
    "Revoke",
    "Copy",
    "Set",
    "Use",
    "Transaction",
    "Commit",
    "Rollback",
    "Lock",
    "Into",
    "Execute",
    "Prepare",
    "Analyze",
    "Vacuum",
)

BLOCKED_SCHEMAS: Set[str] = {
    "pg_catalog",
    "information_schema",
    "pg_toast",
    "pg_temp",
}

BLOCKED_FUNCTIONS: Set[str] = {
    "pg_sleep",
    "pg_read_file",
    "pg_read_binary_file",
    "pg_ls_dir",
    "pg_stat_file",
    "pg_terminate_backend",
    "pg_cancel_backend",
    "dblink",
    "dblink_exec",
    "lo_import",
    "lo_export",
    "query_to_xml",
}


class SQLValidator:
    """Validates generated SQL via SQLGlot AST parsing and schema allowlists."""

    def __init__(self, max_rows: int | None = None) -> None:
        self._max_rows = max_rows or get_settings().max_result_rows

    def validate(self, sql: str, schema_dict: Dict[str, List[str]]) -> SQLValidationResult:
        errors: List[str] = []
        warnings: List[str] = []

        if not sql or not sql.strip():
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=["Generated SQL is empty."],
            )

        # Normalize schema map to lowercase
        normalized_schema: Dict[str, Set[str]] = {
            table.lower(): {col.lower() for col in cols}
            for table, cols in schema_dict.items()
        }

        # 1. Parse with SQLGlot in PostgreSQL dialect
        try:
            statements = sqlglot.parse(sql, read="postgres")
        except ParseError as exc:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=[f"SQL syntax error: {exc}"],
            )

        non_empty_statements = [stmt for stmt in statements if stmt is not None]
        if len(non_empty_statements) == 0:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=["SQL contains no executable statements."],
            )

        if len(non_empty_statements) > 1:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=["Multiple SQL statements are prohibited. Only a single SELECT statement is allowed."],
            )

        stmt = non_empty_statements[0]

        # 2. Enforce read-only root type (SELECT or UNION of SELECTs, optionally with WITH CTEs)
        if not isinstance(stmt, (exp.Select, exp.Union)):
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=[f"Unsafe SQL operation '{type(stmt).__name__}' rejected. Only read-only SELECT queries are permitted."],
            )

        # 3. Walk entire AST to catch nested DML/DDL, SELECT INTO, or dangerous functions
        for node in stmt.walk():
            if FORBIDDEN_AST_TYPES and isinstance(node, FORBIDDEN_AST_TYPES):
                errors.append(
                    f"Prohibited SQL construct '{type(node).__name__}' detected inside query."
                )
            if isinstance(node, exp.Select) and node.args.get("into") is not None:
                errors.append("SELECT INTO statements are prohibited.")
            if isinstance(node, (exp.Func, exp.Anonymous)):
                fn_name = (node.sql_name() if hasattr(node, "sql_name") else str(node.this)).lower()
                if fn_name in BLOCKED_FUNCTIONS:
                    errors.append(f"Blocked administrative/dangerous function '{fn_name}' detected.")

        if errors:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=errors,
            )

        # 4. Collect CTE names so they are not mistaken for missing physical tables
        cte_names: Set[str] = {
            cte.alias_or_name.lower()
            for cte in stmt.find_all(exp.CTE)
            if cte.alias_or_name
        }

        # 5. Validate all physical table references against schema
        alias_to_table: Dict[str, str] = {}
        referenced_tables: List[str] = []

        for tbl in stmt.find_all(exp.Table):
            schema_name = (tbl.db or "").lower()
            table_name = (tbl.name or "").lower()

            if schema_name and schema_name in BLOCKED_SCHEMAS:
                errors.append(f"Access to system schema '{schema_name}' is prohibited.")
                continue
            if schema_name and schema_name != "public":
                errors.append(f"Unknown or disallowed schema '{schema_name}'.")
                continue

            if not table_name:
                continue

            if table_name in cte_names:
                if tbl.alias_or_name:
                    alias_to_table[tbl.alias_or_name.lower()] = table_name
                continue

            if table_name not in normalized_schema:
                errors.append(f"Unknown table '{table_name}' does not exist in the database schema.")
                continue

            if table_name not in referenced_tables:
                referenced_tables.append(table_name)

            alias_to_table[table_name] = table_name
            if tbl.alias_or_name:
                alias_to_table[tbl.alias_or_name.lower()] = table_name

        if errors:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=errors,
                referenced_tables=referenced_tables,
            )

        if not referenced_tables and not cte_names:
            warnings.append("Query does not reference any database table.")

        # 6. Validate column references against referenced physical tables
        select_aliases: Set[str] = {
            alias_node.alias.lower()
            for alias_node in stmt.find_all(exp.Alias)
            if alias_node.alias
        }
        all_valid_cols_in_query: Set[str] = set()
        for tname in referenced_tables:
            all_valid_cols_in_query.update(normalized_schema.get(tname, set()))

        for col in stmt.find_all(exp.Column):
            if isinstance(col.this, exp.Star) or col.name == "*":
                continue
            col_name = (col.name or "").lower()
            if not col_name:
                continue

            qualifier = (col.table or "").lower()
            if qualifier:
                if qualifier in cte_names:
                    continue
                target_table = alias_to_table.get(qualifier)
                if target_table is None:
                    errors.append(f"Column '{qualifier}.{col_name}' references unknown table or alias '{qualifier}'.")
                elif target_table not in cte_names and col_name not in normalized_schema.get(target_table, set()):
                    errors.append(
                        f"Column '{col_name}' does not exist on table '{target_table}'."
                    )
            else:
                if col_name in select_aliases or cte_names:
                    continue
                if referenced_tables and col_name not in all_valid_cols_in_query:
                    errors.append(
                        f"Column '{col_name}' does not exist in referenced tables ({', '.join(referenced_tables)})."
                    )

        if errors:
            return SQLValidationResult(
                is_valid=False,
                status="REJECTED",
                errors=errors,
                referenced_tables=referenced_tables,
            )

        # 7. Enforce safe LIMIT ceiling on top-level query
        limit_node = stmt.args.get("limit")
        if limit_node is None:
            stmt = stmt.limit(self._max_rows)
            warnings.append(f"Added safety LIMIT {self._max_rows}.")
        elif isinstance(limit_node.expression, exp.Literal) and limit_node.expression.is_int:
            requested_limit = int(limit_node.expression.this)
            if requested_limit > self._max_rows:
                stmt = stmt.limit(self._max_rows)
                warnings.append(f"Clamped LIMIT from {requested_limit} to {self._max_rows}.")

        sanitized_sql = stmt.sql(dialect="postgres")
        return SQLValidationResult(
            is_valid=True,
            status="PASSED",
            sanitized_sql=sanitized_sql,
            warnings=warnings,
            referenced_tables=referenced_tables,
        )
