from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.item import Item
from app.schemas.item import ItemCreateData, ItemData, ItemPage, ItemUpdateData


class ItemRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> ItemPage:
        total = await self.session.scalar(select(func.count()).select_from(Item))
        result = await self.session.scalars(
            select(Item).order_by(Item.id.desc()).offset((page - 1) * page_size).limit(page_size)
        )
        records: Sequence[Item] = result.all()
        return ItemPage(
            items=[ItemData.model_validate(record) for record in records],
            total=total or 0,
            page=page,
            page_size=page_size,
        )

    async def get(self, item_id: int) -> ItemData | None:
        record = await self.session.get(Item, item_id)
        return ItemData.model_validate(record) if record is not None else None

    async def create(self, data: ItemCreateData) -> ItemData:
        record = Item(name=data.name, description=data.description)
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return ItemData.model_validate(record)

    async def update(self, item_id: int, data: ItemUpdateData) -> ItemData | None:
        record = await self.session.get(Item, item_id)
        if record is None:
            return None
        for field, value in data.model_dump(exclude_unset=True).items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return ItemData.model_validate(record)

    async def delete(self, item_id: int) -> bool:
        record = await self.session.get(Item, item_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True
