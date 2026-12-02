#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
if [ -z "${THESISLAB_TEST_PYTHON:-}" ] && [ -x .venv/bin/python ]; then
  THESISLAB_TEST_PYTHON="$PWD/.venv/bin/python"
fi
unset PYTHONOPTIMIZE  # Keep assertions enabled in every test process.
exec "${THESISLAB_TEST_PYTHON:-python3}" -B evals/regression.py "$@"
