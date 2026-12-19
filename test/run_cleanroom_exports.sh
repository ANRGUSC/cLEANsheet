#!/usr/bin/env bash
# Use the same Docker setup locally and on the Linux CI runner.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! docker info --format 'Docker {{.ServerVersion}} ({{.OSType}}/{{.Architecture}})'; then
  echo 'Docker is unavailable. Start the engine and check the active Docker context.' >&2
  exit 1
fi

export CLEANSHEET_TEST_IMAGE=cleansheet-ci:local
docker build -t "$CLEANSHEET_TEST_IMAGE" v2/sandbox

# A caller-supplied store is preinstalled and only mounted read-only by the tests.
if [[ -z "${CLEANSHEET_TEST_ELAN:-}" ]]; then
  export CLEANSHEET_TEST_ELAN=cleansheet-ci-toolchains
  docker volume create "$CLEANSHEET_TEST_ELAN"
  docker run --rm --entrypoint bash -v "$CLEANSHEET_TEST_ELAN:/opt/elan" "$CLEANSHEET_TEST_IMAGE" -ec '
    for pin in v4.14.0 v4.35.0; do
      elan toolchain install "leanprover/lean4:$pin"
    done
    chmod -R a+rX /opt/elan/toolchains'
fi

exec python3 -W error::DeprecationWarning test/cleanroom_exports.py -v
