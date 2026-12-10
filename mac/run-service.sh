#!/bin/sh
set -eu
export PATH="/usr/bin:/bin"
cd "$(dirname "$0")/.."
export THESISLAB_EXPERIMENT_PORT="${THESISLAB_EXPERIMENT_PORT:-43174}"
exec /usr/bin/ruby -EUTF-8 mac/serve.rb
