import signal
import subprocess
import sys
import time
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent

from app.core.config import get_settings  # noqa: E402


def migrate() -> None:
    for attempt in range(30):
        result = subprocess.run(
            [sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND_DIR, check=False
        )
        if result.returncode == 0:
            return
        if attempt == 29:
            raise RuntimeError("Database migration failed")
        time.sleep(1)


def main() -> None:
    settings = get_settings()
    if settings.auto_migrate:
        migrate()
    worker: subprocess.Popen[bytes] | None = None
    if settings.start_worker:
        worker = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "celery",
                "-A",
                "app.workers.celery_app",
                "worker",
                "--loglevel=INFO",
            ],
            cwd=BACKEND_DIR,
        )
    try:
        if "--production" in sys.argv:
            sys.argv = [
                "gunicorn",
                "app.main:app",
                "--config",
                str(BACKEND_DIR / "gunicorn.conf.py"),
            ]
            from gunicorn.app.wsgiapp import run

            run()
        else:
            import uvicorn

            uvicorn.run(
                "app.main:app",
                host=settings.host,
                port=settings.port,
                reload=settings.debug,
            )
    finally:
        if worker is not None and worker.poll() is None:
            worker.send_signal(signal.SIGTERM)
            try:
                worker.wait(timeout=settings.worker_shutdown_timeout)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait()


if __name__ == "__main__":
    main()
