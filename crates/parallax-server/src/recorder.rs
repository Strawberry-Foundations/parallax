use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::Context;
use chrono::Utc;
use zstd::stream::write::Encoder;

/// Real-time Asciicast v2 recorder writing directly to a Zstandard-compressed `.cast.zst` file.
pub struct AsciicastRecorder {
    encoder: Encoder<'static, File>,
    started_at: Instant,
    path: PathBuf,
}

impl AsciicastRecorder {
    pub fn create(
        recordings_dir: &Path,
        session_id: uuid::Uuid,
        width: u16,
        height: u16,
    ) -> anyhow::Result<Self> {
        fs::create_dir_all(recordings_dir).with_context(|| {
            format!(
                "failed to create recordings directory {}",
                recordings_dir.display()
            )
        })?;

        let path = recordings_dir.join(format!("{session_id}.cast.zst"));
        let file = File::create(&path)
            .with_context(|| format!("failed to create recording file {}", path.display()))?;
        let mut encoder = Encoder::new(file, 3).context("failed to initialize zstd encoder")?;

        let header = serde_json::json!({
            "version": 2,
            "width": width,
            "height": height,
            "timestamp": Utc::now().timestamp(),
            "env": {
                "TERM": "xterm-256color"
            }
        });
        writeln!(encoder, "{header}")?;
        encoder.flush()?;

        Ok(Self {
            encoder,
            started_at: Instant::now(),
            path,
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn record_output(&mut self, chunk: &[u8]) -> anyhow::Result<()> {
        if chunk.is_empty() {
            return Ok(());
        }
        let elapsed = self.started_at.elapsed().as_secs_f64();
        let text = String::from_utf8_lossy(chunk);
        let event = serde_json::json!([elapsed, "o", text]);
        writeln!(self.encoder, "{event}")?;
        self.encoder.flush()?;
        Ok(())
    }

    pub fn finish(self) -> anyhow::Result<()> {
        let mut file = self.encoder.finish()?;
        file.flush()?;
        Ok(())
    }
}

pub fn read_decompressed_cast(path: &Path) -> anyhow::Result<Vec<u8>> {
    let file = File::open(path)
        .with_context(|| format!("failed to open recording file {}", path.display()))?;
    let bytes = zstd::stream::decode_all(file)
        .with_context(|| format!("failed to decompress recording {}", path.display()))?;
    Ok(bytes)
}
