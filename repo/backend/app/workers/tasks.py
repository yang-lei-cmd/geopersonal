from datetime import UTC, datetime

from app.workers.celery_app import celery_app


@celery_app.task(name="app.workers.tasks.ping")  # type: ignore[untyped-decorator]
def ping() -> str:
    return datetime.now(UTC).isoformat()
