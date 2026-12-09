import { useEffect, useMemo, useState } from 'react';
import {
  Box,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { ContainerInfo, NodeSummary, Role } from '../types';

interface ContainersViewProps {
  node: NodeSummary | null;
  userRole: Role;
  onExecInDrawer: (node: NodeSummary, command: string) => void;
  onToast: (msg: string) => void;
}

export function ContainersView({
  node,
  userRole,
  onExecInDrawer,
  onToast,
}: ContainersViewProps) {
  const [runtime, setRuntime] = useState<string | null>(null);
  const [containers, setContainers] = useState<ContainerInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [logsTarget, setLogsTarget] = useState<ContainerInfo | null>(null);
  const [logLines, setLogLines] = useState<string[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  async function refresh() {
    if (!node || node.status !== 'online') return;
    setLoading(true);
    try {
      const res = await api.listNodeContainers(node.id);
      setRuntime(res.runtime);
      setContainers(res.containers);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Container konnten nicht geladen werden');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setLogsTarget(null);
    setLogLines([]);
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.status]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return containers;
    return containers.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.state.toLowerCase().includes(q) ||
        c.ports.toLowerCase().includes(q)
    );
  }, [containers, search]);

  async function doAction(c: ContainerInfo, action: 'start' | 'stop' | 'restart') {
    if (!node) return;
    setBusyId(c.id);
    try {
      const res = await api.nodeContainerAction(node.id, c.id, action);
      onToast(res.message);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Container ${action} fehlgeschlagen`);
    } finally {
      setBusyId(null);
    }
  }

  async function openLogs(c: ContainerInfo) {
    if (!node) return;
    setLogsTarget(c);
    setLoadingLogs(true);
    try {
      const res = await api.fetchNodeContainerLogs(node.id, c.id, 150);
      setLogLines(res.lines);
    } catch (err) {
      setLogLines([err instanceof Error ? err.message : 'Logs konnten nicht geladen werden']);
    } finally {
      setLoadingLogs(false);
    }
  }

  if (!node || node.status !== 'online') {
    return (
      <div className="m3-card p-10 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
        Gerät ist offline. Docker/Podman-Container können nur bei verbundenen Hosts verwaltet werden.
      </div>
    );
  }

  const runningCount = containers.filter((c) => c.state === 'running').length;

  return (
    <div className="max-w-7xl space-y-4">
      <div className="m3-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-sm font-bold">
            <Box className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            Container ({runningCount}/{containers.length} aktiv)
          </div>
          {runtime && (
            <span
              className="text-[10px] font-mono font-bold uppercase px-2.5 py-0.5 rounded-full"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              {runtime}
            </span>
          )}
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-2.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, Image oder Port…"
              className="m3-input pl-8 pr-3 py-1.5 text-xs w-56 rounded-full!"
            />
          </div>
        </div>

        <button
          onClick={refresh}
          disabled={loading}
          className="m3-btn-tonal px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Aktualisieren
        </button>
      </div>

      {!runtime && !loading ? (
        <div className="m3-card p-10 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
          Auf diesem Host wurde weder Docker noch Podman gefunden (oder der Agent hat keinen Zugriff auf den Socket).
        </div>
      ) : (
        <div className="m3-card overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead
              className="text-[10px] uppercase"
              style={{
                background: 'var(--md-surface-container)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <tr>
                <th className="px-4 py-3 font-semibold">Container</th>
                <th className="px-4 py-3 font-semibold">Image</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">CPU / RAM</th>
                <th className="px-4 py-3 font-semibold">Ports</th>
                <th className="px-4 py-3 font-semibold text-right">Aktionen</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
              {filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-4 py-8 text-center font-sans"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    Keine Container gefunden.
                  </td>
                </tr>
              ) : (
                filtered.map((c) => {
                  const isRunning = c.state === 'running';
                  return (
                    <tr key={c.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                      <td className="px-4 py-2.5">
                        <div className="font-bold font-sans text-xs">{c.name}</div>
                        <div className="text-[10px] opacity-60">{c.id}</div>
                      </td>
                      <td
                        className="px-4 py-2.5 max-w-[200px] truncate text-[11px]"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                        title={c.image}
                      >
                        {c.image}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                          style={
                            isRunning
                              ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                              : {
                                  background: 'var(--md-surface-container)',
                                  color: 'var(--md-on-surface-muted)',
                                }
                          }
                        >
                          {c.state}
                        </span>
                        <div className="text-[10px] opacity-65 mt-0.5">{c.status}</div>
                      </td>
                      <td className="px-4 py-2.5 text-[11px] whitespace-nowrap tabular-nums">
                        {isRunning ? `${c.cpu_percent} · ${c.mem_usage}` : '—'}
                      </td>
                      <td
                        className="px-4 py-2.5 max-w-[180px] truncate text-[10px]"
                        style={{ color: 'var(--md-primary)' }}
                        title={c.ports}
                      >
                        {c.ports || '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                        <button
                          onClick={() => openLogs(c)}
                          className="m3-btn-tonal p-1.5"
                          title="Container-Logs anzeigen"
                        >
                          <ScrollText className="w-3.5 h-3.5" />
                        </button>
                        {userRole !== 'viewer' && (
                          <>
                            {isRunning && (
                              <button
                                onClick={() =>
                                  onExecInDrawer(node, `${c.runtime} exec -it ${c.name} sh`)
                                }
                                className="m3-btn-filled p-1.5"
                                title="Shell im Container (Exec im Bottom-Drawer)"
                              >
                                <Terminal className="w-3.5 h-3.5" />
                              </button>
                            )}
                            {!isRunning ? (
                              <button
                                disabled={busyId === c.id}
                                onClick={() => doAction(c, 'start')}
                                className="m3-btn-tonal p-1.5"
                                title="Starten"
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <>
                                <button
                                  disabled={busyId === c.id}
                                  onClick={() => doAction(c, 'restart')}
                                  className="m3-btn-tonal p-1.5"
                                  title="Neu starten"
                                >
                                  <RotateCw className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  disabled={busyId === c.id}
                                  onClick={() => doAction(c, 'stop')}
                                  className="m3-btn-danger p-1.5"
                                  title="Stoppen"
                                >
                                  <Square className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Live Container Logs Viewer */}
      {logsTarget && (
        <div className="m3-card p-5 space-y-3 m3-pop">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold font-mono flex items-center gap-2">
              <ScrollText className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              Logs: {logsTarget.name} ({logsTarget.id})
            </div>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => openLogs(logsTarget)}
                disabled={loadingLogs}
                className="m3-btn-tonal p-1.5"
                title="Logs neu laden"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingLogs ? 'animate-spin' : ''}`} />
              </button>
              <button
                onClick={() => setLogsTarget(null)}
                className="m3-btn-tonal p-1.5"
                title="Schließen"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <pre
            className="max-h-80 overflow-y-auto rounded-2xl p-4 text-[11px] font-mono whitespace-pre-wrap break-all"
            style={{
              background: 'var(--md-surface-low)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            {logLines.join('\n') || 'Keine Log-Ausgaben.'}
          </pre>
        </div>
      )}
    </div>
  );
}
