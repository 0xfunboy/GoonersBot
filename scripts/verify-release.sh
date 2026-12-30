#!/usr/bin/env bash
# Build and test a fresh private copy, never the active dist or data directories.
set -euo pipefail
umask 077
root="$(realpath "$(dirname "$0")/..")"
mongo="${GOONEURO_TEST_MONGOD:-$(command -v mongod || true)}"
if [[ -z "$mongo" ]]; then mongo="$HOME/.local/mongodb/bin/mongod"; fi
[[ -x "$mongo" && -f "$mongo" ]] || { echo "Set GOONEURO_TEST_MONGOD to a local mongod." >&2; exit 2; }
mongo="$(realpath "$mongo")"
[[ -d "$root/node_modules" ]] || { echo "Install the pinned dependencies first." >&2; exit 2; }
dest=""
if [[ $# -gt 0 ]]; then
  [[ $# -eq 2 && $1 == --package ]] || { echo "Usage: pnpm verify:release [--package directory]" >&2; exit 2; }
  dest="$(realpath "$2")"
  [[ -d "$dest" && -z "$(find "$dest" -mindepth 1 -maxdepth 1 -print -quit)" ]] || { echo "Choose a fresh output directory" >&2; exit 2; }
fi
base="$(mktemp -d -t gooneuro-release.XXXXXXXX)"
trap 'rm -rf -- "$base"' EXIT
stage="$base/work"
mkdir "$base/home" "$stage" "$base/reports"
files=(src tests scripts docs assets ops tsconfig.json tsconfig.verify.json vitest.config.ts package.json pnpm-lock.yaml .eslintrc.cjs .prettierrc.json .node-version .nvmrc .env.example README.md LICENSE.md CHANGELOG.md)
for f in "${files[@]}"; do cp -a -- "$root/$f" "$stage/"; done
if [[ -n "$(find "$stage" -type l -print -quit)" ]]; then echo "Unexpected symlink in source copy" >&2; exit 2; fi
ln -s "$root/node_modules" "$stage/node_modules"
clean=(env -i "TMPDIR=$base" "PATH=$PATH" "HOME=$base/home" "GOONEURO_TEST_MONGOD=$mongo" "CI=true" "TZ=UTC" "LOG_LEVEL=silent")
verify() {
  local name="$1"
  shift
  echo ">>> $name"
  "${clean[@]}" timeout 480 pnpm --dir "$stage" "$@" || return $?
}
verify build build
# The packaged runtime can never be rebuilt in place.
unlink "$stage/dist/.development-build"
verify types typecheck:all
verify lint lint
verify formatting format:check
verify commands docs:commands
cmp "$stage/docs/COMMANDS.md" "$root/docs/COMMANDS.md"
cmp "$stage/README.md" "$root/README.md"
verify vitest exec vitest run --no-cache --maxWorkers=2 --minWorkers=1
verify mongo verify:companion
verify restart verify:product
verify restore verify:restore
verify load verify:load
"${clean[@]}" timeout 60 pnpm --dir "$stage" exec node scripts/regression/audit-structure.mjs > "$base/reports/structure.json"
for probe in product cortex; do
  cp "$stage/scripts/regression/audit-$probe.mjs" "$stage/"
  "${clean[@]}" NODE_ENV=production timeout 40 pnpm --dir "$stage" exec node "audit-$probe.mjs" > "$base/reports/$probe.json" || {
    echo "Regression in $probe" >&2
    node -e 'for (const item of require(process.argv[1]).checks) if (!item.ok) console.error(item.id)' "$base/reports/$probe.json"
    exit 1
  }
done
"${clean[@]}" timeout 60 pnpm --dir "$stage" exec node --import tsx scripts/evaluate-cortex.ts > "$base/reports/semantic.json"
"${clean[@]}" timeout 30 node "$stage/scripts/regression/check-report.mjs" "$base/reports"
if [[ -n "$dest" ]]; then
  tar -C "$stage" --sort=name --numeric-owner --owner=0 --group=0 -czf "$base/gooneuro.tar.gz" "${files[@]}" dist
  cp "$base/gooneuro.tar.gz" "$dest/"
  cp "$base/reports/"*.json "$dest/"
fi
echo "PASS isolated release checks"
