export type Role = 'viewer' | 'operator' | 'admin';

export interface AuthUser {
  id: string;
  username: string;
  display_name?: string;
  role: Role;
  allowed_tags?: string[];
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

export interface NodeGroup {
  id: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  created_at: string;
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
  group_id?: string | null;
  notes?: string;
  tunnel_presets?: TunnelPreset[];
  mac_address?: string | null;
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

export interface ScriptRecord {
  id: string;
  name: string;
  description: string;
  content: string;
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
}

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  disabled: boolean;
  allowed_tags: string[];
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
  created_at: string;
}

export interface SshKeyRecord {
  id: string;
  name: string;
  public_key: string;
  fingerprint: string;
  created_at: string;
}
