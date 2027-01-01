from __future__ import annotations

import subprocess
import sys

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from app.db import migrate


def _engine(revision: str | None):
    engine = create_engine("sqlite:///:memory:", future=True)
    if revision:
        with engine.begin() as connection:
            connection.execute(text("CREATE TABLE alembic_version (version_num VARCHAR(32))"))
            connection.execute(text("INSERT INTO alembic_version VALUES (:revision)"), {"revision": revision})
    return engine


def test_newest_revision_matches_alembic() -> None:
    config = Config(str(migrate.BACKEND.parent / "alembic.ini"))
    config.set_main_option("script_location", str(migrate.BACKEND / "alembic"))
    assert migrate.newest_revision() == ScriptDirectory.from_config(config).get_current_head()


def test_alembic_runs_only_when_the_database_is_behind(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = []
    monkeypatch.setattr(migrate.subprocess, "run", lambda *args, **kwargs: calls.append(kwargs))
    assert migrate.migrate_if_behind(_engine(migrate.newest_revision())) is False
    assert calls == []
    assert migrate.migrate_if_behind(_engine("20261231_0007")) is True
    assert migrate.migrate_if_behind(_engine(None)) is True
    assert [call["check"] for call in calls] == [True, True]


def test_starting_does_not_load_the_training_library() -> None:
    """It takes seconds to load on the free server, and only a refresh needs it."""
    code = "import sys, app.main, app.services.forecast_service; sys.exit('sklearn' in sys.modules)"
    subprocess.run([sys.executable, "-c", code], cwd=migrate.BACKEND, check=True)
