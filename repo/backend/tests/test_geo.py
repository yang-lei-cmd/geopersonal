"""GEO 数据模型服务层测试。

覆盖：
- Tenant / Project / QuestionSet / Question / PromptRun / Response / Citation /
  Metric / TargetCard 的基础 CRUD；
- PromptRun 去重（同 project + platform + run_no 不可重复创建）；
- Response 四态计数（successful / unsuccessful / technical_fail / missing）；
- Metric upsert（同 project/question_set/platform/run_no 可覆盖更新）；
- TargetCard 基础校验。
"""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.database import Base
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
from app.schemas.geo import (
    CitationCreate,
    MetricCreate,
    ProjectCreate,
    PromptRunCreate,
    QuestionCreate,
    QuestionSetCreate,
    ResponseCreate,
    TargetCardCreate,
    TenantCreate,
)


@pytest.fixture
async def session() -> AsyncSession:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    async with session_factory() as sess:
        yield sess
    await engine.dispose()


async def _make_project(sess: AsyncSession):
    tenant_svc = TenantService.__new__(TenantService)
    from app.repositories.geo_repository import TenantRepository

    tenant_svc.repository = TenantRepository(sess)
    tenant = await tenant_svc.create(
        TenantCreate(name="T1", code="t1", is_active=True)
    )

    project_svc = ProjectService.__new__(ProjectService)
    from app.repositories.geo_repository import ProjectRepository

    project_svc.repository = ProjectRepository(sess)
    project = await project_svc.create(
        ProjectCreate(tenant_id=tenant.id, name="P1", brand="BrandA", is_active=True)
    )
    return tenant, project


@pytest.mark.asyncio
async def test_tenant_crud(session: AsyncSession) -> None:
    svc = TenantService.__new__(TenantService)
    from app.repositories.geo_repository import TenantRepository

    svc.repository = TenantRepository(session)

    created = await svc.create(TenantCreate(name="Tenant A", code="ta", is_active=True))
    assert created.id > 0
    assert created.code == "ta"

    fetched = await svc.get(created.id)
    assert fetched.name == "Tenant A"

    updated = await svc.update(created.id, TenantCreate(name="Tenant B", code="ta", is_active=False))
    assert updated.name == "Tenant B"
    assert updated.is_active is False

    await svc.delete(created.id)
    with pytest.raises(Exception):
        await svc.get(created.id)


@pytest.mark.asyncio
async def test_project_and_question_set(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    qs_svc = QuestionSetService.__new__(QuestionSetService)
    from app.repositories.geo_repository import QuestionSetRepository

    qs_svc.repository = QuestionSetRepository(session)
    qs = await qs_svc.create(
        QuestionSetCreate(
            project_id=project.id,
            name="Core Q Set",
            version="1.0",
            question_count=3,
            is_frozen=True,
        )
    )
    assert qs.id > 0
    assert qs.question_count == 3
    assert qs.is_frozen is True

    fetched = await qs_svc.get(qs.id)
    assert fetched.name == "Core Q Set"


@pytest.mark.asyncio
async def test_question_crud(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    qs_svc = QuestionSetService.__new__(QuestionSetService)
    from app.repositories.geo_repository import QuestionSetRepository

    qs_svc.repository = QuestionSetRepository(session)
    qs = await qs_svc.create(
        QuestionSetCreate(project_id=project.id, name="QS", version="1.0", question_count=0)
    )

    q_svc = QuestionService.__new__(QuestionService)
    from app.repositories.geo_repository import QuestionRepository

    q_svc.repository = QuestionRepository(session)
    q = await q_svc.create(
        QuestionCreate(
            question_set_id=qs.id,
            brand_question=True,
            content="What is BrandA?",
            expected_brand="BrandA",
            sort_order=1,
        )
    )
    assert q.id > 0
    assert q.brand_question is True

    fetched = await q_svc.get(q.id)
    assert fetched.content == "What is BrandA?"

    questions, _ = await q_svc.list(qs.id, 1, 10)
    assert len(questions) == 1


@pytest.mark.asyncio
async def test_prompt_run_dedup_and_status(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    pr_svc = PromptRunService.__new__(PromptRunService)
    from app.repositories.geo_repository import PromptRunRepository

    pr_svc.repository = PromptRunRepository(session)

    run1 = await pr_svc.create(
        PromptRunCreate(project_id=project.id, platform="kimi", run_no=1, total_questions=3)
    )
    assert run1.id > 0
    assert run1.status == "pending"

    # 同 project + platform + run_no 不可重复创建
    from app.services.geo_service import AppError

    with pytest.raises(AppError):
        await pr_svc.create(
            PromptRunCreate(project_id=project.id, platform="kimi", run_no=1, total_questions=3)
        )

    # 不同 run_no 可创建
    run2 = await pr_svc.create(
        PromptRunCreate(project_id=project.id, platform="kimi", run_no=2, total_questions=3)
    )
    assert run2.id != run1.id

    runs, _ = await pr_svc.list(1, 10)
    assert len(runs) == 2


@pytest.mark.asyncio
async def test_response_four_state_counting(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    pr_svc = PromptRunService.__new__(PromptRunService)
    from app.repositories.geo_repository import PromptRunRepository

    pr_svc.repository = PromptRunRepository(session)
    run = await pr_svc.create(
        PromptRunCreate(project_id=project.id, platform="deepseek", run_no=1, total_questions=4)
    )

    qs_svc = QuestionSetService.__new__(QuestionSetService)
    from app.repositories.geo_repository import QuestionSetRepository

    qs_svc.repository = QuestionSetRepository(session)
    qs = await qs_svc.create(
        QuestionSetCreate(project_id=project.id, name="QS", version="1.0", question_count=4)
    )

    q_svc = QuestionService.__new__(QuestionService)
    from app.repositories.geo_repository import QuestionRepository

    q_svc.repository = QuestionRepository(session)
    q1 = await q_svc.create(QuestionCreate(question_set_id=qs.id, content="Q1", sort_order=1))
    q2 = await q_svc.create(QuestionCreate(question_set_id=qs.id, content="Q2", sort_order=2))
    q3 = await q_svc.create(QuestionCreate(question_set_id=qs.id, content="Q3", sort_order=3))
    q4 = await q_svc.create(QuestionCreate(question_set_id=qs.id, content="Q4", sort_order=4))

    resp_svc = ResponseService.__new__(ResponseService)
    from app.repositories.geo_repository import ResponseRepository

    resp_svc.repository = ResponseRepository(session)

    await resp_svc.create(
        ResponseCreate(prompt_run_id=run.id, question_id=q1.id, status="successful", cited_brand=True)
    )
    await resp_svc.create(
        ResponseCreate(prompt_run_id=run.id, question_id=q2.id, status="unsuccessful")
    )
    await resp_svc.create(
        ResponseCreate(prompt_run_id=run.id, question_id=q3.id, status="technical_fail", error_message="timeout")
    )
    await resp_svc.create(
        ResponseCreate(prompt_run_id=run.id, question_id=q4.id, status="missing")
    )

    counts = await resp_svc.repository.count_by_status(run.id)
    assert counts.get("successful") == 1
    assert counts.get("unsuccessful") == 1
    assert counts.get("technical_fail") == 1
    assert counts.get("missing") == 1
    assert sum(counts.values()) == 4

    responses, _ = await resp_svc.list(run.id, 1, 10)
    assert len(responses) == 4


@pytest.mark.asyncio
async def test_citation_crud(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    pr_svc = PromptRunService.__new__(PromptRunService)
    from app.repositories.geo_repository import PromptRunRepository

    pr_svc.repository = PromptRunRepository(session)
    run = await pr_svc.create(
        PromptRunCreate(project_id=project.id, platform="kimi", run_no=1, total_questions=1)
    )

    qs_svc = QuestionSetService.__new__(QuestionSetService)
    from app.repositories.geo_repository import QuestionSetRepository

    qs_svc.repository = QuestionSetRepository(session)
    qs = await qs_svc.create(
        QuestionSetCreate(project_id=project.id, name="QS", version="1.0", question_count=1)
    )

    q_svc = QuestionService.__new__(QuestionService)
    from app.repositories.geo_repository import QuestionRepository

    q_svc.repository = QuestionRepository(session)
    q = await q_svc.create(QuestionCreate(question_set_id=qs.id, content="Q1"))

    resp_svc = ResponseService.__new__(ResponseService)
    from app.repositories.geo_repository import ResponseRepository

    resp_svc.repository = ResponseRepository(session)
    resp = await resp_svc.create(
        ResponseCreate(prompt_run_id=run.id, question_id=q.id, status="successful")
    )

    cit_svc = CitationService.__new__(CitationService)
    from app.repositories.geo_repository import CitationRepository

    cit_svc.repository = CitationRepository(session)

    c1 = await cit_svc.create(
        CitationCreate(response_id=resp.id, url="https://example.com/a", title="A", position=1)
    )
    c2 = await cit_svc.create(
        CitationCreate(response_id=resp.id, url="https://example.com/b", title="B", position=2)
    )
    assert c1.id > 0
    assert c2.id > 0

    citations = await cit_svc.list(resp.id)
    assert len(citations) == 2
    assert citations[0].url == "https://example.com/a"
    assert citations[1].url == "https://example.com/b"

    fetched = await cit_svc.get(c1.id)
    assert fetched.title == "A"

    updated = await cit_svc.update(c1.id, __import__("app.schemas.geo", fromlist=["CitationUpdate"]).CitationUpdate(title="A2"))
    assert updated.title == "A2"

    await cit_svc.delete(c2.id)
    remaining = await cit_svc.list(resp.id)
    assert len(remaining) == 1


@pytest.mark.asyncio
async def test_metric_upsert(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    qs_svc = QuestionSetService.__new__(QuestionSetService)
    from app.repositories.geo_repository import QuestionSetRepository

    qs_svc.repository = QuestionSetRepository(session)
    qs = await qs_svc.create(
        QuestionSetCreate(project_id=project.id, name="QS", version="1.0", question_count=10)
    )

    metric_svc = MetricService.__new__(MetricService)
    from app.repositories.geo_repository import MetricRepository

    metric_svc.repository = MetricRepository(session)

    m1 = await metric_svc.create_or_update(
        MetricCreate(
            project_id=project.id,
            question_set_id=qs.id,
            platform="kimi",
            run_no=0,
            mention_rate=0.6,
            citation_rate=0.4,
            total_runs=10,
            successful_runs=6,
        )
    )
    assert m1.id > 0
    assert m1.mention_rate == 0.6

    # 同 key upsert 覆盖
    m2 = await metric_svc.create_or_update(
        MetricCreate(
            project_id=project.id,
            question_set_id=qs.id,
            platform="kimi",
            run_no=0,
            mention_rate=0.8,
            citation_rate=0.5,
            total_runs=10,
            successful_runs=8,
        )
    )
    assert m2.id == m1.id  # 同一条记录被覆盖
    assert m2.mention_rate == 0.8
    assert m2.citation_rate == 0.5

    fetched = await metric_svc.get(m1.id)
    assert fetched.mention_rate == 0.8


@pytest.mark.asyncio
async def test_target_card(session: AsyncSession) -> None:
    _, project = await _make_project(session)

    tc_svc = TargetCardService.__new__(TargetCardService)
    from app.repositories.geo_repository import TargetCardRepository

    tc_svc.repository = TargetCardRepository(session)

    tc = await tc_svc.create(
        TargetCardCreate(
            project_id=project.id,
            metric_name="citation_rate",
            target_value=0.75,
            operator=">=",
            is_active=True,
        )
    )
    assert tc.id > 0
    assert tc.metric_name == "citation_rate"
    assert tc.target_value == 0.75

    fetched = await tc_svc.get(tc.id)
    assert fetched.operator == ">="

    updated = await tc_svc.update(
        tc.id,
        __import__("app.schemas.geo", fromlist=["TargetCardUpdate"]).TargetCardUpdate(target_value=0.9),
    )
    assert updated.target_value == 0.9

    await tc_svc.delete(tc.id)
    with pytest.raises(Exception):
        await tc_svc.get(tc.id)
