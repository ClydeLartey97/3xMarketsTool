from __future__ import annotations

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from app.models import Event, WeatherPoint


def apply_sqlite_compat_migrations(engine: Engine) -> None:
    if engine.dialect.name != "sqlite":
        return

    with engine.begin() as connection:
        inspector = inspect(connection)
        table_names = set(inspector.get_table_names())
        if "risk_assessment_log" in table_names:
            columns = {column["name"] for column in inspector.get_columns("risk_assessment_log")}
            if "kind" not in columns:
                connection.execute(
                    text("ALTER TABLE risk_assessment_log ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'auto'")
                )
            if "thesis_text" not in columns:
                connection.execute(text("ALTER TABLE risk_assessment_log ADD COLUMN thesis_text TEXT"))
            if "is_open" not in columns:
                connection.execute(
                    text("ALTER TABLE risk_assessment_log ADD COLUMN is_open BOOLEAN NOT NULL DEFAULT 1")
                )
            if "closed_at" not in columns:
                connection.execute(text("ALTER TABLE risk_assessment_log ADD COLUMN closed_at DATETIME"))

        if "weather_points" in table_names:
            _allow_nulls(connection, WeatherPoint.__table__, "wind_generation_estimate")

        if "events" not in table_names:
            return
        event_columns = {column["name"] for column in inspector.get_columns("events")}
        event_column_sql = {
            "zone": "ALTER TABLE events ADD COLUMN zone VARCHAR(128)",
            "node": "ALTER TABLE events ADD COLUMN node VARCHAR(128)",
            "magnitude_mw": "ALTER TABLE events ADD COLUMN magnitude_mw FLOAT",
            "duration_hours_estimate": "ALTER TABLE events ADD COLUMN duration_hours_estimate FLOAT",
            "duration_hours_p10": "ALTER TABLE events ADD COLUMN duration_hours_p10 FLOAT",
            "duration_hours_p90": "ALTER TABLE events ADD COLUMN duration_hours_p90 FLOAT",
            "analogue_event_ids": "ALTER TABLE events ADD COLUMN analogue_event_ids JSON NOT NULL DEFAULT '[]'",
            "classifier_version": (
                "ALTER TABLE events ADD COLUMN classifier_version VARCHAR(64) NOT NULL DEFAULT 'heuristic-v1'"
            ),
        }
        for column, sql in event_column_sql.items():
            if column not in event_columns:
                connection.execute(text(sql))
        _allow_nulls(connection, Event.__table__, "confidence")


def _allow_nulls(connection, table, column: str) -> None:
    """SQLite cannot drop NOT NULL, so copy the table (migration 20261231_0005)."""
    inspector = inspect(connection)
    existing = {item["name"]: item for item in inspector.get_columns(table.name)}
    if existing[column]["nullable"]:
        return
    names = ", ".join(item.name for item in table.columns if item.name in existing)
    old = f"{table.name}_old"
    indexes = inspector.get_indexes(table.name)
    for index in indexes:
        connection.execute(text(f'DROP INDEX IF EXISTS "{index["name"]}"'))
    # Without this, renaming a table also rewrites the foreign keys that point at it.
    connection.execute(text("PRAGMA legacy_alter_table=ON"))
    connection.execute(text(f"ALTER TABLE {table.name} RENAME TO {old}"))
    connection.execute(text("PRAGMA legacy_alter_table=OFF"))
    table.create(connection)
    connection.execute(text(f"INSERT INTO {table.name} ({names}) SELECT {names} FROM {old}"))
    connection.execute(text(f"DROP TABLE {old}"))
    created = {index["name"] for index in inspect(connection).get_indexes(table.name)}
    for index in indexes:
        if index["name"] not in created:
            unique = "UNIQUE " if index["unique"] else ""
            columns = ", ".join(index["column_names"])
            connection.execute(text(f'CREATE {unique}INDEX "{index["name"]}" ON {table.name} ({columns})'))
