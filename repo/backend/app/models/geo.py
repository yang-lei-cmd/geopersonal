"""GEO（生成式引擎优化）监测数据模型。

迁入 M2-M3：tenant / project / question_set / question / prompt_run /
response / citation / metric / target_card。

状态机约定（合同附件五）：
- Response.status ∈ {successful, unsuccessful, technical_fail, missing}，四态互斥。
- N = Q × P × R：问题集 × 平台 × 重复次数。
- 零分母 N/A：样本不足或技术失败时记为 missing，不得折算为 0%。
"""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
    Index,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class RunStatus(str):
    """提示词运行状态。"""

    PENDING = "pending"
    COMPLETED = "completed"
    FAILED = "failed"


class ResponseStatus(str):
    """单次回答状态机四态（互斥，S+U+T+M=N）。"""

    SUCCESSFUL = "successful"
    UNSUCCESSFUL = "unsuccessful"
    TECHNICAL_FAIL = "technical_fail"
    MISSING = "missing"


class Tenant(Base):
    """租户：多租户隔离的最小单元。"""

    __tablename__ = "tenants"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False, unique=True)
    code: Mapped[str] = mapped_column(String(60), nullable=False, unique=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    projects: Mapped[list["Project"]] = relationship(
        back_populates="tenant", cascade="all, delete-orphan"
    )


class Project(Base):
    """项目：归属于某个租户，对应一个被监测的品牌。"""

    __tablename__ = "projects"

    id: Mapped[int] = mapped_column(primary_key=True)
    tenant_id: Mapped[int] = mapped_column(
        ForeignKey("tenants.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    brand: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    tenant: Mapped["Tenant"] = relationship(back_populates="projects")
    question_sets: Mapped[list["QuestionSet"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )
    prompt_runs: Mapped[list["PromptRun"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )
    metrics: Mapped[list["Metric"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )
    target_cards: Mapped[list["TargetCard"]] = relationship(
        back_populates="project", cascade="all, delete-orphan"
    )

    __table_args__ = (
        Index("ix_projects_tenant_brand", "tenant_id", "brand"),
    )


class QuestionSet(Base):
    """问题集：冻结后不可变，版本变更留痕。核心集默认 30 题。"""

    __tablename__ = "question_sets"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    version: Mapped[str] = mapped_column(String(40), nullable=False, default="1.0")
    question_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_frozen: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    project: Mapped["Project"] = relationship(back_populates="question_sets")
    questions: Mapped[list["Question"]] = relationship(
        back_populates="question_set", cascade="all, delete-orphan"
    )

    __table_args__ = (
        UniqueConstraint(
            "project_id", "name", "version", name="uq_question_sets_project_name_version"
        ),
    )


class Question(Base):
    """问题：品牌题与非品牌题分表，sort_order 保留出题顺序。"""

    __tablename__ = "questions"

    id: Mapped[int] = mapped_column(primary_key=True)
    question_set_id: Mapped[int] = mapped_column(
        ForeignKey("question_sets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    brand_question: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )
    content: Mapped[str] = mapped_column(Text, nullable=False)
    expected_brand: Mapped[str | None] = mapped_column(String(120))
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    question_set: Mapped["QuestionSet"] = relationship(back_populates="questions")
    responses: Mapped[list["Response"]] = relationship(
        back_populates="question", cascade="all, delete-orphan"
    )


class PromptRun(Base):
    """提示词运行：一次对 (platform, run_no) 的采样，N=Q×P×R 的执行单元。"""

    __tablename__ = "prompt_runs"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    platform: Mapped[str] = mapped_column(String(60), nullable=False, index=True)
    run_no: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default=RunStatus.PENDING, nullable=False)
    total_questions: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    successful_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    unsuccessful_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    technical_fail_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    missing_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    citation_rate: Mapped[float | None] = mapped_column(default=None)
    started_at: Mapped[datetime | None] = mapped_column(default=None)
    completed_at: Mapped[datetime | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    project: Mapped["Project"] = relationship(back_populates="prompt_runs")
    responses: Mapped[list["Response"]] = relationship(
        back_populates="prompt_run", cascade="all, delete-orphan"
    )

    __table_args__ = (
        UniqueConstraint(
            "project_id", "platform", "run_no", name="uq_prompt_runs_project_platform_run"
        ),
    )


class Response(Base):
    """单次回答：原始文本、引用信源、S/U/T/M 四态状态。"""

    __tablename__ = "responses"

    id: Mapped[int] = mapped_column(primary_key=True)
    prompt_run_id: Mapped[int] = mapped_column(
        ForeignKey("prompt_runs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_id: Mapped[int] = mapped_column(
        ForeignKey("questions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    answer_text: Mapped[str | None] = mapped_column(Text)
    answer_url: Mapped[str | None] = mapped_column(String(500))
    raw_payload: Mapped[str | None] = mapped_column(Text)
    cited_brand: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    citation_url: Mapped[str | None] = mapped_column(String(500))
    citation_title: Mapped[str | None] = mapped_column(String(200))
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    prompt_run: Mapped["PromptRun"] = relationship(back_populates="responses")
    question: Mapped["Question"] = relationship(back_populates="responses")
    citations: Mapped[list["Citation"]] = relationship(
        back_populates="response", cascade="all, delete-orphan"
    )

    __table_args__ = (
        UniqueConstraint(
            "prompt_run_id", "question_id", name="uq_responses_run_question"
        ),
    )


class Citation(Base):
    """引用：单次回答中引用的信源 URL。"""

    __tablename__ = "citations"

    id: Mapped[int] = mapped_column(primary_key=True)
    response_id: Mapped[int] = mapped_column(
        ForeignKey("responses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    url: Mapped[str] = mapped_column(String(500), nullable=False)
    title: Mapped[str | None] = mapped_column(String(200))
    snippet: Mapped[str | None] = mapped_column(Text)
    position: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    response: Mapped["Response"] = relationship(back_populates="citations")


class Metric(Base):
    """指标：按 (project, question_set, platform, run_no) 聚合的统计结果。run_no=0 表示跑聚合。"""

    __tablename__ = "metrics"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    question_set_id: Mapped[int] = mapped_column(
        ForeignKey("question_sets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    platform: Mapped[str] = mapped_column(String(60), nullable=False)
    run_no: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    mention_rate: Mapped[float] = mapped_column(default=0.0, nullable=False)
    citation_rate: Mapped[float] = mapped_column(default=0.0, nullable=False)
    avg_position: Mapped[float | None] = mapped_column(default=None)
    positive_sentiment: Mapped[float | None] = mapped_column(default=None)
    total_runs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    successful_runs: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    project: Mapped["Project"] = relationship(back_populates="metrics")

    __table_args__ = (
        UniqueConstraint(
            "project_id",
            "question_set_id",
            "platform",
            "run_no",
            name="uq_metrics_project_question_platform_run",
        ),
    )


class TargetCard(Base):
    """目标卡：验收阈值，operator ∈ {>=, <=, ==}。"""

    __tablename__ = "target_cards"

    id: Mapped[int] = mapped_column(primary_key=True)
    project_id: Mapped[int] = mapped_column(
        ForeignKey("projects.id", ondelete="CASCADE"), nullable=False, index=True
    )
    metric_name: Mapped[str] = mapped_column(String(100), nullable=False)
    target_value: Mapped[float] = mapped_column(nullable=False)
    operator: Mapped[str] = mapped_column(String(20), default=">=", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )

    project: Mapped["Project"] = relationship(back_populates="target_cards")
