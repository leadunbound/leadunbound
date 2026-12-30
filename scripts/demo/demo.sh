#!/usr/bin/env bash
# DEMO ONLY: a local LeadUnbound installation with synthetic data, on loopback ports 3330 to 3332. Nothing is published and
# nothing can leave it: mail goes to a test server and "AI" is a stand-in.
#   scripts/demo/demo.sh up [directory]     build from the current commit, start and seed (default ~/osp-demo)
# Then, inside that directory:
#   scripts/demo/demo.sh mail <address>     show what the test server holds for an address
#   scripts/demo/demo.sh reply <text>       answer the campaign as review@example.test
#   scripts/demo/demo.sh stop | start | destroy
set -euo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
case "${1:-}" in
  up)
    target=${2:-$HOME/osp-demo}
    [ ! -e "$target" ] || { echo "$target already exists; destroy it first" >&2; exit 1; }
    mkdir -p "$target"
    git -C "$here" archive HEAD | tar -x -C "$target"
    cd "$target"
    git -C "$here" log -1 --format='%h %s' > DEMO-VERSION.txt
    node scripts/init-env.mjs >/dev/null
    sed -i 's#^APP_URL=.*#APP_URL=http://localhost:3330#; s/^WEB_PORT=.*/WEB_PORT=3330/' .env
    cat >> .env <<'ENV'
COMPOSE_PROJECT_NAME=osp-demo
COMPOSE_FILE=compose.yaml:scripts/demo/compose.demo.yaml
OSP_IMAGE=osp-demo:local
OSP_MIGRATE_IMAGE=osp-demo-migrate:local
OSP_SUBNET=172.31.247.0/24
OSP_IP_RANGE=172.31.247.128/25
EDGE_IP=172.31.247.2
AI_ENDPOINTS_FILE=/demo/endpoints.json
ENV
    docker compose build migrate api
    docker compose up -d --no-build --wait
    password="demo-$(openssl rand -hex 9)"
    token=$(docker compose exec -T api node apps/api/dist/bootstrap-token.js | awk 'NR==3{print $1}')
    SETUP_TOKEN=$token DEMO_PASSWORD=$password node scripts/demo/seed.mjs http://localhost:3330
    (umask 077; printf 'http://localhost:3330/login\nowner@example.test\nco-owner@example.test\nmember@example.test\npassword: %s\n' "$password" > DEMO-LOGIN.txt)
    # The seed used up this minute's allowance of writes; let it pass before anyone clicks.
    sleep 60
    echo "Ready. Sign-in details: $target/DEMO-LOGIN.txt"
    ;;
  mail)
    if ! messages=$(curl -fsS "http://127.0.0.1:3332/api/user/${2:?address}/messages/" 2>/dev/null); then
      echo "Nothing for $2 yet."
      exit 0
    fi
    node -e 'for(const m of JSON.parse(process.argv[1]))console.log(`--- ${m.subject}\n${m.mimeMessage??""}`)' "$messages"
    ;;
  reply)
    printf 'From: review@example.test\r\nTo: demo@example.test\r\nSubject: Re: DEMO invitation\r\n\r\n%s\r\n' "${2:?text}" |
      curl -fsS --url smtp://127.0.0.1:3331 --mail-from review@example.test --mail-rcpt demo@example.test --upload-file -
    echo "Sent to the test server. It appears in Inbox within about half a minute."
    ;;
  stop) cd "$here" && docker compose stop ;;
  start) cd "$here" && docker compose start ;;
  destroy) cd "$here" && docker compose down -v --rmi local && echo "Now delete $here" ;;
  *) sed -n 2,9p "$0"; exit 2 ;;
esac
