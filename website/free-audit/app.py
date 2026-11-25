"""Single production entry point for the GEO free diagnosis service."""
from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from audit_config import (
    AI_RATE_PER_DAY,
    APP_VERSION,
    CORS_ORIGINS,
    HOST,
    LEAD_RATE_PER_HOUR,
    MAX_BODY_BYTES,
    PORT,
    PRIVACY_VERSION,
    REPORT_RATE_PER_HOUR,
    REPORT_TTL_DAYS,
    SCAN_RATE_PER_HOUR,
)
from audit_providers import DeepSeekProvider, WebsiteProvider
from audit_questions import resolve_industry
from audit_reporting import report_docx, report_html, report_pdf
from audit_security import (
    apply_security_headers,
    client_ip,
    normalize_brand,
    normalize_website,
    valid_email,
)
from audit_service import AuditService
from audit_store import AuditStore

BASE_DIR = Path(__file__).resolve().parent
store = AuditStore()
service = AuditService(store, WebsiteProvider(), DeepSeekProvider())


@asynccontextmanager
async def lifespan(_app: FastAPI):
    store.cleanup_expired()
    yield


app = FastAPI(title="GEO 免费诊断", version=APP_VERSION, lifespan=lifespan)
if CORS_ORIGINS:
    app.add_middleware(CORSMiddleware, allow_origins=CORS_ORIGINS, allow_methods=["GET", "POST", "DELETE"], allow_headers=["Content-Type", "Authorization"])
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")


class AuditRequest(BaseModel):
    brand: str = Field(min_length=1, max_length=100)
    website_url: str = Field(min_length=1, max_length=2048)
    industry: str = "generic"
    custom_industry: str = Field(default="", max_length=60)
    aliases: list[str] = Field(default_factory=list, max_length=8)
    include_ai: bool = True
    privacy_acknowledged: bool


class LeadRequest(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(min_length=3, max_length=254)
    question: str = Field(default="", max_length=1000)
    privacy_acknowledged: bool


@app.middleware("http")
async def security_middleware(request: Request, call_next):
    length = request.headers.get("content-length")
    if length and length.isdigit() and int(length) > MAX_BODY_BYTES:
        return JSONResponse({"detail": "请求内容过大"}, status_code=413)
    response = await call_next(request)
    apply_security_headers(response, request.url.path)
    return response


@app.exception_handler(ValueError)
async def value_error_handler(request: Request, exc: ValueError):
    # User-input validation errors carry the user_input marker -> 422 with the message.
    # Program-level ValueErrors surface as 500 so misbehavior is not masked.
    status = 422 if getattr(exc, "user_input", False) else 500
    detail = str(exc) if getattr(exc, "user_input", False) else "服务器内部错误"
    return JSONResponse({"detail": detail}, status_code=status)


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(_request: Request, exc: StarletteHTTPException):
    return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, _exc: RequestValidationError):
    return JSONResponse({"detail": "提交字段不完整或格式不正确，请检查后重试"}, status_code=422)


def limited(request: Request, action: str, limit: int, window: int) -> None:
    if not store.consume(f"{action}:{client_ip(request)}", limit, window):
        raise HTTPException(status_code=429, detail="操作过于频繁，请稍后重试")


def token(request: Request) -> str:
    header = request.headers.get("authorization", "")
    return header[7:].strip() if header.lower().startswith("bearer ") else ""


def authorize(request: Request, run_id: str, manage: bool = False) -> None:
    try:
        store.authorize(run_id, token(request), manage)
    except PermissionError as exc:
        if str(exc) == "expired":
            raise HTTPException(status_code=410, detail="报告已过期，请重新诊断") from exc
        raise HTTPException(status_code=403, detail="报告访问凭证无效或已过期") from exc


@app.get("/", response_class=HTMLResponse)
async def index() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html")


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"status": "ok", "version": APP_VERSION, "real_ai_available": service.ai.available,
            "privacy_version": PRIVACY_VERSION, "report_ttl_days": REPORT_TTL_DAYS}


@app.post("/api/audits", status_code=201)
async def create_audit(payload: AuditRequest, request: Request) -> JSONResponse:
    if not payload.privacy_acknowledged:
        raise HTTPException(status_code=422, detail="请先阅读并同意数据使用说明")
    limited(request, "audit", SCAN_RATE_PER_HOUR, 3600)
    brand = normalize_brand(payload.brand)
    website_url = normalize_website(payload.website_url)
    include_ai = payload.include_ai and service.ai.available
    if include_ai:
        limited(request, "ai", AI_RATE_PER_DAY, 86400)
    industry_key, industry_label, _ = resolve_industry(payload.industry, payload.custom_industry)
    run_id, access_token, manage_token = store.create_run(
        brand, website_url, industry_key, industry_label, include_ai
    )
    try:
        snapshot = await service.run_created(run_id, brand, website_url, industry_key,
                                             payload.custom_industry, payload.aliases, include_ai)
    except Exception:
        store.finish_run(run_id, "failed")
        partial = store.build_snapshot(run_id, APP_VERSION, "free-double-snapshot.v1", [])
        store.save_snapshot(run_id, partial)
        raise HTTPException(status_code=500, detail="诊断未能完成，请稍后重试") from None
    return JSONResponse({"run_id": run_id, "access_token": access_token,
                         "manage_token": manage_token, "result": snapshot}, status_code=201)


@app.get("/api/audits/{run_id}")
async def get_audit(run_id: str, request: Request) -> dict[str, Any]:
    limited(request, "report", REPORT_RATE_PER_HOUR, 3600)
    authorize(request, run_id)
    result = store.get_snapshot(run_id)
    if result is None:
        raise HTTPException(status_code=404, detail="诊断报告不存在")
    return result


@app.post("/api/audits/{run_id}/leads", status_code=201)
async def create_lead(run_id: str, payload: LeadRequest, request: Request) -> dict[str, str]:
    authorize(request, run_id)
    if not payload.privacy_acknowledged:
        raise HTTPException(status_code=422, detail="提交联系方式前请同意隐私说明")
    limited(request, "lead", LEAD_RATE_PER_HOUR, 3600)
    try:
        lead_id = store.save_lead(run_id, " ".join(payload.name.strip().split()),
                                  valid_email(payload.email), payload.question.strip())
    except Exception as exc:
        if "UNIQUE constraint" in str(exc):
            raise HTTPException(status_code=409, detail="该邮箱已为此报告提交过咨询") from exc
        raise
    return {"lead_id": lead_id, "status": "received", "message": "咨询信息已保存，请保留此编号供后续查询"}


@app.get("/api/audits/{run_id}/report/{fmt}")
async def download_report(run_id: str, fmt: str, request: Request) -> Response:
    limited(request, "report", REPORT_RATE_PER_HOUR, 3600)
    authorize(request, run_id)
    snapshot = store.get_snapshot(run_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="诊断报告不存在")
    if fmt == "json":
        return JSONResponse(snapshot, headers={"Content-Disposition": f'attachment; filename="geo-audit-{run_id[:8]}.json"'})
    if fmt == "docx":
        content, media = report_docx(snapshot), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    elif fmt == "pdf":
        content, media = report_pdf(snapshot), "application/pdf"
    else:
        raise HTTPException(status_code=404, detail="不支持的报告格式")
    return Response(content, media_type=media, headers={"Content-Disposition": f'attachment; filename="geo-audit-{run_id[:8]}.{fmt}"'})


@app.get("/report", response_class=HTMLResponse)
async def view_report(run_id: str, request: Request) -> HTMLResponse:
    authorize(request, run_id)
    snapshot = store.get_snapshot(run_id)
    if snapshot is None:
        raise HTTPException(status_code=404, detail="诊断报告不存在")
    return HTMLResponse(report_html(snapshot))


@app.delete("/api/audits/{run_id}")
async def delete_audit(run_id: str, request: Request) -> dict[str, str]:
    authorize(request, run_id, manage=True)
    store.delete_run(run_id)
    return {"status": "deleted"}


# Legacy routes fail closed instead of silently serving simulated measurements.
@app.api_route("/api/brand-scan", methods=["GET", "POST"])
async def retired_brand_scan() -> None:
    raise HTTPException(status_code=410, detail="旧品牌模拟接口已退役，请使用 /api/audits")


@app.api_route("/api/report/brand/{fmt}", methods=["GET", "POST"])
async def retired_brand_report(fmt: str) -> None:
    raise HTTPException(status_code=410, detail="旧报告接口已退役，请使用同源 run_id 报告")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app:app", host=HOST, port=PORT, workers=1)
