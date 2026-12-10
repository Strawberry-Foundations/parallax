use std::io::SeekFrom;
use std::path::Path;
use std::time::UNIX_EPOCH;

use parallax_core::{
    read_json_frame, write_json_frame, FileEntry, FileRequest, FileResponse, StreamOpenAck,
    MAX_CONTROL_FRAME_BYTES, MAX_FILE_FRAME_BYTES,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tracing::{debug, warn};

pub async fn handle_file_stream(mut stream: yamux::Stream) {
    if let Err(err) =
        write_json_frame(&mut stream, &StreamOpenAck::Ok, MAX_CONTROL_FRAME_BYTES).await
    {
        warn!("failed to send FileTransfer ack: {err}");
        return;
    }

    let req: FileRequest = match read_json_frame(&mut stream, MAX_FILE_FRAME_BYTES).await {
        Ok(Some(r)) => r,
        Ok(None) => return,
        Err(err) => {
            warn!("failed to read FileRequest: {err}");
            return;
        }
    };

    let response = match req {
        FileRequest::List { path } => list_dir(&path).await,
        FileRequest::Download { path } => download_file(&path).await,
        FileRequest::Upload { path, data, backup } => upload_file(&path, &data, backup).await,
        FileRequest::Tail {
            path,
            offset,
            max_bytes,
        } => tail_file(&path, offset, max_bytes).await,
    };

    if let Err(err) = write_json_frame(&mut stream, &response, MAX_FILE_FRAME_BYTES).await {
        debug!("failed to send FileResponse: {err}");
    }
}

async fn list_dir(path: &str) -> FileResponse {
    let dir_path = if path.trim().is_empty() { "." } else { path };
    let mut rd = match tokio::fs::read_dir(dir_path).await {
        Ok(rd) => rd,
        Err(err) => {
            return FileResponse::Error {
                message: format!("cannot read directory '{dir_path}': {err}"),
            };
        }
    };

    let mut entries = Vec::new();
    while let Ok(Some(entry)) = rd.next_entry().await {
        let name = entry.file_name().to_string_lossy().into_owned();
        let full_path = entry.path().to_string_lossy().into_owned();
        let meta = entry.metadata().await.ok();
        let is_dir = meta.as_ref().map(|m| m.is_dir()).unwrap_or(false);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let modified = meta
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);

        entries.push(FileEntry {
            name,
            path: full_path,
            is_dir,
            size,
            modified,
        });
    }

    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.cmp(&b.name)));

    let canonical = tokio::fs::canonicalize(dir_path)
        .await
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| dir_path.to_string());

    FileResponse::Entries {
        path: canonical,
        entries,
    }
}

async fn download_file(path: &str) -> FileResponse {
    match tokio::fs::read(path).await {
        Ok(data) => {
            let name = Path::new(path)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "download.bin".to_string());
            FileResponse::FileData { name, data }
        }
        Err(err) => FileResponse::Error {
            message: format!("cannot read file '{path}': {err}"),
        },
    }
}

async fn upload_file(path: &str, data: &[u8], backup: bool) -> FileResponse {
    let target = Path::new(path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(err) = tokio::fs::create_dir_all(parent).await {
                return FileResponse::Error {
                    message: format!("cannot create parent directory: {err}"),
                };
            }
        }
    }

    if backup && target.exists() {
        let bak_path = format!("{path}.bak");
        if let Err(err) = tokio::fs::copy(target, &bak_path).await {
            return FileResponse::Error {
                message: format!("failed to create backup '{bak_path}': {err}"),
            };
        }
    }

    match tokio::fs::write(path, data).await {
        Ok(()) => FileResponse::Uploaded {
            path: path.to_string(),
            bytes: data.len(),
        },
        Err(err) => FileResponse::Error {
            message: format!("cannot write file '{path}': {err}"),
        },
    }
}

async fn tail_file(path: &str, offset: Option<u64>, max_bytes: Option<usize>) -> FileResponse {
    let cap = max_bytes.unwrap_or(65_536).clamp(1024, 512 * 1024);
    let mut file = match tokio::fs::File::open(path).await {
        Ok(f) => f,
        Err(err) => {
            return FileResponse::Error {
                message: format!("cannot open '{path}': {err}"),
            };
        }
    };
    let file_size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(err) => {
            return FileResponse::Error {
                message: format!("cannot stat '{path}': {err}"),
            };
        }
    };

    // Initial tail (None) or log rotation (offset > file_size): read the last 16 KiB.
    let start = match offset {
        Some(off) if off <= file_size => off,
        _ => file_size.saturating_sub(16_384),
    };

    if let Err(err) = file.seek(SeekFrom::Start(start)).await {
        return FileResponse::Error {
            message: format!("cannot seek '{path}': {err}"),
        };
    }

    let to_read = ((file_size - start) as usize).min(cap);
    let mut buf = vec![0u8; to_read];
    let mut read_total = 0usize;
    while read_total < to_read {
        match file.read(&mut buf[read_total..]).await {
            Ok(0) => break,
            Ok(n) => read_total += n,
            Err(err) => {
                return FileResponse::Error {
                    message: format!("cannot read '{path}': {err}"),
                };
            }
        }
    }
    buf.truncate(read_total);
    let content = String::from_utf8_lossy(&buf).into_owned();
    FileResponse::TailData {
        content,
        next_offset: start + read_total as u64,
        file_size,
    }
}
