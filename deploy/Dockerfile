# syntax=docker/dockerfile:1
# Image unique : API NestJS + dashboard, player et SDK web servis en statique (CDC SEC-12, NFR-13).
# Build depuis la racine du dépôt : docker build -f deploy/Dockerfile .
# Épinglée par digest (chaîne d'approvisionnement) : mettre à jour tag et digest ensemble.
# Un FROM littéral (et non un ARG) : Renovate lit le digest et le tag sur la ligne FROM, une variable les lui cacherait.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS base

FROM base AS build
# Angular 22 exige Node >= 24.15 : l'image node:24 courante satisfait cette contrainte.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NG_CLI_ANALYTICS=false CI=true
RUN corepack enable
WORKDIR /repo
COPY . .
# Toolchain native (argon2, prisma) au cas où le binaire précompilé manque pour musl.
RUN apk add --no-cache python3 make g++ openssl \
 && pnpm install --frozen-lockfile \
 && pnpm -r build \
 && pnpm --filter @sheeptrack/server deploy --prod /out/server \
 && if [ -d ee/server ]; then \
      echo 'édition commerciale (ee/) présente : ajoutée à l image' \
      && pnpm --filter @sheeptrack/ee-server deploy --prod /out/ee-server \
      && mkdir -p /out/server/node_modules/@sheeptrack \
      && mv /out/ee-server /out/server/node_modules/@sheeptrack/ee-server \
      && ln -s ../.. /out/server/node_modules/@sheeptrack/server \
      && (ls /out/server/node_modules/@sheeptrack/ee-server/node_modules/.pnpm | grep -q '^@anthropic-ai+claude-agent-sdk-linux-.*-musl@' \
          || (echo 'Claude Agent SDK native musl binary missing (AI session summaries)' >&2; exit 1)); \
    else echo 'sans ee/ : édition communautaire'; fi \
 && mkdir -p /out/dashboard /out/player /out/sdk \
 && cp -r apps/dashboard/dist/. /out/dashboard/ \
 && cp -r packages/player/dist/. /out/player/ \
 && cp -r packages/sdk-web/dist/. /out/sdk/

FROM base AS runtime
# Résumés IA (module ai_replay de ee/, si présent dans le dépôt) : l'Agent SDK lance le binaire natif Claude Code (musl, ~330 Mo, dans node_modules) ; il tourne sur cette image
# sans paquet système supplémentaire (libstdc++/libgcc déjà présents pour Node). HOME et fichiers temporaires : $TMPDIR/sheeptrack-claude.
# postgresql17-client : pg_dump de même version majeure que le serveur PostgreSQL 17 (sauvegardes).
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
# /healthz = processus ; la base et S3 sont vérifiés par /readyz (supervision Uptime Kuma).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" > /dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--", "/app/entrypoint.sh"]
CMD ["node", "dist/main.js"]
