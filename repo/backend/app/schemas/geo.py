"""GEO 监测数据模型对应的 Pydantic Schema。"""

from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

# ---- 通用约束 ----

Platform = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
MetricName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Operator = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]


# =====================================================================
# Tenant
# =====================================================================

class TenantBase(BaseModel):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    code: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
    is_active: bool = True


class TenantCreate(TenantBase):
    pass


class TenantUpdate(BaseModel):
    name: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] = None
    code: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)] = None
    is_active: bool | None = None


class TenantData(TenantBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime
    updated_at: datetime


# =====================================================================
# Project
# =====================================================================

class ProjectBase(BaseModel):
    tenant_id: int
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    brand: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    description: str | None = None
    is_active: bool = True


class ProjectCreate(ProjectBase):
    pass


class ProjectUpdate(BaseModel):
    name: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] = None
    brand: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] = None
    description: str | None = None
    is_active: bool | None = None


class ProjectData(ProjectBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime
    updated_at: datetime


# =====================================================================
# QuestionSet
# =====================================================================

class QuestionSetBase(BaseModel):
    project_id: int
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
    version: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)] = "1.0"
    question_count: int = Field(default=0, ge=0)
    is_frozen: bool = False


class QuestionSetCreate(QuestionSetBase):
    pass


class QuestionSetUpdate(BaseModel):
    name: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] = None
    version: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)] = None
    question_count: int | None = Field(default=None, ge=0)
    is_frozen: bool | None = None


class QuestionSetData(QuestionSetBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime
    updated_at: datetime


# =====================================================================
# Question
# =====================================================================

class QuestionBase(BaseModel):
    question_set_id: int
    brand_question: bool = False
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
    expected_brand: str | None = Field(default=None, max_length=120)
    sort_order: int = Field(default=0, ge=0)


class QuestionCreate(QuestionBase):
    pass


class QuestionUpdate(BaseModel):
    brand_question: bool | None = None
    content: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1)] = None
    expected_brand: str | None = Field(default=None, max_length=120)
    sort_order: int | None = Field(default=None, ge=0)


class QuestionData(QuestionBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


# =====================================================================
# PromptRun
# =====================================================================

class PromptRunBase(BaseModel):
    project_id: int
    platform: Platform
    run_no: int = Field(default=1, ge=1)
    total_questions: int = Field(default=0, ge=0)
    successful_count: int = Field(default=0, ge=0)
    unsuccessful_count: int = Field(default=0, ge=0)
    technical_fail_count: int = Field(default=0, ge=0)
    missing_count: int = Field(default=0, ge=0)
    citation_rate: float | None = None


class PromptRunCreate(PromptRunBase):
    pass


class PromptRunUpdate(BaseModel):
    platform: Platform | None = None
    run_no: int | None = Field(default=None, ge=1)
    total_questions: int | None = Field(default=None, ge=0)
    successful_count: int | None = Field(default=None, ge=0)
    unsuccessful_count: int | None = Field(default=None, ge=0)
    technical_fail_count: int | None = Field(default=None, ge=0)
    missing_count: int | None = Field(default=None, ge=0)
    citation_rate: float | None = None


class PromptRunData(PromptRunBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    status: str
    started_at: datetime | None = None
    completed_at: datetime | None = None
    created_at: datetime


# =====================================================================
# Response
# =====================================================================

class ResponseBase(BaseModel):
    prompt_run_id: int
    question_id: int
    status: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)]
    answer_text: str | None = None
    answer_url: str | None = Field(default=None, max_length=500)
    raw_payload: str | None = None
    cited_brand: bool = False
    citation_url: str | None = Field(default=None, max_length=500)
    citation_title: str | None = Field(default=None, max_length=200)
    error_message: str | None = None


class ResponseCreate(ResponseBase):
    pass


class ResponseUpdate(BaseModel):
    status: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)] = None
    answer_text: str | None = None
    answer_url: str | None = Field(default=None, max_length=500)
    raw_payload: str | None = None
    cited_brand: bool | None = None
    citation_url: str | None = Field(default=None, max_length=500)
    citation_title: str | None = Field(default=None, max_length=200)
    error_message: str | None = None


class ResponseData(ResponseBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime


# =====================================================================
# Citation
# =====================================================================

class CitationBase(BaseModel):
    response_id: int
    url: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
    title: str | None = Field(default=None, max_length=200)
    snippet: str | None = None
    position: int = Field(default=0, ge=0)


class CitationCreate(CitationBase):
    pass


class CitationUpdate(BaseModel):
    url: Annotated[str | None, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] = None
    title: str | None = Field(default=None, max_length=200)
    snippet: str | None = None
    position: int | None = Field(default=None, ge=0)


class CitationData(CitationBase):
    model_config = ConfigDict(from_attributes=True)

    id: int


# =====================================================================
# Metric
# =====================================================================

class MetricBase(BaseModel):
    project_id: int
    question_set_id: int
    platform: Platform
    run_no: int = Field(default=0, ge=0)
    mention_rate: float = Field(default=0.0, ge=0.0, le=1.0)
    citation_rate: float = Field(default=0.0, ge=0.0, le=1.0)
    avg_position: float | None = None
    positive_sentiment: float | None = None
    total_runs: int = Field(default=0, ge=0)
    successful_runs: int = Field(default=0, ge=0)


class MetricCreate(MetricBase):
    pass


class MetricUpdate(BaseModel):
    mention_rate: float | None = Field(default=None, ge=0.0, le=1.0)
    citation_rate: float | None = Field(default=None, ge=0.0, le=1.0)
    avg_position: float | None = None
    positive_sentiment: float | None = None
    total_runs: int | None = Field(default=None, ge=0)
    successful_runs: int | None = Field(default=None, ge=0)


class MetricData(MetricBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    computed_at: datetime


# =====================================================================
# TargetCard
# =====================================================================

class TargetCardBase(BaseModel):
    project_id: int
    metric_name: MetricName
    target_value: float
    operator: Operator = ">="
    is_active: bool = True


class TargetCardCreate(TargetCardBase):
    pass


class TargetCardUpdate(BaseModel):
    metric_name: MetricName | None = None
    target_value: float | None = None
    operator: Operator | None = None
    is_active: bool | None = None


class TargetCardData(TargetCardBase):
    model_config = ConfigDict(from_attributes=True)

    id: int
    created_at: datetime
    updated_at: datetime


# =====================================================================
# 分页通用
# =====================================================================

class PageParams(BaseModel):
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=20, ge=1, le=100)


class PageData(BaseModel):
    total: int
    page: int
    page_size: int
