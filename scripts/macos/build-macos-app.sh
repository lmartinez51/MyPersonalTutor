#!/usr/bin/env bash
set -euo pipefail

# Reproducible build script for MyPersonalTutor.app (macOS arm64 / Apple Silicon).
# Private-use local packaging only: does not require Apple Developer Program,
# Developer ID certificates, or notarization.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
LAUNCHER_DIR="${REPO_ROOT}/macos/MyPersonalTutorLauncher"
BUILD_ROOT="${REPO_ROOT}/build/macos"
OUTPUT_APP="${BUILD_ROOT}/MyPersonalTutor.app"
RUNTIME_DIR="${BUILD_ROOT}/runtime/node"

ADHOC_SIGN=0
SKIP_SWIFT_TESTS=0

for arg in "$@"; do
  case "$arg" in
    --adhoc-sign)
      ADHOC_SIGN=1
      ;;
    --skip-swift-tests)
      SKIP_SWIFT_TESTS=1
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Usage: $0 [--adhoc-sign] [--skip-swift-tests]" >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: build-macos-app.sh must be executed on macOS (detected: $(uname -s))." >&2
  exit 1
fi

HOST_ARCH="$(uname -m)"
if [[ "${HOST_ARCH}" != "arm64" ]]; then
  echo "Warning: host architecture is ${HOST_ARCH}; building arm64 target for Apple Silicon." >&2
fi

for cmd in swift node npm tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required build tool '$cmd' was not found on PATH." >&2
    exit 1
  fi
done

echo "==> 1. Building shared contracts, Fastify API, and Vite web frontend"
cd "${REPO_ROOT}"
npm run build

if [[ "${SKIP_SWIFT_TESTS}" -eq 0 ]]; then
  echo "==> 2. Running native Swift launcher unit tests (swift test)"
  swift test --package-path "${LAUNCHER_DIR}"
fi

echo "==> 3. Compiling native arm64 SwiftUI launcher (release)"
swift build --package-path "${LAUNCHER_DIR}" -c release --arch arm64
BIN_DIR="$(swift build --package-path "${LAUNCHER_DIR}" -c release --arch arm64 --show-bin-path)"
LAUNCHER_BIN="${BIN_DIR}/MyPersonalTutor"

if [[ ! -x "${LAUNCHER_BIN}" ]]; then
  echo "Error: compiled launcher binary not found at ${LAUNCHER_BIN}" >&2
  exit 1
fi

echo "==> 4. Fetching and verifying official Node.js 26.15.0 darwin-arm64 runtime"
node "${SCRIPT_DIR}/fetch-node-runtime.mjs" \
  --cache-dir "${BUILD_ROOT}/cache" \
  --out-dir "${RUNTIME_DIR}"

echo "==> 5. Assembling and validating ${OUTPUT_APP}"
node "${SCRIPT_DIR}/assemble-app.mjs" \
  --output "${OUTPUT_APP}" \
  --launcher "${LAUNCHER_BIN}" \
  --node-bin "${RUNTIME_DIR}/bin/node" \
  --node-license "${RUNTIME_DIR}/LICENSE"

if [[ "${HOST_ARCH}" == "arm64" ]]; then
  echo "==> 6. Verifying embedded Node.js binary on Apple Silicon"
  BUNDLED_NODE_VERSION="$("${OUTPUT_APP}/Contents/Resources/runtime/node/bin/node" --version)"
  echo "Embedded Node.js version: ${BUNDLED_NODE_VERSION}"
  if [[ "${BUNDLED_NODE_VERSION}" != "v26.15.0" ]]; then
    echo "Error: expected embedded Node.js v26.15.0, got ${BUNDLED_NODE_VERSION}" >&2
    exit 1
  fi
fi

if [[ "${ADHOC_SIGN}" -eq 1 ]]; then
  echo "==> 7. Applying optional local ad-hoc code signature (does NOT replace Developer ID notarization)"
  codesign --force --deep --sign - "${OUTPUT_APP}"
  codesign --verify --deep --strict "${OUTPUT_APP}"
fi

echo ""
echo "Build complete: ${OUTPUT_APP}"
echo "To install for private use, copy MyPersonalTutor.app to /Applications or ~/Applications."
echo "Note: Local builds are not Apple-notarized; see docs/MACOS_APP.md for macOS Sequoia first-launch steps."
