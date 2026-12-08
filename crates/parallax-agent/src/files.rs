use std::path::Path;
use std::time::UNIX_EPOCH;

use parallax_core::{
    read_json_frame, write_json_frame, FileEntry, FileRequest, FileResponse, StreamOpenAck,
    MAX_CONTROL_FRAME_BYTES, MAX_FILE_FRAME_BYTES,
};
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
        FileRequest::Upload { path, data } => upload_file(&path, &data).await,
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

async fn upload_file(path: &str, data: &[u8]) -> FileResponse {
    if let Some(parent) = Path::new(path).parent() {
        if !parent.as_os_str().is_empty() {
            if let Err(err) = tokio::fs::create_dir_all(parent).await {
                return FileResponse::Error {
                    message: format!("cannot create parent directory: {err}"),
                };
            }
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
