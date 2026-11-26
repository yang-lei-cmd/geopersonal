"""Add GEO monitoring data models (M2-M3).

Revision ID: 20261122_0002
Revises: 20261120_0001
Create Date: 2026-11-22
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "20261122_0002"
down_revision: str | Sequence[str] | None = "20261120_0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # tenants
    op.create_table(
        "tenants",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("code", sa.String(length=60), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_tenants")),
        sa.UniqueConstraint("name", name=op.f("uq_tenants_name")),
        sa.UniqueConstraint("code", name=op.f("uq_tenants_code")),
    )

    # projects
    op.create_table(
        "projects",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "tenant_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("brand", sa.String(length=120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_projects_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_projects")),
        sa.Index("ix_projects_tenant_brand", "tenant_id", "brand"),
    )

    # question_sets
    op.create_table(
        "question_sets",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "project_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("version", sa.String(length=40), nullable=False, server_default="1.0"),
        sa.Column("question_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("is_frozen", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_question_sets_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_question_sets")),
        sa.UniqueConstraint(
            "project_id", "name", "version", name=op.f("uq_question_sets_project_name_version")
        ),
    )

    # questions
    op.create_table(
        "questions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "question_set_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("brand_question", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("expected_brand", sa.String(length=120), nullable=True),
        sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["question_set_id"],
            ["question_sets.id"],
            name=op.f("fk_questions_question_set_id_question_sets"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_questions")),
    )

    # prompt_runs
    op.create_table(
        "prompt_runs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "project_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("platform", sa.String(length=60), nullable=False, index=True),
        sa.Column("run_no", sa.Integer(), server_default="1", nullable=False),
        sa.Column(
            "status", sa.String(length=20), server_default="pending", nullable=False
        ),
        sa.Column("total_questions", sa.Integer(), server_default="0", nullable=False),
        sa.Column("successful_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("unsuccessful_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("technical_fail_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("missing_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column("citation_rate", sa.Float(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_prompt_runs_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_prompt_runs")),
        sa.UniqueConstraint(
            "project_id", "platform", "run_no", name=op.f("uq_prompt_runs_project_platform_run")
        ),
    )

    # responses
    op.create_table(
        "responses",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "prompt_run_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column(
            "question_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("status", sa.String(length=20), nullable=False, index=True),
        sa.Column("answer_text", sa.Text(), nullable=True),
        sa.Column("answer_url", sa.String(length=500), nullable=True),
        sa.Column("raw_payload", sa.Text(), nullable=True),
        sa.Column("cited_brand", sa.Boolean(), server_default=sa.text("0"), nullable=False),
        sa.Column("citation_url", sa.String(length=500), nullable=True),
        sa.Column("citation_title", sa.String(length=200), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["prompt_run_id"],
            ["prompt_runs.id"],
            name=op.f("fk_responses_prompt_run_id_prompt_runs"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["question_id"],
            ["questions.id"],
            name=op.f("fk_responses_question_id_questions"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_responses")),
        sa.UniqueConstraint(
            "prompt_run_id", "question_id", name=op.f("uq_responses_run_question")
        ),
        sa.Index("ix_responses_status", "status"),
        sa.Index("ix_responses_cited_brand", "cited_brand"),
    )

    # citations
    op.create_table(
        "citations",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "response_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("url", sa.String(length=500), nullable=False),
        sa.Column("title", sa.String(length=200), nullable=True),
        sa.Column("snippet", sa.Text(), nullable=True),
        sa.Column("position", sa.Integer(), server_default="0", nullable=False),
        sa.ForeignKeyConstraint(
            ["response_id"],
            ["responses.id"],
            name=op.f("fk_citations_response_id_responses"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_citations")),
    )

    # metrics
    op.create_table(
        "metrics",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "project_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column(
            "question_set_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("platform", sa.String(length=60), nullable=False),
        sa.Column("run_no", sa.Integer(), server_default="0", nullable=False),
        sa.Column("mention_rate", sa.Float(), server_default="0.0", nullable=False),
        sa.Column("citation_rate", sa.Float(), server_default="0.0", nullable=False),
        sa.Column("avg_position", sa.Float(), nullable=True),
        sa.Column("positive_sentiment", sa.Float(), nullable=True),
        sa.Column("total_runs", sa.Integer(), server_default="0", nullable=False),
        sa.Column("successful_runs", sa.Integer(), server_default="0", nullable=False),
        sa.Column(
            "computed_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_metrics_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["question_set_id"],
            ["question_sets.id"],
            name=op.f("fk_metrics_question_set_id_question_sets"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_metrics")),
        sa.UniqueConstraint(
            "project_id",
            "question_set_id",
            "platform",
            "run_no",
            name=op.f("uq_metrics_project_question_platform_run"),
        ),
    )

    # target_cards
    op.create_table(
        "target_cards",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column(
            "project_id", sa.Integer(), nullable=False, index=True
        ),
        sa.Column("metric_name", sa.String(length=100), nullable=False),
        sa.Column("target_value", sa.Float(), nullable=False),
        sa.Column("operator", sa.String(length=20), server_default=">=", nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("1"), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["project_id"],
            ["projects.id"],
            name=op.f("fk_target_cards_project_id_projects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_target_cards")),
    )


def downgrade() -> None:
    op.drop_table("target_cards")
    op.drop_table("metrics")
    op.drop_table("citations")
    op.drop_table("responses")
    op.drop_table("prompt_runs")
    op.drop_table("questions")
    op.drop_table("question_sets")
    op.drop_table("projects")
    op.drop_table("tenants")
