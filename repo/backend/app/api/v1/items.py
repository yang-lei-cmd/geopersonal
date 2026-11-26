from typing import Annotated

from fastapi import APIRouter, Path, Query, status
from fastapi.responses import JSONResponse

from app.core.dependencies import ItemServiceDep
from app.core.openapi import ERROR_RESPONSES
from app.core.responses import success
from app.schemas.common import Response
from app.schemas.item import ItemCreate, ItemData, ItemPage, ItemUpdate

router = APIRouter(prefix="/items", tags=["items"])


@router.get("", response_model=Response[ItemPage], responses=ERROR_RESPONSES)
async def list_items(
    service: ItemServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data: ItemPage = await service.list(page, page_size)
    return success(data)


@router.post(
    "",
    response_model=Response[ItemData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_item(payload: ItemCreate, service: ItemServiceDep) -> JSONResponse:
    data: ItemData = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get("/{item_id}", response_model=Response[ItemData], responses=ERROR_RESPONSES)
async def get_item(item_id: Annotated[int, Path(gt=0)], service: ItemServiceDep) -> JSONResponse:
    data: ItemData = await service.get(item_id)
    return success(data)


@router.patch("/{item_id}", response_model=Response[ItemData], responses=ERROR_RESPONSES)
async def update_item(
    item_id: Annotated[int, Path(gt=0)], payload: ItemUpdate, service: ItemServiceDep
) -> JSONResponse:
    data: ItemData = await service.update(item_id, payload)
    return success(data)


@router.delete("/{item_id}", response_model=Response[None], responses=ERROR_RESPONSES)
async def delete_item(item_id: Annotated[int, Path(gt=0)], service: ItemServiceDep) -> JSONResponse:
    await service.delete(item_id)
    return success(None)
