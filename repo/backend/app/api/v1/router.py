from fastapi import APIRouter

from app.api.v1 import geo, items

api_router = APIRouter()
api_router.include_router(items.router)
api_router.include_router(geo.router)
