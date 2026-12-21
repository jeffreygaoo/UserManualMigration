#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
compose() { docker compose -f compose.yaml "$@"; }
wait_all_queues() {
  compose exec -T api python -c '
import sqlite3, time
from contextlib import closing
from manual_factory.settings import Settings
db = Settings.from_env().storage / "factory.sqlite3"
deadline = time.monotonic() + 300
while True:
    with closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)) as con:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type=?", ("table",))}
        pending = sum(con.execute("SELECT count(*) FROM " + t + " WHERE state IN (?,?)", ("queued", "running")).fetchone()[0]
                      for t in ("jobs", "git_push_jobs", "prd_deliveries", "prd_import_batches", "material_parse_jobs") if t in tables)
    if not pending: break
    if time.monotonic() >= deadline: raise SystemExit("Background queues did not drain")
    time.sleep(0.5)
'
}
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
    compose run -T --rm --no-deps initialize
    ;;
  start) start_services ;;
  stop) compose stop api worker ;;
  status) compose ps ;;
  backup|prepare-upgrade)
    compose exec -T api python -m manual_factory.deployment maintenance-on --config /app/deploy/server.json
    if ! compose exec -T api python -m manual_factory.deployment wait-idle --config /app/deploy/server.json || ! wait_all_queues; then
      compose exec -T api python -m manual_factory.deployment maintenance-off --config /app/deploy/server.json
      exit 1
    fi
    compose stop api worker
    compose run -T --rm --no-deps maintenance prepare-upgrade --config /app/deploy/server.json --offline
    if [ "$1" = backup ]; then
      compose run -T --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
      start_services
    fi
    ;;
  resume)
    compose run -T --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
    start_services
    ;;
  upgrade)
    [ "$#" -eq 2 ] || { echo "Usage: manage.sh upgrade <preloaded-image>"; exit 2; }
    [ "$(docker image inspect --format '{{index .Config.Labels "manual-manager.schema"}}:{{index .Config.Labels "manual-manager.config"}}' "$2")" = "8:1" ] || { echo "V1.2.0 requires a schema 8 / config 1 image"; exit 1; }
    sh "$0" prepare-upgrade
    set_value MF_IMAGE "$2";unset MF_IMAGE
    compose run -T --rm --no-deps maintenance migrate --config /app/deploy/server.json --backup latest --offline
    sh "$0" resume
    ;;
  rollback)
    [ "$#" -eq 3 ] || { echo "Usage: manage.sh rollback <backup-name> <preloaded-compatible-image>"; exit 2; }
    case "$2" in *[!A-Za-z0-9_-]*|'') echo "Use a backup directory name";exit 2;;esac
    target_compat="$(docker image inspect --format '{{index .Config.Labels "manual-manager.schema"}}:{{index .Config.Labels "manual-manager.config"}}' "$3")"
    case "$target_compat" in
      1:1|2:1|3:1|4:1|5:1|6:1|7:1|8:1) ;;
      *) echo "Incompatible release"; exit 1;;
    esac
    backup_compat="$(compose run -T --rm --no-deps --entrypoint python maintenance -c 'import json,sys; from pathlib import Path; p=Path(sys.argv[1]); manifest=json.loads((p/"backup.json").read_text()); release=json.loads((p/"release.json").read_text()); marker=json.loads((p/"storage"/".release-state.json").read_text()); assert manifest["format"]==1 and release["schema"]==marker["schema"]; print(str(marker["schema"])+":1:"+marker["version"])' "/backups/$2")"
    target_version="$(docker image inspect --format '{{index .Config.Labels "manual-manager.version"}}' "$3")"
    [ "$target_compat:$target_version" = "$backup_compat" ] || { echo "Backup release state does not match rollback image"; exit 1; }
    compose stop api worker
    restored="restore-$(date +%Y%m%d%H%M%S)-$$"
    compose run -T --rm --no-deps maintenance restore-data --config /app/deploy/server.json --backup "/backups/$2" --destination "/restores/$restored" --offline
    set_value MF_DATA_DIR "../restores/$restored";set_value MF_IMAGE "$3";unset MF_DATA_DIR MF_IMAGE
    sh "$0" resume
    ;;
  *) echo "Usage: manage.sh init|start|stop|status|backup|prepare-upgrade|resume|upgrade <image>|rollback <backup-name> <image>"; exit 2 ;;
esac
