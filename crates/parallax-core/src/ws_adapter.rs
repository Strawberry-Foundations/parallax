use std::collections::VecDeque;
use std::io;
use std::marker::PhantomData;
use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use futures_util::io::{AsyncRead, AsyncWrite};
use futures_util::{Sink, Stream};

/// Decoded WebSocket frame classification for binary byte-stream adaptation.
pub enum DecodedFrame {
    Binary(Bytes),
    Close,
    Ignore,
}

/// Abstraction over WebSocket message types (e.g. `tokio-tungstenite` and `axum`).
pub trait WsFrame: Sized + Unpin {
    fn from_binary(data: Vec<u8>) -> Self;
    fn decode(self) -> DecodedFrame;
}

#[cfg(feature = "tungstenite")]
impl WsFrame for tokio_tungstenite::tungstenite::Message {
    fn from_binary(data: Vec<u8>) -> Self {
        tokio_tungstenite::tungstenite::Message::Binary(data.into())
    }

    fn decode(self) -> DecodedFrame {
        match self {
            tokio_tungstenite::tungstenite::Message::Binary(b) => DecodedFrame::Binary(b),
            tokio_tungstenite::tungstenite::Message::Close(_) => DecodedFrame::Close,
            _ => DecodedFrame::Ignore,
        }
    }
}

#[cfg(feature = "axum-ws")]
impl WsFrame for axum::extract::ws::Message {
    fn from_binary(data: Vec<u8>) -> Self {
        axum::extract::ws::Message::Binary(data.into())
    }

    fn decode(self) -> DecodedFrame {
        match self {
            axum::extract::ws::Message::Binary(b) => DecodedFrame::Binary(b),
            axum::extract::ws::Message::Close(_) => DecodedFrame::Close,
            _ => DecodedFrame::Ignore,
        }
    }
}

/// Adapts a WebSocket `Stream + Sink` into a `futures_util::io::AsyncRead + AsyncWrite`
/// byte stream so `yamux::Connection` can multiplex streams over a single WebSocket.
pub struct WsByteStream<S, M> {
    inner: S,
    read_buf: VecDeque<u8>,
    eof: bool,
    _marker: PhantomData<M>,
}

impl<S, M> WsByteStream<S, M> {
    pub fn new(inner: S) -> Self {
        Self {
            inner,
            read_buf: VecDeque::new(),
            eof: false,
            _marker: PhantomData,
        }
    }

    pub fn into_inner(self) -> S {
        self.inner
    }
}

impl<S, M> Unpin for WsByteStream<S, M> where S: Unpin {}

impl<S, M, E> AsyncRead for WsByteStream<S, M>
where
    S: Stream<Item = Result<M, E>> + Unpin,
    M: WsFrame,
    E: std::fmt::Display,
{
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        if buf.is_empty() {
            return Poll::Ready(Ok(0));
        }

        if !self.read_buf.is_empty() {
            let n = copy_from_deque(&mut self.read_buf, buf);
            return Poll::Ready(Ok(n));
        }

        if self.eof {
            return Poll::Ready(Ok(0));
        }

        loop {
            match Pin::new(&mut self.inner).poll_next(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => {
                    self.eof = true;
                    return Poll::Ready(Ok(0));
                }
                Poll::Ready(Some(Err(err))) => {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        err.to_string(),
                    )));
                }
                Poll::Ready(Some(Ok(frame))) => match frame.decode() {
                    DecodedFrame::Binary(data) => {
                        if data.is_empty() {
                            continue;
                        }
                        let to_copy = data.len().min(buf.len());
                        buf[..to_copy].copy_from_slice(&data[..to_copy]);
                        if to_copy < data.len() {
                            self.read_buf.extend(&data[to_copy..]);
                        }
                        return Poll::Ready(Ok(to_copy));
                    }
                    DecodedFrame::Close => {
                        self.eof = true;
                        return Poll::Ready(Ok(0));
                    }
                    DecodedFrame::Ignore => continue,
                },
            }
        }
    }
}

impl<S, M, E> AsyncWrite for WsByteStream<S, M>
where
    S: Sink<M, Error = E> + Unpin,
    M: WsFrame,
    E: std::fmt::Display,
{
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        if buf.is_empty() {
            return Poll::Ready(Ok(0));
        }

        match Pin::new(&mut self.inner).poll_ready(cx) {
            Poll::Pending => return Poll::Pending,
            Poll::Ready(Err(err)) => {
                return Poll::Ready(Err(io::Error::new(
                    io::ErrorKind::BrokenPipe,
                    err.to_string(),
                )));
            }
            Poll::Ready(Ok(())) => {}
        }

        let frame = M::from_binary(buf.to_vec());
        if let Err(err) = Pin::new(&mut self.inner).start_send(frame) {
            return Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                err.to_string(),
            )));
        }

        Poll::Ready(Ok(buf.len()))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner)
            .poll_flush(cx)
            .map_err(|err| io::Error::new(io::ErrorKind::BrokenPipe, err.to_string()))
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.inner)
            .poll_close(cx)
            .map_err(|err| io::Error::new(io::ErrorKind::BrokenPipe, err.to_string()))
    }
}

fn copy_from_deque(deque: &mut VecDeque<u8>, dst: &mut [u8]) -> usize {
    let n = deque.len().min(dst.len());
    for slot in dst.iter_mut().take(n) {
        if let Some(byte) = deque.pop_front() {
            *slot = byte;
        }
    }
    n
}
