# A stand-in for a CLI in the isolation tests. Test only; it calls no model.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
COPY cli.mjs /opt/cli.mjs
ENTRYPOINT ["node", "/opt/cli.mjs"]
