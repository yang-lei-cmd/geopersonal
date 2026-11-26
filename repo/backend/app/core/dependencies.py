from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.repositories.geo_repository import (
    CitationRepository,
    MetricRepository,
    ProjectRepository,
    PromptRunRepository,
    QuestionRepository,
    QuestionSetRepository,
    ResponseRepository,
    TargetCardRepository,
    TenantRepository,
)
from app.repositories.item_repository import ItemRepository
from app.services.geo_service import (
    CitationService,
    MetricService,
    ProjectService,
    PromptRunService,
    QuestionService,
    QuestionSetService,
    ResponseService,
    TargetCardService,
    TenantService,
)
from app.services.item_service import ItemService


def get_item_service(session: Annotated[AsyncSession, Depends(get_session)]) -> ItemService:
    return ItemService(ItemRepository(session))


ItemServiceDep = Annotated[ItemService, Depends(get_item_service)]


# ---------- GEO service dependencies ----------


def get_tenant_service(session: Annotated[AsyncSession, Depends(get_session)]) -> TenantService:
    return TenantService(TenantRepository(session))


TenantServiceDep = Annotated[TenantService, Depends(get_tenant_service)]


def get_project_service(session: Annotated[AsyncSession, Depends(get_session)]) -> ProjectService:
    return ProjectService(ProjectRepository(session))


ProjectServiceDep = Annotated[ProjectService, Depends(get_project_service)]


def get_question_set_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> QuestionSetService:
    return QuestionSetService(QuestionSetRepository(session))


QuestionSetServiceDep = Annotated[QuestionSetService, Depends(get_question_set_service)]


def get_question_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> QuestionService:
    return QuestionService(QuestionRepository(session))


QuestionServiceDep = Annotated[QuestionService, Depends(get_question_service)]


def get_prompt_run_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> PromptRunService:
    return PromptRunService(PromptRunRepository(session))


PromptRunServiceDep = Annotated[PromptRunService, Depends(get_prompt_run_service)]


def get_response_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> ResponseService:
    return ResponseService(ResponseRepository(session))


ResponseServiceDep = Annotated[ResponseService, Depends(get_response_service)]


def get_citation_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> CitationService:
    return CitationService(CitationRepository(session))


CitationServiceDep = Annotated[CitationService, Depends(get_citation_service)]


def get_metric_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> MetricService:
    return MetricService(MetricRepository(session))


MetricServiceDep = Annotated[MetricService, Depends(get_metric_service)]


def get_target_card_service(
    session: Annotated[AsyncSession, Depends(get_session)],
) -> TargetCardService:
    return TargetCardService(TargetCardRepository(session))


TargetCardServiceDep = Annotated[TargetCardService, Depends(get_target_card_service)]
