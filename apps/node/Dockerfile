# Build context is the repo root: docker build -f apps/node/Dockerfile .

# Web client: needs the dev tooling (vite, vitest/config), so it stays in this stage.
FROM oven/bun:1 AS web
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/web/package.json packages/web/
# Bun migrates package-lock.json, so the locked versions are what gets installed.
RUN bun install
COPY packages/core packages/core
COPY packages/web packages/web
RUN cd packages/web && bun run build

# Runtime dependencies only: the workspaces the hub imports, without devDependencies.
FROM oven/bun:1 AS deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY packages/hub/package.json packages/hub/
COPY apps/node/package.json apps/node/
RUN bun install --production

FROM oven/bun:1-slim
WORKDIR /app
ENV PORT=8787 \
    NGANTOR_DATA_DIR=/data \
    NGANTOR_WEB_DIR=/app/packages/web/dist
COPY --from=deps /src/package.json ./
COPY --from=deps /src/node_modules node_modules
COPY packages/core/package.json packages/core/
COPY packages/core/src packages/core/src
COPY packages/hub/package.json packages/hub/
COPY packages/hub/src packages/hub/src
# token.ts and login-secrets.ts, so a VPS without Bun can create secrets with the image.
COPY packages/hub/scripts packages/hub/scripts
COPY apps/node/package.json apps/node/
COPY apps/node/src apps/node/src
COPY --from=web /src/packages/web/dist packages/web/dist
# Owned by bun before VOLUME, so a fresh named volume starts out writable for the hub.
RUN mkdir -p /data && chown bun:bun /data
USER bun
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:8787/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# --no-env-file: Bun's .env parser expands `$` and would corrupt the password hash.
CMD ["bun", "--no-env-file", "apps/node/src/main.ts"]
