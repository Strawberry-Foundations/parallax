use thiserror::Error;

#[derive(Debug, Error)]
pub enum ProtocolError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("frame too large: {size} bytes (max {max} bytes)")]
    FrameTooLarge { size: usize, max: usize },

    #[error("unexpected EOF while reading frame")]
    UnexpectedEof,

    #[error("yamux connection error: {0}")]
    Yamux(#[from] yamux::ConnectionError),

    #[error("yamux session closed")]
    SessionClosed,
}
