import type {
  ActiveTunnelInfo,
  AlertRuleRecord,
  ApiKeyRecord,
  AuditLogRecord,
  AuthStatus,
  EnrollmentTokenRecord,
  FileEntry,
  FiringAlert,
  NodeGroup,
  NodeSparklineSeries,
  NodeSummary,
  ProcessesAndServicesResponse,
  Role,
  RoleDefinition,
  ScriptRecord,
  ScriptRunRecord,
  SshKeyRecord,
  TelemetryPayload,
  TerminalSessionSummary,
  TunnelPreset,
  UserRecord,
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

  listNodes: () => request<NodeSummary[]>('/api/v1/nodes'),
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

  // Groups / Sites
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

  listRecordings: () => request<TerminalSessionSummary[]>('/api/v1/recordings'),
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
  createScript: (name: string, description: string, content: string) =>
    request<ScriptRecord>('/api/v1/scripts', {
      method: 'POST',
      body: JSON.stringify({ name, description, content }),
    }),
  listScriptRuns: () => request<ScriptRunRecord[]>('/api/v1/scripts/runs'),
  runBulkScript: (nodeIds: string[], command: string, scriptId?: string) =>
    request<ScriptRunRecord[]>('/api/v1/scripts/run', {
      method: 'POST',
      body: JSON.stringify({ node_ids: nodeIds, command, script_id: scriptId ?? null }),
    }),

  listFiles: (nodeId: string, path: string) =>
    request<{ path: string; entries: FileEntry[] }>(
      `/api/v1/nodes/${nodeId}/files?path=${encodeURIComponent(path)}`
    ),
  uploadFile: (nodeId: string, path: string, data: ArrayBuffer) =>
    request<{ status: string; path: string; bytes: number }>(
      `/api/v1/nodes/${nodeId}/files/upload?path=${encodeURIComponent(path)}`,
      {
        method: 'POST',
        body: data,
      }
    ),

  listEnrollmentTokens: () => request<EnrollmentTokenRecord[]>('/api/v1/enrollment-tokens'),
  createEnrollmentToken: (maxUses: number, ttlHours: number, defaultTags: string[]) =>
    request<EnrollmentTokenRecord>('/api/v1/enrollment-tokens', {
      method: 'POST',
      body: JSON.stringify({
        max_uses: maxUses,
        ttl_hours: ttlHours,
        default_tags: defaultTags,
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
    allowedTags: string[]
  ) =>
    request<UserRecord>('/api/v1/users', {
      method: 'POST',
      body: JSON.stringify({
        username,
        display_name: displayName,
        password,
        role,
        allowed_tags: allowedTags,
      }),
    }),
  updateUser: (
    userId: string,
    patch: {
      display_name?: string;
      role?: Role;
      disabled?: boolean;
      allowed_tags?: string[];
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
    downloadUrl: string,
    sha256: string,
    targetVersion: string
  ) =>
    request<{ dispatched: string[]; skipped: string[] }>('/api/v1/agent/update', {
      method: 'POST',
      body: JSON.stringify({
        node_ids: nodeIds,
        download_url: downloadUrl,
        sha256,
        target_version: targetVersion,
      }),
    }),

  listAlerts: () => request<AlertRuleRecord[]>('/api/v1/alerts'),
  createAlert: (payload: {
    name: string;
    metric: string;
    threshold: number;
    webhook_url: string;
    webhook_type: string;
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
