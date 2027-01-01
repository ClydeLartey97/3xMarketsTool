"""Bring the database up to date when the app starts, if it is behind.

Loading Alembic takes several seconds on Render's free plan, and after a sleep
the database is almost always current. So read the stored revision first, and
start Alembic only when it differs from the newest migration file.
"""
from __future__ import annotations

import logging
import re
import subprocess
import sys
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

logger = logging.getLogger(__name__)

BACKEND = Path(__file__).resolve().parents[2]
VERSIONS = BACKEND / "alembic" / "versions"
_REVISION = re.compile(r'^(down_revision|revision)\b[^=\n]*=\s*(.+)$', re.MULTILINE)


def newest_revision(folder: Path = VERSIONS) -> str:
    """The one revision that no other migration follows."""
    revisions: set[str] = set()
    followed: set[str] = set()
    for path in folder.glob("*.py"):
        for name, value in _REVISION.findall(path.read_text()):
            (revisions if name == "revision" else followed).update(re.findall(r"[\"']([^\"']+)[\"']", value))
    newest = revisions - followed
    if len(newest) != 1:
        raise RuntimeError(f"Expected one newest migration, found {sorted(newest)}")
    return newest.pop()


def stored_revision(engine: Engine) -> str | None:
    with engine.connect() as connection:
        if not inspect(connection).has_table("alembic_version"):
            return None
        return connection.scalar(text("SELECT version_num FROM alembic_version"))


def migrate_if_behind(engine: Engine) -> bool:
    """Returns whether migrations ran. Raises if they fail, so the deploy fails."""
    newest = newest_revision()
    if stored_revision(engine) == newest:
        return False
    logger.info("Migrating the database to %s", newest)
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", str(BACKEND.parent / "alembic.ini"), "upgrade", "head"],
        cwd=BACKEND.parent,
        check=True,
    )
    return True
