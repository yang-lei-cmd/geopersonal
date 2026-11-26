from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

ItemName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class ItemCreate(BaseModel):
    name: ItemName
    description: str | None = Field(default=None, max_length=2000)


class ItemUpdate(BaseModel):
    name: ItemName | None = None
    description: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def reject_empty_update(self) -> "ItemUpdate":
        if not self.model_fields_set:
            raise ValueError("At least one field is required")
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Name cannot be null")
        return self


class ItemCreateData(BaseModel):
    name: str
    description: str | None


class ItemUpdateData(BaseModel):
    name: str | None = None
    description: str | None = None


class ItemData(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime


class ItemPage(BaseModel):
    items: list[ItemData]
    total: int
    page: int
    page_size: int
