import asyncio

from redis.asyncio import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.schemas.common import HealthData
from app.workers.celery_app import celery_app


class HealthService:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def check(self) -> HealthData:
        database_ok, redis_ok, queue_ok = await asyncio.gather(
            self._database(), self._redis(), self._queue()
        )
        return HealthData(
            status="ok" if all((database_ok, redis_ok, queue_ok)) else "degraded",
            database="up" if database_ok else "down",
            redis="up" if redis_ok else "down",
            queue="up" if queue_ok else "down",
        )

    async def _database(self) -> bool:
        try:
            await self.session.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    async def _redis(self) -> bool:
        client: Redis = Redis.from_url(
            get_settings().redis_uri, socket_connect_timeout=1, socket_timeout=1
        )
        try:
            return bool(await client.ping())
        except Exception:
            return False
        finally:
            await client.aclose()

    async def _queue(self) -> bool:
        try:
            result = await asyncio.to_thread(celery_app.control.ping, timeout=1)
            return bool(result)
        except Exception:
            return False
