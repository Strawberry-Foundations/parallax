import { Copy, Network, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { ActiveTunnelInfo, NodeSummary, Role } from '../types';

interface TunnelsViewProps {
  tunnels: ActiveTunnelInfo[];
  nodes: NodeSummary[];
  userRole: Role;
  publicUrl: string;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

export function TunnelsView({
  tunnels,
  nodes,
  userRole,
  publicUrl,
  onRefresh,
  onToast,
}: TunnelsViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';

  function copyPreset(hostname: string, localPort: number, remoteHost: string, remotePort: number) {
    const cmd = `parallax --server ${publicUrl} tunnel ${hostname} ${localPort}:${remoteHost}:${remotePort}`;
    navigator.clipboard?.writeText(cmd);
    onToast(`${t('common.copied')}: ${cmd}`);
  }

  const allPresets = nodes.flatMap((n) =>
    (n.tunnel_presets ?? []).map((p) => ({
      node: n,
      preset: p,
    }))
  );

  return (
    <div className="max-w-6xl space-y-5">
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">{t('nav.tunnels')}</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? 'Live-Übersicht aller aktuell offenen Yamux-Port-Forwards über die gesamte Flotte sowie gespeicherte Node-Presets.'
              : 'Live overview of all active Yamux port forwards across the fleet and saved node presets.'}
          </p>
        </div>
        <button
          onClick={onRefresh}
          className="m3-btn-tonal px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          {t('common.refresh')}
        </button>
      </div>

      {/* Active Tunnels Table */}
      <div className="m3-card overflow-hidden">
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--md-outline-variant)' }}
        >
          <div className="text-sm font-bold flex items-center gap-2">
            <Network className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            {isDe ? 'Aktive Port-Forwards' : 'Active Port Forwards'} ({tunnels.length})
          </div>
        </div>
        <table className="w-full text-left text-xs font-mono">
          <thead
            className="text-[11px] uppercase"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            <tr>
              <th className="px-5 py-3 font-semibold">{isDe ? 'Gerät' : 'Device'}</th>
              <th className="px-5 py-3 font-semibold">
                {isDe ? 'Ziel (Remote)' : 'Remote Target'}
              </th>
              <th className="px-5 py-3 font-semibold">{isDe ? 'Benutzer' : 'User'}</th>
              <th className="px-5 py-3 font-semibold">Client IP</th>
              <th className="px-5 py-3 font-semibold">
                {isDe ? 'Geöffnet seit' : 'Opened at'}
              </th>
              <th className="px-5 py-3 font-semibold text-right">
                {isDe ? 'Aktion' : 'Action'}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {tunnels.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-5 py-10 text-center font-sans"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  {isDe
                    ? 'Aktuell sind keine Port-Forwards geöffnet. Starte einen Tunnel über die CLI (z. B. '
                    : 'No active port forwards right now. Open a tunnel using the CLI (e.g. '}
                  <code
                    className="font-mono px-1.5 py-0.5 rounded"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    parallax tunnel &lt;host&gt; 9000:127.0.0.1:9000
                  </code>
                  ).
                </td>
              </tr>
            ) : (
              tunnels.map((tun) => (
                <tr key={tun.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-5 py-3 font-semibold">{tun.hostname}</td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>
                    {tun.target_host}:{tun.target_port}
                  </td>
                  <td className="px-5 py-3">{tun.username}</td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {tun.client_ip}
                  </td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {new Date(tun.started_at).toLocaleTimeString()}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {userRole !== 'viewer' && (
                      <button
                        onClick={async () => {
                          try {
                            await api.closeActiveTunnel(tun.id);
                            onToast(
                              isDe
                                ? `Tunnel zu ${tun.hostname}:${tun.target_port} geschlossen.`
                                : `Closed tunnel to ${tun.hostname}:${tun.target_port}.`
                            );
                            onRefresh();
                          } catch (err) {
                            onToast(
                              err instanceof Error
                                ? err.message
                                : isDe
                                  ? 'Fehler beim Schließen'
                                  : 'Failed to close tunnel'
                            );
                          }
                        }}
                        className="m3-btn-danger px-3 py-1.5 text-xs inline-flex items-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        {isDe ? 'Tunnel schließen' : 'Close tunnel'}
                      </button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Saved Presets across Fleet */}
      <div className="m3-card p-5 space-y-3">
        <h2 className="text-sm font-bold">
          {isDe ? 'Gespeicherte Tunnel-Presets' : 'Saved Tunnel Presets'} ({allPresets.length})
        </h2>
        {allPresets.length === 0 ? (
          <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
            {isDe
              ? 'Lege in der Geräte-Detailansicht Favoriten wie Portainer (:9000) oder Home Assistant (:8123) an, um sie hier mit einem Klick zu kopieren.'
              : 'Add favorite presets like Portainer (:9000) or Home Assistant (:8123) in a device overview to copy them here in one click.'}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {allPresets.map(({ node, preset }) => (
              <div
                key={`${node.id}-${preset.id}`}
                className="p-3.5 rounded-2xl flex items-center justify-between gap-2"
                style={{ background: 'var(--md-surface-low)' }}
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate">
                    {preset.name}{' '}
                    <span className="font-mono font-normal opacity-60">· {node.hostname}</span>
                  </div>
                  <div
                    className="text-[11px] font-mono mt-0.5"
                    style={{ color: 'var(--md-primary)' }}
                  >
                    :{preset.local_port} → {preset.remote_host}:{preset.remote_port}
                  </div>
                </div>
                <button
                  onClick={() =>
                    copyPreset(
                      node.hostname,
                      preset.local_port,
                      preset.remote_host,
                      preset.remote_port
                    )
                  }
                  className="m3-btn-tonal p-2 shrink-0"
                  title={isDe ? 'CLI-Befehl kopieren' : 'Copy CLI command'}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
