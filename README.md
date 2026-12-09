# Parallax

**Self-hosted Remote Monitoring, Management (RMM) & Ephemeral Tunneling platform — built in Rust + React.**

Parallax connects your servers, homelab nodes, and edge devices over a single outbound WebSocket connection multiplexed with [Yamux](https://github.com/hashicorp/yamux). No inbound firewall rules, no SSH bastions, no external database required: the entire control plane ships as a **single binary** with an embedded Material 3 Expressive web UI and SQLite (WAL mode).

---

## Highlights

- **Interactive Web Terminal & Time-Travel Replays**
  - Native PTY sessions (`portable-pty`) streamed directly to `xterm.js` in the browser (plus a multi-tab Docked Terminal Drawer).
  - Real-time **asciicast v2** recording compressed with Zstandard (`.cast.zst`) and playable via `asciinema-player`.
  - **Echo-off password sanitization** automatically pauses recording during `sudo` / `passwd` prompts.
- **Ephemeral Port Tunnels & Browser Desktop (noVNC)**
  - One-command local TCP port forwarding via `parallax tunnel <node> <local>:<remote>` (`5432:localhost:5432`, RDP, internal web UIs) over Yamux streams.
  - Built-in **Web-VNC** bridge (`noVNC`) for graphical remote access without client software.
- **Fleet Management & Observability**
  - Live telemetry (CPU, RAM, disk, load, network throughput, sparklines), processes & systemd services, Docker/Podman containers, OS package updates, and a chunked **File Manager**.
  - **Bulk Script Runner**, scheduled cron jobs, **Wake-on-LAN** relay, LAN subnet discovery, and **agentless network device monitoring** (SNMP / TP-Link switches).
  - **Multi-Tenant Sites / Workspaces** with health scores, site-scoped enrollment tokens, and `⌘K` Command Palette.
- **Self-Hosted Agent Releases & Auto-Update**
  - Local release store on `parallax-server` (`GET /downloads/agent/{os}/{arch}` with `X-Parallax-Sha256` headers) — works in air-gapped VLANs.
  - One-click **GitHub Release Sync** or direct CI upload (`POST /api/v1/releases/upload` via Deploy Token).
  - Automatic handshake-triggered **self-updates with `.bak` rollback failsafe** if the updated agent fails to reconnect.
  - One-liner installers for Linux (`/install.sh`) and Windows PowerShell (`/install.ps1`) with SHA-256 verification.
- **Security & Operations**
  - Argon2id password hashing, HttpOnly sessions, **2FA (TOTP with QR setup)**, personal CLI API keys, and granular **RBAC** (`admin`, `operator`, `viewer`) with tag-scoped visibility.
  - Immutable **Audit Log**, alert rules with webhooks (Discord, Gotify, Ntfy, generic), maintenance windows, automatic recording retention (with pinning), and zero-downtime **SQLite Live Backups** (`VACUUM INTO`).
  - **Bilingual UI (EN / DE)**, Light & Dark Mode, and 5 dynamic Material 3 ambient color themes.

---

## Architecture

```mermaid
flowchart LR
    Browser["Web UI (React + xterm.js + noVNC)"] <-->|HTTPS / WSS| Server
    CLI["parallax CLI"] <-->|WSS + API Key| Server
    subgraph ControlPlane["parallax-server (Single Binary)"]
        Server["Axum Control Plane"]
        DB["SQLite (WAL)"]
        Store["Recordings (.cast.zst) & Releases"]
        Server --- DB
        Server --- Store
    end
    Server <==>|"Single Outbound WSS + Yamux Multiplexer"| Agent["parallax-agent (Static Binary)"]
    Agent --- PTY["Native PTY / Shell"]
    Agent --- TCP["Local TCP Targets / VNC"]
    Agent --- Sys["Telemetry / Files / Containers / WoL"]
```

### Workspace Crates

| Component | Path | Description |
| :--- | :--- | :--- |
| **`parallax-core`** | `crates/parallax-core` | Shared protocol frames (`ControlMessage`, telemetry, tunnel/PTY/file headers) and `WebSocket ↔ AsyncRead/AsyncWrite` Yamux adapter. |
| **`parallax-server`** | `crates/parallax-server` | Central control plane (Axum, SQLx/SQLite, Yamux, `rust-embed` SPA, asciicast recorder, release store, alert & retention workers). |
| **`parallax-agent`** | `crates/parallax-agent` | Lightweight node daemon (`portable-pty`, `sysinfo`, TCP tunnel bridge, self-updater with rollback, 200-line in-memory log ring buffer). |
| **`parallax-cli`** | `crates/parallax-cli` | Admin CLI (`parallax`) for listing nodes, enrolling hosts, and opening ephemeral local TCP tunnels. |
| **`parallax-web`** | `parallax-web` | React + Vite + TypeScript + Tailwind + Material 3 Expressive frontend, embedded into `parallax-server` at compile time. |

---

## Quick Start

### 1. Build from Source

Requires **Rust** (stable toolchain) and **Node.js + pnpm** (for building the embedded web UI).

```bash
# Universal build script (builds parallax-web + all Rust release binaries)
./build.sh
```

Or build manually:

```bash
# 1. Build the Web UI (embedded into parallax-server via rust-embed)
cd parallax-web
pnpm install --frozen-lockfile
pnpm run build
cd ..

# 2. Build all Rust binaries
cargo build --release --workspace
```

> **Tip:** To compile only the lightweight node agent (e.g. for a target server or cross-compilation), no Node/pnpm is needed:
> ```bash
> cargo build --release -p parallax-agent
> ```

### 2. Start the Server

```bash
./target/release/parallax-server \
  --bind 0.0.0.0:8080 \
  --public-url https://parallax.example.com \
  --database-url sqlite://./data/parallax.db \
  --recordings-dir ./data/recordings \
  --releases-dir ./data/releases
```

Open `http://127.0.0.1:8080` in your browser to create the initial administrator account.

For production behind TLS, see [`deploy/Caddyfile`](deploy/Caddyfile) and [`deploy/parallax-server.service`](deploy/parallax-server.service), and enable `--require-tls`.

### 3. Enroll an Agent

Create an enrollment token in **Settings → Enrollment & Access** (or inside a Site), then run the one-liner on any target host:

**Linux (systemd):**
```bash
curl -fsSL "https://parallax.example.com/install.sh?token=<TOKEN>" | sudo bash
```

**Windows (PowerShell):**
```powershell
irm "https://parallax.example.com/install.ps1?token=<TOKEN>" | iex
```

**Manual / Development:**
```bash
./target/release/parallax-agent \
  --server http://127.0.0.1:8080 \
  --enroll-token <TOKEN>
```

### 4. Open an Ephemeral Tunnel with `parallax-cli`

Create a personal CLI API token in **My Profile → Personal CLI API Tokens**, then log in once (credentials are saved to `~/.config/parallax/cli.json` with `0600` permissions):

```bash
parallax login --server https://parallax.example.com --api-key prx_pat_...

# List connected nodes (no flags needed after login)
parallax nodes

# Forward remote PostgreSQL (5432) to local port 15432
parallax tunnel node-01 15432:127.0.0.1:5432

# Forward remote web service (80) to local port 8081
parallax tunnel node-01 8081:80
```

---

## Configuration (`parallax-server`)

All server options can be passed as CLI flags or environment variables:

| Flag | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--bind` | `PARALLAX_BIND` | `127.0.0.1:8080` | Listen address (`ip:port`) |
| `--database-url` | `PARALLAX_DATABASE_URL` | `sqlite://parallax.db` | SQLite database path (auto-created, WAL mode) |
| `--public-url` | `PARALLAX_PUBLIC_URL` | *(derived)* | Public base URL advertised in `/install.sh` & `/install.ps1` |
| `--recordings-dir` | `PARALLAX_RECORDINGS_DIR` | `./data/recordings` | Directory for `.cast.zst` session recordings |
| `--releases-dir` | `PARALLAX_RELEASES_DIR` | `./data/releases` | Local store for self-hosted agent binaries & `manifest.json` |
| `--deploy-token` | `PARALLAX_DEPLOY_TOKEN` | *(none)* | Optional bearer token for CI uploads (`POST /api/v1/releases/upload`) |
| `--require-tls` | `PARALLAX_REQUIRE_TLS` | `false` | Enforce HTTPS (`X-Forwarded-Proto: https`) & `Secure` cookies |
| `--retention-days` | `PARALLAX_RETENTION_DAYS` | `30` | Auto-prune unpinned recordings & script runs (`0` = disabled) |
| `--bootstrap-token` | `PARALLAX_BOOTSTRAP_TOKEN` | *(none)* | Ensure a specific enrollment token exists at startup |
| `--admin-username` | `PARALLAX_ADMIN_USERNAME` | `admin` | Initial admin username (used with `--admin-password`) |
| `--admin-password` | `PARALLAX_ADMIN_PASSWORD` | *(none)* | Non-interactive initial admin password |

---

## CI Cross-Compilation & Auto-Update Pipeline

[`.github/workflows/release.yml`](.github/workflows/release.yml) builds static release binaries on every `v*` tag:

- `x86_64-unknown-linux-musl` (`parallax-server`, `parallax-agent`, `parallax-cli`)
- `aarch64-unknown-linux-musl` (`parallax-agent`, `parallax-cli`)
- `x86_64-pc-windows-gnu` (`parallax-agent.exe`, `parallax-cli.exe`)

It publishes `SHA256SUMS.txt` to GitHub Releases and — if `PARALLAX_SERVER_URL` and `PARALLAX_DEPLOY_TOKEN` repository secrets are configured — automatically pushes the compiled agent binaries directly to your Parallax server.

---

## License

Released under the [MIT License](LICENSE).
