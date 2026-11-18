#!/bin/sh
# Compatible business-readonly fallback retains schema-2 navigation and new edits.
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
compose() { docker compose -f compose.yaml "$@"; }
set_image() {
    temporary="$(mktemp .env.recovery.XXXXXX)"
    if [ -f .env ]; then grep -v '^MF_IMAGE=' .env > "$temporary" || true; fi
    printf 'MF_IMAGE=%s\n' "$1" >> "$temporary"
    mv "$temporary" .env
    unset MF_IMAGE
}
prepare() {
    compose exec -T api python -m manual_factory.deployment maintenance-on --config /app/deploy/server.json
    if ! compose exec -T api python -m manual_factory.deployment wait-idle --config /app/deploy/server.json; then
        compose exec -T api python -m manual_factory.deployment maintenance-off --config /app/deploy/server.json
        exit 1
    fi
    compose stop api worker
    compose run --rm --no-deps maintenance prepare-upgrade --config /app/deploy/server.json --offline
}
case "${1:-}" in
    compat)
        [ "$(docker image inspect --format '{{index .Config.Labels "manual-manager.compat"}}' manual-manager:0.6.22-compat)" = readonly-navigation-v1 ]
        prepare
        set_image manual-manager:0.6.22-compat
        compose run --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
        # Do not run the export worker in readonly recovery mode.
        compose up -d --wait api
        echo 'Compatible readonly mode active. Latest project data and navigation retained.'
        ;;
    resume)
        prepare
        set_image manual-manager:0.6.22
        compose run --rm --no-deps maintenance maintenance-off --config /app/deploy/server.json
        compose up -d --wait api worker
        ;;
    restore-old)
        [ "$#" -eq 2 ] || { echo 'Usage: navigation-recovery.sh restore-old <pre-upgrade-backup-name>'; exit 2; }
        case "$2" in *[!A-Za-z0-9_-]*|'') echo 'Invalid backup name'; exit 2;;esac
        # Preserve current edits before restoring the older point-in-time copy.
        prepare
        sh manage.sh rollback "$2" manual-manager:0.6.21
        echo 'Restored pre-upgrade data into a separate directory; newer data remains on disk.'
        ;;
    *) echo 'Usage: navigation-recovery.sh compat|resume|restore-old <backup-name>'; exit 2;;
esac
