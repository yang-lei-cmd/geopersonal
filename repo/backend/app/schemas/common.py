from pydantic import BaseModel, ConfigDict


class Response[DataT](BaseModel):
    code: int
    message: str
    data: DataT


class HealthData(BaseModel):
    model_config = ConfigDict(strict=True)

    status: str
    database: str
    redis: str
    queue: str


class ErrorDetail(BaseModel):
    field: str
    message: str
