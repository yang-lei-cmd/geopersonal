"""GEO 数据模型服务层。

封装仓库调用，提供租户/项目/问题集/问题/提示词运行/回答/引用/
指标/目标卡的业务操作，并统一处理“不存在”时的异常。
"""

from app.core.errors import AppError, ErrorCode
from app.models.geo import ResponseStatus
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
from app.schemas.geo import (
    CitationCreate,
    CitationData,
    CitationUpdate,
    MetricCreate,
    MetricData,
    MetricUpdate,
    PageData,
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


class GeoNotFoundError(AppError):
    def __init__(self, resource: str, resource_id: int) -> None:
        super().__init__(
            ErrorCode.ITEM_NOT_FOUND,
            f"{resource} {resource_id} was not found",
            404,
        )


class TenantService:
    def __init__(self, repository: TenantRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[TenantData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [TenantData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, tenant_id: int) -> TenantData:
        record = await self.repository.get(tenant_id)
        if record is None:
            raise GeoNotFoundError("Tenant", tenant_id)
        return TenantData.model_validate(record)

    async def create(self, payload: TenantCreate) -> TenantData:
        record = await self.repository.create(
            name=payload.name, code=payload.code, is_active=payload.is_active
        )
        return TenantData.model_validate(record)

    async def update(self, tenant_id: int, payload: TenantUpdate) -> TenantData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(tenant_id, **values)
        if record is None:
            raise GeoNotFoundError("Tenant", tenant_id)
        return TenantData.model_validate(record)

    async def delete(self, tenant_id: int) -> None:
        if not await self.repository.delete(tenant_id):
            raise GeoNotFoundError("Tenant", tenant_id)


class ProjectService:
    def __init__(self, repository: ProjectRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[ProjectData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [ProjectData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, project_id: int) -> ProjectData:
        record = await self.repository.get(project_id)
        if record is None:
            raise GeoNotFoundError("Project", project_id)
        return ProjectData.model_validate(record)

    async def create(self, payload: ProjectCreate) -> ProjectData:
        record = await self.repository.create(
            tenant_id=payload.tenant_id,
            name=payload.name,
            brand=payload.brand,
            description=payload.description,
            is_active=payload.is_active,
        )
        return ProjectData.model_validate(record)

    async def update(self, project_id: int, payload: ProjectUpdate) -> ProjectData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(project_id, **values)
        if record is None:
            raise GeoNotFoundError("Project", project_id)
        return ProjectData.model_validate(record)

    async def delete(self, project_id: int) -> None:
        if not await self.repository.delete(project_id):
            raise GeoNotFoundError("Project", project_id)


class QuestionSetService:
    def __init__(self, repository: QuestionSetRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[QuestionSetData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [QuestionSetData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, question_set_id: int) -> QuestionSetData:
        record = await self.repository.get(question_set_id)
        if record is None:
            raise GeoNotFoundError("QuestionSet", question_set_id)
        return QuestionSetData.model_validate(record)

    async def create(self, payload: QuestionSetCreate) -> QuestionSetData:
        record = await self.repository.create(
            project_id=payload.project_id,
            name=payload.name,
            version=payload.version,
            question_count=payload.question_count,
            is_frozen=payload.is_frozen,
        )
        return QuestionSetData.model_validate(record)

    async def update(self, question_set_id: int, payload: QuestionSetUpdate) -> QuestionSetData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(question_set_id, **values)
        if record is None:
            raise GeoNotFoundError("QuestionSet", question_set_id)
        return QuestionSetData.model_validate(record)

    async def delete(self, question_set_id: int) -> None:
        if not await self.repository.delete(question_set_id):
            raise GeoNotFoundError("QuestionSet", question_set_id)


class QuestionService:
    def __init__(self, repository: QuestionRepository) -> None:
        self.repository = repository

    async def list(
        self, question_set_id: int, page: int, page_size: int
    ) -> tuple[list[QuestionData], PageData]:
        records = await self.repository.list(question_set_id, page, page_size)
        total = await self.repository.count(question_set_id)
        return (
            [QuestionData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, question_id: int) -> QuestionData:
        record = await self.repository.get(question_id)
        if record is None:
            raise GeoNotFoundError("Question", question_id)
        return QuestionData.model_validate(record)

    async def create(self, payload: QuestionCreate) -> QuestionData:
        record = await self.repository.create(
            question_set_id=payload.question_set_id,
            brand_question=payload.brand_question,
            content=payload.content,
            expected_brand=payload.expected_brand,
            sort_order=payload.sort_order,
        )
        return QuestionData.model_validate(record)

    async def update(self, question_id: int, payload: QuestionUpdate) -> QuestionData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(question_id, **values)
        if record is None:
            raise GeoNotFoundError("Question", question_id)
        return QuestionData.model_validate(record)

    async def delete(self, question_id: int) -> None:
        if not await self.repository.delete(question_id):
            raise GeoNotFoundError("Question", question_id)


class PromptRunService:
    def __init__(self, repository: PromptRunRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[PromptRunData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [PromptRunData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, prompt_run_id: int) -> PromptRunData:
        record = await self.repository.get(prompt_run_id)
        if record is None:
            raise GeoNotFoundError("PromptRun", prompt_run_id)
        return PromptRunData.model_validate(record)

    async def create(self, payload: PromptRunCreate) -> PromptRunData:
        existing = await self.repository.get_by_project_platform_run(
            payload.project_id, payload.platform, payload.run_no
        )
        if existing is not None:
            raise AppError(
                ErrorCode.BAD_REQUEST,
                f"PromptRun for project={payload.project_id} platform={payload.platform} run_no={payload.run_no} already exists",
                400,
            )
        record = await self.repository.create(
            project_id=payload.project_id,
            platform=payload.platform,
            run_no=payload.run_no,
            total_questions=payload.total_questions,
        )
        return PromptRunData.model_validate(record)

    async def update(self, prompt_run_id: int, payload: PromptRunUpdate) -> PromptRunData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(prompt_run_id, **values)
        if record is None:
            raise GeoNotFoundError("PromptRun", prompt_run_id)
        return PromptRunData.model_validate(record)

    async def delete(self, prompt_run_id: int) -> None:
        if not await self.repository.delete(prompt_run_id):
            raise GeoNotFoundError("PromptRun", prompt_run_id)


class ResponseService:
    def __init__(self, repository: ResponseRepository) -> None:
        self.repository = repository

    async def list(self, prompt_run_id: int, page: int, page_size: int) -> tuple[list[ResponseData], PageData]:
        records = await self.repository.list(prompt_run_id, page, page_size)
        total = await self.repository.count(prompt_run_id)
        return (
            [ResponseData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, response_id: int) -> ResponseData:
        record = await self.repository.get(response_id)
        if record is None:
            raise GeoNotFoundError("Response", response_id)
        return ResponseData.model_validate(record)

    async def create(self, payload: ResponseCreate) -> ResponseData:
        record = await self.repository.create(
            prompt_run_id=payload.prompt_run_id,
            question_id=payload.question_id,
            status=payload.status,
            answer_text=payload.answer_text,
            answer_url=payload.answer_url,
            raw_payload=payload.raw_payload,
            cited_brand=payload.cited_brand,
            citation_url=payload.citation_url,
            citation_title=payload.citation_title,
            error_message=payload.error_message,
        )
        return ResponseData.model_validate(record)

    async def update(self, response_id: int, payload: ResponseUpdate) -> ResponseData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(response_id, **values)
        if record is None:
            raise GeoNotFoundError("Response", response_id)
        return ResponseData.model_validate(record)

    async def delete(self, response_id: int) -> None:
        if not await self.repository.delete(response_id):
            raise GeoNotFoundError("Response", response_id)


class CitationService:
    def __init__(self, repository: CitationRepository) -> None:
        self.repository = repository

    async def get(self, citation_id: int) -> CitationData:
        record = await self.repository.get(citation_id)
        if record is None:
            raise GeoNotFoundError("Citation", citation_id)
        return CitationData.model_validate(record)

    async def list(self, response_id: int) -> list[CitationData]:
        records = await self.repository.list(response_id)
        return [CitationData.model_validate(record) for record in records]

    async def create(self, payload: CitationCreate) -> CitationData:
        record = await self.repository.create(
            response_id=payload.response_id,
            url=payload.url,
            title=payload.title,
            snippet=payload.snippet,
            position=payload.position,
        )
        return CitationData.model_validate(record)

    async def update(self, citation_id: int, payload: CitationUpdate) -> CitationData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(citation_id, **values)
        if record is None:
            raise GeoNotFoundError("Citation", citation_id)
        return CitationData.model_validate(record)

    async def delete(self, citation_id: int) -> None:
        if not await self.repository.delete(citation_id):
            raise GeoNotFoundError("Citation", citation_id)


class MetricService:
    def __init__(self, repository: MetricRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[MetricData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [MetricData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, metric_id: int) -> MetricData:
        record = await self.repository.get(metric_id)
        if record is None:
            raise GeoNotFoundError("Metric", metric_id)
        return MetricData.model_validate(record)

    async def create_or_update(self, payload: MetricCreate) -> MetricData:
        record = await self.repository.upsert(
            project_id=payload.project_id,
            question_set_id=payload.question_set_id,
            platform=payload.platform,
            run_no=payload.run_no,
            mention_rate=payload.mention_rate,
            citation_rate=payload.citation_rate,
            avg_position=payload.avg_position,
            positive_sentiment=payload.positive_sentiment,
            total_runs=payload.total_runs,
            successful_runs=payload.successful_runs,
        )
        return MetricData.model_validate(record)

    async def update(self, metric_id: int, payload: MetricUpdate) -> MetricData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.get(metric_id)
        if record is None:
            raise GeoNotFoundError("Metric", metric_id)
        # 通过 upsert 实现部分更新，保留其他字段
        record = await self.repository.upsert(
            project_id=record.project_id,
            question_set_id=record.question_set_id,
            platform=record.platform,
            run_no=record.run_no,
            mention_rate=values.get("mention_rate", record.mention_rate),
            citation_rate=values.get("citation_rate", record.citation_rate),
            avg_position=values.get("avg_position", record.avg_position),
            positive_sentiment=values.get("positive_sentiment", record.positive_sentiment),
            total_runs=values.get("total_runs", record.total_runs),
            successful_runs=values.get("successful_runs", record.successful_runs),
        )
        return MetricData.model_validate(record)

    async def delete(self, metric_id: int) -> None:
        if not await self.repository.delete(metric_id):
            raise GeoNotFoundError("Metric", metric_id)


class TargetCardService:
    def __init__(self, repository: TargetCardRepository) -> None:
        self.repository = repository

    async def list(self, page: int, page_size: int) -> tuple[list[TargetCardData], PageData]:
        records = await self.repository.list(page, page_size)
        total = await self.repository.count()
        return (
            [TargetCardData.model_validate(record) for record in records],
            PageData(total=total, page=page, page_size=page_size),
        )

    async def get(self, target_card_id: int) -> TargetCardData:
        record = await self.repository.get(target_card_id)
        if record is None:
            raise GeoNotFoundError("TargetCard", target_card_id)
        return TargetCardData.model_validate(record)

    async def create(self, payload: TargetCardCreate) -> TargetCardData:
        record = await self.repository.create(
            project_id=payload.project_id,
            metric_name=payload.metric_name,
            target_value=payload.target_value,
            operator=payload.operator,
            is_active=payload.is_active,
        )
        return TargetCardData.model_validate(record)

    async def update(self, target_card_id: int, payload: TargetCardUpdate) -> TargetCardData:
        values = payload.model_dump(exclude_unset=True)
        record = await self.repository.update(target_card_id, **values)
        if record is None:
            raise GeoNotFoundError("TargetCard", target_card_id)
        return TargetCardData.model_validate(record)

    async def delete(self, target_card_id: int) -> None:
        if not await self.repository.delete(target_card_id):
            raise GeoNotFoundError("TargetCard", target_card_id)
