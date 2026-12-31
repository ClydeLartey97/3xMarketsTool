"""allow metered wind and solar for an hour whose weather could not be read

Temperature and wind speed come from Open-Meteo, output from the grid operator.
When one did not answer, the other's readings were thrown away with it.

Revision ID: 20261231_0006
Revises: 20261231_0005
Create Date: 2026-12-31 16:30:00.000000
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa


revision = "20261231_0006"
down_revision = "20261231_0005"
branch_labels = None
depends_on = None

_COLUMNS = ("temperature_c", "wind_speed", "precipitation")


def upgrade() -> None:
    with op.batch_alter_table("weather_points") as batch:
        for column in _COLUMNS:
            batch.alter_column(column, existing_type=sa.Float(), nullable=True)


def downgrade() -> None:
    # Rows with a gap cannot be represented in the old schema.
    op.execute(
        "DELETE FROM weather_points "
        "WHERE temperature_c IS NULL OR wind_speed IS NULL OR precipitation IS NULL"
    )
    with op.batch_alter_table("weather_points") as batch:
        for column in _COLUMNS:
            batch.alter_column(column, existing_type=sa.Float(), nullable=False)
