use futures_util::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use serde::de::DeserializeOwned;
use serde::Serialize;

use crate::error::ProtocolError;
use crate::protocol::{ControlMessage, PtyResize};

/// Maximum allowed control frame payload size (4 MiB).
pub const MAX_CONTROL_FRAME_BYTES: usize = 4 * 1024 * 1024;

/// Maximum allowed file-transfer frame payload size (64 MiB).
pub const MAX_FILE_FRAME_BYTES: usize = 64 * 1024 * 1024;

/// Writes a length-prefixed JSON frame to an async stream.
pub async fn write_json_frame<W, T>(
    writer: &mut W,
    msg: &T,
    max_bytes: usize,
) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
    T: Serialize,
{
    let payload = serde_json::to_vec(msg)?;
    if payload.len() > max_bytes {
        return Err(ProtocolError::FrameTooLarge {
            size: payload.len(),
            max: max_bytes,
        });
    }

    let len = payload.len() as u32;
    writer.write_all(&len.to_be_bytes()).await?;
    writer.write_all(&payload).await?;
    writer.flush().await?;
    Ok(())
}

/// Reads a length-prefixed JSON frame from an async stream.
/// Returns `Ok(None)` on clean EOF before the next frame header.
pub async fn read_json_frame<R, T>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<T>, ProtocolError>
where
    R: AsyncRead + Unpin,
    T: DeserializeOwned,
{
    let mut len_buf = [0u8; 4];
    let mut read_so_far = 0usize;

    while read_so_far < 4 {
        let n = reader.read(&mut len_buf[read_so_far..]).await?;
        if n == 0 {
            if read_so_far == 0 {
                return Ok(None);
            }
            return Err(ProtocolError::UnexpectedEof);
        }
        read_so_far += n;
    }

    let frame_len = u32::from_be_bytes(len_buf) as usize;
    if frame_len > max_bytes {
        return Err(ProtocolError::FrameTooLarge {
            size: frame_len,
            max: max_bytes,
        });
    }

    let mut payload = vec![0u8; frame_len];
    reader.read_exact(&mut payload).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtocolError::UnexpectedEof
        } else {
            ProtocolError::Io(e)
        }
    })?;

    let msg = serde_json::from_slice(&payload)?;
    Ok(Some(msg))
}

/// Writes a length-prefixed JSON `ControlMessage` frame to an async stream.
pub async fn write_control_message<W>(
    writer: &mut W,
    msg: &ControlMessage,
) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
{
    write_json_frame(writer, msg, MAX_CONTROL_FRAME_BYTES).await
}

/// Reads a length-prefixed JSON `ControlMessage` frame from an async stream.
pub async fn read_control_message<R>(
    reader: &mut R,
) -> Result<Option<ControlMessage>, ProtocolError>
where
    R: AsyncRead + Unpin,
{
    read_json_frame(reader, MAX_CONTROL_FRAME_BYTES).await
}

/// Binary framing for client-to-agent PTY streams (stdin bytes + out-of-band resize).
#[derive(Debug, Clone)]
pub enum PtyFrame {
    Data(Vec<u8>),
    Resize(PtyResize),
    /// Explicitly terminate the PTY session (do not keep it detached for resume).
    Terminate,
}

/// Binary framing for agent-to-server PTY stdout with echo-state flag so the
/// server can automatically pause Asciicast recording during password prompts.
#[derive(Debug, Clone)]
pub enum PtyOutputFrame {
    /// Normal terminal output (safe to record).
    Output(Vec<u8>),
    /// Terminal output while local PTY echo is disabled (e.g. sudo/passwd/ssh).
    SensitiveOutput(Vec<u8>),
}

const PTY_TAG_DATA: u8 = 0x00;
const PTY_TAG_RESIZE: u8 = 0x01;
const PTY_TAG_SENSITIVE_DATA: u8 = 0x02;
const PTY_TAG_TERMINATE: u8 = 0x03;
const MAX_PTY_DATA_BYTES: usize = 1024 * 1024;

pub async fn write_pty_output_frame<W>(
    writer: &mut W,
    frame: &PtyOutputFrame,
) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
{
    let (tag, bytes) = match frame {
        PtyOutputFrame::Output(b) => (PTY_TAG_DATA, b),
        PtyOutputFrame::SensitiveOutput(b) => (PTY_TAG_SENSITIVE_DATA, b),
    };
    if bytes.len() > MAX_PTY_DATA_BYTES {
        return Err(ProtocolError::FrameTooLarge {
            size: bytes.len(),
            max: MAX_PTY_DATA_BYTES,
        });
    }
    let mut header = [0u8; 5];
    header[0] = tag;
    header[1..5].copy_from_slice(&(bytes.len() as u32).to_be_bytes());
    writer.write_all(&header).await?;
    writer.write_all(bytes).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn read_pty_output_frame<R>(
    reader: &mut R,
) -> Result<Option<PtyOutputFrame>, ProtocolError>
where
    R: AsyncRead + Unpin,
{
    let mut tag = [0u8; 1];
    let n = reader.read(&mut tag).await?;
    if n == 0 {
        return Ok(None);
    }
    let mut len_buf = [0u8; 4];
    reader.read_exact(&mut len_buf).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtocolError::UnexpectedEof
        } else {
            ProtocolError::Io(e)
        }
    })?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len > MAX_PTY_DATA_BYTES {
        return Err(ProtocolError::FrameTooLarge {
            size: len,
            max: MAX_PTY_DATA_BYTES,
        });
    }
    let mut data = vec![0u8; len];
    reader.read_exact(&mut data).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtocolError::UnexpectedEof
        } else {
            ProtocolError::Io(e)
        }
    })?;
    match tag[0] {
        PTY_TAG_DATA => Ok(Some(PtyOutputFrame::Output(data))),
        PTY_TAG_SENSITIVE_DATA => Ok(Some(PtyOutputFrame::SensitiveOutput(data))),
        other => Err(ProtocolError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unknown PTY output frame tag: {other:#x}"),
        ))),
    }
}

pub async fn write_pty_frame<W>(writer: &mut W, frame: &PtyFrame) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
{
    match frame {
        PtyFrame::Data(bytes) => {
            if bytes.len() > MAX_PTY_DATA_BYTES {
                return Err(ProtocolError::FrameTooLarge {
                    size: bytes.len(),
                    max: MAX_PTY_DATA_BYTES,
                });
            }
            let mut header = [0u8; 5];
            header[0] = PTY_TAG_DATA;
            header[1..5].copy_from_slice(&(bytes.len() as u32).to_be_bytes());
            writer.write_all(&header).await?;
            writer.write_all(bytes).await?;
        }
        PtyFrame::Resize(resize) => {
            let mut buf = [0u8; 5];
            buf[0] = PTY_TAG_RESIZE;
            buf[1..3].copy_from_slice(&resize.cols.to_be_bytes());
            buf[3..5].copy_from_slice(&resize.rows.to_be_bytes());
            writer.write_all(&buf).await?;
        }
        PtyFrame::Terminate => {
            writer.write_all(&[PTY_TAG_TERMINATE]).await?;
        }
    }
    writer.flush().await?;
    Ok(())
}

pub async fn read_pty_frame<R>(reader: &mut R) -> Result<Option<PtyFrame>, ProtocolError>
where
    R: AsyncRead + Unpin,
{
    let mut tag = [0u8; 1];
    let n = reader.read(&mut tag).await?;
    if n == 0 {
        return Ok(None);
    }

    match tag[0] {
        PTY_TAG_DATA => {
            let mut len_buf = [0u8; 4];
            reader.read_exact(&mut len_buf).await.map_err(|e| {
                if e.kind() == std::io::ErrorKind::UnexpectedEof {
                    ProtocolError::UnexpectedEof
                } else {
                    ProtocolError::Io(e)
                }
            })?;
            let len = u32::from_be_bytes(len_buf) as usize;
            if len > MAX_PTY_DATA_BYTES {
                return Err(ProtocolError::FrameTooLarge {
                    size: len,
                    max: MAX_PTY_DATA_BYTES,
                });
            }
            let mut data = vec![0u8; len];
            reader.read_exact(&mut data).await.map_err(|e| {
                if e.kind() == std::io::ErrorKind::UnexpectedEof {
                    ProtocolError::UnexpectedEof
                } else {
                    ProtocolError::Io(e)
                }
            })?;
            Ok(Some(PtyFrame::Data(data)))
        }
        PTY_TAG_RESIZE => {
            let mut dims = [0u8; 4];
            reader.read_exact(&mut dims).await.map_err(|e| {
                if e.kind() == std::io::ErrorKind::UnexpectedEof {
                    ProtocolError::UnexpectedEof
                } else {
                    ProtocolError::Io(e)
                }
            })?;
            let cols = u16::from_be_bytes([dims[0], dims[1]]);
            let rows = u16::from_be_bytes([dims[2], dims[3]]);
            Ok(Some(PtyFrame::Resize(PtyResize { cols, rows })))
        }
        PTY_TAG_TERMINATE => Ok(Some(PtyFrame::Terminate)),
        other => Err(ProtocolError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unknown PTY frame tag: {other:#x}"),
        ))),
    }
}

/// Binary framing for agent-to-server native desktop stream (JPEG frames + JSON events).
#[derive(Debug, Clone)]
pub enum DesktopWireFrame {
    /// Raw JPEG image bytes.
    Jpeg(Vec<u8>),
    /// UTF-8 JSON-serialized `DesktopServerEvent`.
    Event(String),
}

const DESKTOP_TAG_JPEG: u8 = 0x10;
const DESKTOP_TAG_EVENT: u8 = 0x11;
const MAX_DESKTOP_FRAME_BYTES: usize = 8 * 1024 * 1024;

pub async fn write_desktop_frame<W>(
    writer: &mut W,
    frame: &DesktopWireFrame,
) -> Result<(), ProtocolError>
where
    W: AsyncWrite + Unpin,
{
    let (tag, bytes): (u8, &[u8]) = match frame {
        DesktopWireFrame::Jpeg(b) => (DESKTOP_TAG_JPEG, b.as_slice()),
        DesktopWireFrame::Event(s) => (DESKTOP_TAG_EVENT, s.as_bytes()),
    };
    if bytes.len() > MAX_DESKTOP_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge {
            size: bytes.len(),
            max: MAX_DESKTOP_FRAME_BYTES,
        });
    }
    let mut header = [0u8; 5];
    header[0] = tag;
    header[1..5].copy_from_slice(&(bytes.len() as u32).to_be_bytes());
    writer.write_all(&header).await?;
    writer.write_all(bytes).await?;
    writer.flush().await?;
    Ok(())
}

pub async fn read_desktop_frame<R>(
    reader: &mut R,
) -> Result<Option<DesktopWireFrame>, ProtocolError>
where
    R: AsyncRead + Unpin,
{
    let mut tag = [0u8; 1];
    let n = reader.read(&mut tag).await?;
    if n == 0 {
        return Ok(None);
    }
    let mut len_buf = [0u8; 4];
    reader.read_exact(&mut len_buf).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtocolError::UnexpectedEof
        } else {
            ProtocolError::Io(e)
        }
    })?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len > MAX_DESKTOP_FRAME_BYTES {
        return Err(ProtocolError::FrameTooLarge {
            size: len,
            max: MAX_DESKTOP_FRAME_BYTES,
        });
    }
    let mut data = vec![0u8; len];
    reader.read_exact(&mut data).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            ProtocolError::UnexpectedEof
        } else {
            ProtocolError::Io(e)
        }
    })?;
    match tag[0] {
        DESKTOP_TAG_JPEG => Ok(Some(DesktopWireFrame::Jpeg(data))),
        DESKTOP_TAG_EVENT => Ok(Some(DesktopWireFrame::Event(
            String::from_utf8_lossy(&data).into_owned(),
        ))),
        other => Err(ProtocolError::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("unknown desktop frame tag: {other:#x}"),
        ))),
    }
}
