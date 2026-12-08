use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::sync::Mutex;

/// Lightweight in-memory sliding-window rate limiter keyed by `(bucket, ip)`.
#[derive(Clone)]
pub struct RateLimiter {
    buckets: Arc<Mutex<HashMap<(&'static str, IpAddr), VecDeque<Instant>>>>,
}

impl RateLimiter {
    pub fn new() -> Self {
        Self {
            buckets: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Returns `Ok(())` if allowed, or `Err(retry_after_secs)` if the limit is exceeded.
    pub async fn check(
        &self,
        bucket: &'static str,
        ip: IpAddr,
        max_requests: usize,
        window: Duration,
    ) -> Result<(), u64> {
        let now = Instant::now();
        let mut guard = self.buckets.lock().await;
        let queue = guard.entry((bucket, ip)).or_default();

        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= window {
                queue.pop_front();
            } else {
                break;
            }
        }

        if queue.len() >= max_requests {
            let retry_after = queue
                .front()
                .map(|&front| {
                    window
                        .saturating_sub(now.duration_since(front))
                        .as_secs()
                        .max(1)
                })
                .unwrap_or(1);
            return Err(retry_after);
        }

        queue.push_back(now);
        Ok(())
    }
}
