# HydroSpectre API image. Build context = repository root (needs services/api and fixtures/).
FROM python:3.11-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app/services/api
COPY services/api/requirements.txt ./requirements.txt
RUN pip install -r requirements.txt
COPY services/api/ ./
COPY fixtures/ /app/fixtures/
RUN rm -rf /app/fixtures/raw .venv tests \
 && useradd --system --uid 10001 --home /app hydro \
 && mkdir -p /app/var/data && chown -R hydro:hydro /app/var
USER hydro
EXPOSE 8101
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD python -c "import urllib.request,sys;sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8101/healthz',timeout=2).status==200 else 1)"
# migrate + seed are idempotent; the seed recomputes the baseline run only if it is missing or stale
CMD ["sh", "-c", "python -m app.cli migrate && python -m app.cli seed && exec uvicorn app.main:app --host 0.0.0.0 --port 8101 --proxy-headers --forwarded-allow-ips='*'"]
