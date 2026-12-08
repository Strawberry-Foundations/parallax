use parallax_core::{write_json_frame, StreamOpenAck, TunnelRequest, MAX_CONTROL_FRAME_BYTES};
use tokio::net::TcpStream;
use tokio_util::compat::FuturesAsyncReadCompatExt;
use tracing::{debug, info, warn};

pub async fn handle_tunnel_stream(mut stream: yamux::Stream, req: TunnelRequest) {
    let target = format!("{}:{}", req.target_host, req.target_port);
    info!(target = %target, "opening TCP tunnel bridge");

    let mut tcp = match TcpStream::connect(&target).await {
        Ok(s) => s,
        Err(err) => {
            warn!(target = %target, "failed to connect to tunnel target: {err}");
            let _ = write_json_frame(
                &mut stream,
                &StreamOpenAck::Error {
                    message: format!("failed to connect to {target}: {err}"),
                },
                MAX_CONTROL_FRAME_BYTES,
            )
            .await;
            return;
        }
    };

    if let Err(err) =
        write_json_frame(&mut stream, &StreamOpenAck::Ok, MAX_CONTROL_FRAME_BYTES).await
    {
        warn!(target = %target, "failed to send tunnel ack: {err}");
        return;
    }

    let mut yamux_compat = stream.compat();
    match tokio::io::copy_bidirectional(&mut yamux_compat, &mut tcp).await {
        Ok((to_target, from_target)) => {
            debug!(
                target = %target,
                to_target,
                from_target,
                "TCP tunnel closed cleanly"
            );
        }
        Err(err) => {
            debug!(target = %target, "TCP tunnel ended with error: {err}");
        }
    }
}
