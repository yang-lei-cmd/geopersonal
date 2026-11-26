from celery import Celery

from app.core.config import get_settings

settings = get_settings()
celery_app = Celery(
    "item_service",
    broker=settings.celery_broker_uri,
    backend=settings.celery_result_backend_uri,
    include=["app.workers.tasks", "app.workers.geo_tasks"],
)
celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    broker_connection_retry_on_startup=True,
    worker_pool="solo" if __import__("os").name == "nt" else "prefork",
)
