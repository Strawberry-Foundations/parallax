#!/usr/bin/env bash
set -euo pipefail

# =============================================================================
# Parallax Universal Build Script
# Automatically builds parallax-web (pnpm) and selected Rust targets.
# =============================================================================

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WEB_DIR="${ROOT_DIR}/parallax-web"

PROFILE="release"
TARGET_TRIPLE=""
SKIP_WEB=0
CHECK_ONLY=0
CLEAN=0
OUT_DIR=""
TARGETS=()

# Colors
if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_CYAN=$'\033[36m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
else
  C_RESET="" C_BOLD="" C_CYAN="" C_GREEN="" C_YELLOW="" C_RED=""
fi

log()  { printf "${C_CYAN}[parallax-build]${C_RESET} %s\n" "$*"; }
ok()   { printf "${C_GREEN}[parallax-build]${C_RESET} %s\n" "$*"; }
warn() { printf "${C_YELLOW}[parallax-build]${C_RESET} %s\n" "$*"; }
err()  { printf "${C_RED}[parallax-build] ERROR:${C_RESET} %s\n" "$*" >&2; exit 1; }

usage() {
  cat <<EOF
${C_BOLD}Parallax Universal Build Script${C_RESET}

${C_BOLD}USAGE:${C_RESET}
  ./build.sh [TARGETS...] [OPTIONS]

${C_BOLD}TARGETS:${C_RESET}
  all            Build web UI + server + agent + cli (default)
  web            Build parallax-web frontend (pnpm build)
  server         Build web UI (unless --skip-web) + parallax-server
  agent          Build parallax-agent
  cli            Build parallax-cli
  core           Build parallax-core library

${C_BOLD}OPTIONS:${C_RESET}
  --release              Build with --release profile (default)
  --debug                Build with debug profile
  --target <triple|alias>
                         Cross-compile for a specific Rust target triple or alias:
                           linux-amd64   -> x86_64-unknown-linux-musl
                           linux-arm64   -> aarch64-unknown-linux-musl
                           linux-gnu     -> x86_64-unknown-linux-gnu
                           windows-amd64 -> x86_64-pc-windows-gnu
                           macos-arm64   -> aarch64-apple-darwin
  --skip-web             Skip pnpm build even when building server/all
  --check                Run typecheck / cargo check instead of full build
  --clean                Clean target/ and parallax-web/dist before building
  --out <dir>            Copy resulting binaries into <dir>
  -h, --help             Show this help message

${C_BOLD}EXAMPLES:${C_RESET}
  ./build.sh                                # Build everything (release + pnpm build)
  ./build.sh server                         # Rebuild web UI and parallax-server
  ./build.sh agent --target linux-arm64     # Cross-compile agent for Raspberry Pi (ARM64)
  ./build.sh agent cli --target windows-amd64 --out ./dist
  ./build.sh web                            # Build only parallax-web
  ./build.sh --debug server                 # Fast debug build of server + web
EOF
}

resolve_target_alias() {
  case "$1" in
    linux-amd64|amd64|x86_64-musl) echo "x86_64-unknown-linux-musl" ;;
    linux-arm64|arm64|rpi|aarch64) echo "aarch64-unknown-linux-musl" ;;
    linux-gnu)                     echo "x86_64-unknown-linux-gnu" ;;
    windows-amd64|win64|windows)   echo "x86_64-pc-windows-gnu" ;;
    macos-arm64|darwin-arm64)      echo "aarch64-apple-darwin" ;;
    macos-amd64|darwin-amd64)      echo "x86_64-apple-darwin" ;;
    *)                             echo "$1" ;;
  esac
}

# Parse arguments
while [[ $# -gt 0 ]]; do
  case "$1" in
    all|web|server|agent|cli|core)
      TARGETS+=("$1")
      shift
      ;;
    --release)
      PROFILE="release"
      shift
      ;;
    --debug)
      PROFILE="debug"
      shift
      ;;
    --target)
      [[ $# -lt 2 ]] && err "--target requires an argument"
      TARGET_TRIPLE="$(resolve_target_alias "$2")"
      shift 2
      ;;
    --target=*)
      TARGET_TRIPLE="$(resolve_target_alias "${1#*=}")"
      shift
      ;;
    --skip-web)
      SKIP_WEB=1
      shift
      ;;
    --check)
      CHECK_ONLY=1
      shift
      ;;
    --clean)
      CLEAN=1
      shift
      ;;
    --out)
      [[ $# -lt 2 ]] && err "--out requires a directory path"
      OUT_DIR="$2"
      shift 2
      ;;
    --out=*)
      OUT_DIR="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      err "Unknown argument: $1 (use --help for usage)"
      ;;
  esac
done

if [[ ${#TARGETS[@]} -eq 0 ]]; then
  TARGETS=("all")
fi

# Determine what to build
BUILD_WEB=0
CARGO_PACKAGES=()

add_pkg() {
  local pkg="$1"
  for existing in "${CARGO_PACKAGES[@]:-}"; do
    [[ "$existing" == "$pkg" ]] && return
  done
  CARGO_PACKAGES+=("$pkg")
}

for t in "${TARGETS[@]}"; do
  case "$t" in
    all)
      BUILD_WEB=1
      add_pkg "parallax-server"
      add_pkg "parallax-agent"
      add_pkg "parallax-cli"
      ;;
    web)
      BUILD_WEB=1
      ;;
    server)
      BUILD_WEB=1
      add_pkg "parallax-server"
      ;;
    agent)
      add_pkg "parallax-agent"
      ;;
    cli)
      add_pkg "parallax-cli"
      ;;
    core)
      add_pkg "parallax-core"
      ;;
  esac
done

if [[ $SKIP_WEB -eq 1 ]]; then
  BUILD_WEB=0
fi

# Clean if requested
if [[ $CLEAN -eq 1 ]]; then
  log "Cleaning build artifacts..."
  rm -rf "${WEB_DIR}/dist"
  (cd "${ROOT_DIR}" && cargo clean)
fi

# -----------------------------------------------------------------------------
# Step 1: Build parallax-web (pnpm)
# -----------------------------------------------------------------------------
if [[ $BUILD_WEB -eq 1 ]]; then
  command -v pnpm >/dev/null 2>&1 || err "pnpm is not installed or not in PATH."
  log "Building parallax-web..."
  pushd "${WEB_DIR}" >/dev/null

  if [[ ! -d "node_modules/.bin" ]]; then
    log "Installing frontend dependencies (pnpm install)..."
    pnpm install --frozen-lockfile || pnpm install
  fi

  if [[ $CHECK_ONLY -eq 1 ]]; then
    log "Type-checking parallax-web (tsc --noEmit)..."
    pnpm exec tsc --noEmit
  else
    log "Running pnpm run build..."
    pnpm run build
  fi

  popd >/dev/null
  ok "parallax-web finished."
fi

# -----------------------------------------------------------------------------
# Step 2: Build Rust crates
# -----------------------------------------------------------------------------
if [[ ${#CARGO_PACKAGES[@]} -gt 0 ]]; then
  command -v cargo >/dev/null 2>&1 || err "cargo is not installed or not in PATH."

  # Ensure parallax-web/dist exists when compiling parallax-server (rust-embed requires it)
  for pkg in "${CARGO_PACKAGES[@]}"; do
    if [[ "$pkg" == "parallax-server" && ! -d "${WEB_DIR}/dist" ]]; then
      warn "parallax-web/dist does not exist! Building parallax-web automatically..."
      (cd "${WEB_DIR}" && pnpm install && pnpm run build)
    fi
  done

  CARGO_CMD="build"
  [[ $CHECK_ONLY -eq 1 ]] && CARGO_CMD="check"

  CARGO_ARGS=("${CARGO_CMD}")
  [[ "$PROFILE" == "release" && $CHECK_ONLY -eq 0 ]] && CARGO_ARGS+=("--release")

  if [[ -n "$TARGET_TRIPLE" ]]; then
    # Verify target is installed if rustup is present
    if command -v rustup >/dev/null 2>&1; then
      if ! rustup target list --installed | grep -qx "${TARGET_TRIPLE}"; then
        warn "Rust target '${TARGET_TRIPLE}' is not installed. Installing via rustup..."
        rustup target add "${TARGET_TRIPLE}" || err "Failed to install target ${TARGET_TRIPLE}"
      fi
    fi

    # Set common cross-compilation linkers automatically if available
    case "$TARGET_TRIPLE" in
      aarch64-unknown-linux-musl)
        if command -v aarch64-linux-gnu-gcc >/dev/null 2>&1; then
          export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER="aarch64-linux-gnu-gcc"
        fi
        ;;
      aarch64-unknown-linux-gnu)
        if command -v aarch64-linux-gnu-gcc >/dev/null 2>&1; then
          export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER="aarch64-linux-gnu-gcc"
        fi
        ;;
      x86_64-pc-windows-gnu)
        if command -v x86_64-w64-mingw32-gcc >/dev/null 2>&1; then
          export CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER="x86_64-w64-mingw32-gcc"
        fi
        ;;
    esac

    CARGO_ARGS+=("--target" "${TARGET_TRIPLE}")
  fi

  for pkg in "${CARGO_PACKAGES[@]}"; do
    CARGO_ARGS+=("-p" "${pkg}")
  done

  log "Running: cargo ${CARGO_ARGS[*]}"
  (cd "${ROOT_DIR}" && cargo "${CARGO_ARGS[@]}")

  if [[ $CHECK_ONLY -eq 0 ]]; then
    if [[ -n "$TARGET_TRIPLE" ]]; then
      BIN_BASE="${ROOT_DIR}/target/${TARGET_TRIPLE}/${PROFILE}"
    else
      BIN_BASE="${ROOT_DIR}/target/${PROFILE}"
    fi

    EXT=""
    [[ "$TARGET_TRIPLE" == *"windows"* ]] && EXT=".exe"

    if [[ -n "$OUT_DIR" ]]; then
      mkdir -p "${OUT_DIR}"
    fi

    ok "Build complete! Artifacts:"
    for pkg in "${CARGO_PACKAGES[@]}"; do
      [[ "$pkg" == "parallax-core" ]] && continue
      BIN_NAME="$pkg"
      [[ "$pkg" == "parallax-cli" ]] && BIN_NAME="parallax"
      SRC="${BIN_BASE}/${BIN_NAME}${EXT}"
      if [[ ! -f "$SRC" ]]; then
        # Fallback if binary name matches package name
        SRC="${BIN_BASE}/${pkg}${EXT}"
      fi
      if [[ -f "$SRC" ]]; then
        SIZE="$(du -h "$SRC" | awk '{print $1}')"
        printf "  • %-20s %s (%s)\n" "$pkg" "$SRC" "$SIZE"
        if [[ -n "$OUT_DIR" ]]; then
          DEST_NAME="${pkg}${TARGET_TRIPLE:+-$TARGET_TRIPLE}${EXT}"
          cp "$SRC" "${OUT_DIR}/${DEST_NAME}"
          printf "    -> copied to %s\n" "${OUT_DIR}/${DEST_NAME}"
        fi
      fi
    done
  else
    ok "Check complete!"
  fi
fi
