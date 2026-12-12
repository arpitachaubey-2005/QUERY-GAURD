"""Schema inspection route exposing tables, columns, and foreign key relationships."""

from fastapi import APIRouter

from backend.database import db_manager
from backend.models.schemas import SchemaResponse

router = APIRouter(tags=["Schema"])


@router.get("/schema", response_model=SchemaResponse, summary="Get database schema")
def get_database_schema() -> SchemaResponse:
    """Return the e-commerce database tables, columns, and relationships."""
    return db_manager.get_schema_metadata()
