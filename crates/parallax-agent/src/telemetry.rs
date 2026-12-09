use std::collections::HashSet;
use std::time::Instant;

use chrono::Utc;
use parallax_core::TelemetryPayload;
use sysinfo::{Disks, Networks, System};

pub struct TelemetryCollector {
    sys: System,
    disks: Disks,
    networks: Networks,
    last_net_sample: Instant,
}

impl TelemetryCollector {
    pub fn new() -> Self {
        let mut sys = System::new_all().unwrap_or_else(|_| System::new().expect("sysinfo System::new"));
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let disks = Disks::new_with_refreshed_list()
            .unwrap_or_else(|_| Disks::new().expect("sysinfo Disks::new"));
        let networks = Networks::new_with_refreshed_list()
            .unwrap_or_else(|_| Networks::new().expect("sysinfo Networks::new"));
        Self {
            sys,
            disks,
            networks,
            last_net_sample: Instant::now(),
        }
    }

    pub fn collect(&mut self) -> TelemetryPayload {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        let _ = self.disks.refresh(true);
        let _ = self.networks.refresh(true);

        let now = Instant::now();
        let elapsed_secs = now
            .duration_since(self.last_net_sample)
            .as_secs_f64()
            .max(0.1);
        self.last_net_sample = now;

        let mut rx_delta: u64 = 0;
        let mut tx_delta: u64 = 0;
        for (iface, data) in self.networks.iter() {
            let iface_name = iface.to_string_lossy();
            // Skip loopback interface for cleaner external network traffic readings
            if iface_name == "lo" || iface_name.starts_with("lo0") {
                continue;
            }
            rx_delta = rx_delta.saturating_add(data.received());
            tx_delta = tx_delta.saturating_add(data.transmitted());
        }

        let net_rx_bytes_per_sec = (rx_delta as f64 / elapsed_secs) as u64;
        let net_tx_bytes_per_sec = (tx_delta as f64 / elapsed_secs) as u64;

        let cpu_usage_percent = self.sys.global_cpu_usage();
        let memory_total_bytes = self.sys.total_memory();
        let memory_used_bytes = self.sys.used_memory();

        // Deduplicate by backing device name so bind mounts are not double-counted.
        let mut seen_devices = HashSet::new();
        let mut disk_total_bytes = 0u64;
        let mut disk_used_bytes = 0u64;

        for disk in self.disks.iter() {
            let total = disk.total_space();
            if total == 0 {
                continue;
            }
            let dev_key = disk.name().to_string_lossy().into_owned();
            if !dev_key.is_empty() && !seen_devices.insert(dev_key) {
                continue;
            }
            disk_total_bytes = disk_total_bytes.saturating_add(total);
            let used = total.saturating_sub(disk.available_space());
            disk_used_bytes = disk_used_bytes.saturating_add(used);
        }

        let load = System::load_average().unwrap_or_default();

        TelemetryPayload {
            timestamp: Utc::now().timestamp(),
            cpu_usage_percent,
            memory_used_bytes,
            memory_total_bytes,
            disk_used_bytes,
            disk_total_bytes,
            load_avg_1m: load.one,
            load_avg_5m: load.five,
            load_avg_15m: load.fifteen,
            uptime_secs: System::uptime().unwrap_or(0),
            net_rx_bytes_per_sec,
            net_tx_bytes_per_sec,
        }
    }
}

pub fn host_metadata() -> (String, String, String) {
    let hostname = System::host_name().unwrap_or_else(|_| "unknown-host".to_string());
    let os_info = System::long_os_version()
        .or_else(|_| System::name())
        .unwrap_or_else(|_| std::env::consts::OS.to_string());
    let arch = std::env::consts::ARCH.to_string();
    (hostname, os_info, arch)
}

/// Detect the host's primary non-loopback LAN IPv4 address using the OS routing table
/// (no network packets are transmitted by UDP `connect`).
pub fn detect_local_ip() -> Option<String> {
    for probe in ["1.1.1.1:80", "192.168.1.1:80", "10.0.0.1:80"] {
        if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(probe).is_ok() {
                if let Ok(addr) = sock.local_addr() {
                    let ip = addr.ip();
                    if !ip.is_loopback() && !ip.is_unspecified() {
                        return Some(ip.to_string());
                    }
                }
            }
        }
    }
    None
}
