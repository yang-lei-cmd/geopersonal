from app.core.config import get_settings

settings = get_settings()
bind = f"{settings.host}:{settings.port}"
worker_class = "uvicorn.workers.UvicornWorker"
workers = 1
timeout = 60
accesslog = "-"
errorlog = "-"
