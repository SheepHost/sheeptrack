# syntax=docker/dockerfile:1
# Single image: NestJS API + dashboard, player and web SDK served as static files (spec SEC-12, NFR-13).
# The published image includes the commercial edition (ee/) and the proprietary Claude Code binary used for AI summaries. They
# stay inactive without a licence key (self-hosted) or a subscription (hosted). To run the image without them: SHEEPTRACK_EE=off.
# To build an image without ee/: docker build --build-arg WITH_EE=0 -f deploy/Dockerfile .
# Build from the repository root: docker build -f deploy/Dockerfile .
# Pinned by digest (supply chain): update the tag and the digest together.
# A literal FROM (not an ARG): Renovate reads the digest and the tag on the FROM line; a variable would hide them from it.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS base

FROM base AS build
ARG WITH_EE=1
# Angular 22 requires Node >= 24.15: the current node:24 image satisfies this constraint.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NG_CLI_ANALYTICS=false CI=true
RUN corepack enable
WORKDIR /repo
COPY . .
# Native toolchain (argon2, prisma) in case the prebuilt binary is missing for musl.
RUN apk add --no-cache python3 make g++ openssl \
 && pnpm install --frozen-lockfile \
 && pnpm -r build \
 && pnpm --filter @sheeptrack/server deploy --prod /out/server \
 && if [ "$WITH_EE" != "0" ]; then \
      [ -d ee/server ] || { echo 'ee/server is missing: add it, or build with --build-arg WITH_EE=0 for a community image' >&2; exit 1; }; \
      echo 'commercial edition (ee/): added to the image' \
      && pnpm --filter @sheeptrack/ee-server deploy --prod /out/ee-server \
      && mkdir -p /out/server/node_modules/@sheeptrack \
      && mv /out/ee-server /out/server/node_modules/@sheeptrack/ee-server \
      && ln -s ../.. /out/server/node_modules/@sheeptrack/server \
      && (ls /out/server/node_modules/@sheeptrack/ee-server/node_modules/.pnpm | grep -q '^@anthropic-ai+claude-agent-sdk-linux-.*-musl@' \
          || (echo 'Claude Agent SDK native musl binary missing (AI session summaries)' >&2; exit 1)); \
    else echo 'WITH_EE=0: community image, without ee/'; fi \
 && mkdir -p /out/dashboard /out/player /out/sdk \
 && cp -r apps/dashboard/dist/. /out/dashboard/ \
 && cp -r packages/player/dist/. /out/player/ \
 && cp -r packages/sdk-web/dist/. /out/sdk/

FROM base AS runtime
# AI summaries (ai_replay module from ee/, built in unless WITH_EE=0): the Agent SDK launches the native Claude Code binary (musl, ~330 MB, in node_modules); it runs on this image
# with no extra system package (libstdc++/libgcc are already there for Node). HOME and temporary files: $TMPDIR/sheeptrack-claude.
# postgresql17-client: pg_dump of the same major version as the PostgreSQL 17 server (backups).
RUN apk add --no-cache postgresql17-client openssl tini \
 && addgroup -S -g 10001 sheeptrack \
 && adduser -S -D -H -u 10001 -G sheeptrack sheeptrack
ENV NODE_ENV=production \
    PORT=3000 \
    DASHBOARD_DIR=/app/dashboard \
    PLAYER_DIR=/app/player \
    SDK_DIR=/app/sdk
WORKDIR /app/server
COPY --from=build /out/server /app/server
COPY --from=build /out/dashboard /app/dashboard
COPY --from=build /out/player /app/player
COPY --from=build /out/sdk /app/sdk
COPY deploy/entrypoint.sh /app/entrypoint.sh
USER sheeptrack
EXPOSE 3000
# /healthz = process; the database and S3 are checked by /readyz (Uptime Kuma monitoring).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" > /dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/app/entrypoint.sh"]
CMD ["node", "dist/main.js"]
