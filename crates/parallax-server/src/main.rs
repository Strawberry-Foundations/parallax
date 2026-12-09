mod alerts;
mod auth;
mod checks;
mod db;
mod netdev;
mod ratelimit;
mod recorder;
mod releases;
mod retention;
mod routes;
mod scheduler;
mod state;

use std::net::SocketAddr;
use std::path::PathBuf;

use clap::Parser;
use tokio::net::TcpListener;
use tracing::info;
use tracing_subscriber::EnvFilter;

use crate::auth::{hash_password, Role};
use crate::state::AppState;

#[derive(Debug, Parser)]
#[command(name = "parallax-server", version, about = "Parallax Central Control Plane")]
struct Args {
    /// Address and port to bind the HTTP/WebSocket server on.
    #[arg(long, env = "PARALLAX_BIND", default_value = "127.0.0.1:8080")]
    bind: SocketAddr,

    /// SQLite database URL (created automatically if missing).
    #[arg(
        long,
        env = "PARALLAX_DATABASE_URL",
        default_value = "sqlite://parallax.db"
    )]
    database_url: String,

    /// Public base URL advertised by /install.sh.
    #[arg(long, env = "PARALLAX_PUBLIC_URL")]
    public_url: Option<String>,

    /// Directory where `.cast.zst` asciicast terminal recordings are stored.
    #[arg(
        long,
        env = "PARALLAX_RECORDINGS_DIR",
        default_value = "./data/recordings"
    )]
    recordings_dir: PathBuf,

    /// Directory where self-hosted `parallax-agent` release binaries & manifest.json are stored.
    #[arg(
        long,
        env = "PARALLAX_RELEASES_DIR",
        default_value = "./data/releases"
    )]
    releases_dir: PathBuf,

    /// Optional CI deploy token accepted by `POST /api/v1/releases/upload`.
    #[arg(long, env = "PARALLAX_DEPLOY_TOKEN")]
    deploy_token: Option<String>,

    /// Optional explicit enrollment token to ensure exists on startup.
    #[arg(long, env = "PARALLAX_BOOTSTRAP_TOKEN")]
    bootstrap_token: Option<String>,

    /// Initial admin username (used if --admin-password is set and no users exist yet).
    #[arg(long, env = "PARALLAX_ADMIN_USERNAME", default_value = "admin")]
    admin_username: String,

    /// Optional initial admin password for non-interactive bootstrap.
    #[arg(long, env = "PARALLAX_ADMIN_PASSWORD")]
    admin_password: Option<String>,

    /// Require HTTPS (checks X-Forwarded-Proto: https behind reverse proxy) and set Secure cookies.
    #[arg(long, env = "PARALLAX_REQUIRE_TLS", default_value_t = false)]
    require_tls: bool,

    /// Days to retain unpinned terminal recordings and script run history (0 = disable cleanup).
    #[arg(long, env = "PARALLAX_RETENTION_DAYS", default_value_t = 30)]
    retention_days: i64,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("parallax_server=info,parallax_core=info,info")),
        )
        .init();

    let args = Args::parse();
    let public_url = args
        .public_url
        .unwrap_or_else(|| format!("http://{}", args.bind));

    let pool = db::init_pool(&args.database_url).await?;
    db::mark_all_nodes_offline(&pool).await?;

    let user_count = db::count_users(&pool).await?;
    if user_count == 0 {
        if let Some(pw) = args.admin_password.as_deref() {
            let pw_hash = hash_password(pw)?;
            db::create_user(
                &pool,
                &args.admin_username,
                "Administrator",
                &pw_hash,
                Role::Admin,
                &[],
                None,
                &[],
            )
            .await?;
            info!(
                username = %args.admin_username,
                "bootstrapped initial admin user"
            );
        } else {
            info!(
                setup_url = %public_url,
                "no users configured yet — open the Web-UI to complete initial admin setup"
            );
        }
    }

    if let Some(enroll_token) = db::ensure_enrollment_token(&pool, args.bootstrap_token).await? {
        info!(enrollment_token = %enroll_token, "active enrollment token ready");
        info!(
            install_cmd = %format!("curl -fsSL \"{}/install.sh?token={}\" | sudo bash", public_url, enroll_token),
            "one-liner agent installer ready"
        );
    }

    let state = AppState::new(
        pool.clone(),
        public_url.clone(),
        args.recordings_dir,
        args.releases_dir,
        args.deploy_token,
        args.retention_days,
        args.require_tls,
    );
    alerts::spawn_alert_evaluator(state.clone());
    netdev::spawn_network_device_poller(state.clone());
    scheduler::spawn_cron_scheduler(state.clone());
    checks::spawn_check_worker(state.clone());
    retention::spawn_retention_worker(pool, args.retention_days);
    let app = routes::router(state);

    let listener = TcpListener::bind(args.bind).await?;
    info!(bind = %args.bind, web_ui = %public_url, "parallax-server listening");

    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;

    Ok(())
}
