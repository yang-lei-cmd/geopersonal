from fastapi.responses import JSONResponse

from app.schemas.common import Response


def success[DataT](data: DataT, message: str = "ok", status_code: int = 200) -> JSONResponse:
    body = Response[DataT](code=0, message=message, data=data)
    return JSONResponse(status_code=status_code, content=body.model_dump(mode="json"))
