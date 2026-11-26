from enum import StrEnum


class ErrorCode(StrEnum):
    OK = "OK"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    ITEM_NOT_FOUND = "ITEM_NOT_FOUND"
    BAD_REQUEST = "BAD_REQUEST"
    DEPENDENCY_UNAVAILABLE = "DEPENDENCY_UNAVAILABLE"
    INTERNAL_ERROR = "INTERNAL_ERROR"


class AppError(Exception):
    def __init__(self, code: ErrorCode, message: str, status_code: int) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


class ItemNotFoundError(AppError):
    def __init__(self, item_id: int) -> None:
        super().__init__(ErrorCode.ITEM_NOT_FOUND, f"Item {item_id} was not found", 404)
