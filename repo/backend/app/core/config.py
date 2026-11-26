from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[3] / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    app_name: str = "Item Service"
    environment: Literal["development", "test", "production"] = "development"
    debug: bool = False
    host: str = "127.0.0.1"
    port: int = Field(default=8000, ge=1, le=65535)
    database_url: str = "postgresql+asyncpg://app:app@127.0.0.1:5432/app"
    redis_url: str = "redis://127.0.0.1:6379/0"
    celery_broker_url: str = "redis://127.0.0.1:6379/1"
    celery_result_backend: str = "redis://127.0.0.1:6379/2"
    cors_origins: str = "http://127.0.0.1:5173,http://localhost:5173"
    allowed_hosts: str = "127.0.0.1,localhost,testserver"
    auto_migrate: bool = True
    start_worker: bool = True
    worker_shutdown_timeout: int = Field(default=30, ge=1, le=300)

    @property
    def cors_origin_list(self) -> list[str]:
        return [part.strip() for part in self.cors_origins.split(",") if part.strip()]

    @property
    def allowed_host_list(self) -> list[str]:
        return [part.strip() for part in self.allowed_hosts.split(",") if part.strip()]

    @property
    def database_uri(self) -> str:
        return str(self.database_url)

    @property
    def redis_uri(self) -> str:
        return str(self.redis_url)

    @property
    def celery_broker_uri(self) -> str:
        return str(self.celery_broker_url)

    @property
    def celery_result_backend_uri(self) -> str:
        return str(self.celery_result_backend)


@lru_cache
def get_settings() -> Settings:
    return Settings()
