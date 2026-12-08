use std::collections::HashSet;

use chrono::Utc;
use parallax_core::TelemetryPayload;
use sysinfo::{Disks, System};

pub struct TelemetryCollector {
    sys: System,
    disks: Disks,
}

impl TelemetryCollector {
    pub fn new() -> Self {
        let mut sys = System::new_all();
        sys.refresh_cpu_usage();
        sys.refresh_memory();
        let disks = Disks::new_with_refreshed_list();
        Self { sys, disks }
    }

    pub fn collect(&mut self) -> TelemetryPayload {
        self.sys.refresh_cpu_usage();
        self.sys.refresh_memory();
        self.disks.refresh(true);

        let cpu_usage_percent = self.sys.global_cpu_usage();
        let memory_total_bytes = self.sys.total_memory();
        let memory_used_bytes = self.sys.used_memory();

        // Deduplicate by backing device name so bind mounts are not double-counted.
        let mut seen_devices = HashSet::new();
        let mut disk_total_bytes = 0u64;
        let mut disk_used_bytes = 0u64;

        for disk in self.disks.list() {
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

        let load = System::load_average();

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
            uptime_secs: System::uptime(),
        }
    }
}

pub fn host_metadata() -> (String, String, String) {
    let hostname = System::host_name().unwrap_or_else(|| "unknown-host".to_string());
    let os_info = System::long_os_version()
        .or_else(System::name)
        .unwrap_or_else(|| std::env::consts::OS.to_string());
    let arch = std::env::consts::ARCH.to_string();
    (hostname, os_info, arch)
}
