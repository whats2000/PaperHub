"""Dev server: runs the backend and restarts it when a watched ``.py`` file changes.

Replaces ``uvicorn --reload`` for ``scripts/start.ps1``. On Windows uvicorn
0.47's reloader sends ``CTRL_C_EVENT`` to the old worker and then waits for it
with no timeout; the event does not end the worker, so the reload stops at
"Reloading..." and the old code keeps serving with no error.

``watchfiles.run_process`` stops the old server itself: on Windows
``os.kill(pid, SIGINT)`` is ``TerminateProcess``, so a restart always happens.
The target is a function (a ``spawn`` child that calls ``uvicorn.run``), not a
command: stopping a ``uv run uvicorn …`` command would end only the ``uv``
wrapper and leave uvicorn holding the port.

The server runs without ``--reload`` inside the child, so uvicorn keeps the
Proactor event loop ``paperhub.app`` asks for on Windows."""

from __future__ import annotations

import argparse
import sys

import uvicorn
import watchfiles


def serve(app: str, host: str, port: int, app_dir: str | None) -> None:
    """Run one server process (the child ``watchfiles`` restarts)."""
    if app_dir:
        sys.path.insert(0, app_dir)
    uvicorn.run(app, host=host, port=port)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m paperhub.devserver", description=__doc__.splitlines()[0])
    parser.add_argument("--app", default="paperhub.app:app", help="ASGI app import string")
    parser.add_argument("--app-dir", default=None, help="directory to put first on sys.path for --app")
    parser.add_argument("--watch", default="src", help="directory whose .py files trigger a restart")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    a = parser.parse_args(argv)
    watchfiles.run_process(
        a.watch,
        target=serve,
        args=(a.app, a.host, a.port, a.app_dir),
        target_type="function",
        watch_filter=watchfiles.PythonFilter(),
    )


if __name__ == "__main__":
    main()
