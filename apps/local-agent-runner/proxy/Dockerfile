# The egress proxy of a job (ADR-036 section 3.1). Build it on the runner host and put the printed id in "proxyImage":
#   docker build --quiet apps/local-agent-runner/proxy
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
COPY proxy.mjs /opt/proxy.mjs
ENTRYPOINT ["node", "/opt/proxy.mjs"]
