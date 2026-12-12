"""PostgreSQL metadata schema inspector for Sample and Custom database modes."""

from typing import Dict, List, Literal, Optional, Tuple
import psycopg
from psycopg.rows import dict_row

from backend.models.schemas import (
    ColumnSchema,
    RelationshipSchema,
    SchemaResponse,
    TableSchema,
)


class SchemaInspector:
    """
    Inspects PostgreSQL catalog metadata (tables, columns, types, PKs, FKs)
    without reading actual user table data.
    """

    COLUMNS_QUERY = """
        SELECT table_name, column_name, data_type, is_nullable
        FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY table_name, ordinal_position;
    """

    CONSTRAINTS_QUERY = """
        SELECT
            tc.table_name,
            kcu.column_name,
            tc.constraint_type,
            ccu.table_name AS foreign_table_name,
            ccu.column_name AS foreign_column_name
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.key_column_usage AS kcu
            ON tc.constraint_name = kcu.constraint_name
           AND tc.table_schema = kcu.table_schema
           AND tc.table_name = kcu.table_name
        LEFT JOIN information_schema.constraint_column_usage AS ccu
            ON ccu.constraint_name = tc.constraint_name
           AND ccu.table_schema = tc.table_schema
        WHERE tc.table_schema = 'public'
          AND tc.constraint_type IN ('PRIMARY KEY', 'FOREIGN KEY');
    """

    def inspect_connection(
        self,
        conn: psycopg.Connection,
        database_name: str,
        mode: Literal["sample", "custom"] = "custom",
        default_descriptions: Optional[Dict[str, str]] = None,
    ) -> SchemaResponse:
        """Inspect public schema metadata using an existing read-only PostgreSQL connection."""
        with conn.cursor(row_factory=dict_row) as cur:
            cur.execute(self.COLUMNS_QUERY)
            col_rows = cur.fetchall()

            cur.execute(self.CONSTRAINTS_QUERY)
            constraint_rows = cur.fetchall()

        return self.build_schema_response(
            database_name=database_name,
            mode=mode,
            col_rows=col_rows,
            constraint_rows=constraint_rows,
            default_descriptions=default_descriptions,
        )

    @staticmethod
    def build_schema_response(
        database_name: str,
        mode: Literal["sample", "custom"],
        col_rows: List[Dict[str, object]],
        constraint_rows: List[Dict[str, object]],
        default_descriptions: Optional[Dict[str, str]] = None,
    ) -> SchemaResponse:
        """Build a normalized SchemaResponse from raw information_schema rows."""
        pk_map = set()
        fk_map: Dict[Tuple[str, str], str] = {}
        seen_rels = set()
        relationships: List[RelationshipSchema] = []

        for row in constraint_rows:
            tname = str(row["table_name"])
            cname = str(row["column_name"])
            ctype = str(row["constraint_type"])
            key = (tname, cname)

            if ctype == "PRIMARY KEY":
                pk_map.add(key)
            elif ctype == "FOREIGN KEY" and row.get("foreign_table_name") and row.get("foreign_column_name"):
                ftable = str(row["foreign_table_name"])
                fcol = str(row["foreign_column_name"])
                fk_map[key] = f"{ftable}.{fcol}"
                rel_key = (tname, cname, ftable, fcol)
                if rel_key not in seen_rels:
                    seen_rels.add(rel_key)
                    relationships.append(
                        RelationshipSchema(
                            from_table=tname,
                            from_column=cname,
                            to_table=ftable,
                            to_column=fcol,
                            relationship_type="many-to-one",
                        )
                    )

        descriptions = default_descriptions or {}
        grouped: Dict[str, List[ColumnSchema]] = {}
        for row in col_rows:
            tname = str(row["table_name"])
            cname = str(row["column_name"])
            grouped.setdefault(tname, []).append(
                ColumnSchema(
                    name=cname,
                    data_type=str(row["data_type"]),
                    is_nullable=(str(row["is_nullable"]).upper() == "YES"),
                    is_primary_key=(tname, cname) in pk_map,
                    is_foreign_key=(tname, cname) in fk_map,
                    references=fk_map.get((tname, cname)),
                )
            )

        tables = [
            TableSchema(
                table_name=tname,
                description=descriptions.get(tname, f"PostgreSQL table with {len(cols)} columns."),
                columns=cols,
            )
            for tname, cols in grouped.items()
        ]

        return SchemaResponse(
            database_name=database_name,
            mode=mode,
            tables=tables,
            relationships=relationships,
        )

    @staticmethod
    def to_schema_dict(schema: SchemaResponse) -> Dict[str, List[str]]:
        """Return {table_name: [column_names]} map for SQLGlot validation."""
        return {
            table.table_name: [col.name for col in table.columns]
            for table in schema.tables
        }

    @staticmethod
    def to_schema_prompt_text(schema: SchemaResponse) -> str:
        """Render discovered tables, columns, keys, and relationships for Gemini prompts."""
        lines: List[str] = [f"PostgreSQL Database Schema ({schema.database_name}):"]
        if not schema.tables:
            lines.append("  (No public tables found in this database.)")
            return "\n".join(lines)

        for table in schema.tables:
            lines.append(f"\nTable {table.table_name} ({table.description}):")
            for col in table.columns:
                flags = []
                if col.is_primary_key:
                    flags.append("PK")
                if col.is_foreign_key and col.references:
                    flags.append(f"FK -> {col.references}")
                if not col.is_nullable:
                    flags.append("NOT NULL")
                flag_str = f" [{', '.join(flags)}]" if flags else ""
                lines.append(f"  - {col.name}: {col.data_type}{flag_str}")

        lines.append("\nTable Relationships:")
        if schema.relationships:
            for rel in schema.relationships:
                lines.append(
                    f"  - {rel.from_table}.{rel.from_column} -> {rel.to_table}.{rel.to_column} ({rel.relationship_type})"
                )
        else:
            lines.append("  - None declared via foreign key constraints.")

        return "\n".join(lines)


schema_inspector = SchemaInspector()
