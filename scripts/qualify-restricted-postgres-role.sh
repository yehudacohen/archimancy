#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/.."
pg_work=$(mktemp -d "${TMPDIR:-/tmp}/archimancy-restricted-role.XXXXXX")
pg_data="$pg_work/data"
cleanup() {
  result=$?
  if [[ -f "$pg_data/postmaster.pid" ]]; then
    if ! pg_ctl -D "$pg_data" -m fast -w stop > "$pg_work/stop.log" 2>&1; then
      echo 'Owned PostgreSQL shutdown failed; retained data for recovery.'
      exit 1
    fi
  fi
  rm -rf "$pg_work"
  echo 'Owned PostgreSQL stopped and temporary data removed.'
  exit "$result"
}
trap cleanup EXIT
pg_port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
initdb -D "$pg_data" -U postgres -A trust --no-locale > "$pg_work/init.log" 2>&1
pg_ctl -D "$pg_data" -l "$pg_work/server.log" -o "-p $pg_port -h 127.0.0.1 -k $pg_work" -w start > "$pg_work/start.log" 2>&1
node packages/deployment-alchemy/test/fixtures/qualify-restricted-role.mjs "$pg_port"
