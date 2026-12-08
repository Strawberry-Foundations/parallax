use std::time::Duration;

use sqlx::SqlitePool;
use tracing::{info, warn};

use crate::db;

/// Background worker that runs at startup and every 6 hours to delete expired
/// unpinned `.cast.zst` recordings (both on disk and in SQLite) and old `script_runs`.
pub fn spawn_retention_worker(pool: SqlitePool, retention_days: i64) {
    if retention_days <= 0 {
        info!("auto-retention worker disabled (retention_days <= 0)");
        return;
    }

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(6 * 3600));
        loop {
            ticker.tick().await;
            match db::purge_expired_data(&pool, retention_days).await {
                Ok((deleted_recordings, deleted_runs)) => {
                    if deleted_recordings > 0 || deleted_runs > 0 {
                        info!(
                            retention_days,
                            deleted_recordings,
                            deleted_runs,
                            "auto-retention cleanup completed"
                        );
                    }
                }
                Err(err) => {
                    warn!("auto-retention cleanup failed: {err:#}");
                }
            }
        }
    });
}
