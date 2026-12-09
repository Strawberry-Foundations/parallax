import { useEffect, useState } from 'react';
import {
  Bell,
  Copy,
  Database,
  Download,
  DownloadCloud,
  Key,
  KeyRound,
  Plus,
  RefreshCw,
  ScrollText,
  Send,
  Server,
  Shield,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import { useI18n } from '../i18n';
import type {
  ApiKeyRecord,
  AuditLogRecord,
  EnrollmentTokenRecord,
  FiringAlert,
  NodeSummary,
  ReleasesResponse,
  Role,
  ServerSettings,
  SiteSummary,
  SshKeyRecord,
} from '../types';
import { AlertsView } from './AlertsView';
import { UpdatesView } from './UpdatesView';
import { UsersRolesView } from './UsersRolesView';

export type SettingsTab =
  | 'releases'
  | 'enrollment'
  | 'users'
  | 'alerts'
  | 'ssh'
  | 'retention'
  | 'audit';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  currentUserId: string;
  userRole: Role;
  userPermissions?: string[];
  serverVersion: string;
  publicUrl: string;
  nodes: NodeSummary[];
  sites?: SiteSummary[];
  firingAlerts: FiringAlert[];
  activeSite: SiteSummary | null;
  onOpenNode: (id: string) => void;
  onToast: (msg: string) => void;
}

export function SettingsView({
  initialTab = 'releases',
  currentUserId,
  userRole,
  userPermissions = [],
  serverVersion,
  publicUrl,
  nodes,
  sites = [],
  firingAlerts,
  activeSite,
  onOpenNode,
  onToast,
}: SettingsViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Releases & Settings state
  const [releases, setReleases] = useState<ReleasesResponse | null>(null);
  const [settings, setSettings] = useState<ServerSettings | null>(null);
  const [githubRepoDraft, setGithubRepoDraft] = useState('');
  const [githubTokenDraft, setGithubTokenDraft] = useState('');
  const [retentionDraft, setRetentionDraft] = useState(30);
  const [syncingGithub, setSyncingGithub] = useState(false);

  // Manual binary upload
  const [uploadOs, setUploadOs] = useState('linux');
  const [uploadArch, setUploadArch] = useState('x86_64');
  const [uploadVersion, setUploadVersion] = useState(serverVersion || '0.1.0');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Enrollment & API keys
  const [tokens, setTokens] = useState<EnrollmentTokenRecord[]>([]);
  const [tokenTags, setTokenTags] = useState('production');
  const [tokenMaxUses, setTokenMaxUses] = useState(10);
  const [tokenSiteId, setTokenSiteId] = useState<string>(activeSite?.id ?? '');
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [keyName, setKeyName] = useState('');
  const [keyRole, setKeyRole] = useState<Role>('operator');
  const [newApiKeyToken, setNewApiKeyToken] = useState<string | null>(null);

  // SSH Keys
  const [sshKeys, setSshKeys] = useState<SshKeyRecord[]>([]);
  const [sshName, setSshName] = useState('');
  const [sshPubKey, setSshPubKey] = useState('');

  // Audit Log
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  const isAdmin = userRole === 'admin';
  const canEnroll = isAdmin || userPermissions.includes('enrollment.manage');
  const canManageAlerts = isAdmin || userPermissions.includes('alerts.manage');
  const onlineNodeIds = nodes.filter((n) => n.status === 'online').map((n) => n.id);

  async function refreshSettingsAndReleases() {
    try {
      const [rel, cfg] = await Promise.all([api.getReleases(), api.getServerSettings()]);
      setReleases(rel);
      setSettings(cfg);
      setGithubRepoDraft(cfg.github_repo || '');
      setRetentionDraft(cfg.retention_days || 30);
    } catch {
      // ignore
    }
  }

  async function refreshEnrollmentAndKeys() {
    if (!canEnroll && !isAdmin) return;
    try {
      if (canEnroll) {
        const tks = await api.listEnrollmentTokens();
        setTokens(tks);
      }
      if (isAdmin) {
        const keys = await api.listApiKeys();
        setApiKeys(keys);
      }
    } catch {
      // ignore
    }
  }

  async function refreshSshAndAudit() {
    try {
      const [s, logs] = await Promise.all([api.listSshKeys(), api.listAuditLogs()]);
      setSshKeys(s);
      setAuditLogs(logs);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    refreshSettingsAndReleases();
    refreshEnrollmentAndKeys();
    refreshSshAndAudit();
  }, [isAdmin, canEnroll]);

  async function toggleAutoUpdate() {
    if (!isAdmin || !settings) return;
    const next = !settings.auto_update_agents;
    try {
      const updated = await api.updateServerSettings({ auto_update_agents: next });
      setSettings(updated);
      setReleases((prev) => (prev ? { ...prev, auto_update_agents: next } : prev));
      onToast(
        next
          ? isDe
            ? 'Auto-Update-Policy aktiviert.'
            : 'Auto-update policy enabled.'
          : isDe
            ? 'Auto-Update-Policy deaktiviert.'
            : 'Auto-update policy disabled.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function handleGithubSync() {
    if (!isAdmin) return;
    if (!githubRepoDraft.trim()) {
      return onToast(
        isDe
          ? 'Bitte ein GitHub-Repository angeben (z. B. user/parallax).'
          : 'Please specify a GitHub repository (e.g. user/parallax).'
      );
    }
    setSyncingGithub(true);
    try {
      await api.updateServerSettings({ github_repo: githubRepoDraft.trim() });
      const res = await api.syncGithubReleases(
        githubRepoDraft.trim(),
        githubTokenDraft.trim() || undefined
      );
      setGithubTokenDraft('');
      onToast(
        isDe
          ? `GitHub-Sync erfolgreich: Release v${res.manifest.latest_version}`
          : `GitHub sync complete: Release v${res.manifest.latest_version}`
      );
      refreshSettingsAndReleases();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'GitHub Sync fehlgeschlagen');
    } finally {
      setSyncingGithub(false);
    }
  }

  async function handleUploadBinary(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin || !uploadFile) {
      return onToast(isDe ? 'Bitte eine Binary-Datei auswählen.' : 'Please choose a binary file.');
    }
    setUploading(true);
    try {
      const buf = await uploadFile.arrayBuffer();
      const res = await api.uploadRelease(uploadOs, uploadArch, uploadVersion.trim(), buf);
      onToast(
        isDe
          ? `Hochgeladen: ${res.artifact.os}/${res.artifact.arch} v${res.artifact.version}`
          : `Uploaded: ${res.artifact.os}/${res.artifact.arch} v${res.artifact.version}`
      );
      setUploadFile(null);
      refreshSettingsAndReleases();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload fehlgeschlagen');
    } finally {
      setUploading(false);
    }
  }

  async function saveRetention(e: React.FormEvent) {
    e.preventDefault();
    if (!isAdmin) return;
    try {
      const updated = await api.updateServerSettings({
        retention_days: Math.max(1, Number(retentionDraft) || 30),
      });
      setSettings(updated);
      onToast(
        isDe
          ? `Aufbewahrung auf ${updated.retention_days} Tage gesetzt.`
          : `Retention set to ${updated.retention_days} days.`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  const navItems: { id: SettingsTab; label: string; icon: typeof Shield; adminOnly?: boolean }[] = [
    {
      id: 'releases',
      label: isDe ? 'Agent-Releases & Auto-Update' : 'Agent Releases & Auto-Update',
      icon: DownloadCloud,
    },
    {
      id: 'enrollment',
      label: isDe ? 'Enrollment & Zugang' : 'Enrollment & Access',
      icon: Shield,
    },
    {
      id: 'users',
      label: isDe ? 'Benutzer & Rollen' : 'Users & Roles',
      icon: Users,
    },
    {
      id: 'alerts',
      label: isDe ? 'Alerts & Webhooks' : 'Alerts & Webhooks',
      icon: Bell,
    },
    {
      id: 'ssh',
      label: isDe ? 'SSH-Key-Store' : 'SSH Key Store',
      icon: KeyRound,
    },
    {
      id: 'retention',
      label: isDe ? 'Aufbewahrung & Backup' : 'Retention & Backup',
      icon: Database,
    },
    {
      id: 'audit',
      label: isDe ? 'Audit-Log' : 'Audit Log',
      icon: ScrollText,
    },
  ];

  const artifacts = Object.values(releases?.manifest.artifacts ?? {});

  return (
    <div className="max-w-7xl flex flex-col lg:flex-row gap-5 pb-8">
      {/* Settings Sub-Navigation */}
      <aside className="lg:w-64 shrink-0">
        <div className="m3-card p-3 space-y-1 lg:sticky lg:top-2">
          <div className="px-3 pt-1 pb-2">
            <div className="text-base m3-display">{isDe ? 'Einstellungen' : 'Settings'}</div>
            <div className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
              {isDe ? 'Control-Plane-Administration' : 'Control Plane Administration'}
            </div>
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="w-full px-3.5 py-2.5 rounded-[16px] flex items-center gap-2.5 text-xs font-semibold cursor-pointer transition-all duration-200 text-left"
                style={
                  active
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-on-surface-variant)' }
                }
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Active Settings Pane */}
      <div className="flex-1 min-w-0 space-y-5">
        {/* TAB 1: Agent Releases & Auto-Update */}
        {tab === 'releases' && (
          <div className="space-y-5">
            {/* Auto-Update Policy + GitHub Sync */}
            <div className="m3-card p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl m3-display">
                    {isDe ? 'Binary-Hosting & Auto-Update' : 'Binary Hosting & Auto-Update'}
                  </h2>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {isDe
                      ? 'Lokaler Release-Speicher auf diesem Server — funktioniert auch in isolierten VLANs ohne GitHub-Zugang.'
                      : 'Local release store hosted directly by this server — works in air-gapped VLANs without GitHub access.'}
                  </p>
                </div>

                {/* Global Auto-Update Toggle */}
                <button
                  disabled={!isAdmin}
                  onClick={toggleAutoUpdate}
                  className="px-4 py-2 rounded-full border inline-flex items-center gap-2.5 text-xs font-semibold cursor-pointer transition-all duration-200 disabled:opacity-50"
                  style={
                    settings?.auto_update_agents
                      ? {
                          background: 'var(--md-online-container)',
                          color: 'var(--md-online)',
                          borderColor: 'var(--md-online)',
                        }
                      : {
                          background: 'var(--md-surface-container)',
                          color: 'var(--md-on-surface-variant)',
                          borderColor: 'var(--md-outline-variant)',
                        }
                  }
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full"
                    style={{
                      background: settings?.auto_update_agents
                        ? 'var(--md-online)'
                        : 'var(--md-on-surface-muted)',
                    }}
                  />
                  <span>
                    {isDe ? 'Auto-Update bei Handshake:' : 'Auto-update on handshake:'}{' '}
                    <strong>
                      {settings?.auto_update_agents
                        ? isDe
                          ? 'AN'
                          : 'ON'
                        : isDe
                          ? 'AUS'
                          : 'OFF'}
                    </strong>
                  </span>
                </button>
              </div>

              {/* GitHub Sync Bar */}
              <div
                className="p-4 rounded-2xl border flex flex-wrap items-end gap-3"
                style={{
                  background: 'var(--md-surface-container)',
                  borderColor: 'var(--md-outline-variant)',
                }}
              >
                <div className="flex-1 min-w-[200px]">
                  <label
                    className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    GitHub Release Sync (owner/repo)
                  </label>
                  <input
                    value={githubRepoDraft}
                    onChange={(e) => setGithubRepoDraft(e.target.value)}
                    placeholder="owner/parallax"
                    disabled={!isAdmin}
                    className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  />
                </div>
                <div className="flex-1 min-w-[200px]">
                  <label
                    className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {isDe
                      ? 'GitHub Token (optional, für private Repos)'
                      : 'GitHub Token (optional, for private repos)'}
                  </label>
                  <input
                    type="password"
                    value={githubTokenDraft}
                    onChange={(e) => setGithubTokenDraft(e.target.value)}
                    placeholder="ghp_… / github_pat_…"
                    disabled={!isAdmin}
                    className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  />
                </div>
                <button
                  onClick={handleGithubSync}
                  disabled={!isAdmin || syncingGithub}
                  className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-2 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingGithub ? 'animate-spin' : ''}`} />
                  <span>
                    {syncingGithub
                      ? isDe
                        ? 'Synchronisiere…'
                        : 'Syncing…'
                      : isDe
                        ? 'Nach Releases suchen'
                        : 'Sync from GitHub'}
                  </span>
                </button>
              </div>

              {/* Manual Binary Upload */}
              {isAdmin && (
                <form
                  onSubmit={handleUploadBinary}
                  className="p-4 rounded-2xl border space-y-3"
                  style={{
                    background: 'var(--md-surface-container)',
                    borderColor: 'var(--md-outline-variant)',
                  }}
                >
                  <div className="flex items-center gap-2 text-xs font-bold">
                    <Upload className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                    <span>
                      {isDe
                        ? 'Agent-Binary manuell hochladen (oder per CI via POST /api/v1/releases/upload)'
                        : 'Upload agent binary manually (or via CI POST /api/v1/releases/upload)'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <select
                      value={uploadOs}
                      onChange={(e) => setUploadOs(e.target.value)}
                      className="m3-input px-3 py-2 text-xs font-mono"
                    >
                      <option value="linux">linux</option>
                      <option value="windows">windows</option>
                      <option value="darwin">darwin</option>
                    </select>
                    <select
                      value={uploadArch}
                      onChange={(e) => setUploadArch(e.target.value)}
                      className="m3-input px-3 py-2 text-xs font-mono"
                    >
                      <option value="x86_64">x86_64 (amd64)</option>
                      <option value="aarch64">aarch64 (arm64)</option>
                    </select>
                    <input
                      value={uploadVersion}
                      onChange={(e) => setUploadVersion(e.target.value)}
                      placeholder="0.2.0"
                      className="m3-input px-3 py-2 text-xs font-mono"
                    />
                    <input
                      type="file"
                      onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                      className="m3-input px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={uploading || !uploadFile}
                    className="m3-btn-tonal px-4 py-2 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>
                      {uploading
                        ? isDe
                          ? 'Lade hoch…'
                          : 'Uploading…'
                        : isDe
                          ? 'Binary speichern'
                          : 'Store Binary'}
                    </span>
                  </button>
                </form>
              )}

              {/* Hosted Artifacts Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div
                    className="text-[11px] font-bold uppercase tracking-wider"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {isDe ? 'Gehostete Agent-Binaries' : 'Hosted Agent Binaries'} (
                    {artifacts.length})
                  </div>
                  {releases?.manifest.latest_version && (
                    <span className="text-xs font-mono" style={{ color: 'var(--md-primary)' }}>
                      latest: v{releases.manifest.latest_version}
                    </span>
                  )}
                </div>

                {artifacts.length === 0 ? (
                  <div
                    className="p-4 rounded-2xl text-xs"
                    style={{
                      background: 'var(--md-surface-container)',
                      color: 'var(--md-on-surface-muted)',
                    }}
                  >
                    {isDe
                      ? 'Noch keine Agent-Binaries im lokalen Release-Store. Lade ein Binary hoch oder nutze den GitHub-Sync.'
                      : 'No agent binaries hosted yet. Upload a binary or run GitHub sync.'}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr
                          className="text-left border-b"
                          style={{
                            color: 'var(--md-on-surface-muted)',
                            borderColor: 'var(--md-outline-variant)',
                          }}
                        >
                          <th className="py-2 pr-3">{isDe ? 'Plattform' : 'Platform'}</th>
                          <th className="py-2 pr-3">Version</th>
                          <th className="py-2 pr-3">{isDe ? 'Größe' : 'Size'}</th>
                          <th className="py-2 pr-3">SHA-256</th>
                          <th className="py-2 pr-3">{isDe ? 'Quelle' : 'Source'}</th>
                          <th className="py-2 text-right">Download</th>
                        </tr>
                      </thead>
                      <tbody>
                        {artifacts.map((art) => {
                          const dlUrl = `${publicUrl}/downloads/agent/${art.os}/${art.arch}`;
                          return (
                            <tr
                              key={`${art.os}-${art.arch}`}
                              className="border-b last:border-b-0"
                              style={{ borderColor: 'var(--md-outline-variant)' }}
                            >
                              <td className="py-2.5 pr-3 font-mono font-semibold">
                                {art.os}/{art.arch}
                              </td>
                              <td className="py-2.5 pr-3 font-mono">v{art.version}</td>
                              <td className="py-2.5 pr-3 font-mono">
                                {formatBytes(art.size_bytes)}
                              </td>
                              <td className="py-2.5 pr-3 font-mono">
                                <button
                                  onClick={() => {
                                    navigator.clipboard?.writeText(art.sha256);
                                    onToast(isDe ? 'SHA-256 kopiert.' : 'SHA-256 copied.');
                                  }}
                                  className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                                  title={art.sha256}
                                >
                                  {art.sha256.slice(0, 14)}…
                                  <Copy className="w-3 h-3 opacity-60" />
                                </button>
                              </td>
                              <td className="py-2.5 pr-3 opacity-75">{art.source}</td>
                              <td className="py-2.5 text-right">
                                <a
                                  href={dlUrl}
                                  className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                                >
                                  <Download className="w-3 h-3" />
                                  <span>Binary</span>
                                </a>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>

            {/* Fleet Rollout */}
            <UpdatesView
              nodes={nodes}
              serverVersion={serverVersion}
              userRole={userRole}
              canManage={isAdmin || userPermissions.includes('updates.manage')}
              onToast={onToast}
            />
          </div>
        )}

        {/* TAB 2: Enrollment & Access */}
        {tab === 'enrollment' && (
          <div className="space-y-5">
            <div className="m3-card p-5 space-y-4">
              <div>
                <h2 className="text-xl m3-display">
                  {isDe ? 'Enrollment-Tokens & One-Liner' : 'Enrollment Tokens & One-Liners'}
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {isDe
                    ? 'Installations-Skripte beziehen das Agent-Binary direkt von diesem Server inkl. SHA-256-Prüfung.'
                    : 'Installer scripts fetch the agent binary directly from this server with SHA-256 verification.'}
                </p>
              </div>

              {canEnroll && (
                <div className="flex flex-wrap items-end gap-2.5">
                  <div className="w-48">
                    <label
                      className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      {isDe ? 'Standort' : 'Site'}
                    </label>
                    <select
                      value={tokenSiteId || activeSite?.id || (!isAdmin && sites.length > 0 ? sites[0].id : '')}
                      onChange={(e) => setTokenSiteId(e.target.value)}
                      className="m3-input w-full px-3 py-2 text-xs"
                    >
                      {isAdmin && (
                        <option value="">{isDe ? 'Ohne Standort (Global)' : 'No site (Global)'}</option>
                      )}
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex-1 min-w-[160px]">
                    <label
                      className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      Default Tags
                    </label>
                    <input
                      value={tokenTags}
                      onChange={(e) => setTokenTags(e.target.value)}
                      className="m3-input w-full px-3.5 py-2 text-xs"
                    />
                  </div>
                  <div className="w-28">
                    <label
                      className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      Max Uses
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={tokenMaxUses}
                      onChange={(e) => setTokenMaxUses(Number(e.target.value) || 1)}
                      className="m3-input w-full px-3 py-2 text-xs font-mono"
                    />
                  </div>
                  <button
                    onClick={async () => {
                      try {
                        const tags = tokenTags
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        const chosenSite =
                          tokenSiteId ||
                          activeSite?.id ||
                          (!isAdmin && sites.length > 0 ? sites[0].id : null);
                        await api.createEnrollmentToken(
                          tokenMaxUses,
                          168,
                          tags,
                          chosenSite || null
                        );
                        onToast(isDe ? 'Enrollment-Token erstellt.' : 'Enrollment token created.');
                        refreshEnrollmentAndKeys();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Fehler');
                      }
                    }}
                    className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{isDe ? 'Token erstellen' : 'Create Token'}</span>
                  </button>
                </div>
              )}

              <div className="space-y-2.5">
                {tokens.map((tk) => {
                  const linuxCmd = `curl -fsSL "${publicUrl}/install.sh?token=${tk.token}" | sudo bash`;
                  const winCmd = `irm "${publicUrl}/install.ps1?token=${tk.token}" | iex`;
                  return (
                    <div
                      key={tk.token}
                      className="p-3.5 rounded-2xl border space-y-2"
                      style={{
                        background: 'var(--md-surface-container)',
                        borderColor: 'var(--md-outline-variant)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <code className="text-xs font-mono font-bold">{tk.token}</code>
                          <span className="text-[11px] font-mono opacity-75">
                            {tk.used_count}/{tk.max_uses} uses
                          </span>
                          {tk.default_tags.map((tag) => (
                            <span
                              key={tag}
                              className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                              style={{
                                background: 'var(--md-primary-container)',
                                color: 'var(--md-on-primary-container)',
                              }}
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                        {canEnroll && (
                          <button
                            onClick={async () => {
                              await api.deleteEnrollmentToken(tk.token);
                              refreshEnrollmentAndKeys();
                            }}
                            className="m3-btn-tonal p-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(linuxCmd);
                            onToast(isDe ? 'Linux One-Liner kopiert.' : 'Linux one-liner copied.');
                          }}
                          className="text-left px-3 py-2 rounded-xl text-[11px] font-mono flex items-center justify-between gap-2 cursor-pointer"
                          style={{ background: 'var(--md-surface-card)' }}
                        >
                          <span className="truncate">Linux: {linuxCmd}</span>
                          <Copy className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        </button>
                        <button
                          onClick={() => {
                            navigator.clipboard?.writeText(winCmd);
                            onToast(
                              isDe
                                ? 'Windows PowerShell One-Liner kopiert.'
                                : 'Windows PowerShell one-liner copied.'
                            );
                          }}
                          className="text-left px-3 py-2 rounded-xl text-[11px] font-mono flex items-center justify-between gap-2 cursor-pointer"
                          style={{ background: 'var(--md-surface-card)' }}
                        >
                          <span className="truncate">Windows: {winCmd}</span>
                          <Copy className="w-3.5 h-3.5 shrink-0 opacity-60" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Global / Admin API Keys */}
            {isAdmin && (
              <div className="m3-card p-5 space-y-4">
                <div className="flex items-center gap-2">
                  <Key className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                  <h3 className="text-sm font-bold">
                    {isDe ? 'Systemweite API-Keys (Admin)' : 'System-wide API Keys (Admin)'}
                  </h3>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                    placeholder={isDe ? 'Key-Bezeichnung' : 'Key name'}
                    className="m3-input flex-1 min-w-[180px] px-3.5 py-2 text-xs"
                  />
                  <select
                    value={keyRole}
                    onChange={(e) => setKeyRole(e.target.value as Role)}
                    className="m3-input px-3 py-2 text-xs"
                  >
                    <option value="viewer">viewer</option>
                    <option value="operator">operator</option>
                    <option value="admin">admin</option>
                  </select>
                  <button
                    onClick={async () => {
                      if (!keyName.trim()) return;
                      try {
                        const res = await api.createApiKey(keyName.trim(), keyRole);
                        setNewApiKeyToken(res.token);
                        setKeyName('');
                        refreshEnrollmentAndKeys();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Fehler');
                      }
                    }}
                    className="m3-btn-filled px-4 py-2 text-xs"
                  >
                    {isDe ? 'Erstellen' : 'Create'}
                  </button>
                </div>

                {newApiKeyToken && (
                  <div
                    className="p-3 rounded-2xl flex items-center justify-between gap-2"
                    style={{ background: 'var(--md-online-container)' }}
                  >
                    <code className="text-xs font-mono break-all">{newApiKeyToken}</code>
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(newApiKeyToken);
                        onToast('API-Key kopiert.');
                      }}
                      className="m3-btn-tonal p-1.5"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <div className="space-y-2">
                  {apiKeys.map((k) => (
                    <div
                      key={k.id}
                      className="px-3.5 py-2 rounded-2xl flex items-center justify-between text-xs"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      <div>
                        <span className="font-semibold">{k.name}</span>{' '}
                        <span className="font-mono opacity-70">
                          ({k.key_prefix}… · {k.role} · @{k.username})
                        </span>
                      </div>
                      <button
                        onClick={async () => {
                          await api.deleteApiKey(k.id);
                          refreshEnrollmentAndKeys();
                        }}
                        className="m3-btn-tonal p-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Users & Roles */}
        {tab === 'users' && (
          <UsersRolesView
            currentUserId={currentUserId}
            userRole={userRole}
            onToast={onToast}
          />
        )}

        {/* TAB 4: Alerts & Webhooks */}
        {tab === 'alerts' && (
          <AlertsView
            userRole={userRole}
            canManage={canManageAlerts}
            firingAlerts={firingAlerts}
            activeSite={activeSite}
            onOpenNode={onOpenNode}
            onToast={onToast}
          />
        )}

        {/* TAB 5: SSH Key Store */}
        {tab === 'ssh' && (
          <div className="m3-card p-5 space-y-4">
            <div>
              <h2 className="text-xl m3-display">SSH-Key-Store</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                {isDe
                  ? 'Verteile Public Keys mit einem Klick auf alle verbundenen Linux-Nodes.'
                  : 'Push or remove SSH public keys across all online Linux nodes in one click.'}
              </p>
            </div>
            {userRole !== 'viewer' && (
              <div className="space-y-2.5">
                <input
                  value={sshName}
                  onChange={(e) => setSshName(e.target.value)}
                  placeholder={isDe ? 'Key-Name (z. B. Workstation Ed25519)' : 'Key name'}
                  className="m3-input w-full px-3.5 py-2 text-xs"
                />
                <textarea
                  rows={2}
                  value={sshPubKey}
                  onChange={(e) => setSshPubKey(e.target.value)}
                  placeholder="ssh-ed25519 AAAA..."
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
                <button
                  onClick={async () => {
                    if (!sshName.trim() || !sshPubKey.trim()) return;
                    try {
                      await api.createSshKey(sshName.trim(), sshPubKey.trim());
                      setSshName('');
                      setSshPubKey('');
                      onToast('SSH-Key gespeichert.');
                      refreshSshAndAudit();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Fehler');
                    }
                  }}
                  className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isDe ? 'Key hinzufügen' : 'Add Key'}</span>
                </button>
              </div>
            )}

            <div className="space-y-2.5">
              {sshKeys.map((k) => (
                <div
                  key={k.id}
                  className="p-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-bold">{k.name}</div>
                    <div className="text-[11px] font-mono opacity-70 truncate max-w-md">
                      {k.fingerprint}
                    </div>
                  </div>
                  {userRole !== 'viewer' && (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={async () => {
                          if (onlineNodeIds.length === 0)
                            return onToast(
                              isDe ? 'Keine Online-Nodes verfügbar.' : 'No online nodes available.'
                            );
                          await api.deploySshKey(k.id, onlineNodeIds, 'add');
                          onToast(
                            isDe
                              ? `Key an ${onlineNodeIds.length} Node(s) verteilt.`
                              : `Key pushed to ${onlineNodeIds.length} node(s).`
                          );
                        }}
                        className="m3-btn-tonal px-3 py-1.5 text-[11px] inline-flex items-center gap-1"
                      >
                        <Send className="w-3 h-3" /> Push ({onlineNodeIds.length})
                      </button>
                      <button
                        onClick={async () => {
                          await api.deleteSshKey(k.id);
                          refreshSshAndAudit();
                        }}
                        className="m3-btn-tonal p-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 6: Retention & SQLite Backup */}
        {tab === 'retention' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="m3-card p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                <h2 className="text-base font-bold">
                  {isDe ? 'Auto-Retention & Speicher' : 'Auto-Retention & Storage'}
                </h2>
              </div>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                {isDe
                  ? 'Nicht angepinnte Terminal-Aufzeichnungen (.cast.zst) und alte Script-Runs werden automatisch nach der konfigurierten Frist bereinigt.'
                  : 'Unpinned terminal recordings (.cast.zst) and old script runs are automatically pruned after the configured retention period.'}
              </p>
              <form onSubmit={saveRetention} className="flex items-end gap-3">
                <div>
                  <label
                    className="block text-[10px] font-bold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {isDe ? 'Aufbewahrungsdauer (Tage)' : 'Retention (days)'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    disabled={!isAdmin}
                    value={retentionDraft}
                    onChange={(e) => setRetentionDraft(Number(e.target.value) || 30)}
                    className="m3-input w-36 px-3.5 py-2 text-xs font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!isAdmin}
                  className="m3-btn-filled px-4 py-2 text-xs disabled:opacity-50"
                >
                  {isDe ? 'Speichern' : 'Save'}
                </button>
              </form>

              <div className="border-t pt-4 space-y-2.5" style={{ borderColor: 'var(--md-outline-variant)' }}>
                <div className="text-xs font-bold">
                  {isDe ? 'SQLite Live-Backup (VACUUM INTO)' : 'SQLite Live Backup (VACUUM INTO)'}
                </div>
                <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {isDe
                    ? 'Erstellt einen konsistenten Snapshot der laufenden WAL-Datenbank ohne Downtime.'
                    : 'Creates a consistent snapshot of the running WAL database with zero downtime.'}
                </p>
                {isAdmin && (
                  <a
                    href="/api/v1/backup/sqlite"
                    className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-2"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{isDe ? 'SQLite-Backup herunterladen' : 'Download SQLite Backup'}</span>
                  </a>
                )}
              </div>
            </div>

            <div className="m3-card p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                <h2 className="text-base font-bold">
                  {isDe ? 'Systeminformationen' : 'System Information'}
                </h2>
              </div>
              <div className="space-y-2 text-xs">
                <div
                  className="px-3.5 py-2.5 rounded-2xl flex justify-between"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span style={{ color: 'var(--md-on-surface-muted)' }}>Server Version</span>
                  <span className="font-mono font-semibold">v{serverVersion}</span>
                </div>
                <div
                  className="px-3.5 py-2.5 rounded-2xl flex justify-between gap-2"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span style={{ color: 'var(--md-on-surface-muted)' }}>Public URL</span>
                  <span className="font-mono truncate">{publicUrl}</span>
                </div>
                <div
                  className="px-3.5 py-2.5 rounded-2xl flex justify-between"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span style={{ color: 'var(--md-on-surface-muted)' }}>
                    {isDe ? 'Registrierte Geräte' : 'Registered Devices'}
                  </span>
                  <span className="font-mono font-semibold">
                    {onlineNodeIds.length} / {nodes.length} online
                  </span>
                </div>
                <div
                  className="px-3.5 py-2.5 rounded-2xl flex justify-between"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span style={{ color: 'var(--md-on-surface-muted)' }}>
                    {isDe ? 'Gehostetes Agent-Release' : 'Hosted Agent Release'}
                  </span>
                  <span className="font-mono font-semibold">
                    {releases?.manifest.latest_version
                      ? `v${releases.manifest.latest_version}`
                      : '—'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 7: Audit Log */}
        {tab === 'audit' && (
          <div className="m3-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-xl m3-display">Audit-Log</h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {isDe
                    ? 'Unveränderbares Protokoll aller kritischen Aktionen.'
                    : 'Immutable log of all critical control-plane actions.'}
                </p>
              </div>
              <button onClick={refreshSshAndAudit} className="m3-btn-tonal px-3 py-1.5 text-xs">
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr
                    className="text-left border-b"
                    style={{
                      color: 'var(--md-on-surface-muted)',
                      borderColor: 'var(--md-outline-variant)',
                    }}
                  >
                      <th className="py-2 pr-3">{isDe ? 'Zeit' : 'Time'}</th>
                      <th className="py-2 pr-3">{isDe ? 'Akteur' : 'Actor'}</th>
                      <th className="py-2 pr-3">{isDe ? 'Aktion' : 'Action'}</th>
                      <th className="py-2 pr-3">{isDe ? 'Ziel' : 'Target'}</th>
                      <th className="py-2">Details</th>
                  </tr>
                </thead>
                <tbody>
                  {auditLogs.map((entry) => (
                    <tr
                      key={entry.id}
                      className="border-b last:border-b-0"
                      style={{ borderColor: 'var(--md-outline-variant)' }}
                    >
                      <td className="py-2 pr-3 font-mono whitespace-nowrap opacity-75">
                        {new Date(entry.timestamp).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 font-semibold">{entry.actor_username}</td>
                      <td className="py-2 pr-3 font-mono">{entry.action}</td>
                      <td className="py-2 pr-3 font-mono opacity-80">{entry.target}</td>
                      <td className="py-2 opacity-75">{entry.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
