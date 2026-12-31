"""allow missing wind and solar output, and events without a confidence

A weather hour is stored as soon as it is known, but metered wind and solar
arrive hours or days later. The gap has to be null: a zero or an estimate would
be an invented reading. Event confidence was a typed-in constant and is no
longer written.

Revision ID: 20261231_0005
Revises: 20260529_0004
Create Date: 2026-12-31 00:00:00.000000
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20261231_0005"
down_revision = "20260529_0004"
branch_labels = None
depends_on = None

_COLUMNS = ("wind_generation_estimate", "solar_generation_estimate")


def upgrade() -> None:
    with op.batch_alter_table("weather_points") as batch:
        for column in _COLUMNS:
            batch.alter_column(column, existing_type=sa.Float(), nullable=True)
    with op.batch_alter_table("events") as batch:
        batch.alter_column("confidence", existing_type=sa.Float(), nullable=True)
    # Articles that named no region used to be filed under Texas.
    op.execute(
        "UPDATE events SET affected_region = 'Region not stated', zone = NULL "
        "WHERE affected_region = 'ERCOT' AND lower(title) NOT LIKE '%ercot%' "
        "AND lower(description) NOT LIKE '%ercot%'"
    )


def downgrade() -> None:
    # Rows with a gap cannot be represented in the old schema.
    op.execute(
        "DELETE FROM weather_points "
        "WHERE wind_generation_estimate IS NULL OR solar_generation_estimate IS NULL"
    )
    with op.batch_alter_table("weather_points") as batch:
        for column in _COLUMNS:
            batch.alter_column(column, existing_type=sa.Float(), nullable=False)
    op.execute("UPDATE events SET confidence = 0 WHERE confidence IS NULL")
    with op.batch_alter_table("events") as batch:
        batch.alter_column("confidence", existing_type=sa.Float(), nullable=False)
