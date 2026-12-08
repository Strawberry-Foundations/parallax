use std::future::poll_fn;
use std::task::Poll;

use futures_util::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot};
use tracing::debug;

use crate::error::ProtocolError;

type OutboundRequest = oneshot::Sender<Result<yamux::Stream, ProtocolError>>;

/// Handle to open new outbound yamux streams on an active multiplexed session.
#[derive(Clone)]
pub struct YamuxHandle {
    outbound_tx: mpsc::Sender<OutboundRequest>,
}

impl YamuxHandle {
    /// Opens a new outbound multiplexed yamux stream.
    pub async fn open_stream(&self) -> Result<yamux::Stream, ProtocolError> {
        let (tx, rx) = oneshot::channel();
        self.outbound_tx
            .send(tx)
            .await
            .map_err(|_| ProtocolError::SessionClosed)?;
        rx.await.map_err(|_| ProtocolError::SessionClosed)?
    }
}

/// Active yamux session wrapper that drives `yamux::Connection` continuously in
/// a background Tokio task while exposing inbound and outbound stream APIs.
pub struct YamuxSession {
    handle: YamuxHandle,
    inbound_rx: mpsc::Receiver<yamux::Stream>,
}

impl YamuxSession {
    pub fn spawn<T>(io: T, config: yamux::Config, mode: yamux::Mode) -> Self
    where
        T: AsyncRead + AsyncWrite + Unpin + Send + 'static,
    {
        let mut conn = yamux::Connection::new(io, config, mode);
        let (inbound_tx, inbound_rx) = mpsc::channel::<yamux::Stream>(64);
        let (outbound_tx, mut outbound_rx) = mpsc::channel::<OutboundRequest>(64);

        tokio::spawn(async move {
            let mut pending_outbound: Option<OutboundRequest> = None;

            let driver_result: Result<(), yamux::ConnectionError> = poll_fn(|cx| loop {
                let mut progressed = false;

                // 1. Always poll inbound to drive the yamux state machine, window updates, and pings.
                match conn.poll_next_inbound(cx) {
                    Poll::Ready(Some(Ok(stream))) => {
                        progressed = true;
                        if inbound_tx.try_send(stream).is_err() {
                            debug!("dropping inbound yamux stream: receiver full or closed");
                        }
                    }
                    Poll::Ready(Some(Err(err))) => return Poll::Ready(Err(err)),
                    Poll::Ready(None) => return Poll::Ready(Ok(())),
                    Poll::Pending => {}
                }

                // 2. Accept a new outbound stream request if we don't already have one in flight.
                if pending_outbound.is_none() {
                    if let Poll::Ready(Some(req)) = outbound_rx.poll_recv(cx) {
                        pending_outbound = Some(req);
                        progressed = true;
                    }
                }

                // 3. Drive pending outbound stream creation.
                if pending_outbound.is_some() {
                    match conn.poll_new_outbound(cx) {
                        Poll::Ready(Ok(stream)) => {
                            if let Some(tx) = pending_outbound.take() {
                                let _ = tx.send(Ok(stream));
                            }
                            progressed = true;
                        }
                        Poll::Ready(Err(err)) => {
                            if let Some(tx) = pending_outbound.take() {
                                let _ = tx.send(Err(ProtocolError::SessionClosed));
                            }
                            return Poll::Ready(Err(err));
                        }
                        Poll::Pending => {}
                    }
                }

                if !progressed {
                    return Poll::Pending;
                }
            })
            .await;

            if let Some(tx) = pending_outbound.take() {
                let _ = tx.send(Err(ProtocolError::SessionClosed));
            }

            if let Err(err) = driver_result {
                debug!("yamux connection driver exited with error: {err}");
            } else {
                debug!("yamux connection driver exited cleanly");
            }
        });

        Self {
            handle: YamuxHandle { outbound_tx },
            inbound_rx,
        }
    }

    pub fn handle(&self) -> YamuxHandle {
        self.handle.clone()
    }

    pub async fn next_inbound(&mut self) -> Option<yamux::Stream> {
        self.inbound_rx.recv().await
    }
}
