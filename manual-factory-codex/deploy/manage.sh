#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
compose() { docker compose -f compose.yaml "$@"; }
start_services() {
  release_image="$(compose config --images | head -n 1)"
  if [ "$(docker image inspect --format '{{index .Config.Labels "manual-manager.compat"}}' "$release_image" 2>/dev/null || true)" = readonly-navigation-v1 ]; then
    compose stop worker
    compose up -d --wait api
  else
    compose up -d --wait api worker
  fi
}
set_value() {
  temporary="$(mktemp .env.XXXXXX)"
  if [ -f .env ]; then grep -v "^$1=" .env > "$temporary" || true; fi
  printf '%s=%s\n' "$1" "$2" >> "$temporary"
  mv "$temporary" .env
}
case "${1:-}" in
  init)
    compose build
    mkdir -p ../data ../backups ../imports ../secrets ../restores
    chmod 700 ../secrets
    compose run --rm --no-deps initialize
    ;;
  start) start_services ;;
  stop) compose stop api worker ;;
  status) compose ps ;;
  backup|prepare-upgrade)
    compose exec -T api python -m manual_factory.deployment maintenance-on --config /app/deploy/server.json
    if ! compose exec -T api python -m manual_factory.deployment wait-idle --config /app/deploy/server.json; then
      compose exec -T api python -m manual_factory.deployment maintenance-off --config /app/deploy/server.json
      exit 1
    fi
    compose stop api worker
    compose run --rm --no-deps maintenance prepare-upgrade --config /app/deploy/server.json --offline
    if [ "$1" = backup ]; then
      compose run --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
      start_services
    fi
    ;;
  resume)
    compose run --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
    start_services
    ;;
  upgrade)
    [ "$#" -eq 2 ] || { echo "Usage: manage.sh upgrade <preloaded-image>"; exit 2; }
    [ "$(docker image inspect --format '{{index .Config.Labels "manual-manager.schema"}}:{{index .Config.Labels "manual-manager.config"}}' "$2")" = "2:1" ] || { echo "Incompatible release"; exit 1; }
    sh "$0" prepare-upgrade
    set_value MF_IMAGE "$2";unset MF_IMAGE
    compose run --rm --no-deps maintenance migrate --config /app/deploy/server.json --backup latest --offline
    sh "$0" resume
    ;;
  rollback)
    [ "$#" -eq 3 ] || { echo "Usage: manage.sh rollback <backup-name> <preloaded-compatible-image>"; exit 2; }
    case "$2" in *[!A-Za-z0-9_-]*|'') echo "Use a backup directory name";exit 2;;esac
    case "$(docker image inspect --format '{{index .Config.Labels "manual-manager.schema"}}:{{index .Config.Labels "manual-manager.config"}}' "$3")" in
      1:1|2:1) ;; *) echo "Incompatible release"; exit 1;;
    esac
    compose stop api worker
    restored="restore-$(date +%Y%m%d%H%M%S)-$$"
    compose run --rm --no-deps maintenance restore-data --config /app/deploy/server.json --backup "/backups/$2" --destination "/restores/$restored" --offline
    set_value MF_DATA_DIR "../restores/$restored";set_value MF_IMAGE "$3";unset MF_DATA_DIR MF_IMAGE
    sh "$0" resume
    ;;
  *) echo "Usage: manage.sh init|start|stop|status|backup|prepare-upgrade|resume|upgrade <image>|rollback <backup-name> <image>"; exit 2 ;;
esac
