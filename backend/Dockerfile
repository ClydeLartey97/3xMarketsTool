FROM python:3.12-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/app/backend
# The app checks the database revision itself and runs Alembic only if it is behind.
ENV MIGRATE_ON_START=true

COPY backend/requirements.txt backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY alembic.ini alembic.ini
COPY backend backend
# Compile now: the free server would otherwise do it on every wake.
RUN python -m compileall -q backend/app backend/alembic

EXPOSE 8000

CMD ["sh", "-c", "cd /app/backend && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
