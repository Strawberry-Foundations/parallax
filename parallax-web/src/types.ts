export type Role = 'viewer' | 'operator' | 'admin';

export interface AuthUser {
  id: string;
  username: string;
  display_name?: string;
  role: Role;
  allowed_tags?: string[];
  allowed_site_ids?: string[] | null;
  extra_permissions?: string[];
  totp_enabled?: boolean;
  auth_method?: string;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  public_url: string;
  server_version?: string;
}

export interface TelemetryPayload {
  timestamp: number;
  cpu_usage_percent: number;
  memory_used_bytes: number;
  memory_total_bytes: number;
  disk_used_bytes: number;
  disk_total_bytes: number;
  load_avg_1m: number;
  load_avg_5m: number;
  load_avg_15m: number;
  uptime_secs: number;
  net_rx_bytes_per_sec?: number;
  net_tx_bytes_per_sec?: number;
}

export interface TunnelPreset {
  id: string;
  name: string;
  local_port: number;
  remote_host: string;
  remote_port: number;
}

export interface SiteSummary {
  id: string;
  name: string;
  slug: string;
  icon: string;
  client_info: string;
  subnet_cidr: string;
  notes: string;
  gateway_node_id: string | null;
  created_at: string;
  total_nodes: number;
  online_nodes: number;
  avg_cpu: number;
  firing_alerts: number;
  total_network_devices: number;
  online_network_devices: number;
  health_score: number;
}

export interface NodeGroup {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  created_at: string;
}

export interface DiskPartitionInfo {
  name: string;
  mount_point: string;
  fs_type: string;
  used_bytes: number;
  total_bytes: number;
}

export interface NetInterfaceInfo {
  name: string;
  mac: string;
  ips: string[];
}

export interface HostDetails {
  cpu_brand: string;
  cpu_cores: number;
  cpu_threads: number;
  cpu_freq_mhz: number;
  kernel_version: string;
  os_pretty: string;
  total_memory_bytes: number;
  total_swap_bytes: number;
  boot_time: number;
  disks: DiskPartitionInfo[];
  net_interfaces: NetInterfaceInfo[];
  package_manager: string | null;
  pending_updates_count: number | null;
  pending_updates_sample: string[];
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  cpu_percent: string;
  mem_usage: string;
  runtime: string;
}

export interface ContainersResponse {
  runtime: string | null;
  containers: ContainerInfo[];
}

export interface DiscoveredHost {
  ip: string;
  mac: string | null;
  vendor: string | null;
  hostname: string | null;
  latency_ms: number | null;
  open_ports: number[];
}

export interface SubnetScanResponse {
  subnet: string;
  hosts: DiscoveredHost[];
}

export interface ScheduledJobRecord {
  id: string;
  name: string;
  cron_expr: string;
  command: string;
  script_id: string | null;
  target_tags: string[];
  target_node_ids: string[];
  site_id?: string | null;
  run_if_offline?: boolean;
  schedule_kind?: string;
  shell?: string;
  timeout_secs?: number;
  enabled: boolean;
  last_run_at: string | null;
  last_status: string | null;
  created_at: string;
}

export interface AgentPolicyReport {
  source: string;
  error?: string | null;
  terminal_enabled: boolean;
  terminal_mode: 'login' | 'user' | 'shell' | string;
  terminal_user?: string | null;
  scripts_enabled: boolean;
  scripts_allow_unsigned: boolean;
  trusted_keys: string[];
  features: Record<string, boolean>;
}

export interface NodeSummary {
  id: string;
  hostname: string;
  os_info: string;
  arch: string;
  ip_address: string | null;
  tags: string[];
  status: 'online' | 'offline' | string;
  last_seen: string | null;
  maintenance_until: string | null;
  agent_version?: string | null;
  available_agent_version?: string | null;
  group_id?: string | null;
  site_id?: string | null;
  notes?: string;
  tunnel_presets?: TunnelPreset[];
  mac_address?: string | null;
  host_details?: HostDetails | null;
  agent_policy?: AgentPolicyReport | null;
  check_status?: 'pass' | 'warn' | 'fail' | string | null;
  telemetry: TelemetryPayload | null;
}

export interface NodeSparklineSeries {
  cpu: number[];
  ram: number[];
  net_rx: number[];
  net_tx: number[];
}

export interface ActiveTunnelInfo {
  id: string;
  node_id: string;
  hostname: string;
  target_host: string;
  target_port: number;
  username: string;
  started_at: string;
  client_ip: string;
}

export interface FiringAlert {
  rule_id: string;
  rule_name: string;
  metric: string;
  threshold: number;
  node_id: string;
  hostname: string;
  message: string;
  fired_at: string;
}

export interface ProcessInfo {
  pid: number;
  name: string;
  cpu_percent: number;
  memory_bytes: number;
  status: string;
  cmd: string;
}

export interface SystemdUnitInfo {
  name: string;
  load_state: string;
  active_state: string;
  sub_state: string;
  description: string;
}

export interface ProcessesAndServicesResponse {
  processes: ProcessInfo[];
  services: SystemdUnitInfo[];
  systemd_available: boolean;
}

export interface NetworkPortInfo {
  index: number;
  name: string;
  admin_up: boolean;
  link_up: boolean;
  speed_label: string;
  rx_bytes: number;
  tx_bytes: number;
  rx_bps: number;
  tx_bps: number;
  rx_packets: number;
  tx_packets: number;
  rx_errors: number;
  tx_errors: number;
}

export interface NetworkDeviceSnapshot {
  online: boolean;
  last_polled: string;
  error: string | null;
  sys_name: string | null;
  sys_descr: string | null;
  firmware: string | null;
  mac_address: string | null;
  uptime_secs: number | null;
  cpu_percent: number | null;
  memory_percent: number | null;
  wlan_clients: number | null;
  total_rx_bps: number;
  total_tx_bps: number;
  ports: NetworkPortInfo[];
}

export interface NetworkDeviceWithStatus {
  id: string;
  name: string;
  device_type: 'snmp' | 'tplink_sg108e' | string;
  host: string;
  port: number;
  group_id: string | null;
  site_id?: string | null;
  snmp_community: string;
  username: string;
  has_password: boolean;
  notes: string;
  created_at: string;
  snapshot: NetworkDeviceSnapshot | null;
  history_rx_bps: number[];
  history_tx_bps: number[];
}

export interface TerminalSessionSummary {
  id: string;
  node_id: string;
  hostname: string | null;
  user_id: string;
  started_at: string;
  ended_at: string | null;
  recording_path: string;
  pinned: boolean;
}

export interface ScriptEnvVar {
  key: string;
  value: string;
  is_secret: boolean;
}

export interface ScriptRecord {
  id: string;
  name: string;
  description: string;
  content: string;
  category: string;
  shell: string;
  default_args: string[];
  env_vars: ScriptEnvVar[];
  timeout_secs: number;
  is_builtin: boolean;
  signature?: string | null;
  created_at: string;
}

export interface ScriptRunRecord {
  id: string;
  script_id: string | null;
  node_id: string;
  command: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  started_at: string;
  ended_at: string | null;
  duration_ms?: number | null;
  status?: string;
}

export interface PendingTaskRecord {
  id: string;
  node_id: string;
  hostname: string | null;
  script_id: string | null;
  job_id: string | null;
  label: string;
  command: string;
  shell: string;
  args: string[];
  env_vars: ScriptEnvVar[];
  timeout_secs: number;
  status: string;
  created_at: string;
  dispatched_at: string | null;
}

export interface NodeCheckRecord {
  id: string;
  name: string;
  check_type: 'service' | 'disk' | 'port' | 'script' | string;
  node_id: string | null;
  tag: string | null;
  site_id: string | null;
  target: string;
  script_id: string | null;
  warn_threshold: number;
  crit_threshold: number;
  interval_secs: number;
  auto_restart: boolean;
  enabled: boolean;
  created_at: string;
}

export interface NodeCheckWithStatus extends NodeCheckRecord {
  inherited_from: 'direct' | 'tag' | 'site' | 'global' | string;
  status: 'pass' | 'warn' | 'fail' | 'unknown' | string;
  message: string;
  output: string;
  checked_at: string | null;
}

export interface FileEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified: number | null;
}

export interface EnrollmentTokenRecord {
  token: string;
  expires_at: string;
  max_uses: number;
  used_count: number;
  default_tags: string[];
  site_id?: string | null;
}

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  disabled: boolean;
  allowed_tags: string[];
  allowed_site_ids: string[] | null;
  extra_permissions: string[];
  created_at: string;
  last_login_at: string | null;
  active_sessions: number;
}

export interface RoleDefinition {
  role: Role;
  title: string;
  description: string;
  permissions: string[];
}

export interface ApiKeyRecord {
  id: string;
  user_id: string;
  username: string;
  name: string;
  key_prefix: string;
  role: Role;
  created_at: string;
  last_used_at: string | null;
}

export interface AuditLogRecord {
  id: number;
  timestamp: string;
  actor_user_id: string | null;
  actor_username: string;
  action: string;
  target: string;
  ip_address: string | null;
  details: string;
}

export interface AlertRuleRecord {
  id: string;
  name: string;
  metric: 'offline' | 'cpu' | 'ram' | 'disk' | string;
  threshold: number;
  webhook_url: string;
  webhook_type: 'generic' | 'discord' | 'ntfy' | 'gotify' | string;
  enabled: boolean;
  site_id?: string | null;
  remediation_script_id?: string | null;
  remediation_command?: string | null;
  created_at: string;
}

export interface SshKeyRecord {
  id: string;
  name: string;
  public_key: string;
  fingerprint: string;
  created_at: string;
}

export interface ReleaseArtifact {
  os: string;
  arch: string;
  version: string;
  filename: string;
  sha256: string;
  size_bytes: number;
  uploaded_at: string;
  source: string;
}

export interface ReleaseManifest {
  latest_version: string;
  updated_at: string;
  artifacts: Record<string, ReleaseArtifact>;
}

export interface ReleasesResponse {
  server_version: string;
  auto_update_agents: boolean;
  github_repo: string;
  manifest: ReleaseManifest;
}

export interface ServerSettings {
  auto_update_agents: boolean;
  github_repo: string;
  retention_days: number;
  server_version: string;
  public_url: string;
}

export interface UserSessionInfo {
  token_prefix: string;
  created_at: string;
  expires_at: string;
  ip_address: string | null;
  current: boolean;
}
