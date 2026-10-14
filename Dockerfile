# Public multi-architecture manifests resolved on 2026-09-16.
FROM node:24.13.0-bookworm-slim@sha256:4660b1ca8b28d6d1906fd644abe34b2ed81d15434d26d845ef0aced307cf4b6f AS frontend
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src ./src
COPY frontend/public/third-party-notices.txt ./public/third-party-notices.txt
RUN npm run build

FROM python:3.14.6-slim-bookworm@sha256:4c92ffcde4dd6f1ff72a24518f49fd4990b27134987dfa31a733badde66df9f8 AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/backend
WORKDIR /app
COPY backend/requirements.lock ./requirements.lock
RUN pip install --no-cache-dir -r requirements.lock
COPY backend/app ./backend/app
COPY --from=frontend /build/dist ./static
COPY --from=frontend /build/src/fonts/space-grotesk/OFL.txt ./static/licenses/space-grotesk-OFL.txt
COPY --from=frontend /build/src/fonts/space-mono/OFL.txt ./static/licenses/space-mono-OFL.txt
COPY LICENSE ./LICENSE
RUN mkdir /data /ledger && chown 10001:10001 /data /ledger
USER 10001:10001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
