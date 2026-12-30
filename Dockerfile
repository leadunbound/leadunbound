FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS os
ENV CHECKPOINT_DISABLE=1 NEXT_TELEMETRY_DISABLED=1 BETTER_AUTH_TELEMETRY=0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM os AS base
RUN corepack enable

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM build AS migrate
ENV NODE_ENV=production
USER node

FROM base AS prod-deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/local-agent-runner/package.json apps/local-agent-runner/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/ai-gateway/package.json packages/ai-gateway/
COPY packages/auth/package.json packages/auth/
COPY packages/database/package.json packages/database/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --prod

FROM os AS runtime
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY --from=prod-deps /app ./
COPY --from=build /app/LICENSE ./
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY --from=build /app/packages/ai-gateway/dist packages/ai-gateway/dist
COPY --from=build /app/packages/auth/dist packages/auth/dist
COPY --from=build /app/packages/database/dist packages/database/dist
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/web/.next apps/web/.next
COPY --from=build /app/apps/web/next.config.ts apps/web/
# G6: the image carries the licence texts of what it ships.
COPY scripts/third-party-notices.mjs /tmp/
RUN node /tmp/third-party-notices.mjs /app > THIRD-PARTY-NOTICES.txt && rm /tmp/third-party-notices.mjs
ENV NODE_ENV=production
USER node
