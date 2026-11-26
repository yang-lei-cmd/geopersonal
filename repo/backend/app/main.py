from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.router import api_router
from app.core.config import get_settings
from app.core.database import engine, get_session
from app.core.exceptions import register_exception_handlers
from app.core.openapi import ERROR_RESPONSES
from app.core.responses import success
from app.schemas.common import HealthData, Response
from app.services.health_service import HealthService

settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    yield
    await engine.dispose()


app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_host_list)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type"],
)
register_exception_handlers(app)
app.include_router(api_router, prefix="/api/v1")


@app.get(
    "/api/health", response_model=Response[HealthData], responses=ERROR_RESPONSES, tags=["health"]
)
async def health(session: Annotated[AsyncSession, Depends(get_session)]) -> JSONResponse:
    data: HealthData = await HealthService(session).check()
    return success(data)
