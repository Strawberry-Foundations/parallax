import { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  DownloadCloud,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { NodeSummary, Role } from '../types';

interface UpdatesViewProps {
  nodes: NodeSummary[];
  serverVersion: string;
  userRole: Role;
  canManage?: boolean;
  onToast: (msg: string) => void;
}

function normVer(v?: string | null): string {
  return (v ?? '').trim().replace(/^v/i, '');
}

export function UpdatesView({
  nodes,
  serverVersion,
  userRole,
  canManage,
  onToast,
}: UpdatesViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';
  const canUpdate = canManage ?? userRole === 'admin';

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [dispatching, setDispatching] = useState(false);
  const [updatingNodeId, setUpdatingNodeId] = useState<string | null>(null);

  // Collapsible advanced manual rollout
  const [showManual, setShowManual] = useState(false);
  const [updVersion, setUpdVersion] = useState(serverVersion || '0.1.0');
  const [updUrl, setUpdUrl] = useState('');
  const [updSha, setUpdSha] = useState('');

  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const outdatedNodes = onlineNodes.filter((n) => {
    const target = normVer(n.available_agent_version || serverVersion);
    const current = normVer(n.agent_version);
    return Boolean(target && current && current !== target);
  });
  const updatableOutdated = outdatedNodes.filter((n) => Boolean(n.available_agent_version));
  const updatableOnline = onlineNodes.filter((n) => Boolean(n.available_agent_version));

  function toggleNode(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function runHostedRollout(targetIds: string[], singleId?: string) {
    if (targetIds.length === 0) {
      return onToast(isDe ? 'Keine Online-Geräte ausgewählt.' : 'No online devices selected.');
    }
    setDispatching(true);
    if (singleId) setUpdatingNodeId(singleId);
    try {
      const res = await api.triggerAgentUpdate(targetIds);
      const verLabel = res.target_version ? ` v${res.target_version}` : '';
      if (res.dispatched.length > 0) {
        onToast(
          isDe
            ? `Agent-Update${verLabel} an ${res.dispatched.length} Gerät(e) gesendet — Neustart mit Rollback-Schutz läuft.`
            : `Dispatched agent update${verLabel} to ${res.dispatched.length} device(s) — restarting with rollback protection.`
        );
      } else if (res.missing_binary && res.missing_binary.length > 0) {
        onToast(
          isDe
            ? `Kein passendes Binary im Release-Store für: ${res.missing_binary.join(', ')}. Bitte zuerst oben hochladen oder GitHub-Sync starten.`
            : `No hosted binary in Release Store for: ${res.missing_binary.join(', ')}. Upload a binary or run GitHub Sync above first.`
        );
      } else {
        onToast(
          isDe
            ? 'Kein Update gesendet (Gerät offline oder kein Zugriff).'
            : 'No update dispatched (device offline or access denied).'
        );
      }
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
      setUpdatingNodeId(null);
    }
  }

  async function runManualRollout(targetIds: string[]) {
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
          ? `Manuelles Update v${updVersion} an ${res.dispatched.length} Agent(s) gesendet.`
          : `Dispatched manual update v${updVersion} to ${res.dispatched.length} agent(s).`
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
          <h2 className="text-xl m3-display">
            {isDe ? 'Flotten-Update (1-Klick Rollout)' : 'Fleet Update (1-Click Rollout)'}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe ? 'Server-Version:' : 'Server version:'}{' '}
            <code className="font-mono font-bold" style={{ color: 'var(--md-primary)' }}>
              v{serverVersion}
            </code>{' '}
            ·{' '}
            {isDe
              ? 'Wählt automatisch das passende Binary pro OS/Arch aus dem Release-Store inkl. SHA-256 & Rollback.'
              : 'Automatically selects the matching binary per OS/arch from the Release Store with SHA-256 & rollback.'}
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

      {/* 1-Click Hosted Rollout Controls */}
      {canUpdate && (
        <div className="m3-card p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              {updatableOutdated.length > 0 && (
                <button
                  disabled={dispatching}
                  onClick={() => runHostedRollout(updatableOutdated.map((n) => n.id))}
                  className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
                >
                  <DownloadCloud className="w-3.5 h-3.5" />
                  {isDe
                    ? `Alle veralteten Agents updaten (${updatableOutdated.length})`
                    : `Update all outdated agents (${updatableOutdated.length})`}
                </button>
              )}
              <button
                disabled={dispatching || selectedIds.length === 0}
                onClick={() => runHostedRollout(selectedIds)}
                className={
                  updatableOutdated.length > 0
                    ? 'm3-btn-tonal px-4 py-2 text-xs inline-flex items-center gap-1.5'
                    : 'm3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5'
                }
              >
                <RefreshCw className={`w-3.5 h-3.5 ${dispatching ? 'animate-spin' : ''}`} />
                {isDe ? 'Ausgewählte updaten' : 'Update selected'} ({selectedIds.length})
              </button>
              <button
                disabled={dispatching || updatableOnline.length === 0}
                onClick={() => runHostedRollout(updatableOnline.map((n) => n.id))}
                className="m3-btn-outlined px-4 py-2 text-xs"
              >
                {isDe ? 'Alle Online-Agents neu ausrollen' : 'Roll out to all online'} (
                {updatableOnline.length})
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowManual((v) => !v)}
              className="text-xs font-semibold inline-flex items-center gap-1 cursor-pointer hover:underline"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Erweitert (Manuelle URL)' : 'Advanced (Manual URL)'}
              {showManual ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {updatableOnline.length === 0 && onlineNodes.length > 0 && (
            <p className="text-xs" style={{ color: 'var(--md-warn)' }}>
              {isDe
                ? 'Hinweis: Im lokalen Release-Store oben ist noch kein Binary für die Plattformen deiner Online-Agents gespeichert. Klicke oben auf „Nach Releases suchen“ oder lade ein Binary hoch.'
                : 'Note: No hosted binary in the Release Store above matches your online agents yet. Click "Sync Releases" or upload a binary above.'}
            </p>
          )}

          {showManual && (
            <div
              className="pt-3.5 border-t space-y-3"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="text-xs font-bold">
                {isDe
                  ? 'Manuelles Update via benutzerdefinierter URL & SHA-256'
                  : 'Manual update via custom URL & SHA-256'}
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
                  placeholder="https://releases.../parallax-agent-linux-x86_64"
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
              <button
                disabled={
                  dispatching ||
                  selectedIds.length === 0 ||
                  !updUrl.trim() ||
                  updSha.trim().length !== 64
                }
                onClick={() => runManualRollout(selectedIds)}
                className="m3-btn-tonal px-4 py-2 text-xs"
              >
                {isDe ? 'Manuelles Update an Auswahl senden' : 'Send manual update to selected'} (
                {selectedIds.length})
              </button>
            </div>
          )}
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
              {canUpdate && (
                <th className="px-4 py-3 font-semibold text-right">
                  {isDe ? 'Aktion' : 'Action'}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {nodes.map((n) => {
              const targetVer = normVer(n.available_agent_version || serverVersion);
              const currentVer = normVer(n.agent_version);
              const hasHosted = Boolean(n.available_agent_version);
              const outdated = Boolean(targetVer && currentVer && currentVer !== targetVer);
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
                    {currentVer ? `v${currentVer}` : '—'}
                    {hasHosted && outdated && (
                      <span className="ml-1.5 font-bold" style={{ color: 'var(--md-primary)' }}>
                        → v{normVer(n.available_agent_version)}
                      </span>
                    )}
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
                    ) : outdated && hasHosted ? (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                        style={{
                          background: 'var(--md-warn-container)',
                          color: 'var(--md-warn)',
                        }}
                      >
                        {isDe
                          ? `UPDATE VERFÜGBAR (v${normVer(n.available_agent_version)})`
                          : `UPDATE AVAILABLE (v${normVer(n.available_agent_version)})`}
                      </span>
                    ) : outdated && !hasHosted ? (
                      <span
                        className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                        style={{
                          background: 'var(--md-surface-container)',
                          color: 'var(--md-on-surface-muted)',
                        }}
                      >
                        {isDe ? 'KEIN BINARY GEHOSTET' : 'NO BINARY HOSTED'}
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
                  {canUpdate && (
                    <td className="px-4 py-3 text-right">
                      {online && hasHosted ? (
                        <button
                          disabled={dispatching}
                          onClick={() => runHostedRollout([n.id], n.id)}
                          className={
                            outdated
                              ? 'm3-btn-filled px-3 py-1 text-[11px] inline-flex items-center gap-1'
                              : 'm3-btn-tonal px-3 py-1 text-[11px] inline-flex items-center gap-1'
                          }
                        >
                          <DownloadCloud className="w-3 h-3" />
                          {updatingNodeId === n.id
                            ? isDe
                              ? 'Läuft…'
                              : 'Updating…'
                            : outdated
                              ? isDe
                                ? 'Updaten'
                                : 'Update'
                              : isDe
                                ? 'Neu installieren'
                                : 'Reinstall'}
                        </button>
                      ) : (
                        <span className="opacity-40">—</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
