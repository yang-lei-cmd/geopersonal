from typing import Any

from app.schemas.common import ErrorDetail, Response

ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    404: {"model": Response[None]},
    422: {"model": Response[list[ErrorDetail]]},
    500: {"model": Response[None]},
}
