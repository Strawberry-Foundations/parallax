use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::net::UdpSocket;
use tokio::time::timeout;
use tracing::{debug, warn};

use crate::db::{self, NetworkDeviceRecord};
use crate::state::AppState;

pub const MAX_NETDEV_HISTORY: usize = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkPortInfo {
    pub index: u32,
    pub name: String,
    pub admin_up: bool,
    pub link_up: bool,
    pub speed_label: String,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub rx_packets: u64,
    pub tx_packets: u64,
    pub rx_errors: u64,
    pub tx_errors: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkDeviceSnapshot {
    pub online: bool,
    pub last_polled: String,
    pub error: Option<String>,
    pub sys_name: Option<String>,
    pub sys_descr: Option<String>,
    pub firmware: Option<String>,
    pub mac_address: Option<String>,
    pub uptime_secs: Option<u64>,
    pub cpu_percent: Option<f32>,
    pub memory_percent: Option<f32>,
    pub wlan_clients: Option<u32>,
    pub total_rx_bps: u64,
    pub total_tx_bps: u64,
    pub ports: Vec<NetworkPortInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkDeviceHistoryPoint {
    pub timestamp: i64,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub cpu_percent: Option<f32>,
    pub wlan_clients: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct NetworkDeviceRuntime {
    pub snapshot: NetworkDeviceSnapshot,
    pub history: VecDeque<NetworkDeviceHistoryPoint>,
    pub prev_sample_at: Option<Instant>,
    pub prev_port_counters: HashMap<u32, (u64, u64)>, // (rx_bytes_or_pkts, tx_bytes_or_pkts)
}

impl NetworkDeviceRuntime {
    pub fn push_history(&mut self) {
        let pt = NetworkDeviceHistoryPoint {
            timestamp: Utc::now().timestamp(),
            rx_bps: self.snapshot.total_rx_bps,
            tx_bps: self.snapshot.total_tx_bps,
            cpu_percent: self.snapshot.cpu_percent,
            wlan_clients: self.snapshot.wlan_clients,
        };
        if self.history.len() >= MAX_NETDEV_HISTORY {
            self.history.pop_front();
        }
        self.history.push_back(pt);
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct NetworkDeviceWithStatus {
    #[serde(flatten)]
    pub device: NetworkDeviceRecord,
    pub snapshot: Option<NetworkDeviceSnapshot>,
    pub history_rx_bps: Vec<u64>,
    pub history_tx_bps: Vec<u64>,
}

// ============================================================================
// Background Poller Loop
// ============================================================================

pub fn spawn_network_device_poller(state: AppState) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(10));
        loop {
            ticker.tick().await;
            let devices = match db::list_network_devices(&state.db).await {
                Ok(d) => d,
                Err(err) => {
                    debug!("failed to list network devices: {err}");
                    continue;
                }
            };
            if devices.is_empty() {
                continue;
            }

            // Poll all devices concurrently so one slow/offline host never blocks others.
            let mut handles = Vec::with_capacity(devices.len());
            for dev in devices {
                let st = state.clone();
                handles.push(tokio::spawn(async move {
                    poll_and_store_device(&st, &dev).await;
                }));
            }
            for h in handles {
                let _ = h.await;
            }
        }
    });
}

pub async fn poll_and_store_device(state: &AppState, dev: &NetworkDeviceRecord) -> NetworkDeviceSnapshot {
    let prev_runtime = state.netdev_states.read().await.get(&dev.id).cloned();
    let prev_at = prev_runtime.as_ref().and_then(|r| r.prev_sample_at);
    let prev_counters = prev_runtime
        .as_ref()
        .map(|r| r.prev_port_counters.clone())
        .unwrap_or_default();

    let now_inst = Instant::now();
    let elapsed_secs = prev_at
        .map(|t| now_inst.duration_since(t).as_secs_f64().max(0.5))
        .unwrap_or(10.0);

    let (mut snapshot, new_counters) = match dev.device_type.as_str() {
        "tplink_sg108e" => poll_tplink_sg108e(dev, &prev_counters, elapsed_secs).await,
        _ => poll_snmp_device(dev, &prev_counters, elapsed_secs).await,
    };

    snapshot.last_polled = Utc::now().to_rfc3339();

    let mut map = state.netdev_states.write().await;
    let entry = map.entry(dev.id).or_insert_with(|| NetworkDeviceRuntime {
        snapshot: snapshot.clone(),
        history: VecDeque::new(),
        prev_sample_at: None,
        prev_port_counters: HashMap::new(),
    });
    entry.snapshot = snapshot.clone();
    entry.prev_sample_at = Some(now_inst);
    if !new_counters.is_empty() {
        entry.prev_port_counters = new_counters;
    }
    entry.push_history();

    snapshot
}

// ============================================================================
// Minimal Zero-Dependency SNMPv2c Client (ASN.1 BER over UDP)
// ============================================================================

#[derive(Debug, Clone)]
enum SnmpValue {
    Integer(i64),
    OctetString(Vec<u8>),
    Counter(u64),
    TimeTicks(u64),
    Other,
}

impl SnmpValue {
    fn as_string(&self) -> Option<String> {
        match self {
            SnmpValue::OctetString(b) => Some(String::from_utf8_lossy(b).trim().to_string()),
            SnmpValue::Integer(n) => Some(n.to_string()),
            SnmpValue::Counter(n) => Some(n.to_string()),
            SnmpValue::TimeTicks(t) => Some(t.to_string()),
            SnmpValue::Other => None,
        }
    }

    fn as_u64(&self) -> Option<u64> {
        match self {
            SnmpValue::Integer(n) if *n >= 0 => Some(*n as u64),
            SnmpValue::Counter(n) => Some(*n),
            SnmpValue::TimeTicks(n) => Some(*n),
            _ => None,
        }
    }
}

fn encode_ber_len(len: usize, out: &mut Vec<u8>) {
    if len < 0x80 {
        out.push(len as u8);
    } else if len <= 0xFF {
        out.push(0x81);
        out.push(len as u8);
    } else {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push((len & 0xFF) as u8);
    }
}

fn encode_tlv(tag: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(payload.len() + 4);
    out.push(tag);
    encode_ber_len(payload.len(), &mut out);
    out.extend_from_slice(payload);
    out
}

fn encode_integer(val: i32) -> Vec<u8> {
    let bytes = val.to_be_bytes();
    let mut start = 0;
    while start < 3
        && ((bytes[start] == 0x00 && (bytes[start + 1] & 0x80) == 0)
            || (bytes[start] == 0xFF && (bytes[start + 1] & 0x80) != 0))
    {
        start += 1;
    }
    encode_tlv(0x02, &bytes[start..])
}

fn encode_oid(oid: &[u32]) -> Vec<u8> {
    if oid.len() < 2 {
        return encode_tlv(0x06, &[]);
    }
    let mut body = Vec::new();
    body.push((oid[0] * 40 + oid[1]) as u8);
    for &arc in &oid[2..] {
        let mut v = arc;
        let mut stack = [0u8; 6];
        let mut idx = 0;
        stack[idx] = (v & 0x7F) as u8;
        idx += 1;
        v >>= 7;
        while v > 0 {
            stack[idx] = ((v & 0x7F) as u8) | 0x80;
            idx += 1;
            v >>= 7;
        }
        while idx > 0 {
            idx -= 1;
            body.push(stack[idx]);
        }
    }
    encode_tlv(0x06, &body)
}

fn build_snmpv2c_packet(community: &str, pdu_tag: u8, req_id: i32, oids: &[Vec<u32>]) -> Vec<u8> {
    let mut varbinds_body = Vec::new();
    for oid in oids {
        let mut vb = Vec::new();
        vb.extend_from_slice(&encode_oid(oid));
        vb.extend_from_slice(&[0x05, 0x00]); // NULL
        varbinds_body.extend_from_slice(&encode_tlv(0x30, &vb));
    }
    let varbinds = encode_tlv(0x30, &varbinds_body);

    let mut pdu_body = Vec::new();
    pdu_body.extend_from_slice(&encode_integer(req_id));
    pdu_body.extend_from_slice(&encode_integer(0)); // error-status
    pdu_body.extend_from_slice(&encode_integer(0)); // error-index
    pdu_body.extend_from_slice(&varbinds);
    let pdu = encode_tlv(pdu_tag, &pdu_body);

    let mut msg_body = Vec::new();
    msg_body.extend_from_slice(&encode_integer(1)); // SNMPv2c = 1
    msg_body.extend_from_slice(&encode_tlv(0x04, community.as_bytes()));
    msg_body.extend_from_slice(&pdu);
    encode_tlv(0x30, &msg_body)
}

fn read_ber_tlv<'a>(buf: &'a [u8], pos: &mut usize) -> Option<(u8, &'a [u8])> {
    if *pos >= buf.len() {
        return None;
    }
    let tag = buf[*pos];
    *pos += 1;
    if *pos >= buf.len() {
        return None;
    }
    let first_len = buf[*pos];
    *pos += 1;
    let len = if first_len < 0x80 {
        first_len as usize
    } else {
        let n = (first_len & 0x7F) as usize;
        if n == 0 || n > 4 || *pos + n > buf.len() {
            return None;
        }
        let mut acc = 0usize;
        for _ in 0..n {
            acc = (acc << 8) | (buf[*pos] as usize);
            *pos += 1;
        }
        acc
    };
    if *pos + len > buf.len() {
        return None;
    }
    let slice = &buf[*pos..*pos + len];
    *pos += len;
    Some((tag, slice))
}

fn decode_oid(bytes: &[u8]) -> Option<Vec<u32>> {
    if bytes.is_empty() {
        return None;
    }
    let mut oid = Vec::with_capacity(bytes.len() + 1);
    let first = bytes[0];
    oid.push((first / 40) as u32);
    oid.push((first % 40) as u32);
    let mut i = 1;
    while i < bytes.len() {
        let mut val: u32 = 0;
        loop {
            if i >= bytes.len() {
                return None;
            }
            let b = bytes[i];
            i += 1;
            val = (val << 7) | ((b & 0x7F) as u32);
            if (b & 0x80) == 0 {
                break;
            }
        }
        oid.push(val);
    }
    Some(oid)
}

fn decode_signed_int(bytes: &[u8]) -> i64 {
    if bytes.is_empty() {
        return 0;
    }
    let neg = (bytes[0] & 0x80) != 0;
    let mut acc: i64 = if neg { -1 } else { 0 };
    for &b in bytes {
        acc = (acc << 8) | (b as i64);
    }
    acc
}

fn decode_unsigned_int(bytes: &[u8]) -> u64 {
    let mut acc: u64 = 0;
    for &b in bytes {
        acc = (acc << 8) | (b as u64);
    }
    acc
}

fn parse_snmp_response(buf: &[u8]) -> Option<Vec<(Vec<u32>, SnmpValue)>> {
    let mut pos = 0;
    let (tag, msg) = read_ber_tlv(buf, &mut pos)?;
    if tag != 0x30 {
        return None;
    }
    let mut mpos = 0;
    let _version = read_ber_tlv(msg, &mut mpos)?;
    let _community = read_ber_tlv(msg, &mut mpos)?;
    let (pdu_tag, pdu) = read_ber_tlv(msg, &mut mpos)?;
    if pdu_tag != 0xA2 {
        // GetResponse-PDU
        return None;
    }
    let mut ppos = 0;
    let _req_id = read_ber_tlv(pdu, &mut ppos)?;
    let _err_status = read_ber_tlv(pdu, &mut ppos)?;
    let _err_index = read_ber_tlv(pdu, &mut ppos)?;
    let (vb_list_tag, vb_list) = read_ber_tlv(pdu, &mut ppos)?;
    if vb_list_tag != 0x30 {
        return None;
    }

    let mut out = Vec::new();
    let mut vpos = 0;
    while vpos < vb_list.len() {
        let (vb_tag, vb) = read_ber_tlv(vb_list, &mut vpos)?;
        if vb_tag != 0x30 {
            continue;
        }
        let mut bpos = 0;
        let (oid_tag, oid_bytes) = read_ber_tlv(vb, &mut bpos)?;
        if oid_tag != 0x06 {
            continue;
        }
        let oid = decode_oid(oid_bytes)?;
        let (val_tag, val_bytes) = read_ber_tlv(vb, &mut bpos)?;
        let val = match val_tag {
            0x02 => SnmpValue::Integer(decode_signed_int(val_bytes)),
            0x04 => SnmpValue::OctetString(val_bytes.to_vec()),
            0x41 | 0x42 | 0x46 => SnmpValue::Counter(decode_unsigned_int(val_bytes)), // Counter32, Gauge32, Counter64
            0x43 => SnmpValue::TimeTicks(decode_unsigned_int(val_bytes)),
            0x80 | 0x81 | 0x82 => continue, // noSuchObject / noSuchInstance / endOfMibView
            _ => SnmpValue::Other,
        };
        out.push((oid, val));
    }
    Some(out)
}

async fn snmp_exchange(
    sock: &UdpSocket,
    packet: &[u8],
) -> anyhow::Result<Vec<(Vec<u32>, SnmpValue)>> {
    sock.send(packet).await?;
    let mut buf = [0u8; 4096];
    let n = timeout(Duration::from_secs(2), sock.recv(&mut buf))
        .await
        .map_err(|_| anyhow::anyhow!("SNMP timeout"))??;
    parse_snmp_response(&buf[..n]).ok_or_else(|| anyhow::anyhow!("Invalid SNMP response"))
}

async fn snmp_get(
    sock: &UdpSocket,
    community: &str,
    req_id: &mut i32,
    oids: &[Vec<u32>],
) -> anyhow::Result<Vec<(Vec<u32>, SnmpValue)>> {
    *req_id += 1;
    let pkt = build_snmpv2c_packet(community, 0xA0, *req_id, oids);
    snmp_exchange(sock, &pkt).await
}

async fn snmp_walk(
    sock: &UdpSocket,
    community: &str,
    req_id: &mut i32,
    base_oid: &[u32],
    max_rows: usize,
) -> Vec<(Vec<u32>, SnmpValue)> {
    let mut results = Vec::new();
    let mut current = base_oid.to_vec();
    for _ in 0..max_rows {
        *req_id += 1;
        let pkt = build_snmpv2c_packet(community, 0xA1, *req_id, &[current.clone()]);
        let Ok(vbs) = snmp_exchange(sock, &pkt).await else {
            break;
        };
        let Some((next_oid, val)) = vbs.into_iter().next() else {
            break;
        };
        if !next_oid.starts_with(base_oid) || next_oid == current {
            break;
        }
        current = next_oid.clone();
        results.push((next_oid, val));
    }
    results
}

async fn poll_snmp_device(
    dev: &NetworkDeviceRecord,
    prev_counters: &HashMap<u32, (u64, u64)>,
    elapsed_secs: f64,
) -> (NetworkDeviceSnapshot, HashMap<u32, (u64, u64)>) {
    let empty_err = |msg: String| {
        (
            NetworkDeviceSnapshot {
                online: false,
                last_polled: Utc::now().to_rfc3339(),
                error: Some(msg),
                sys_name: None,
                sys_descr: None,
                firmware: None,
                mac_address: None,
                uptime_secs: None,
                cpu_percent: None,
                memory_percent: None,
                wlan_clients: None,
                total_rx_bps: 0,
                total_tx_bps: 0,
                ports: Vec::new(),
            },
            HashMap::new(),
        )
    };

    let addr_str = format!("{}:{}", dev.host.trim(), dev.port);
    let target_addr: SocketAddr = match tokio::net::lookup_host(&addr_str).await {
        Ok(mut addrs) => match addrs.next() {
            Some(a) => a,
            None => return empty_err(format!("Cannot resolve host {addr_str}")),
        },
        Err(err) => return empty_err(format!("DNS/Address error: {err}")),
    };

    let sock = match UdpSocket::bind("0.0.0.0:0").await {
        Ok(s) => s,
        Err(err) => return empty_err(format!("UDP bind failed: {err}")),
    };
    if let Err(err) = sock.connect(target_addr).await {
        return empty_err(format!("UDP connect failed: {err}"));
    }

    let community = if dev.snmp_community.trim().is_empty() {
        "public"
    } else {
        dev.snmp_community.trim()
    };
    let mut req_id = 1000i32;

    // 1. Standard MIB-2 System OIDs + HOST-RESOURCES hrSystemUptime (true OS uptime!)
    let sys_descr_oid = vec![1, 3, 6, 1, 2, 1, 1, 1, 0];
    let sys_uptime_oid = vec![1, 3, 6, 1, 2, 1, 1, 3, 0];
    let sys_name_oid = vec![1, 3, 6, 1, 2, 1, 1, 5, 0];
    let hr_uptime_oid = vec![1, 3, 6, 1, 2, 1, 25, 1, 1, 0];

    let sys_vbs = match snmp_get(
        &sock,
        community,
        &mut req_id,
        &[
            sys_descr_oid.clone(),
            sys_uptime_oid.clone(),
            sys_name_oid.clone(),
            hr_uptime_oid.clone(),
        ],
    )
    .await
    {
        Ok(v) => v,
        Err(err) => return empty_err(format!("SNMP unreachable ({addr_str}): {err}")),
    };

    let mut sys_descr = None;
    let mut daemon_uptime_secs = None;
    let mut hr_uptime_secs = None;
    let mut sys_name = None;

    for (oid, val) in sys_vbs {
        if oid == sys_descr_oid {
            sys_descr = val.as_string();
        } else if oid == sys_uptime_oid {
            daemon_uptime_secs = val.as_u64().map(|ticks| ticks / 100);
        } else if oid == hr_uptime_oid {
            hr_uptime_secs = val.as_u64().map(|ticks| ticks / 100);
        } else if oid == sys_name_oid {
            sys_name = val.as_string();
        }
    }
    let uptime_secs = hr_uptime_secs.or(daemon_uptime_secs);

    // 2. Zyxel NWA / Enterprise MIBs (best-effort; silently ignored on non-Zyxel devices)
    let mut cpu_percent: Option<f32> = None;
    let mut memory_percent: Option<f32> = None;
    let mut firmware: Option<String> = None;
    let mut wlan_clients: Option<u32> = None;

    let zyxel_cpu_oids = [
        vec![1, 3, 6, 1, 4, 1, 890, 1, 6, 22, 1, 1, 0],
        vec![1, 3, 6, 1, 4, 1, 890, 1, 15, 3, 2, 4, 0],
    ];
    let zyxel_mem_oids = [
        vec![1, 3, 6, 1, 4, 1, 890, 1, 6, 22, 1, 2, 0],
        vec![1, 3, 6, 1, 4, 1, 890, 1, 15, 3, 2, 5, 0],
    ];
    let zyxel_fw_oid = vec![1, 3, 6, 1, 4, 1, 890, 1, 15, 3, 1, 6, 0];

    if let Ok(vbs) = snmp_get(&sock, community, &mut req_id, &zyxel_cpu_oids).await {
        for (_, val) in vbs {
            if let Some(n) = val.as_u64() {
                if n <= 100 {
                    cpu_percent = Some(n as f32);
                    break;
                }
            }
        }
    }
    if let Ok(vbs) = snmp_get(&sock, community, &mut req_id, &zyxel_mem_oids).await {
        for (_, val) in vbs {
            if let Some(n) = val.as_u64() {
                if n <= 100 {
                    memory_percent = Some(n as f32);
                    break;
                }
            }
        }
    }
    if let Ok(vbs) = snmp_get(&sock, community, &mut req_id, &[zyxel_fw_oid]).await {
        if let Some((_, val)) = vbs.into_iter().next() {
            firmware = val.as_string().filter(|s| !s.is_empty());
        }
    }

    // Zyxel WLAN station count table (1.3.6.1.4.1.890.1.15.3.5.1.1.2)
    let wlan_counts = snmp_walk(
        &sock,
        community,
        &mut req_id,
        &[1, 3, 6, 1, 4, 1, 890, 1, 15, 3, 5, 1, 1, 2],
        16,
    )
    .await;
    if !wlan_counts.is_empty() {
        let sum: u32 = wlan_counts
            .iter()
            .filter_map(|(_, v)| v.as_u64())
            .map(|n| n as u32)
            .sum();
        wlan_clients = Some(sum);
    }

    // 3. IF-MIB Interfaces (Descr, Speed, AdminStatus, OperStatus, InOctets, OutOctets, Errors)
    let descr_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 2], 32).await;
    let speed_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 5], 32).await;
    let admin_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 7], 32).await;
    let oper_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 8], 32).await;
    let in_oct_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 10], 32).await;
    let in_err_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 14], 32).await;
    let out_oct_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 16], 32).await;
    let out_err_walk = snmp_walk(&sock, community, &mut req_id, &[1, 3, 6, 1, 2, 1, 2, 2, 1, 20], 32).await;

    let mut ports_map: HashMap<u32, NetworkPortInfo> = HashMap::new();
    for (oid, val) in descr_walk {
        let Some(&idx) = oid.last() else { continue };
        let name = val.as_string().unwrap_or_else(|| format!("if{idx}"));
        ports_map.insert(
            idx,
            NetworkPortInfo {
                index: idx,
                name,
                admin_up: true,
                link_up: false,
                speed_label: "—".to_string(),
                rx_bytes: 0,
                tx_bytes: 0,
                rx_bps: 0,
                tx_bps: 0,
                rx_packets: 0,
                tx_packets: 0,
                rx_errors: 0,
                tx_errors: 0,
            },
        );
    }

    for (oid, val) in speed_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                if let Some(bps) = val.as_u64() {
                    p.speed_label = if bps >= 1_000_000_000 {
                        format!("{}G", bps / 1_000_000_000)
                    } else if bps >= 1_000_000 {
                        format!("{}M", bps / 1_000_000)
                    } else if bps > 0 {
                        format!("{}k", bps / 1_000)
                    } else {
                        "—".to_string()
                    };
                }
            }
        }
    }
    for (oid, val) in admin_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.admin_up = val.as_u64() == Some(1);
            }
        }
    }
    for (oid, val) in oper_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.link_up = val.as_u64() == Some(1);
            }
        }
    }
    for (oid, val) in in_oct_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.rx_bytes = val.as_u64().unwrap_or(0);
            }
        }
    }
    for (oid, val) in out_oct_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.tx_bytes = val.as_u64().unwrap_or(0);
            }
        }
    }
    for (oid, val) in in_err_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.rx_errors = val.as_u64().unwrap_or(0);
            }
        }
    }
    for (oid, val) in out_err_walk {
        if let Some(&idx) = oid.last() {
            if let Some(p) = ports_map.get_mut(&idx) {
                p.tx_errors = val.as_u64().unwrap_or(0);
            }
        }
    }

    let mut new_counters = HashMap::new();
    let mut total_rx_bps: u64 = 0;
    let mut total_tx_bps: u64 = 0;

    let mut ports: Vec<NetworkPortInfo> = ports_map
        .into_values()
        .filter(|p| {
            !matches!(p.name.as_str(), "lo" | "sit0" | "ip6tnl0" | "gre0" | "gretap0")
                && !p.name.starts_with("lo0")
        })
        .collect();
    ports.sort_by_key(|p| p.index);

    let ports_len = ports.len();
    for p in &mut ports {
        new_counters.insert(p.index, (p.rx_bytes, p.tx_bytes));
        if let Some(&(prev_rx, prev_tx)) = prev_counters.get(&p.index) {
            // Handle real 32-bit counter wraparound only when prev was near u32::MAX
            let rx_delta = if p.rx_bytes >= prev_rx {
                p.rx_bytes - prev_rx
            } else if prev_rx > 3_500_000_000 {
                (u32::MAX as u64).saturating_sub(prev_rx) + p.rx_bytes
            } else {
                0
            };
            let tx_delta = if p.tx_bytes >= prev_tx {
                p.tx_bytes - prev_tx
            } else if prev_tx > 3_500_000_000 {
                (u32::MAX as u64).saturating_sub(prev_tx) + p.tx_bytes
            } else {
                0
            };
            p.rx_bps = (rx_delta as f64 / elapsed_secs) as u64;
            p.tx_bps = (tx_delta as f64 / elapsed_secs) as u64;
            // Prefer primary physical uplink (eth0/lan) for total AP throughput to avoid double-counting vlan1+br0
            if p.link_up && (p.name == "eth0" || p.name == "lan" || ports_len <= 2) {
                total_rx_bps = total_rx_bps.saturating_add(p.rx_bps);
                total_tx_bps = total_tx_bps.saturating_add(p.tx_bps);
            }
        }
    }

    let snapshot = NetworkDeviceSnapshot {
        online: true,
        last_polled: Utc::now().to_rfc3339(),
        error: None,
        sys_name,
        sys_descr,
        firmware,
        mac_address: None,
        uptime_secs,
        cpu_percent,
        memory_percent,
        wlan_clients,
        total_rx_bps,
        total_tx_bps,
        ports,
    };

    (snapshot, new_counters)
}

// ============================================================================
// TP-Link TL-SG108E (Easy Smart Switch) HTTP Scraper & Controller
// ============================================================================

async fn tplink_login_client(dev: &NetworkDeviceRecord) -> anyhow::Result<(reqwest::Client, String, Option<String>)> {
    let base_url = format!("http://{}:{}", dev.host.trim(), dev.port);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(4))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;

    let user = if dev.username.trim().is_empty() {
        "admin"
    } else {
        dev.username.trim()
    };
    let pass = dev.password.as_str();

    // Try modern TL-SG108E (v3-v6) form login on /logon.cgi with Referer header
    let form = [
        ("username", user),
        ("password", pass),
        ("cpassword", ""),
        ("logon", "Login"),
    ];

    let mut cookie_header: Option<String> = None;
    if let Ok(resp) = client
        .post(format!("{base_url}/logon.cgi"))
        .header(reqwest::header::REFERER, format!("{base_url}/"))
        .form(&form)
        .send()
        .await
    {
        let mut cookies = Vec::new();
        for val in resp.headers().get_all(reqwest::header::SET_COOKIE) {
            if let Ok(s) = val.to_str() {
                if let Some(pair) = s.split(';').next() {
                    cookies.push(pair.trim().to_string());
                }
            }
        }
        if !cookies.is_empty() {
            cookie_header = Some(cookies.join("; "));
        }
    }

    Ok((client, base_url, cookie_header))
}

async fn tplink_get_page(
    client: &reqwest::Client,
    base_url: &str,
    path: &str,
    cookie: &Option<String>,
    user: &str,
    pass: &str,
) -> anyhow::Result<String> {
    let mut req = client
        .get(format!("{base_url}{path}"))
        .header(reqwest::header::REFERER, format!("{base_url}/"));
    if let Some(ref c) = cookie {
        req = req.header(reqwest::header::COOKIE, c);
    } else if !pass.is_empty() {
        req = req.basic_auth(user, Some(pass));
    }
    let resp = req.send().await?;
    if !resp.status().is_success() {
        anyhow::bail!("HTTP {}", resp.status());
    }
    Ok(resp.text().await?)
}

/// Extract a JavaScript array of numbers like `state:[1,1,0,1,...]` from TP-Link HTML.
fn extract_js_num_array(html: &str, key: &str) -> Vec<u64> {
    let patterns = [format!("{key}:["), format!("{key} = ["), format!("{key}: [")];
    for pat in patterns {
        if let Some(idx) = html.find(&pat) {
            let rest = &html[idx + pat.len()..];
            if let Some(end) = rest.find(']') {
                return rest[..end]
                    .split(',')
                    .filter_map(|s| s.trim().trim_matches('"').trim_matches('\'').parse::<u64>().ok())
                    .collect();
            }
        }
    }
    Vec::new()
}

/// Extract first JS string array item like `descriStr:["TL-SG108E"]`
fn extract_js_first_string(html: &str, key: &str) -> Option<String> {
    let patterns = [format!("{key}:["), format!("{key} = [")];
    for pat in patterns {
        if let Some(idx) = html.find(&pat) {
            let rest = &html[idx + pat.len()..];
            if let Some(end) = rest.find(']') {
                let inner = rest[..end].trim();
                let first = inner.split(',').next()?.trim().trim_matches('"').trim_matches('\'');
                if !first.is_empty() {
                    return Some(first.to_string());
                }
            }
        }
    }
    None
}

fn tplink_speed_label(code: u64) -> String {
    match code {
        0 => "Down".to_string(),
        1 => "Auto".to_string(),
        2 => "10M Half".to_string(),
        3 => "10M Full".to_string(),
        4 => "100M Half".to_string(),
        5 => "100M Full".to_string(),
        6 => "1000M Full".to_string(),
        _ => format!("Mode {code}"),
    }
}

async fn poll_tplink_sg108e(
    dev: &NetworkDeviceRecord,
    prev_counters: &HashMap<u32, (u64, u64)>,
    elapsed_secs: f64,
) -> (NetworkDeviceSnapshot, HashMap<u32, (u64, u64)>) {
    let empty_err = |msg: String| {
        (
            NetworkDeviceSnapshot {
                online: false,
                last_polled: Utc::now().to_rfc3339(),
                error: Some(msg),
                sys_name: None,
                sys_descr: None,
                firmware: None,
                mac_address: None,
                uptime_secs: None,
                cpu_percent: None,
                memory_percent: None,
                wlan_clients: None,
                total_rx_bps: 0,
                total_tx_bps: 0,
                ports: Vec::new(),
            },
            HashMap::new(),
        )
    };

    let (client, base_url, cookie) = match tplink_login_client(dev).await {
        Ok(v) => v,
        Err(err) => return empty_err(format!("HTTP connect failed: {err}")),
    };
    let user = if dev.username.trim().is_empty() {
        "admin"
    } else {
        dev.username.trim()
    };

    let sys_html = match tplink_get_page(&client, &base_url, "/SystemInfoRpm.htm", &cookie, user, &dev.password).await {
        Ok(h) => h,
        Err(err) => return empty_err(format!("TL-SG108E unreachable: {err}")),
    };

    // Detect if TP-Link returned the login page (HTTP 200 OK!) instead of authenticated data
    if sys_html.contains("var logonInfo") || sys_html.contains("action=\"/logon.cgi\"") {
        return empty_err(
            "TP-Link Login fehlgeschlagen — bitte Passwort prüfen (oder aktive Web-UI-Session im Browser ausloggen, da der TL-SG108E nur 1 gleichzeitige Session erlaubt)."
                .to_string(),
        );
    }

    let stats_html = tplink_get_page(&client, &base_url, "/PortStatisticsRpm.htm", &cookie, user, &dev.password)
        .await
        .unwrap_or_default();

    if stats_html.contains("var logonInfo") || stats_html.contains("action=\"/logon.cgi\"") {
        return empty_err(
            "TP-Link Session abgelaufen oder durch andere Browser-Session blockiert.".to_string(),
        );
    }

    let sys_name = extract_js_first_string(&sys_html, "descriStr");
    let mac_address = extract_js_first_string(&sys_html, "macStr");
    let firmware = extract_js_first_string(&sys_html, "firmwareStr");
    let hardware = extract_js_first_string(&sys_html, "hardwareStr");

    // PortStatisticsRpm.htm embeds `state:[...]`, `link_status:[...]`, `pkts:[txGood,txBad,rxGood,rxBad, ...]`
    let states = extract_js_num_array(&stats_html, "state");
    let link_statuses = extract_js_num_array(&stats_html, "link_status");
    let pkts = extract_js_num_array(&stats_html, "pkts");

    let port_count = states.len().max(link_statuses.len()).max(pkts.len() / 4).min(24);
    let port_count = if port_count == 0 { 8 } else { port_count };

    let mut ports = Vec::with_capacity(port_count);
    let mut new_counters = HashMap::new();
    let mut total_rx_pps: u64 = 0;
    let mut total_tx_pps: u64 = 0;

    for i in 0..port_count {
        let port_num = (i + 1) as u32;
        let admin_up = states.get(i).copied().unwrap_or(1) != 0;
        let link_code = link_statuses.get(i).copied().unwrap_or(0);
        let link_up = link_code > 0;
        let tx_good = pkts.get(i * 4).copied().unwrap_or(0);
        let tx_bad = pkts.get(i * 4 + 1).copied().unwrap_or(0);
        let rx_good = pkts.get(i * 4 + 2).copied().unwrap_or(0);
        let rx_bad = pkts.get(i * 4 + 3).copied().unwrap_or(0);

        new_counters.insert(port_num, (rx_good, tx_good));
        let (rx_rate, tx_rate) = if let Some(&(prev_rx, prev_tx)) = prev_counters.get(&port_num) {
            let drx = rx_good.saturating_sub(prev_rx);
            let dtx = tx_good.saturating_sub(prev_tx);
            // Approximate bytes/sec for sparkline visibility (~512B avg Ethernet frame)
            let rx_b = ((drx as f64 / elapsed_secs) * 512.0) as u64;
            let tx_b = ((dtx as f64 / elapsed_secs) * 512.0) as u64;
            (rx_b, tx_b)
        } else {
            (0, 0)
        };

        total_rx_pps = total_rx_pps.saturating_add(rx_rate);
        total_tx_pps = total_tx_pps.saturating_add(tx_rate);

        ports.push(NetworkPortInfo {
            index: port_num,
            name: format!("Port {port_num}"),
            admin_up,
            link_up,
            speed_label: tplink_speed_label(link_code),
            rx_bytes: rx_good.saturating_mul(512),
            tx_bytes: tx_good.saturating_mul(512),
            rx_bps: rx_rate,
            tx_bps: tx_rate,
            rx_packets: rx_good,
            tx_packets: tx_good,
            rx_errors: rx_bad,
            tx_errors: tx_bad,
        });
    }

    let snapshot = NetworkDeviceSnapshot {
        online: true,
        last_polled: Utc::now().to_rfc3339(),
        error: None,
        sys_name,
        sys_descr: hardware,
        firmware,
        mac_address,
        uptime_secs: None,
        cpu_percent: None,
        memory_percent: None,
        wlan_clients: None,
        total_rx_bps: total_rx_pps,
        total_tx_bps: total_tx_pps,
        ports,
    };

    (snapshot, new_counters)
}

pub async fn tplink_set_port_state(
    dev: &NetworkDeviceRecord,
    port_num: u32,
    enabled: bool,
) -> anyhow::Result<String> {
    if dev.device_type != "tplink_sg108e" {
        anyhow::bail!("Port toggling is only supported for TP-Link Easy Smart switches");
    }
    let (client, base_url, cookie) = tplink_login_client(dev).await?;
    let user = if dev.username.trim().is_empty() {
        "admin"
    } else {
        dev.username.trim()
    };
    let state_val = if enabled { 1 } else { 0 };
    let path = format!(
        "/port_setting.cgi?portid={port_num}&state={state_val}&spd_cfg=1&flowcontrol=0&apply=Apply"
    );
    let _ = tplink_get_page(&client, &base_url, &path, &cookie, user, &dev.password).await?;
    Ok(format!(
        "Port {port_num} {}",
        if enabled { "aktiviert" } else { "deaktiviert" }
    ))
}

pub async fn tplink_reboot(dev: &NetworkDeviceRecord) -> anyhow::Result<String> {
    if dev.device_type != "tplink_sg108e" {
        anyhow::bail!("HTTP reboot is only supported for TP-Link Easy Smart switches");
    }
    let (client, base_url, cookie) = tplink_login_client(dev).await?;
    let user = if dev.username.trim().is_empty() {
        "admin"
    } else {
        dev.username.trim()
    };
    let mut req = client
        .post(format!("{base_url}/reboot.cgi"))
        .form(&[("reboot_op", "reboot"), ("save_op", "false")]);
    if let Some(ref c) = cookie {
        req = req.header(reqwest::header::COOKIE, c);
    } else if !dev.password.is_empty() {
        req = req.basic_auth(user, Some(&dev.password));
    }
    if let Err(err) = req.send().await {
        warn!("TL-SG108E reboot request returned error (may already be rebooting): {err}");
    }
    Ok(format!("Reboot für {} ausgelöst", dev.name))
}
