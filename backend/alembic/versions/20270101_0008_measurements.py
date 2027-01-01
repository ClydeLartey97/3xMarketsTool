"""add measurements and GB outage notices

Revision ID: 20270101_0008
Revises: 20261231_0007
Create Date: 2027-01-01 02:10:00.000000
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20270101_0008"
down_revision = "20261231_0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "measurements",
        sa.Column("name", sa.String(64), primary_key=True),
        sa.Column("computed_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_table(
        "outage_notices",
        sa.Column("mrid", sa.String(128), primary_key=True),
        sa.Column("company_id", sa.String(32), nullable=False),
        sa.Column("company", sa.String(128), nullable=False),
        sa.Column("unit", sa.String(64), nullable=False),
        sa.Column("fuel", sa.String(32), nullable=True),
        sa.Column("first_mw", sa.Float(), nullable=False),
        sa.Column("first_end", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("from_first", sa.Boolean(), nullable=False),
        sa.Column("start_time", sa.DateTime(timezone=True), nullable=False),
        sa.Column("end_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("price_before", sa.Float(), nullable=True),
        sa.Column("price_after", sa.Float(), nullable=True),
        sa.Column("usual_change", sa.Float(), nullable=True),
    )
    op.create_index("ix_outage_notices_company_id", "outage_notices", ["company_id"])
    op.create_index("ix_outage_notices_published_at", "outage_notices", ["published_at"])


def downgrade() -> None:
    op.drop_table("outage_notices")
    op.drop_table("measurements")
