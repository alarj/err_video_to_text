from pathlib import Path


def test_expired_api_session_redirects_before_error_rendering() -> None:
    source = Path("frontend_dist/assets/app.js").read_text(encoding="utf-8")

    status_check = source.index("if (response.status === 401)")
    generic_error = source.index("if (!response.ok)", status_check)
    redirect = source.index('window.location.replace("/")')

    assert redirect < status_check < generic_error
    assert "return new Promise(() => {});" in source[status_check:generic_error]
    assert '$("#appShell").classList.add("hidden")' in source[:status_check]
