import { useEffect, useState } from 'react';
import { Bell, Copy, DownloadCloud, Key, Plus, QrCode, Send, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  AlertRuleRecord,
  ApiKeyRecord,
  AuditLogRecord,
  EnrollmentTokenRecord,
  NodeSummary,
  Role,
  SshKeyRecord,
} from '../types';

interface AdminViewProps {
  userRole: Role;
  totpEnabled: boolean;
  publicUrl: string;
  nodes: NodeSummary[];
  onAuthRefresh: () => void;
  onToast: (msg: string) => void;
}

export function AdminView({
  userRole,
  totpEnabled,
  publicUrl,
  nodes,
  onAuthRefresh,
  onToast,
}: AdminViewProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<'tokens' | 'apikeys' | 'alerts' | 'ssh' | 'updates' | '2fa' | 'audit'>(
    userRole === 'admin' ? 'tokens' : '2fa'
  );
  const [totpData, setTotpData] = useState<{
    secret: string;
    otpauth_url: string;
    qr_base64: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [tokens, setTokens] = useState<EnrollmentTokenRecord[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [alerts, setAlerts] = useState<AlertRuleRecord[]>([]);
  const [sshKeys, setSshKeys] = useState<SshKeyRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [newlyCreatedApiKey, setNewlyCreatedApiKey] = useState<string | null>(null);

  const [tokenTags, setTokenTags] = useState('production');
  const [tokenMaxUses, setTokenMaxUses] = useState(10);
  const [keyName, setKeyName] = useState('');
  const [keyRole, setKeyRole] = useState<Role>('operator');

  // Alert form
  const [alertName, setAlertName] = useState('High CPU');
  const [alertMetric, setAlertMetric] = useState('cpu');
  const [alertThreshold, setAlertThreshold] = useState(90);
  const [alertWebhookUrl, setAlertWebhookUrl] = useState('');
  const [alertWebhookType, setAlertWebhookType] = useState('discord');

  // SSH Key form
  const [sshName, setSshName] = useState('');
  const [sshPubKey, setSshPubKey] = useState('');

  // Agent Update form
  const [updVersion, setUpdVersion] = useState('0.2.0');
  const [updUrl, setUpdUrl] = useState('');
  const [updSha, setUpdSha] = useState('');

  const onlineNodeIds = nodes.filter((n) => n.status === 'online').map((n) => n.id);

  async function refresh() {
    try {
      const [logs, a, s] = await Promise.all([
        api.listAuditLogs(),
        api.listAlerts(),
        api.listSshKeys(),
      ]);
      setAuditLogs(logs);
      setAlerts(a);
      setSshKeys(s);
      if (userRole === 'admin') {
        const [tok, keys] = await Promise.all([
          api.listEnrollmentTokens(),
          api.listApiKeys(),
        ]);
        setTokens(tok);
        setApiKeys(keys);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load security data');
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userRole]);

  async function handleCreateToken() {
    const tags = tokenTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    await api.createEnrollmentToken(tokenMaxUses, 24 * 7, tags);
    onToast('Enrollment token created.');
    refresh();
  }

  async function handleCreateApiKey() {
    if (!keyName.trim()) return onToast('Enter a key name.');
    const res = await api.createApiKey(keyName.trim(), keyRole);
    setNewlyCreatedApiKey(res.token);
    setKeyName('');
    onToast(t('sec.newKeyNotice'));
    refresh();
  }

  function copy(text: string, label: string) {
    navigator.clipboard?.writeText(text);
    onToast(`${t('common.copied')}: ${label}`);
  }

  const tabs: {
    id: 'tokens' | 'apikeys' | 'alerts' | 'ssh' | 'updates' | '2fa' | 'audit';
    label: string;
    adminOnly?: boolean;
  }[] = [
    { id: 'tokens', label: t('sec.tabTokens'), adminOnly: true },
    { id: 'apikeys', label: t('sec.tabApiKeys'), adminOnly: true },
    { id: 'alerts', label: 'Alerts & Webhooks' },
    { id: 'ssh', label: 'SSH Keys' },
    { id: 'updates', label: 'Agent Updates', adminOnly: true },
    { id: '2fa', label: '2FA (TOTP)' },
    { id: 'audit', label: t('sec.tabAudit') },
  ];

  return (
    <div className="max-w-6xl space-y-5">
      <div className="px-1">
        <h1 className="text-3xl m3-display">{t('sec.title')}</h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('sec.subtitle')}
        </p>
      </div>

      {/* M3 Expressive Segmented Pill Tabs */}
      <div
        className="inline-flex flex-wrap gap-1 p-1.5 rounded-full"
        style={{ background: 'var(--md-surface-container)' }}
      >
        {tabs
          .filter((item) => !item.adminOnly || userRole === 'admin')
          .map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="px-4 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-all duration-200"
                style={
                  active
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-on-surface-variant)' }
                }
              >
                {item.label}
              </button>
            );
          })}
      </div>

      {tab === 'tokens' && userRole === 'admin' && (
        <div className="space-y-4 m3-enter">
          <div className="m3-card p-5 flex flex-wrap items-end gap-3">
            <div>
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('sec.defaultTags')}
              </label>
              <input
                value={tokenTags}
                onChange={(e) => setTokenTags(e.target.value)}
                className="m3-input px-3.5 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('sec.maxUses')}
              </label>
              <input
                type="number"
                min={1}
                value={tokenMaxUses}
                onChange={(e) => setTokenMaxUses(Number(e.target.value))}
                className="m3-input w-24 px-3.5 py-2 text-xs font-mono"
              />
            </div>
            <button
              onClick={handleCreateToken}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              {t('sec.generateToken')}
            </button>
          </div>

          <div className="m3-card overflow-hidden">
            <table className="w-full text-left text-xs font-mono">
              <thead
                className="text-[11px] uppercase"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <tr>
                  <th className="px-5 py-3 font-semibold">Token</th>
                  <th className="px-5 py-3 font-semibold">Uses</th>
                  <th className="px-5 py-3 font-semibold">Tags</th>
                  <th className="px-5 py-3 font-semibold text-right">{t('files.colAction')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {tokens.map((tok) => (
                  <tr key={tok.token} className="hover:bg-[var(--md-surface-low)] transition-colors">
                    <td className="px-5 py-3">{tok.token}</td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {tok.used_count} / {tok.max_uses}
                    </td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>
                      {tok.default_tags.join(', ') || '—'}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2">
                      <button
                        onClick={() =>
                          copy(
                            `curl -fsSL "${publicUrl}/install.sh?token=${tok.token}" | sudo bash`,
                            t('sec.installScript')
                          )
                        }
                        className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3" />
                        {t('sec.installScript')}
                      </button>
                      <button
                        onClick={async () => {
                          await api.deleteEnrollmentToken(tok.token);
                          refresh();
                        }}
                        className="m3-btn-danger p-2"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'apikeys' && userRole === 'admin' && (
        <div className="space-y-4 m3-enter">
          <div className="m3-card p-5 flex flex-wrap items-end gap-3">
            <div>
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('sec.keyName')}
              </label>
              <input
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="workstation-cli"
                className="m3-input px-3.5 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('sec.roleScope')}
              </label>
              <select
                value={keyRole}
                onChange={(e) => setKeyRole(e.target.value as Role)}
                className="m3-input px-3.5 py-2 text-xs font-mono"
              >
                <option value="viewer">viewer</option>
                <option value="operator">operator</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <button
              onClick={handleCreateApiKey}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              {t('sec.createKey')}
            </button>
          </div>

          {newlyCreatedApiKey && (
            <div
              className="rounded-[24px] p-5 space-y-2.5 m3-pop"
              style={{
                background: 'var(--md-online-container)',
                color: 'var(--md-online)',
              }}
            >
              <div className="text-xs font-bold">{t('sec.newKeyNotice')}</div>
              <div className="flex items-center gap-2">
                <code
                  className="flex-1 rounded-2xl px-4 py-2.5 text-xs font-mono"
                  style={{ background: 'var(--md-surface-card)', color: 'var(--md-on-surface)' }}
                >
                  {newlyCreatedApiKey}
                </code>
                <button
                  onClick={() => copy(newlyCreatedApiKey, 'API Key')}
                  className="m3-btn-filled px-4 py-2.5 text-xs"
                >
                  {t('common.copy')}
                </button>
              </div>
              <div className="text-[11px] font-mono opacity-85">
                export PARALLAX_API_KEY="{newlyCreatedApiKey}"
              </div>
            </div>
          )}

          <div className="m3-card overflow-hidden">
            <table className="w-full text-left text-xs font-mono">
              <thead
                className="text-[11px] uppercase"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <tr>
                  <th className="px-5 py-3 font-semibold">{t('files.colName')}</th>
                  <th className="px-5 py-3 font-semibold">Prefix</th>
                  <th className="px-5 py-3 font-semibold">{t('users.role')}</th>
                  <th className="px-5 py-3 font-semibold">Last used</th>
                  <th className="px-5 py-3 font-semibold text-right">{t('common.delete')}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {apiKeys.map((k) => (
                  <tr key={k.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                    <td className="px-5 py-3 font-semibold">{k.name}</td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {k.key_prefix}…
                    </td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>
                      {k.role}
                    </td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-muted)' }}>
                      {k.last_used_at ? new Date(k.last_used_at).toLocaleString() : t('common.never')}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <button
                        onClick={async () => {
                          await api.deleteApiKey(k.id);
                          refresh();
                        }}
                        className="m3-btn-danger p-2"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'alerts' && (
        <div className="space-y-4 m3-enter">
          {userRole === 'admin' && (
            <div className="m3-card p-5 flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Rule Name
                </label>
                <input value={alertName} onChange={(e) => setAlertName(e.target.value)} className="m3-input px-3 py-2 text-xs" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Metric
                </label>
                <select value={alertMetric} onChange={(e) => setAlertMetric(e.target.value)} className="m3-input px-3 py-2 text-xs font-mono">
                  <option value="offline">offline (secs)</option>
                  <option value="cpu">cpu (%)</option>
                  <option value="ram">ram (%)</option>
                  <option value="disk">disk (%)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Threshold
                </label>
                <input type="number" value={alertThreshold} onChange={(e) => setAlertThreshold(Number(e.target.value))} className="m3-input w-24 px-3 py-2 text-xs font-mono" />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Channel
                </label>
                <select value={alertWebhookType} onChange={(e) => setAlertWebhookType(e.target.value)} className="m3-input px-3 py-2 text-xs font-mono">
                  <option value="discord">Discord</option>
                  <option value="ntfy">Ntfy</option>
                  <option value="gotify">Gotify</option>
                  <option value="generic">Generic JSON</option>
                </select>
              </div>
              <div className="flex-1 min-w-[220px]">
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Webhook URL
                </label>
                <input value={alertWebhookUrl} onChange={(e) => setAlertWebhookUrl(e.target.value)} placeholder="https://ntfy.sh/parallax-alerts" className="m3-input w-full px-3 py-2 text-xs font-mono" />
              </div>
              <button
                onClick={async () => {
                  if (!alertWebhookUrl.trim()) return onToast('Enter webhook URL');
                  await api.createAlert({
                    name: alertName,
                    metric: alertMetric,
                    threshold: alertThreshold,
                    webhook_url: alertWebhookUrl,
                    webhook_type: alertWebhookType,
                  });
                  setAlertWebhookUrl('');
                  onToast('Alert rule created.');
                  refresh();
                }}
                className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Bell className="w-3.5 h-3.5" />
                Add Rule
              </button>
            </div>
          )}

          <div className="m3-card overflow-hidden">
            <table className="w-full text-left text-xs font-mono">
              <thead className="text-[11px] uppercase" style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface-variant)' }}>
                <tr>
                  <th className="px-5 py-3">Rule</th>
                  <th className="px-5 py-3">Condition</th>
                  <th className="px-5 py-3">Channel</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {alerts.map((r) => (
                  <tr key={r.id}>
                    <td className="px-5 py-3 font-semibold">{r.name}</td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>{r.metric} ≥ {r.threshold}</td>
                    <td className="px-5 py-3">{r.webhook_type}</td>
                    <td className="px-5 py-3 text-right space-x-2">
                      {userRole === 'admin' && (
                        <>
                          <button
                            onClick={async () => {
                              try {
                                await api.testAlert(r.id);
                                onToast('Test webhook sent!');
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : 'Test failed');
                              }
                            }}
                            className="m3-btn-tonal px-3 py-1 text-xs inline-flex items-center gap-1"
                          >
                            <Send className="w-3 h-3" />
                            Test
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteAlert(r.id);
                              refresh();
                            }}
                            className="m3-btn-danger p-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'ssh' && (
        <div className="space-y-4 m3-enter">
          {userRole === 'admin' && (
            <div className="m3-card p-5 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  value={sshName}
                  onChange={(e) => setSshName(e.target.value)}
                  placeholder="Key name (e.g. Julian Laptop)"
                  className="m3-input px-3.5 py-2 text-xs"
                />
                <input
                  value={sshPubKey}
                  onChange={(e) => setSshPubKey(e.target.value)}
                  placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA..."
                  className="md:col-span-2 m3-input px-3.5 py-2 text-xs font-mono"
                />
              </div>
              <button
                onClick={async () => {
                  try {
                    await api.createSshKey(sshName, sshPubKey);
                    setSshName('');
                    setSshPubKey('');
                    onToast('SSH key added to store.');
                    refresh();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Invalid SSH key');
                  }
                }}
                className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Key className="w-3.5 h-3.5" />
                Save SSH Public Key
              </button>
            </div>
          )}

          <div className="m3-card overflow-hidden">
            <table className="w-full text-left text-xs font-mono">
              <thead className="text-[11px] uppercase" style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface-variant)' }}>
                <tr>
                  <th className="px-5 py-3">Name</th>
                  <th className="px-5 py-3">Fingerprint</th>
                  <th className="px-5 py-3 text-right">Fleet Deployment ({onlineNodeIds.length} online)</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {sshKeys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-5 py-3 font-semibold">{k.name}</td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>{k.fingerprint}</td>
                    <td className="px-5 py-3 text-right space-x-2">
                      {userRole === 'admin' && (
                        <>
                          <button
                            disabled={onlineNodeIds.length === 0}
                            onClick={async () => {
                              await api.deploySshKey(k.id, onlineNodeIds, 'add');
                              onToast(`Pushed '${k.name}' to ${onlineNodeIds.length} online node(s).`);
                            }}
                            className="m3-btn-filled px-3 py-1 text-xs"
                          >
                            Push to Online
                          </button>
                          <button
                            disabled={onlineNodeIds.length === 0}
                            onClick={async () => {
                              await api.deploySshKey(k.id, onlineNodeIds, 'remove');
                              onToast(`Removed '${k.name}' from ${onlineNodeIds.length} online node(s).`);
                            }}
                            className="m3-btn-tonal px-3 py-1 text-xs"
                          >
                            Remove
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteSshKey(k.id);
                              refresh();
                            }}
                            className="m3-btn-danger p-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'updates' && userRole === 'admin' && (
        <div className="m3-card p-6 space-y-4 m3-enter">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <DownloadCloud className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              Fleet Agent Self-Update ({onlineNodeIds.length} online)
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
              Agents download the binary, verify SHA-256 integrity, replace the binary atomically, and restart via systemd.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input value={updVersion} onChange={(e) => setUpdVersion(e.target.value)} placeholder="Target version (e.g. 0.2.0)" className="m3-input px-3.5 py-2 text-xs font-mono" />
            <input value={updUrl} onChange={(e) => setUpdUrl(e.target.value)} placeholder="https://releases.../parallax-agent-linux-x86_64" className="md:col-span-2 m3-input px-3.5 py-2 text-xs font-mono" />
          </div>
          <input value={updSha} onChange={(e) => setUpdSha(e.target.value)} placeholder="Expected 64-char SHA-256 hex digest" className="m3-input w-full px-3.5 py-2 text-xs font-mono" />
          <button
            disabled={onlineNodeIds.length === 0 || !updUrl.trim() || updSha.trim().length !== 64}
            onClick={async () => {
              const res = await api.triggerAgentUpdate(onlineNodeIds, updUrl.trim(), updSha.trim(), updVersion.trim());
              onToast(`Dispatched update v${updVersion} to ${res.dispatched.length} agent(s).`);
            }}
            className="m3-btn-filled px-5 py-2.5 text-xs"
          >
            Roll Out Update to All Online Agents
          </button>
        </div>
      )}

      {tab === '2fa' && (
        <div className="m3-card p-6 max-w-xl space-y-4 m3-enter">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div
                className="w-10 h-10 rounded-2xl flex items-center justify-center"
                style={{
                  background: totpEnabled
                    ? 'var(--md-online-container)'
                    : 'var(--md-primary-container)',
                  color: totpEnabled ? 'var(--md-online)' : 'var(--md-on-primary-container)',
                }}
              >
                {totpEnabled ? <ShieldCheck className="w-5 h-5" /> : <QrCode className="w-5 h-5" />}
              </div>
              <div>
                <h2 className="text-base font-bold">Two-Factor Authentication (TOTP)</h2>
                <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {totpEnabled
                    ? '2FA is active on your account.'
                    : 'Protect your account with an Authenticator app (Aegis, Google Authenticator, 1Password).'}
                </p>
              </div>
            </div>
          </div>

          {!totpEnabled && !totpData && (
            <button
              onClick={async () => {
                try {
                  const res = await api.totpSetup();
                  setTotpData(res);
                } catch (err) {
                  onToast(err instanceof Error ? err.message : '2FA setup failed');
                }
              }}
              className="m3-btn-filled px-5 py-2.5 text-xs"
            >
              Generate QR Code
            </button>
          )}

          {!totpEnabled && totpData && (
            <div className="space-y-4 m3-pop">
              <div className="flex flex-wrap items-center gap-5">
                <img
                  src={`data:image/png;base64,${totpData.qr_base64}`}
                  alt="TOTP QR Code"
                  className="w-44 h-44 rounded-2xl bg-white p-2 border"
                  style={{ borderColor: 'var(--md-outline-variant)' }}
                />
                <div className="space-y-2 flex-1 min-w-[200px]">
                  <div className="text-xs font-semibold">Manual Base32 Secret:</div>
                  <code
                    className="block rounded-xl px-3 py-2 text-xs font-mono break-all"
                    style={{ background: 'var(--md-surface-low)' }}
                  >
                    {totpData.secret}
                  </code>
                  <p className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                    Scan the QR code and enter the 6-digit code below to activate 2FA.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  maxLength={6}
                  placeholder="123456"
                  className="m3-input w-40 px-4 py-2 text-center font-mono tracking-widest text-sm"
                />
                <button
                  onClick={async () => {
                    try {
                      await api.totpVerify(totpCode);
                      setTotpData(null);
                      setTotpCode('');
                      onToast('2FA enabled!');
                      onAuthRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Invalid code');
                    }
                  }}
                  className="m3-btn-filled px-5 py-2 text-xs"
                >
                  Verify & Enable
                </button>
              </div>
            </div>
          )}

          {totpEnabled && (
            <div className="space-y-3 pt-2">
              <div className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                Enter a current 6-digit code to disable 2FA:
              </div>
              <div className="flex items-center gap-2">
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  maxLength={6}
                  placeholder="123456"
                  className="m3-input w-40 px-4 py-2 text-center font-mono tracking-widest text-sm"
                />
                <button
                  onClick={async () => {
                    try {
                      await api.totpDisable(totpCode);
                      setTotpCode('');
                      onToast('2FA disabled.');
                      onAuthRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Invalid code');
                    }
                  }}
                  className="m3-btn-danger px-4 py-2 text-xs"
                >
                  Disable 2FA
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="m3-card overflow-hidden m3-enter">
          <table className="w-full text-left text-xs font-mono">
            <thead
              className="text-[11px] uppercase"
              style={{
                background: 'var(--md-surface-container)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <tr>
                <th className="px-5 py-3 font-semibold">{t('sec.colTime')}</th>
                <th className="px-5 py-3 font-semibold">{t('sec.colActor')}</th>
                <th className="px-5 py-3 font-semibold">{t('sec.colAction')}</th>
                <th className="px-5 py-3 font-semibold">{t('sec.colTarget')}</th>
                <th className="px-5 py-3 font-semibold">IP</th>
                <th className="px-5 py-3 font-semibold">{t('sec.colDetails')}</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
              {auditLogs.map((log) => (
                <tr key={log.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </td>
                  <td className="px-5 py-2.5 font-semibold">{log.actor_username}</td>
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-primary)' }}>
                    {log.action}
                  </td>
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {log.target}
                  </td>
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {log.ip_address ?? '—'}
                  </td>
                  <td
                    className="px-5 py-2.5 max-w-xs truncate"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    {log.details}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
