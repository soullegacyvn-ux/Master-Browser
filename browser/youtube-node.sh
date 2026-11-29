#!/bin/sh
set -eu
export ELECTRON_RUN_AS_NODE=1
exec "$DECK_BROWSER_ELECTRON_RUNTIME" "$@"
