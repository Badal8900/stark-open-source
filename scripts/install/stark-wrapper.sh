#!/usr/bin/env bash
# stark-wrapper.sh — symlinked to ~/.local/bin/stark.
# Activates the managed venv and execs the real stark CLI.

STARK_HOME="${STARK_HOME:-$HOME/.stark}"
VENV="$STARK_HOME/.venv"

if [[ ! -d "$VENV" ]]; then
    echo "stark: venv not found at $VENV" >&2
    echo "Re-run the installer: curl -fsSL https://raw.githubusercontent.com/Badal8900/stark-open-source/main/scripts/install/install.sh | bash" >&2
    exit 1
fi

exec "$VENV/bin/stark" "$@"
