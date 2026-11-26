from app.core.errors import ItemNotFoundError
from app.repositories.item_repository import ItemRepository
from app.schemas.item import (
    ItemCreate,
    ItemCreateData,
    ItemData,
    ItemPage,
    ItemUpdate,
    ItemUpdateData,
)


class ItemService:
    def __init__(self, repository: ItemRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> ItemPage:
        return await self.repository.list(page, page_size)

    async def get(self, item_id: int) -> ItemData:
        item = await self.repository.get(item_id)
        if item is None:
            raise ItemNotFoundError(item_id)
        return item

    async def create(self, payload: ItemCreate) -> ItemData:
        data = ItemCreateData(name=payload.name, description=payload.description)
        return await self.repository.create(data)

    async def update(self, item_id: int, payload: ItemUpdate) -> ItemData:
        values = payload.model_dump(exclude_unset=True)
        data = ItemUpdateData.model_validate(values)
        item = await self.repository.update(item_id, data)
        if item is None:
            raise ItemNotFoundError(item_id)
        return item

    async def delete(self, item_id: int) -> None:
        if not await self.repository.delete(item_id):
            raise ItemNotFoundError(item_id)
