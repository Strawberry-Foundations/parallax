use anyhow::{anyhow, Context};
use tokio::net::UdpSocket;
use tracing::info;

fn parse_mac(mac: &str) -> anyhow::Result<[u8; 6]> {
    let cleaned = mac.trim();
    let parts: Vec<&str> = cleaned.split([':', '-']).collect();
    if parts.len() != 6 {
        return Err(anyhow!(
            "invalid MAC address '{mac}' (expected 6 hex octets like AA:BB:CC:DD:EE:FF)"
        ));
    }
    let mut bytes = [0u8; 6];
    for (i, part) in parts.iter().enumerate() {
        bytes[i] = u8::from_str_radix(part, 16)
            .with_context(|| format!("invalid hex byte '{part}' in MAC '{mac}'"))?;
    }
    Ok(bytes)
}

/// Broadcasts a 102-byte Wake-on-LAN Magic Packet (6x 0xFF + 16x MAC) on the local subnet.
pub async fn send_magic_packet(
    mac_address: &str,
    broadcast_addr: Option<&str>,
) -> anyhow::Result<()> {
    let mac = parse_mac(mac_address)?;
    let mut packet = [0u8; 102];
    packet[..6].fill(0xFF);
    for i in 0..16 {
        let start = 6 + i * 6;
        packet[start..start + 6].copy_from_slice(&mac);
    }

    let target = broadcast_addr.unwrap_or("255.255.255.255:9");
    let socket = UdpSocket::bind("0.0.0.0:0").await?;
    socket.set_broadcast(true)?;
    socket.send_to(&packet, target).await?;

    info!(mac = %mac_address, target = %target, "Wake-on-LAN magic packet broadcast sent");
    Ok(())
}
