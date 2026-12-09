import { useState } from 'react';
import { CheckCircle2, DownloadCloud, AlertCircle } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { NodeSummary, Role } from '../types';

interface UpdatesViewProps {
  nodes: NodeSummary[];
  serverVersion: string;
  userRole: Role;
  onToast: (msg: string) => void;
}

export function UpdatesView({
  nodes,
  serverVersion,
  userRole,
  onToast,
}: UpdatesViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [updVersion, setUpdVersion] = useState(serverVersion || '0.1.0');
  const [updUrl, setUpdUrl] = useState('');
  const [updSha, setUpdSha] = useState('');
  const [dispatching, setDispatching] = useState(false);

  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const outdatedNodes = onlineNodes.filter(
    (n) => n.agent_version && n.agent_version !== serverVersion
  );

  function toggleNode(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function runRollout(targetIds: string[]) {
    if (targetIds.length === 0) {
      return onToast(isDe ? 'Keine Online-Geräte ausgewählt.' : 'No online devices selected.');
    }
    if (!updUrl.trim() || updSha.trim().length !== 64) {
      return onToast(
        isDe
          ? 'Bitte gültige Download-URL und 64-stelligen SHA-256 Hash angeben.'
          : 'Please provide a valid download URL and 64-char SHA-256 hash.'
      );
    }
    setDispatching(true);
    try {
      const res = await api.triggerAgentUpdate(
        targetIds,
        updUrl.trim(),
        updSha.trim(),
        updVersion.trim()
      );
      onToast(
        isDe
          ? `Update v${updVersion} an ${res.dispatched.length} Agent(s) gesendet.`
          : `Dispatched update v${updVersion} to ${res.dispatched.length} agent(s).`
      );
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : isDe
            ? 'Update-Rollout fehlgeschlagen'
            : 'Update rollout failed'
      );
    } finally {
      setDispatching(false);
    }
  }

  return (
    <div className="max-w-6xl space-y-5">
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">
            {isDe ? 'Agent-Releases & Updates' : 'Agent Releases & Updates'}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe ? 'Server-Version:' : 'Server version:'}{' '}
            <code className="font-mono font-bold" style={{ color: 'var(--md-primary)' }}>
              v{serverVersion}
            </code>{' '}
            ·{' '}
            {isDe
              ? 'Signierte SHA-256 Self-Updates mit automatischem Watchdog-Rollback.'
              : 'SHA-256 verified self-updates with automatic watchdog rollback.'}
          </p>
        </div>
        <span
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full"
          style={
            outdatedNodes.length > 0
              ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
              : { background: 'var(--md-online-container)', color: 'var(--md-online)' }
          }
        >
          {outdatedNodes.length > 0 ? (
            <>
              <AlertCircle className="w-3.5 h-3.5" />
              {outdatedNodes.length} {isDe ? 'Agent(s) veraltet' : 'agent(s) outdated'}
            </>
          ) : (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isDe ? 'Alle Online-Agents aktuell' : 'All online agents up to date'}
            </>
          )}
        </span>
      </div>

      {/* Rollout Form */}
      {userRole === 'admin' && (
        <div className="m3-card p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold">
            <DownloadCloud className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            {isDe ? 'Self-Update Rollout konfigurieren' : 'Configure Self-Update Rollout'}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              value={updVersion}
              onChange={(e) => setUpdVersion(e.target.value)}
              placeholder={isDe ? 'Zielversion (z. B. 0.2.0)' : 'Target version (e.g. 0.2.0)'}
              className="m3-input px-3.5 py-2 text-xs font-mono"
            />
            <input
              value={updUrl}
              onChange={(e) => setUpdUrl(e.target.value)}
              placeholder="https://releases.../parallax-agent-x86_64-unknown-linux-musl"
              className="md:col-span-2 m3-input px-3.5 py-2 text-xs font-mono"
            />
          </div>
          <input
            value={updSha}
            onChange={(e) => setUpdSha(e.target.value)}
            placeholder={
              isDe
                ? 'Erwarteter 64-Zeichen SHA-256 Hex-Digest'
                : 'Expected 64-character SHA-256 hex digest'
            }
            className="m3-input w-full px-3.5 py-2 text-xs font-mono"
          />
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              disabled={
                dispatching ||
                selectedIds.length === 0 ||
                !updUrl.trim() ||
                updSha.trim().length !== 64
              }
              onClick={() => runRollout(selectedIds)}
              className="m3-btn-filled px-4 py-2 text-xs"
            >
              {isDe ? 'Ausgewählte updaten' : 'Update selected'} ({selectedIds.length})
            </button>
            {outdatedNodes.length > 0 && (
              <button
                disabled={dispatching || !updUrl.trim() || updSha.trim().length !== 64}
                onClick={() => runRollout(outdatedNodes.map((n) => n.id))}
                className="m3-btn-tonal px-4 py-2 text-xs"
              >
                {isDe ? 'Alle veralteten updaten' : 'Update all outdated'} ({outdatedNodes.length})
              </button>
            )}
            <button
              disabled={
                dispatching ||
                onlineNodes.length === 0 ||
                !updUrl.trim() ||
                updSha.trim().length !== 64
              }
              onClick={() => runRollout(onlineNodes.map((n) => n.id))}
              className="m3-btn-outlined px-4 py-2 text-xs"
            >
              {isDe ? 'Alle Online-Agents' : 'All online agents'} ({onlineNodes.length})
            </button>
          </div>
        </div>
      )}

      {/* Agent Version Matrix */}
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
              <th className="px-4 py-3 w-10">
                <input
                  type="checkbox"
                  checked={onlineNodes.length > 0 && selectedIds.length === onlineNodes.length}
                  onChange={(e) =>
                    setSelectedIds(e.target.checked ? onlineNodes.map((n) => n.id) : [])
                  }
                />
              </th>
              <th className="px-4 py-3 font-semibold">{isDe ? 'Gerät' : 'Device'}</th>
              <th className="px-4 py-3 font-semibold">
                {isDe ? 'Architektur / OS' : 'Architecture / OS'}
              </th>
              <th className="px-4 py-3 font-semibold">
                {isDe ? 'Agent-Version' : 'Agent Version'}
              </th>
              <th className="px-4 py-3 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {nodes.map((n) => {
              const outdated = n.agent_version && n.agent_version !== serverVersion;
              const online = n.status === 'online';
              return (
                <tr key={n.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-4 py-3">
                    <input
                      type="checkbox"
                      disabled={!online}
                      checked={selectedIds.includes(n.id)}
                      onChange={() => toggleNode(n.id)}
                    />
                  </td>
                  <td className="px-4 py-3 font-semibold">{n.hostname}</td>
                  <td className="px-4 py-3" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {n.arch} · {n.os_info}
                  </td>
                  <td className="px-4 py-3">
                    {n.agent_version ? `v${n.agent_version}` : '—'}
                  </td>
                  <td className="px-4 py-3">
                    {!online ? (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                        style={{
                          background: 'var(--md-surface-container)',
                          color: 'var(--md-on-surface-muted)',
                        }}
                      >
                        OFFLINE
                      </span>
                    ) : outdated ? (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                        style={{
                          background: 'var(--md-warn-container)',
                          color: 'var(--md-warn)',
                        }}
                      >
                        {isDe
                          ? `UPDATE VERFÜGBAR (v${serverVersion})`
                          : `UPDATE AVAILABLE (v${serverVersion})`}
                      </span>
                    ) : (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                        style={{
                          background: 'var(--md-online-container)',
                          color: 'var(--md-online)',
                        }}
                      >
                        {isDe ? 'AKTUELL' : 'UP TO DATE'}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
