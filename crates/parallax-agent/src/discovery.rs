use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parallax_core::{ControlMessage, DiscoveredHost};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::time::timeout;
use uuid::Uuid;

use crate::telemetry::detect_local_ip;

const PROBE_PORTS: &[u16] = &[22, 80, 443, 8080, 9100];

fn lookup_oui_vendor(mac: &str) -> Option<String> {
    let prefix: String = mac
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .take(6)
        .collect::<String>()
        .to_uppercase();
    let vendor = match prefix.as_str() {
        "B8ECA3" | "001349" | "0019CB" | "0023F8" | "5067F0" | "C86C87" => "Zyxel",
        "14CC20" | "18A6F7" | "30B5C2" | "50C7BF" | "54AF97" | "60E327" | "98DED0" | "A842A1"
        | "B0BE76" | "C025E9" | "D80D17" | "E8DE27" | "F4F26D" => "TP-Link",
        "B827EB" | "DCA632" | "E45F01" | "28CDC1" | "D83ADD" | "2CCF67" => "Raspberry Pi",
        "00040E" | "00150C" | "246511" | "3431C4" | "3810D5" | "5C4979" | "7CFF4D" | "9C80DF"
        | "BC0543" | "C80E14" | "DC396F" | "E0286D" => "AVM / FRITZ!Box",
        "0418D6" | "18E829" | "24A43C" | "44D9E7" | "68D79A" | "7483C2" | "788A20" | "802AA8"
        | "B4FBE4" | "DC9FDB" | "F09FC2" => "Ubiquiti",
        "001132" | "9009D0" => "Synology",
        "245EBE" => "QNAP",
        "525400" => "QEMU / KVM",
        "BC2411" => "Proxmox VE",
        "000C29" | "005056" => "VMware",
        "240AC4" | "30AEA4" | "7C9EBD" | "84CCA8" | "A4CF12" | "C8C9A3" | "EC6260" => "Espressif (ESP)",
        "001B63" | "28CFDA" | "3C0754" | "A45E60" | "F01898" => "Apple",
        "001B21" | "001E67" | "3C970E" | "6805CA" | "A0369F" | "F8633F" => "Intel",
        "00E04C" | "52544C" => "Realtek",
        _ => return None,
    };
    Some(vendor.to_string())
}

fn read_arp_table() -> HashMap<String, String> {
    let mut map = HashMap::new();
    #[cfg(target_os = "linux")]
    if let Ok(content) = std::fs::read_to_string("/proc/net/arp") {
        for line in content.lines().skip(1) {
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() >= 4 {
                let ip = parts[0].to_string();
                let mac = parts[3].to_uppercase();
                if mac != "00:00:00:00:00:00" && mac.contains(':') {
                    map.insert(ip, mac);
                }
            }
        }
    }
    map
}

fn derive_slash24_prefix(subnet_cidr: Option<&str>) -> Option<(u8, u8, u8, String)> {
    let ip_part = subnet_cidr
        .and_then(|s| s.split('/').next())
        .map(|s| s.trim().to_string())
        .or_else(detect_local_ip)?;
    let parsed: Ipv4Addr = ip_part.parse().ok()?;
    let [a, b, c, _] = parsed.octets();
    Some((a, b, c, format!("{a}.{b}.{c}.0/24")))
}

pub async fn scan_subnet(request_id: Uuid, subnet_cidr: Option<String>) -> ControlMessage {
    let Some((a, b, c, subnet_label)) = derive_slash24_prefix(subnet_cidr.as_deref()) else {
        return ControlMessage::SubnetScanResult {
            request_id,
            subnet: "unknown".to_string(),
            hosts: Vec::new(),
        };
    };

    let sem = Arc::new(Semaphore::new(64));
    let mut tasks = Vec::with_capacity(254);

    for host_octet in 1u8..=254u8 {
        let ip = format!("{a}.{b}.{c}.{host_octet}");
        let permit_sem = sem.clone();
        tasks.push(tokio::spawn(async move {
            let _permit = permit_sem.acquire_owned().await.ok()?;
            let mut open_ports = Vec::new();
            let mut best_latency: Option<u32> = None;

            for &port in PROBE_PORTS {
                let started = Instant::now();
                if let Ok(Ok(_stream)) =
                    timeout(Duration::from_millis(220), TcpStream::connect((ip.as_str(), port))).await
                {
                    let ms = started.elapsed().as_millis() as u32;
                    best_latency = Some(best_latency.map_or(ms, |cur| cur.min(ms)));
                    open_ports.push(port);
                }
            }

            Some((ip, best_latency, open_ports))
        }));
    }

    let mut probed: HashMap<String, (Option<u32>, Vec<u16>)> = HashMap::new();
    for t in tasks {
        if let Ok(Some((ip, lat, ports))) = t.await {
            if !ports.is_empty() {
                probed.insert(ip, (lat, ports));
            }
        }
    }

    // Read ARP table *after* TCP probes so the OS kernel populated fresh MAC entries
    let arp = read_arp_table();
    let prefix_str = format!("{a}.{b}.{c}.");

    let mut ips_seen: Vec<String> = probed.keys().cloned().collect();
    for arp_ip in arp.keys() {
        if arp_ip.starts_with(&prefix_str) && !probed.contains_key(arp_ip) {
            ips_seen.push(arp_ip.clone());
        }
    }

    ips_seen.sort_by_key(|ip| {
        ip.split('.')
            .next_back()
            .and_then(|o| o.parse::<u8>().ok())
            .unwrap_or(255)
    });

    let hosts: Vec<DiscoveredHost> = ips_seen
        .into_iter()
        .map(|ip| {
            let mac = arp.get(&ip).cloned();
            let vendor = mac.as_deref().and_then(lookup_oui_vendor);
            let (latency_ms, open_ports) = probed.remove(&ip).unwrap_or((None, Vec::new()));
            DiscoveredHost {
                ip,
                mac,
                vendor,
                hostname: None,
                latency_ms,
                open_ports,
            }
        })
        .collect();

    ControlMessage::SubnetScanResult {
        request_id,
        subnet: subnet_label,
        hosts,
    }
}
