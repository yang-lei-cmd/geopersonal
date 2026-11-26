"""GEO 监测数据模型 API 路由。

暴露 Tenant / Project / QuestionSet / Question / PromptRun / Response /
Citation / Metric / TargetCard 的完整 CRUD，遵循 items.py 的响应包络
与异常处理约定。
"""

from typing import Annotated

from fastapi import APIRouter, Path, Query, status
from fastapi.responses import JSONResponse

from app.core.dependencies import (
    CitationServiceDep,
    ItemServiceDep,
    MetricServiceDep,
    ProjectServiceDep,
    PromptRunServiceDep,
    QuestionServiceDep,
    QuestionSetServiceDep,
    ResponseServiceDep,
    TargetCardServiceDep,
    TenantServiceDep,
)
from app.core.openapi import ERROR_RESPONSES
from app.core.responses import success
from app.schemas.common import Response as EnvelopeResponse
from app.schemas.geo import (
    CitationCreate,
    CitationData,
    CitationUpdate,
    MetricCreate,
    MetricData,
    MetricUpdate,
    PageParams,
    ProjectCreate,
    ProjectData,
    ProjectUpdate,
    PromptRunCreate,
    PromptRunData,
    PromptRunUpdate,
    QuestionCreate,
    QuestionData,
    QuestionSetCreate,
    QuestionSetData,
    QuestionSetUpdate,
    QuestionUpdate,
    ResponseCreate,
    ResponseData,
    ResponseUpdate,
    TargetCardCreate,
    TargetCardData,
    TargetCardUpdate,
    TenantCreate,
    TenantData,
    TenantUpdate,
)

router = APIRouter(prefix="/geo", tags=["geo"])


def _page(page: int, page_size: int) -> PageParams:
    return PageParams(page=page, page_size=page_size)


# ---------------------------------------------------------------------------
# Tenant
# ---------------------------------------------------------------------------


@router.get(
    "/tenants",
    response_model=EnvelopeResponse[list[TenantData]],
    responses=ERROR_RESPONSES,
)
async def list_tenants(
    service: TenantServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/tenants",
    response_model=EnvelopeResponse[TenantData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_tenant(
    payload: TenantCreate, service: TenantServiceDep
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/tenants/{tenant_id}",
    response_model=EnvelopeResponse[TenantData],
    responses=ERROR_RESPONSES,
)
async def get_tenant(
    tenant_id: Annotated[int, Path(gt=0)], service: TenantServiceDep
) -> JSONResponse:
    data = await service.get(tenant_id)
    return success(data)


@router.patch(
    "/tenants/{tenant_id}",
    response_model=EnvelopeResponse[TenantData],
    responses=ERROR_RESPONSES,
)
async def update_tenant(
    tenant_id: Annotated[int, Path(gt=0)],
    payload: TenantUpdate,
    service: TenantServiceDep,
) -> JSONResponse:
    data = await service.update(tenant_id, payload)
    return success(data)


@router.delete(
    "/tenants/{tenant_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_tenant(
    tenant_id: Annotated[int, Path(gt=0)], service: TenantServiceDep
) -> JSONResponse:
    await service.delete(tenant_id)
    return success(None)


# ---------------------------------------------------------------------------
# Project
# ---------------------------------------------------------------------------


@router.get(
    "/projects",
    response_model=EnvelopeResponse[list[ProjectData]],
    responses=ERROR_RESPONSES,
)
async def list_projects(
    service: ProjectServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/projects",
    response_model=EnvelopeResponse[ProjectData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_project(
    payload: ProjectCreate, service: ProjectServiceDep
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/projects/{project_id}",
    response_model=EnvelopeResponse[ProjectData],
    responses=ERROR_RESPONSES,
)
async def get_project(
    project_id: Annotated[int, Path(gt=0)], service: ProjectServiceDep
) -> JSONResponse:
    data = await service.get(project_id)
    return success(data)


@router.patch(
    "/projects/{project_id}",
    response_model=EnvelopeResponse[ProjectData],
    responses=ERROR_RESPONSES,
)
async def update_project(
    project_id: Annotated[int, Path(gt=0)],
    payload: ProjectUpdate,
    service: ProjectServiceDep,
) -> JSONResponse:
    data = await service.update(project_id, payload)
    return success(data)


@router.delete(
    "/projects/{project_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_project(
    project_id: Annotated[int, Path(gt=0)], service: ProjectServiceDep
) -> JSONResponse:
    await service.delete(project_id)
    return success(None)


# ---------------------------------------------------------------------------
# QuestionSet
# ---------------------------------------------------------------------------


@router.get(
    "/question-sets",
    response_model=EnvelopeResponse[list[QuestionSetData]],
    responses=ERROR_RESPONSES,
)
async def list_question_sets(
    service: QuestionSetServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/question-sets",
    response_model=EnvelopeResponse[QuestionSetData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_question_set(
    payload: QuestionSetCreate, service: QuestionSetServiceDep
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/question-sets/{question_set_id}",
    response_model=EnvelopeResponse[QuestionSetData],
    responses=ERROR_RESPONSES,
)
async def get_question_set(
    question_set_id: Annotated[int, Path(gt=0)],
    service: QuestionSetServiceDep,
) -> JSONResponse:
    data = await service.get(question_set_id)
    return success(data)


@router.patch(
    "/question-sets/{question_set_id}",
    response_model=EnvelopeResponse[QuestionSetData],
    responses=ERROR_RESPONSES,
)
async def update_question_set(
    question_set_id: Annotated[int, Path(gt=0)],
    payload: QuestionSetUpdate,
    service: QuestionSetServiceDep,
) -> JSONResponse:
    data = await service.update(question_set_id, payload)
    return success(data)


@router.delete(
    "/question-sets/{question_set_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_question_set(
    question_set_id: Annotated[int, Path(gt=0)],
    service: QuestionSetServiceDep,
) -> JSONResponse:
    await service.delete(question_set_id)
    return success(None)


# ---------------------------------------------------------------------------
# Question
# ---------------------------------------------------------------------------


@router.get(
    "/question-sets/{question_set_id}/questions",
    response_model=EnvelopeResponse[list[QuestionData]],
    responses=ERROR_RESPONSES,
)
async def list_questions(
    question_set_id: Annotated[int, Path(gt=0)],
    service: QuestionServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(question_set_id, page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/question-sets/{question_set_id}/questions",
    response_model=EnvelopeResponse[QuestionData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_question(
    question_set_id: Annotated[int, Path(gt=0)],
    payload: QuestionCreate,
    service: QuestionServiceDep,
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/questions/{question_id}",
    response_model=EnvelopeResponse[QuestionData],
    responses=ERROR_RESPONSES,
)
async def get_question(
    question_id: Annotated[int, Path(gt=0)], service: QuestionServiceDep
) -> JSONResponse:
    data = await service.get(question_id)
    return success(data)


@router.patch(
    "/questions/{question_id}",
    response_model=EnvelopeResponse[QuestionData],
    responses=ERROR_RESPONSES,
)
async def update_question(
    question_id: Annotated[int, Path(gt=0)],
    payload: QuestionUpdate,
    service: QuestionServiceDep,
) -> JSONResponse:
    data = await service.update(question_id, payload)
    return success(data)


@router.delete(
    "/questions/{question_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_question(
    question_id: Annotated[int, Path(gt=0)], service: QuestionServiceDep
) -> JSONResponse:
    await service.delete(question_id)
    return success(None)


# ---------------------------------------------------------------------------
# PromptRun
# ---------------------------------------------------------------------------


@router.get(
    "/prompt-runs",
    response_model=EnvelopeResponse[list[PromptRunData]],
    responses=ERROR_RESPONSES,
)
async def list_prompt_runs(
    service: PromptRunServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/prompt-runs",
    response_model=EnvelopeResponse[PromptRunData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_prompt_run(
    payload: PromptRunCreate, service: PromptRunServiceDep
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/prompt-runs/{prompt_run_id}",
    response_model=EnvelopeResponse[PromptRunData],
    responses=ERROR_RESPONSES,
)
async def get_prompt_run(
    prompt_run_id: Annotated[int, Path(gt=0)], service: PromptRunServiceDep
) -> JSONResponse:
    data = await service.get(prompt_run_id)
    return success(data)


@router.patch(
    "/prompt-runs/{prompt_run_id}",
    response_model=EnvelopeResponse[PromptRunData],
    responses=ERROR_RESPONSES,
)
async def update_prompt_run(
    prompt_run_id: Annotated[int, Path(gt=0)],
    payload: PromptRunUpdate,
    service: PromptRunServiceDep,
) -> JSONResponse:
    data = await service.update(prompt_run_id, payload)
    return success(data)


@router.delete(
    "/prompt-runs/{prompt_run_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_prompt_run(
    prompt_run_id: Annotated[int, Path(gt=0)], service: PromptRunServiceDep
) -> JSONResponse:
    await service.delete(prompt_run_id)
    return success(None)


# ---------------------------------------------------------------------------
# Response
# ---------------------------------------------------------------------------


@router.get(
    "/prompt-runs/{prompt_run_id}/responses",
    response_model=EnvelopeResponse[list[ResponseData]],
    responses=ERROR_RESPONSES,
)
async def list_responses(
    prompt_run_id: Annotated[int, Path(gt=0)],
    service: ResponseServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(prompt_run_id, page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/prompt-runs/{prompt_run_id}/responses",
    response_model=EnvelopeResponse[ResponseData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_response(
    prompt_run_id: Annotated[int, Path(gt=0)],
    payload: ResponseCreate,
    service: ResponseServiceDep,
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/responses/{response_id}",
    response_model=EnvelopeResponse[ResponseData],
    responses=ERROR_RESPONSES,
)
async def get_response(
    response_id: Annotated[int, Path(gt=0)], service: ResponseServiceDep
) -> JSONResponse:
    data = await service.get(response_id)
    return success(data)


@router.patch(
    "/responses/{response_id}",
    response_model=EnvelopeResponse[ResponseData],
    responses=ERROR_RESPONSES,
)
async def update_response(
    response_id: Annotated[int, Path(gt=0)],
    payload: ResponseUpdate,
    service: ResponseServiceDep,
) -> JSONResponse:
    data = await service.update(response_id, payload)
    return success(data)


@router.delete(
    "/responses/{response_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_response(
    response_id: Annotated[int, Path(gt=0)], service: ResponseServiceDep
) -> JSONResponse:
    await service.delete(response_id)
    return success(None)


# ---------------------------------------------------------------------------
# Citation
# ---------------------------------------------------------------------------


@router.get(
    "/responses/{response_id}/citations",
    response_model=EnvelopeResponse[list[CitationData]],
    responses=ERROR_RESPONSES,
)
async def list_citations(
    response_id: Annotated[int, Path(gt=0)],
    service: CitationServiceDep,
) -> JSONResponse:
    data = await service.list(response_id)
    return success(data)


@router.post(
    "/responses/{response_id}/citations",
    response_model=EnvelopeResponse[CitationData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_citation(
    response_id: Annotated[int, Path(gt=0)],
    payload: CitationCreate,
    service: CitationServiceDep,
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/citations/{citation_id}",
    response_model=EnvelopeResponse[CitationData],
    responses=ERROR_RESPONSES,
)
async def get_citation(
    citation_id: Annotated[int, Path(gt=0)], service: CitationServiceDep
) -> JSONResponse:
    data = await service.get(citation_id)
    return success(data)


@router.patch(
    "/citations/{citation_id}",
    response_model=EnvelopeResponse[CitationData],
    responses=ERROR_RESPONSES,
)
async def update_citation(
    citation_id: Annotated[int, Path(gt=0)],
    payload: CitationUpdate,
    service: CitationServiceDep,
) -> JSONResponse:
    data = await service.update(citation_id, payload)
    return success(data)


@router.delete(
    "/citations/{citation_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_citation(
    citation_id: Annotated[int, Path(gt=0)], service: CitationServiceDep
) -> JSONResponse:
    await service.delete(citation_id)
    return success(None)


# ---------------------------------------------------------------------------
# Metric
# ---------------------------------------------------------------------------


@router.get(
    "/metrics",
    response_model=EnvelopeResponse[list[MetricData]],
    responses=ERROR_RESPONSES,
)
async def list_metrics(
    service: MetricServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/metrics",
    response_model=EnvelopeResponse[MetricData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_or_update_metric(
    payload: MetricCreate, service: MetricServiceDep
) -> JSONResponse:
    data = await service.create_or_update(payload)
    return success(data, "created_or_updated", status.HTTP_201_CREATED)


@router.get(
    "/metrics/{metric_id}",
    response_model=EnvelopeResponse[MetricData],
    responses=ERROR_RESPONSES,
)
async def get_metric(
    metric_id: Annotated[int, Path(gt=0)], service: MetricServiceDep
) -> JSONResponse:
    data = await service.get(metric_id)
    return success(data)


@router.patch(
    "/metrics/{metric_id}",
    response_model=EnvelopeResponse[MetricData],
    responses=ERROR_RESPONSES,
)
async def update_metric(
    metric_id: Annotated[int, Path(gt=0)],
    payload: MetricUpdate,
    service: MetricServiceDep,
) -> JSONResponse:
    data = await service.update(metric_id, payload)
    return success(data)


@router.delete(
    "/metrics/{metric_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_metric(
    metric_id: Annotated[int, Path(gt=0)], service: MetricServiceDep
) -> JSONResponse:
    await service.delete(metric_id)
    return success(None)


# ---------------------------------------------------------------------------
# TargetCard
# ---------------------------------------------------------------------------


@router.get(
    "/target-cards",
    response_model=EnvelopeResponse[list[TargetCardData]],
    responses=ERROR_RESPONSES,
)
async def list_target_cards(
    service: TargetCardServiceDep,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 20,
) -> JSONResponse:
    data, page_info = await service.list(page, page_size)
    return success(data, **page_info.model_dump())


@router.post(
    "/target-cards",
    response_model=EnvelopeResponse[TargetCardData],
    status_code=status.HTTP_201_CREATED,
    responses=ERROR_RESPONSES,
)
async def create_target_card(
    payload: TargetCardCreate, service: TargetCardServiceDep
) -> JSONResponse:
    data = await service.create(payload)
    return success(data, "created", status.HTTP_201_CREATED)


@router.get(
    "/target-cards/{target_card_id}",
    response_model=EnvelopeResponse[TargetCardData],
    responses=ERROR_RESPONSES,
)
async def get_target_card(
    target_card_id: Annotated[int, Path(gt=0)], service: TargetCardServiceDep
) -> JSONResponse:
    data = await service.get(target_card_id)
    return success(data)


@router.patch(
    "/target-cards/{target_card_id}",
    response_model=EnvelopeResponse[TargetCardData],
    responses=ERROR_RESPONSES,
)
async def update_target_card(
    target_card_id: Annotated[int, Path(gt=0)],
    payload: TargetCardUpdate,
    service: TargetCardServiceDep,
) -> JSONResponse:
    data = await service.update(target_card_id, payload)
    return success(data)


@router.delete(
    "/target-cards/{target_card_id}",
    response_model=EnvelopeResponse[None],
    responses=ERROR_RESPONSES,
)
async def delete_target_card(
    target_card_id: Annotated[int, Path(gt=0)], service: TargetCardServiceDep
) -> JSONResponse:
    await service.delete(target_card_id)
    return success(None)
