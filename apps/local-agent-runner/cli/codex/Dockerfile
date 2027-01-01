# The official, unmodified CLI at one exact version; package-lock.json holds the integrity of every file fetched.
# Build from apps/local-agent-runner/cli:  docker build --quiet -f codex/Dockerfile .
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/cli
COPY codex/package.json codex/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY common.mjs ./
COPY codex/codex.mjs codex/lockdown.mjs codex/
RUN node codex/lockdown.mjs
ENTRYPOINT ["node", "/opt/cli/codex/codex.mjs"]
