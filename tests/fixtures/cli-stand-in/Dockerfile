# A CLI adapter image with a stand-in for its vendor inside it. Test only: no account, no key, no network.
ARG BASE
FROM ${BASE}
COPY stand-in.mjs /opt/stand-in.mjs
ENTRYPOINT ["node", "/opt/stand-in.mjs"]
