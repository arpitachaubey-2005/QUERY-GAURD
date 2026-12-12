"""FastAPI application entrypoint for QueryGuard."""

from contextlib import asynccontextmanager
from pathlib import Path
import sys

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# Ensure imports work regardless of working directory (QueryGuard/ or QueryGuard/backend/)
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.config import get_settings
from backend.database import db_manager
from backend.routes.database_routes import router as database_router
from backend.routes.health import router as health_router
from backend.routes.query_routes import router as query_router
from backend.routes.schema_routes import router as schema_router
from backend.services.connection_manager import connection_manager


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Manage graceful shutdown of database connection pools."""
    yield
    connection_manager.close_all()
    db_manager.close()


settings = get_settings()

app = FastAPI(
    title="QueryGuard API",
    description="An Ambiguity-Aware and Self-Verifying Natural Language to SQL System",
    version="1.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# Register API routes
app.include_router(health_router)
app.include_router(schema_router)
app.include_router(database_router)
app.include_router(query_router)

# Serve frontend files directly so http://127.0.0.1:8000/ works out of the box
FRONTEND_DIR = PROJECT_ROOT / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")

    @app.get("/", include_in_schema=False)
    def serve_frontend():
        return FileResponse(str(FRONTEND_DIR / "index.html"))

    @app.get("/style.css", include_in_schema=False)
    def serve_frontend_css():
        return FileResponse(str(FRONTEND_DIR / "style.css"), media_type="text/css")

    @app.get("/script.js", include_in_schema=False)
    def serve_frontend_js():
        return FileResponse(str(FRONTEND_DIR / "script.js"), media_type="application/javascript")
