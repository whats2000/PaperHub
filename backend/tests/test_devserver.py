"""The dev server serves an edited file's new code.

uvicorn 0.47's own ``--reload`` stops at "Reloading..." on Windows: it sends
``CTRL_C_EVENT`` to the old worker and waits for it forever, so the old code
keeps serving with no error. This starts the real dev server on a tiny app,
edits the app, and checks the new response comes back."""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

APP = """async def app(scope, receive, send):
    if scope["type"] != "http":
        return
    await send({"type": "http.response.start", "status": 200, "headers": []})
    await send({"type": "http.response.body", "body": b"%s"})
"""


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _get(port: int) -> str | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=2) as r:
            return str(r.read().decode())
    except OSError:
        return None


def _wait_for(port: int, want: str, seconds: float) -> str | None:
    got = None
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        got = _get(port)
        if got == want:
            return got
        time.sleep(0.3)
    return got


def _stop_tree(proc: subprocess.Popen[bytes]) -> None:
    if sys.platform == "win32":
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, check=False)
    else:
        proc.kill()
    proc.wait(timeout=10)


def test_an_edited_file_is_served_after_the_reload(tmp_path: Path) -> None:
    (tmp_path / "mini.py").write_text(APP % "v1", encoding="utf-8")
    port = _free_port()
    proc = subprocess.Popen(
        [
            sys.executable, "-m", "paperhub.devserver",
            "--app", "mini:app", "--app-dir", str(tmp_path),
            "--watch", str(tmp_path), "--host", "127.0.0.1", "--port", str(port),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        # Each edit keeps the file's size and can land in the same second as
        # the last one, so a cached .pyc would still match and serve the old
        # code. Real edits are not that close; the test turns the cache off.
        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
    )
    try:
        assert _wait_for(port, "v1", 30) == "v1"
        (tmp_path / "mini.py").write_text(APP % "v2", encoding="utf-8")
        assert _wait_for(port, "v2", 30) == "v2"
        # A second edit too: the first reload must not leave it stuck.
        (tmp_path / "mini.py").write_text(APP % "v3", encoding="utf-8")
        assert _wait_for(port, "v3", 30) == "v3"
    finally:
        _stop_tree(proc)
