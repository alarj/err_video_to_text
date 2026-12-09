from __future__ import annotations

from pathlib import Path
import os

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from starlette.middleware.sessions import SessionMiddleware

from app.api.routes import router
from app.auth import router as auth_router


PROJECT_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(PROJECT_ROOT / ".env")

from app.database.oracle import test_connection  # noqa: E402


session_secret = os.getenv("SESSION_SECRET", "").strip()
if not session_secret:
    raise RuntimeError("SESSION_SECRET is required")

app = FastAPI(title="ERR2TEXT API", version="0.1.0")
app.state.google_client_id = os.getenv("GOOGLE_CLIENT_ID", "").strip()
app.add_middleware(
    SessionMiddleware,
    secret_key=session_secret,
    session_cookie="err2text_session",
    same_site="lax",
    https_only=True,
    max_age=12 * 60 * 60,
)
app.include_router(auth_router)
app.include_router(router, prefix="/api/v1")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/oracle")
def oracle_health() -> dict[str, object]:
    try:
        return test_connection()
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail={"ok": False, "database": "oracle", "error": type(exc).__name__},
        ) from exc
