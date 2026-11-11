#!/bin/sh
# Builds the VS Code extension: editors/vscode/bea-vscode-<version>.vsix.
#
#   scripts/package_vscode.sh             install dependencies, test, package
#   scripts/package_vscode.sh --install   ... and install it into VS Code
#                                         (CODE=codium for VSCodium)
#
# Needs Node.js and npm. See editors/vscode/README.md.
set -eu
cd "$(dirname "$0")/../editors/vscode"
npm ci --no-audit --no-fund
npm test
npm run package
if [ "${1:-}" = "--install" ]; then
  npm run install-extension
fi
ls -1 "$PWD"/*.vsix
