#!/bin/zsh
# Consumer compile gate for a package family handoff.
# Copies a consumer checkout (at REF, default HEAD) with its node_modules and built
# workspace packages, lays every archive of the family over node_modules, and runs
# the consumer's compile-only admission script on the copy.
# It then runs the consumer's web build script (WEB_BUILD, the consumer's `build:local` or
# `build:web`) on the same copy, which runs the @archimancy/vite browser dependency-zone check.
# It passes only when the admission compiled and stopped at the fresh-environment
# block (FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF) and the web build passed; any other refusal or error fails.
#   WEB_BUILD=<script> scripts/consumer-compile-gate.sh <compatible-family.json> <out-dir> <consumer-root> <admission-script> [label]
# The admission script is called as `node <script> <copy-root> <scratch-dir>` and prints its outcome as JSON.
# The web build runs as `bun --no-env-file run <script>` in the copy and writes <label>-web-build.log. Env files
# are not read; WEB_BUILD_ENV names a file of KEY=value lines (the consumer's compile configuration) to pass instead.
# APP_CHECK=<script> also runs the consumer's own whole-application compile check (its `app:check`) on the copy and
# writes <label>-app-check.log: admission compiles only a fixture application, so a callback shape the fixture lacks
# (for example a stream processor) is first exercised by this check. The gate fails if it fails. It runs with a 12 GB heap (APP_CHECK_NODE_OPTIONS overrides): a whole-application compile
# exceeds node's default heap. A consumer whose check needs real configuration (AF's app:check needs production or
# bootstrap configuration) is covered by its admission instead and sets no APP_CHECK.
# The names of the generated processors are written to <label>-admit-processors.txt (admission) and <label>-app-check-processors.txt.
# With DEFERRED_STORES=1 it also writes <label>-deferred.log: scripts/list-deferred-stores.mjs over the
# admission's compile output, before that output is removed.
set -u
if [[ $# -lt 4 ]]; then echo 'usage: consumer-compile-gate.sh <family.json> <out-dir> <consumer-root> <admission-script> [label]' >&2; exit 2; fi
FAMILY=$1 OUT=$2 SRC=$3 ADMIT=$4 LABEL=${5:-consumer}
NODE=${NODE:-node}
if [[ -z ${WEB_BUILD:-} ]]; then echo 'consumer-compile-gate.sh needs WEB_BUILD, the consumer web build script (build:local or build:web)' >&2; exit 2; fi
mkdir -p $OUT
COPY=$OUT/$LABEL-copy
rm -rf $COPY $OUT/$LABEL-out; mkdir -p $COPY $OUT/$LABEL-out
git -C $SRC archive ${REF:-HEAD} | tar -x -C $COPY || exit 2
for extra in .test-fixtures; do [[ -d $SRC/$extra ]] && cp -cR $SRC/$extra $COPY/$extra; done
# Built workspace packages: their dist folders are not in git.
for d in $SRC/packages/*/dist(N); do rel=${d#$SRC/}; mkdir -p $COPY/${rel:h}; cp -cR $d $COPY/$rel; done
cp -cR $SRC/node_modules $COPY/node_modules || exit 2
# The whole family, not a step: every archive replaces its installed package.
$NODE -e '
const fs = require("fs"), cp = require("child_process"), path = require("path");
const [family, copy] = process.argv.slice(1);
for (const row of JSON.parse(fs.readFileSync(family, "utf8")).archives) {
  const dir = path.join(copy, "node_modules", row.packageName);
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  cp.execFileSync("/usr/bin/tar", ["-xzf", row.path, "-C", dir, "--strip-components", "1"]);
}' $FAMILY $COPY || exit 2
start=$(date +%s)
$NODE $ADMIT $COPY $OUT/$LABEL-out > $OUT/$LABEL-admit.log 2>&1
code=$?
# Admission scripts report refusals inside their JSON and may exit 0.
if [[ $code -eq 0 ]] && { grep -q '"error"' $OUT/$LABEL-admit.log || ! grep -q '"code": *"FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF"' $OUT/$LABEL-admit.log; }; then code=1; fi
if [[ ${DEFERRED_STORES:-} == 1 ]]; then $NODE ${0:A:h}/list-deferred-stores.mjs $OUT/$LABEL-out > $OUT/$LABEL-deferred.log 2>&1 || code=1; fi
# Process counts: one generated command or stream processor artifact per process in the admission's compile output.
find $OUT/$LABEL-out -path '*/processors/*/processor.mjs' 2>/dev/null | sed -E 's#.*/processors/([^/]+)/processor.mjs#\1#' | sort > $OUT/$LABEL-admit-processors.txt
web_start=$(date +%s)
web_env=()
if [[ -n ${WEB_BUILD_ENV:-} ]]; then web_env=(${(f)"$(grep -v '^#' $WEB_BUILD_ENV)"}) || exit 2; fi
(cd $COPY && env $web_env bun --no-env-file run $WEB_BUILD) > $OUT/$LABEL-web-build.log 2>&1
web=$?
[[ $web -eq 0 ]] || code=1
app=skipped
if [[ -n ${APP_CHECK:-} ]]; then
  (cd $COPY && env $web_env NODE_OPTIONS=${APP_CHECK_NODE_OPTIONS:---max-old-space-size=12288} bun --no-env-file run $APP_CHECK) > $OUT/$LABEL-app-check.log 2>&1
  app=$?
  # The whole application's processors (full app, not the admission fixture).
  find $COPY/.archimancy/check -path '*/processors/*/processor.mjs' 2>/dev/null | sed -E 's#.*/processors/([^/]+)/processor.mjs#\1#' | sort > $OUT/$LABEL-app-check-processors.txt
  [[ $app -eq 0 ]] || code=1
fi
echo "{\"label\": \"$LABEL\",\"ref\": \"${REF:-HEAD}\", \"exit\": $code, \"webBuild\": \"$WEB_BUILD\", \"webBuildExit\": $web, \"appCheck\": \"${APP_CHECK:-}\", \"appCheckExit\": \"$app\", \"seconds\": $(( $(date +%s) - start )), \"webBuildSeconds\": $(( $(date +%s) - web_start ))}" > $OUT/$LABEL-exit.json
rm -rf $COPY $OUT/$LABEL-out
exit $code
