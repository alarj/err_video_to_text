from __future__ import annotations

from dataclasses import dataclass
import json
import secrets
import urllib.error
import urllib.parse
import urllib.request
import uuid

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from app.database.oracle import connection


GOOGLE_TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo"
UNSAFE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


@dataclass(frozen=True)
class AppUser:
    user_id: int
    public_id: str
    email: str
    display_name: str
    role_code: str
    enabled: bool

    @property
    def is_admin(self) -> bool:
        return self.role_code == "ADMIN"


class GoogleAuthRequest(BaseModel):
    id_token: str


router = APIRouter(prefix="/api/auth", tags=["auth"])


def current_user(request: Request) -> AppUser:
    user_id = request.session.get("user_id")
    if not isinstance(user_id, int):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    try:
        user = _get_user(user_id)
    except KeyError as exc:
        request.session.clear()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required") from exc
    if not user.enabled:
        request.session.clear()
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled")
    return user


def admin_user(request: Request, user: AppUser = Depends(current_user)) -> AppUser:
    if not user.is_admin:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Administrator role required")
    if request.method.upper() in UNSAFE_METHODS:
        expected = request.session.get("csrf_token")
        supplied = request.headers.get("X-CSRF-Token")
        if not isinstance(expected, str) or not supplied or not secrets.compare_digest(expected, supplied):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid CSRF token")
    return user


@router.get("/google/config")
def google_config(request: Request) -> dict[str, object]:
    client_id = str(request.app.state.google_client_id or "")
    return {"enabled": bool(client_id), "client_id": client_id}


@router.post("/google")
async def google_login(body: GoogleAuthRequest, request: Request) -> dict[str, object]:
    client_id = str(request.app.state.google_client_id or "")
    if not client_id:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Google login is not configured")
    profile = await run_in_threadpool(_verify_google_id_token, body.id_token, client_id)
    user = await run_in_threadpool(
        _get_or_create_google_user,
        str(profile["sub"]),
        str(profile["email"]).strip().lower(),
        str(profile.get("name") or profile["email"]),
    )
    if not user.enabled:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Account is disabled")
    request.session.clear()
    request.session["user_id"] = user.user_id
    request.session["csrf_token"] = secrets.token_urlsafe(32)
    return {"ok": True}


@router.get("/me")
def auth_me(request: Request, user: AppUser = Depends(current_user)) -> dict[str, object]:
    return {
        "user_id": user.user_id,
        "public_id": user.public_id,
        "email": user.email,
        "display_name": user.display_name,
        "role": user.role_code,
        "csrf_token": request.session.get("csrf_token"),
    }


@router.post("/logout")
def logout(request: Request, user: AppUser = Depends(current_user)) -> dict[str, bool]:
    del user
    expected = request.session.get("csrf_token")
    supplied = request.headers.get("X-CSRF-Token")
    if not isinstance(expected, str) or not supplied or not secrets.compare_digest(expected, supplied):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid CSRF token")
    request.session.clear()
    return {"ok": True}


def _verify_google_id_token(id_token: str, client_id: str) -> dict[str, object]:
    url = f"{GOOGLE_TOKENINFO_URL}?{urllib.parse.urlencode({'id_token': id_token})}"
    request = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            profile = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google login failed") from exc
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail="Google authentication is unavailable") from exc
    return _validate_google_profile(profile, client_id)


def _validate_google_profile(profile: object, client_id: str) -> dict[str, object]:
    if not isinstance(profile, dict):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google login failed")
    subject = profile.get("sub")
    email = profile.get("email")
    verified = profile.get("email_verified")
    if (
        profile.get("aud") != client_id
        or verified not in (True, "true")
        or not isinstance(subject, str)
        or not subject.strip()
        or not isinstance(email, str)
        or not email.strip()
    ):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Google login failed")
    return profile


def _get_or_create_google_user(subject: str, email: str, display_name: str) -> AppUser:
    with connection() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT user_id
                 FROM app_users
                WHERE identity_provider = 'GOOGLE' AND external_subject = :subject
                  AND end_date IS NULL""",
            {"subject": subject},
        )
        row = cursor.fetchone()
        if row is None:
            user_var = cursor.var(int)
            cursor.execute(
                """INSERT INTO app_users
                       (public_id, identity_provider, external_subject, email,
                        display_name, role_code, enabled)
                   VALUES (:public_id, 'GOOGLE', :subject, :email,
                           :display_name, 'USER', 1)
                   RETURNING user_id INTO :user_id""",
                {
                    "public_id": str(uuid.uuid4()),
                    "subject": subject,
                    "email": email,
                    "display_name": display_name[:250],
                    "user_id": user_var,
                },
            )
            user_id = int(user_var.getvalue()[0])
        else:
            user_id = int(row[0])
            cursor.execute(
                """UPDATE app_users
                      SET email = :email, display_name = :display_name,
                          last_updated = SYSTIMESTAMP
                    WHERE user_id = :user_id AND end_date IS NULL""",
                {"email": email, "display_name": display_name[:250], "user_id": user_id},
            )
        conn.commit()
    return _get_user(user_id)


def _get_user(user_id: int) -> AppUser:
    with connection() as conn:
        cursor = conn.cursor()
        cursor.execute(
            """SELECT user_id, public_id, email, display_name, role_code, enabled
                 FROM app_users
                WHERE user_id = :user_id AND end_date IS NULL""",
            {"user_id": user_id},
        )
        row = cursor.fetchone()
    if row is None:
        raise KeyError(user_id)
    return AppUser(
        user_id=int(row[0]),
        public_id=str(row[1]),
        email=str(row[2] or ""),
        display_name=str(row[3] or row[2] or ""),
        role_code=str(row[4]),
        enabled=bool(row[5]),
    )
