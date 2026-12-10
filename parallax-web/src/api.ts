import type {
  ActiveTunnelInfo,
  AlertRuleRecord,
  ApiKeyRecord,
  AuditLogRecord,
  AuthStatus,
  ContainersResponse,
  EnrollmentTokenRecord,
  FileEntry,
  FiringAlert,
  NetworkDeviceSnapshot,
  NetworkDeviceWithStatus,
  NodeCheckRecord,
  NodeCheckWithStatus,
  NodeGroup,
  NodeSparklineSeries,
  NodeSummary,
  PendingTaskRecord,
  ProcessesAndServicesResponse,
  ReleaseArtifact,
  ReleaseManifest,
  ReleasesResponse,
  Role,
  RoleDefinition,
  ScheduledJobRecord,
  ScriptEnvVar,
  ScriptRecord,
  ScriptRunRecord,
  ServerSettings,
  SiteSummary,
  SshKeyRecord,
  SubnetScanResponse,
  TelemetryPayload,
  TerminalSessionSummary,
  TunnelPreset,
  UserRecord,
  UserSessionInfo,
} from './types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Uint8Array)
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(init?.headers ?? {}),
    },
  });

  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    let totpRequired = false;
    try {
      const data = await res.json();
      if (data?.error) msg = data.error;
      if (data?.totp_required) totpRequired = true;
    } catch {
      // ignore non-json error body
    }
    const err = new Error(msg) as Error & { totpRequired?: boolean };
    err.totpRequired = totpRequired;
    throw err;
  }
  return res.json() as Promise<T>;
}

export const api = {
  authStatus: () => request<AuthStatus>('/api/v1/auth/status'),
  setupAdmin: (username: string, password: string) =>
    request<{ user: UserRecord }>('/api/v1/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  login: (username: string, password: string, totpCode?: string) =>
    request<{ user: UserRecord }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        username,
        password,
        totp_code: totpCode || null,
      }),
    }),
  logout: () => request<{ status: string }>('/api/v1/auth/logout', { method: 'POST' }),
  totpSetup: () =>
    request<{ secret: string; otpauth_url: string; qr_base64: string }>('/api/v1/auth/2fa/setup', {
      method: 'POST',
    }),
  totpVerify: (code: string) =>
    request<{ status: string }>('/api/v1/auth/2fa/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  totpDisable: (code: string) =>
    request<{ status: string }>('/api/v1/auth/2fa/disable', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  listNodes: (siteId?: string | null) =>
    request<NodeSummary[]>(siteId ? `/api/v1/nodes?site_id=${encodeURIComponent(siteId)}` : '/api/v1/nodes'),
  allNodesHistory: () => request<Record<string, NodeSparklineSeries>>('/api/v1/nodes/history'),
  nodeHistory: (nodeId: string) => request<TelemetryPayload[]>(`/api/v1/nodes/${nodeId}/history`),
  updateNodeTags: (nodeId: string, tags: string[]) =>
    request<{ status: string }>(`/api/v1/nodes/${nodeId}`, {
      method: 'PATCH',
      body: JSON.stringify({ tags }),
    }),
  updateNode: (
    nodeId: string,
    patch: {
      tags?: string[];
      group_id?: string | null;
      site_id?: string | null;
      notes?: string;
      tunnel_presets?: TunnelPreset[];
      mac_address?: string | null;
    }
  ) =>
    request<{ status: string }>(`/api/v1/nodes/${nodeId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteNode: (nodeId: string) =>
    request<{ status: string }>(`/api/v1/nodes/${nodeId}`, { method: 'DELETE' }),

  // Multi-Tenant Sites / Workspaces
  listSites: () => request<SiteSummary[]>('/api/v1/sites'),
  createSite: (payload: {
    name: string;
    slug?: string;
    icon?: string;
    client_info?: string;
    subnet_cidr?: string;
    notes?: string;
    gateway_node_id?: string | null;
  }) =>
    request<SiteSummary>('/api/v1/sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateSite: (
    siteId: string,
    patch: {
      name?: string;
      slug?: string;
      icon?: string;
      client_info?: string;
      subnet_cidr?: string;
      notes?: string;
      gateway_node_id?: string | null;
    }
  ) =>
    request<{ status: string }>(`/api/v1/sites/${siteId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSite: (siteId: string) =>
    request<{ status: string }>(`/api/v1/sites/${siteId}`, { method: 'DELETE' }),

  // Legacy Group aliases
  listGroups: () => request<NodeGroup[]>('/api/v1/groups'),
  createGroup: (payload: { name: string; description?: string; icon?: string; color?: string }) =>
    request<NodeGroup>('/api/v1/groups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateGroup: (
    groupId: string,
    patch: { name?: string; description?: string; icon?: string; color?: string }
  ) =>
    request<{ status: string }>(`/api/v1/groups/${groupId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteGroup: (groupId: string) =>
    request<{ status: string }>(`/api/v1/groups/${groupId}`, { method: 'DELETE' }),

  // Active Tunnels
  listActiveTunnels: () => request<ActiveTunnelInfo[]>('/api/v1/tunnels'),
  closeActiveTunnel: (tunnelId: string) =>
    request<{ status: string }>(`/api/v1/tunnels/${tunnelId}`, { method: 'DELETE' }),

  // Firing Alerts
  listFiringAlerts: () => request<FiringAlert[]>('/api/v1/alerts/firing'),

  // Processes, Services & Power
  fetchNodeProcesses: (nodeId: string, limit = 80) =>
    request<ProcessesAndServicesResponse>(`/api/v1/nodes/${nodeId}/processes?limit=${limit}`),
  killNodeProcess: (nodeId: string, pid: number, force = false) =>
    request<{ success: boolean; message: string }>(`/api/v1/nodes/${nodeId}/processes/${pid}/kill`, {
      method: 'POST',
      body: JSON.stringify({ force }),
    }),
  nodeServiceAction: (
    nodeId: string,
    unit: string,
    action: 'start' | 'stop' | 'restart' | 'reload'
  ) =>
    request<{ success: boolean; message: string }>(`/api/v1/nodes/${nodeId}/services/action`, {
      method: 'POST',
      body: JSON.stringify({ unit, action }),
    }),
  nodePowerAction: (nodeId: string, action: 'reboot' | 'shutdown') =>
    request<{ success: boolean; message: string }>(`/api/v1/nodes/${nodeId}/power`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  // Agentless Network Devices (SNMP / TP-Link TL-SG108E)
  listNetworkDevices: (siteId?: string | null) =>
    request<NetworkDeviceWithStatus[]>(
      siteId
        ? `/api/v1/network-devices?site_id=${encodeURIComponent(siteId)}`
        : '/api/v1/network-devices'
    ),
  createNetworkDevice: (payload: {
    name: string;
    device_type: 'snmp' | 'tplink_sg108e';
    host: string;
    port?: number;
    group_id?: string | null;
    site_id?: string | null;
    snmp_community?: string;
    username?: string;
    password?: string;
    notes?: string;
  }) =>
    request<NetworkDeviceWithStatus>('/api/v1/network-devices', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNetworkDevice: (
    deviceId: string,
    patch: {
      name?: string;
      host?: string;
      port?: number;
      group_id?: string | null;
      site_id?: string | null;
      snmp_community?: string;
      username?: string;
      password?: string;
      notes?: string;
    }
  ) =>
    request<{ status: string }>(`/api/v1/network-devices/${deviceId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteNetworkDevice: (deviceId: string) =>
    request<{ status: string }>(`/api/v1/network-devices/${deviceId}`, { method: 'DELETE' }),
  pollNetworkDevice: (deviceId: string) =>
    request<NetworkDeviceSnapshot>(`/api/v1/network-devices/${deviceId}/poll`, { method: 'POST' }),
  setNetworkDevicePort: (deviceId: string, portNum: number, enabled: boolean) =>
    request<{ success: boolean; message: string }>(
      `/api/v1/network-devices/${deviceId}/port/${portNum}`,
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }
    ),
  rebootNetworkDevice: (deviceId: string) =>
    request<{ success: boolean; message: string }>(`/api/v1/network-devices/${deviceId}/reboot`, {
      method: 'POST',
    }),

  // OS Patch Management
  checkNodeUpdates: (nodeId: string) =>
    request<{ success: boolean; message: string }>(`/api/v1/nodes/${nodeId}/updates/check`, {
      method: 'POST',
    }),
  installNodeUpdates: (nodeId: string) =>
    request<{ success: boolean; message: string }>(`/api/v1/nodes/${nodeId}/updates/install`, {
      method: 'POST',
    }),

  // Docker / Podman Containers
  listNodeContainers: (nodeId: string) =>
    request<ContainersResponse>(`/api/v1/nodes/${nodeId}/containers`),
  nodeContainerAction: (
    nodeId: string,
    containerId: string,
    action: 'start' | 'stop' | 'restart'
  ) =>
    request<{ success: boolean; message: string }>(
      `/api/v1/nodes/${nodeId}/containers/${encodeURIComponent(containerId)}/action`,
      {
        method: 'POST',
        body: JSON.stringify({ action }),
      }
    ),
  fetchNodeContainerLogs: (nodeId: string, containerId: string, tail = 150) =>
    request<{ lines: string[] }>(
      `/api/v1/nodes/${nodeId}/containers/${encodeURIComponent(containerId)}/logs?tail=${tail}`
    ),

  // LAN Subnet Discovery
  scanNodeSubnet: (nodeId: string, subnetCidr?: string) =>
    request<SubnetScanResponse>(`/api/v1/nodes/${nodeId}/scan-subnet`, {
      method: 'POST',
      body: JSON.stringify({ subnet_cidr: subnetCidr || null }),
    }),

  // Scheduled Cron Jobs
  listScheduledJobs: () => request<ScheduledJobRecord[]>('/api/v1/jobs'),
  createScheduledJob: (payload: {
    name: string;
    cron_expr: string;
    command: string;
    script_id?: string | null;
    target_tags?: string[];
    target_node_ids?: string[];
    site_id?: string | null;
    run_if_offline?: boolean;
    schedule_kind?: string;
    shell?: string;
    timeout_secs?: number;
  }) =>
    request<ScheduledJobRecord>('/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleScheduledJob: (jobId: string, enabled: boolean) =>
    request<{ status: string; enabled: boolean }>(`/api/v1/jobs/${jobId}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteScheduledJob: (jobId: string) =>
    request<{ status: string }>(`/api/v1/jobs/${jobId}`, { method: 'DELETE' }),
  runScheduledJobNow: (jobId: string) =>
    request<{ status: string; nodes: number }>(`/api/v1/jobs/${jobId}/run`, {
      method: 'POST',
    }),

  listRecordings: (siteId?: string | null) =>
    request<TerminalSessionSummary[]>(
      siteId ? `/api/v1/recordings?site_id=${encodeURIComponent(siteId)}` : '/api/v1/recordings'
    ),
  pinRecording: (sessionId: string, pinned: boolean) =>
    request<{ status: string; pinned: boolean }>(`/api/v1/recordings/${sessionId}/pin`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned }),
    }),
  deleteRecording: (sessionId: string) =>
    request<{ status: string }>(`/api/v1/recordings/${sessionId}`, { method: 'DELETE' }),
  setNodeMaintenance: (nodeId: string, durationMinutes: number | null) =>
    request<{ status: string; maintenance_until: string | null }>(
      `/api/v1/nodes/${nodeId}/maintenance`,
      {
        method: 'POST',
        body: JSON.stringify({ duration_minutes: durationMinutes }),
      }
    ),
  fetchNodeLogs: (nodeId: string, limit = 200) =>
    request<{ lines: string[] }>(`/api/v1/nodes/${nodeId}/logs?limit=${limit}`),

  listScripts: () => request<ScriptRecord[]>('/api/v1/scripts'),
  createScript: (
    name: string,
    description: string,
    content: string,
    extra?: {
      category?: string;
      shell?: string;
      default_args?: string[];
      env_vars?: ScriptEnvVar[];
      timeout_secs?: number;
      signature?: string | null;
    }
  ) =>
    request<ScriptRecord>('/api/v1/scripts', {
      method: 'POST',
      body: JSON.stringify({
        name,
        description,
        content,
        category: extra?.category ?? 'general',
        shell: extra?.shell ?? 'bash',
        default_args: extra?.default_args ?? [],
        env_vars: extra?.env_vars ?? [],
        timeout_secs: extra?.timeout_secs ?? 60,
        signature: extra?.signature ?? null,
      }),
    }),
  updateScript: (
    scriptId: string,
    payload: {
      name: string;
      description: string;
      content: string;
      category: string;
      shell: string;
      default_args: string[];
      env_vars: ScriptEnvVar[];
      timeout_secs: number;
      signature?: string | null;
    }
  ) =>
    request<{ status: string }>(`/api/v1/scripts/${scriptId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteScript: (scriptId: string) =>
    request<{ status: string }>(`/api/v1/scripts/${scriptId}`, { method: 'DELETE' }),
  listScriptRuns: () => request<ScriptRunRecord[]>('/api/v1/scripts/runs'),
  runBulkScript: (
    nodeIds: string[],
    command: string,
    scriptId?: string,
    options?: {
      shell?: string;
      args?: string[];
      env_vars?: ScriptEnvVar[];
      timeout_secs?: number;
      queue_offline?: boolean;
      signature?: string | null;
    }
  ) =>
    request<ScriptRunRecord[]>('/api/v1/scripts/run', {
      method: 'POST',
      body: JSON.stringify({
        node_ids: nodeIds,
        command,
        script_id: scriptId ?? null,
        shell: options?.shell ?? null,
        args: options?.args ?? [],
        env_vars: options?.env_vars ?? [],
        timeout_secs: options?.timeout_secs ?? null,
        queue_offline: options?.queue_offline ?? false,
        signature: options?.signature ?? null,
      }),
    }),

  // Pending Offline Queue
  listPendingQueue: () => request<PendingTaskRecord[]>('/api/v1/queue'),
  cancelPendingTask: (taskId: string) =>
    request<{ status: string }>(`/api/v1/queue/${taskId}`, { method: 'DELETE' }),

  // Tactical RMM Monitoring Checks
  listChecks: () => request<NodeCheckRecord[]>('/api/v1/checks'),
  listNodeChecks: (nodeId: string) =>
    request<NodeCheckWithStatus[]>(`/api/v1/nodes/${nodeId}/checks`),
  createCheck: (payload: {
    name: string;
    check_type: 'service' | 'disk' | 'port' | 'script';
    node_id?: string | null;
    tag?: string | null;
    site_id?: string | null;
    target: string;
    script_id?: string | null;
    warn_threshold?: number;
    crit_threshold?: number;
    interval_secs?: number;
    auto_restart?: boolean;
  }) =>
    request<NodeCheckRecord>('/api/v1/checks', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleCheck: (checkId: string, enabled: boolean) =>
    request<{ status: string; enabled: boolean }>(`/api/v1/checks/${checkId}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteCheck: (checkId: string) =>
    request<{ status: string }>(`/api/v1/checks/${checkId}`, { method: 'DELETE' }),
  runCheckNow: (checkId: string) =>
    request<{ status: string; evaluated: number }>(`/api/v1/checks/${checkId}/run`, {
      method: 'POST',
    }),

  listFiles: (nodeId: string, path: string) =>
    request<{ path: string; entries: FileEntry[] }>(
      `/api/v1/nodes/${nodeId}/files?path=${encodeURIComponent(path)}`
    ),
  readTextFile: async (nodeId: string, path: string): Promise<string> => {
    const res = await fetch(
      `/api/v1/nodes/${nodeId}/files/download?path=${encodeURIComponent(path)}`,
      { credentials: 'same-origin' }
    );
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw new Error(msg || `HTTP ${res.status}`);
    }
    return res.text();
  },
  uploadFile: (nodeId: string, path: string, data: ArrayBuffer | string, backup = false) =>
    request<{ status: string; path: string; bytes: number }>(
      `/api/v1/nodes/${nodeId}/files/upload?path=${encodeURIComponent(path)}${backup ? '&backup=true' : ''}`,
      {
        method: 'POST',
        body: data,
      }
    ),
  tailFile: (nodeId: string, path: string, offset?: number) =>
    request<{ content: string; next_offset: number; file_size: number }>(
      `/api/v1/nodes/${nodeId}/files/tail?path=${encodeURIComponent(path)}${
        offset != null ? `&offset=${offset}` : ''
      }`
    ),
  transferFile: (
    sourceNodeId: string,
    sourcePath: string,
    targetNodeId: string,
    targetPath: string,
    backup = true
  ) =>
    request<{ status: string; path: string; bytes: number }>(
      `/api/v1/nodes/${sourceNodeId}/files/transfer`,
      {
        method: 'POST',
        body: JSON.stringify({
          source_path: sourcePath,
          target_node_id: targetNodeId,
          target_path: targetPath,
          backup,
        }),
      }
    ),
  nodesUptime24h: () =>
    request<Record<string, ('up' | 'down' | 'partial' | 'unknown')[]>>('/api/v1/nodes/uptime'),
  supportBundleUrl: (nodeId: string) => `/api/v1/nodes/${nodeId}/support-bundle`,

  listEnrollmentTokens: () => request<EnrollmentTokenRecord[]>('/api/v1/enrollment-tokens'),
  createEnrollmentToken: (
    maxUses: number,
    ttlHours: number,
    defaultTags: string[],
    siteId?: string | null
  ) =>
    request<EnrollmentTokenRecord>('/api/v1/enrollment-tokens', {
      method: 'POST',
      body: JSON.stringify({
        max_uses: maxUses,
        ttl_hours: ttlHours,
        default_tags: defaultTags,
        site_id: siteId ?? null,
      }),
    }),
  deleteEnrollmentToken: (token: string) =>
    request<{ status: string }>(`/api/v1/enrollment-tokens/${encodeURIComponent(token)}`, {
      method: 'DELETE',
    }),

  listRoles: () => request<RoleDefinition[]>('/api/v1/roles'),
  listUsers: () => request<UserRecord[]>('/api/v1/users'),
  createUser: (
    username: string,
    displayName: string,
    password: string,
    role: Role,
    allowedTags: string[],
    allowedSiteIds?: string[] | null,
    extraPermissions?: string[]
  ) =>
    request<UserRecord>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify({
        username,
        display_name: displayName,
        password,
        role,
        allowed_tags: allowedTags,
        allowed_site_ids: allowedSiteIds === undefined ? null : allowedSiteIds,
        extra_permissions: extraPermissions ?? [],
      }),
    }),
  updateUser: (
    userId: string,
    patch: {
      display_name?: string;
      role?: Role;
      disabled?: boolean;
      allowed_tags?: string[];
      allowed_site_ids?: string[];
      unrestricted_sites?: boolean;
      extra_permissions?: string[];
      password?: string;
    }
  ) =>
    request<{ status: string }>(`/api/v1/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  revokeUserSessions: (userId: string) =>
    request<{ status: string; count: number }>(`/api/v1/users/${userId}/revoke-sessions`, {
      method: 'POST',
    }),
  deleteUser: (userId: string) =>
    request<{ status: string }>(`/api/v1/users/${userId}`, { method: 'DELETE' }),

  listApiKeys: () => request<ApiKeyRecord[]>('/api/v1/api-keys'),
  createApiKey: (name: string, role: Role) =>
    request<{ key: ApiKeyRecord; token: string }>('/api/v1/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name, role }),
    }),
  deleteApiKey: (keyId: string) =>
    request<{ status: string }>(`/api/v1/api-keys/${keyId}`, { method: 'DELETE' }),

  listAuditLogs: () => request<AuditLogRecord[]>('/api/v1/audit'),

  revokeNode: (nodeId: string) =>
    request<{ status: string }>(`/api/v1/nodes/${nodeId}/revoke`, { method: 'POST' }),
  wakeOnLan: (relayNodeId: string, macAddress: string, broadcastAddr?: string) =>
    request<{ status: string; relay_node: string; mac_address: string }>(
      `/api/v1/nodes/${relayNodeId}/wol`,
      {
        method: 'POST',
        body: JSON.stringify({
          mac_address: macAddress,
          broadcast_addr: broadcastAddr || null,
        }),
      }
    ),
  triggerAgentUpdate: (
    nodeIds: string[],
    downloadUrl?: string,
    sha256?: string,
    targetVersion?: string
  ) =>
    request<{
      dispatched: string[];
      skipped: string[];
      missing_binary?: string[];
      target_version?: string | null;
    }>('/api/v1/agent/update', {
      method: 'POST',
      body: JSON.stringify({
        node_ids: nodeIds,
        ...(downloadUrl ? { download_url: downloadUrl } : {}),
        ...(sha256 ? { sha256 } : {}),
        ...(targetVersion ? { target_version: targetVersion } : {}),
      }),
    }),

  listAlerts: (siteId?: string | null, includeGlobal = true) => {
    const params = new URLSearchParams();
    if (siteId) params.set('site_id', siteId);
    params.set('include_global', String(includeGlobal));
    const qs = params.toString();
    return request<AlertRuleRecord[]>(qs ? `/api/v1/alerts?${qs}` : '/api/v1/alerts');
  },
  createAlert: (payload: {
    name: string;
    metric: string;
    threshold: number;
    webhook_url: string;
    webhook_type: string;
    site_id?: string | null;
    remediation_script_id?: string | null;
    remediation_command?: string | null;
  }) =>
    request<AlertRuleRecord>('/api/v1/alerts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteAlert: (ruleId: string) =>
    request<{ status: string }>(`/api/v1/alerts/${ruleId}`, { method: 'DELETE' }),
  testAlert: (ruleId: string) =>
    request<{ status: string }>(`/api/v1/alerts/${ruleId}/test`, { method: 'POST' }),

  listSshKeys: () => request<SshKeyRecord[]>('/api/v1/ssh-keys'),
  createSshKey: (name: string, publicKey: string) =>
    request<SshKeyRecord>('/api/v1/ssh-keys', {
      method: 'POST',
      body: JSON.stringify({ name, public_key: publicKey }),
    }),
  deleteSshKey: (keyId: string) =>
    request<{ status: string }>(`/api/v1/ssh-keys/${keyId}`, { method: 'DELETE' }),
  deploySshKey: (keyId: string, nodeIds: string[], action: 'add' | 'remove') =>
    request<ScriptRunRecord[]>(`/api/v1/ssh-keys/${keyId}/deploy`, {
      method: 'POST',
      body: JSON.stringify({ node_ids: nodeIds, action }),
    }),

  // Self-service Profile, Sessions & Personal CLI API Keys
  updateProfile: (payload: {
    display_name?: string;
    current_password?: string;
    new_password?: string;
  }) =>
    request<{ status: string }>('/api/v1/auth/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listOwnSessions: () => request<UserSessionInfo[]>('/api/v1/auth/sessions'),
  revokeOtherSessions: () =>
    request<{ status: string; revoked: number }>('/api/v1/auth/sessions', {
      method: 'DELETE',
    }),
  listOwnApiKeys: () => request<ApiKeyRecord[]>('/api/v1/auth/my-api-keys'),
  createOwnApiKey: (name: string) =>
    request<{ key: ApiKeyRecord; token: string }>('/api/v1/auth/my-api-keys', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteOwnApiKey: (keyId: string) =>
    request<{ status: string }>(`/api/v1/auth/my-api-keys/${keyId}`, {
      method: 'DELETE',
    }),

  // Agent Releases, Binary Hosting & Server Settings
  getReleases: () => request<ReleasesResponse>('/api/v1/releases'),
  uploadRelease: (os: string, arch: string, version: string, binary: ArrayBuffer) =>
    request<{ status: string; artifact: ReleaseArtifact; manifest: ReleaseManifest }>(
      `/api/v1/releases/upload?os=${encodeURIComponent(os)}&arch=${encodeURIComponent(arch)}&version=${encodeURIComponent(version)}`,
      {
        method: 'POST',
        body: binary,
      }
    ),
  syncGithubReleases: (repo?: string, token?: string) =>
    request<{ status: string; repo: string; manifest: ReleaseManifest }>(
      '/api/v1/releases/sync-github',
      {
        method: 'POST',
        body: JSON.stringify({ repo: repo || null, token: token || null }),
      }
    ),
  getServerSettings: () => request<ServerSettings>('/api/v1/settings'),
  updateServerSettings: (patch: {
    auto_update_agents?: boolean;
    github_repo?: string;
    retention_days?: number;
  }) =>
    request<ServerSettings>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
};

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB', 'TiB'];
  let val = bytes / 1024;
  let i = 0;
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024;
    i++;
  }
  return `${val.toFixed(1)} ${units[i]}`;
}

export function formatUptime(secs: number): string {
  const days = Math.floor(secs / 86400);
  const hours = Math.floor((secs % 86400) / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export function formatNetRate(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec < 1024) return `${Math.round(bytesPerSec || 0)} B/s`;
  const kb = bytesPerSec / 1024;
  if (kb < 1024) return `${kb.toFixed(kb < 10 ? 1 : 0)} KB/s`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB/s`;
  return `${(mb / 1024).toFixed(2)} GB/s`;
}
