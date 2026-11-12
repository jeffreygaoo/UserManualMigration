FROM node:24-bookworm-slim AS frontend
WORKDIR /frontend
COPY frontend/package*.json ./
RUN npm ci --ignore-scripts
COPY frontend/ ./
RUN npm run build
RUN mkdir /converter && cd /converter && npm init -y && npm install --ignore-scripts --save-exact marked@17.0.5

FROM python:3.14-slim-bookworm AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates fonts-noto-cjk libstdc++6 libreoffice-writer python3-uno \
    && rm -rf /var/lib/apt/lists/*
COPY --from=frontend /usr/local/bin/node /usr/local/bin/node
COPY --from=frontend /converter/node_modules /opt/node_modules
WORKDIR /app
COPY requirements-release.txt ./
RUN pip install --no-cache-dir -r requirements-release.txt
COPY manual_factory/ /app/manual_factory/
COPY deploy/server.json /app/deploy/server.json
COPY --from=frontend /frontend/dist /app/frontend/dist
LABEL manual-manager.version="0.6.14" manual-manager.schema="1" manual-manager.config="1"
RUN useradd --uid 10001 --create-home manager && mkdir /data /data-import-tmp /backups /imports \
    && chown 10001:10001 /data /data-import-tmp /backups /imports
ENV PYTHONUNBUFFERED=1 PYTHONUTF8=1 MF_CONFIG_FILE=/app/deploy/server.json
USER 10001:10001
EXPOSE 8000
CMD ["python","-m","uvicorn","manual_factory.api:create_app","--factory","--host","0.0.0.0","--port","8000","--no-access-log"]
