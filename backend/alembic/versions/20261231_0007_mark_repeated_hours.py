"""set aside hours that two servers stored at the same time

Nothing is deleted. The first copy keeps its source name; later copies get a
name that is not in REAL_SOURCES, so no query reads them.

Revision ID: 20261231_0007
Revises: 20261231_0006
Create Date: 2026-12-31 16:45:00.000000
"""
from __future__ import annotations

from alembic import op


revision = "20261231_0007"
down_revision = "20261231_0006"
branch_labels = None
depends_on = None

_TABLES = ("price_points", "weather_points", "demand_points")
_SOURCES = "'elexon-mid', 'smard', 'elprisetjustnu', 'nyiso', 'rte-eco2mix', 'esett'"
_MARK = "#repeat"


def upgrade() -> None:
    for table in _TABLES:
        op.execute(
            f"UPDATE {table} SET source = source || '{_MARK}' "
            f"WHERE (source IN ({_SOURCES}) OR source LIKE 'open-meteo+%') "
            f"AND source NOT LIKE '%{_MARK}' "
            f"AND id NOT IN (SELECT MIN(id) FROM {table} GROUP BY market_id, timestamp, source)"
        )


def downgrade() -> None:
    for table in _TABLES:
        op.execute(f"UPDATE {table} SET source = replace(source, '{_MARK}', '') WHERE source LIKE '%{_MARK}'")
