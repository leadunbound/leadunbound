# HTTPS

The default stack listens on loopback over plain HTTP, for local use only. A networked installation ends TLS at the edge.

## Set up
1. Point a DNS name at the host and open ports 80 and 443.
2. In `.env`: `SITE_DOMAIN=osp.example.org` and `APP_URL=https://osp.example.org` (exactly the same name).
3. `docker compose -f compose.yaml -f compose.https.yaml up -d --wait`

Caddy obtains and renews a public certificate and redirects HTTP. Certificates are kept in the `caddy-data` volume. Every response carries `Strict-Transport-Security` for a year, and session cookies are marked `Secure` because `APP_URL` is HTTPS. Keep `COMPOSE_FILE=compose.yaml:compose.https.yaml` in `.env` so later commands use both files.

For a private network without a public name, `TLS_DIRECTIVE=tls internal` uses Caddy's own authority; install its root certificate (`docker compose cp edge:/data/caddy/pki/authorities/local/root.crt .`) on every client and runner. `HTTPS_PORT`, `HTTP_PORT` and `HTTPS_BIND` change what is published.

## Behind another proxy
If a proxy or load balancer ends TLS in front of the edge, keep `compose.yaml` alone, publish the edge only to that proxy, set `APP_URL` to the public HTTPS address, and add the proxy to Caddy's `trusted_proxies` so that rate limits see each client's address. Send HSTS from that proxy.

## Check
```sh
CHECK_EMAIL=<an account> CHECK_PASSWORD=<its password> node scripts/check-https.mjs https://osp.example.org http://osp.example.org
```
It checks the certificate, HSTS, the redirect, sign-in and the cookie flags. On the target host also confirm that the API sees each client's own address.

A runner on another host needs this: it refuses plain HTTP except on loopback, and takes a private authority with `caFile`.
