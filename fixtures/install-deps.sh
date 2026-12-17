#!/usr/bin/env bash
# Installs forge-std into lib/ without git submodules (lib/ is gitignored).
set -euo pipefail
cd "$(dirname "$0")"
[ -d lib/forge-std/src ] || forge install --no-git foundry-rs/forge-std@v1.18.0
