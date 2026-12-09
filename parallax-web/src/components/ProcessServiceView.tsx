import { useEffect, useMemo, useState } from 'react';
import {
  Cog,
  Cpu,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Skull,
  Square,
  XOctagon,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type { NodeSummary, ProcessInfo, Role, SystemdUnitInfo } from '../types';

interface ProcessServiceViewProps {
  node: NodeSummary | null;
  userRole: Role;
  onToast: (msg: string) => void;
}

export function ProcessServiceView({ node, userRole, onToast }: ProcessServiceViewProps) {
  const [subTab, setSubTab] = useState<'processes' | 'services'>('processes');
  const [processes, setProcesses] = useState<ProcessInfo[]>([]);
  const [services, setServices] = useState<SystemdUnitInfo[]>([]);
  const [systemdAvailable, setSystemdAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [search, setSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  async function refresh() {
    if (!node || node.status !== 'online') return;
    setLoading(true);
    try {
      const res = await api.fetchNodeProcesses(node.id, 100);
      setProcesses(res.processes);
      setServices(res.services);
      setSystemdAvailable(res.systemd_available);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler beim Laden der Prozesse/Services');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.status]);

  useEffect(() => {
    if (!autoRefresh || !node || node.status !== 'online') return;
    const id = window.setInterval(refresh, 5000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, node?.id, node?.status]);

  const filteredProcesses = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return processes;
    return processes.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.cmd.toLowerCase().includes(q) ||
        String(p.pid).includes(q)
    );
  }, [processes, search]);

  const filteredServices = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.active_state.toLowerCase().includes(q)
    );
  }, [services, search]);

  if (!node || node.status !== 'online') {
    return (
      <div className="m3-card p-10 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
        Gerät ist offline. Prozesse & Services können nur bei verbundenen Geräten abgerufen werden.
      </div>
    );
  }

  async function handleKill(pid: number, name: string, force: boolean) {
    if (!node) return;
    if (!confirm(`Prozess ${name} (PID ${pid}) wirklich mit ${force ? 'SIGKILL' : 'SIGTERM'} beenden?`)) {
      return;
    }
    setBusyKey(`pid-${pid}`);
    try {
      const res = await api.killNodeProcess(node.id, pid, force);
      onToast(res.message);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Kill fehlgeschlagen');
    } finally {
      setBusyKey(null);
    }
  }

  async function handleServiceAction(
    unit: string,
    action: 'start' | 'stop' | 'restart'
  ) {
    if (!node) return;
    setBusyKey(`svc-${unit}`);
    try {
      const res = await api.nodeServiceAction(node.id, unit, action);
      onToast(res.message);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : `Service ${action} fehlgeschlagen`);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="max-w-7xl space-y-4">
      {/* Toolbar */}
      <div className="m3-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex p-1 rounded-full gap-1"
            style={{ background: 'var(--md-surface-container)' }}
          >
            <button
              onClick={() => setSubTab('processes')}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
              style={
                subTab === 'processes'
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { color: 'var(--md-on-surface-variant)' }
              }
            >
              <Cpu className="w-3.5 h-3.5" />
              Prozesse ({processes.length})
            </button>
            <button
              onClick={() => setSubTab('services')}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
              style={
                subTab === 'services'
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { color: 'var(--md-on-surface-variant)' }
              }
            >
              <Cog className="w-3.5 h-3.5" />
              systemd-Services ({services.length})
            </button>
          </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-2.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={subTab === 'processes' ? 'PID, Name oder Befehl…' : 'Service oder Status…'}
              className="m3-input pl-8 pr-3 py-1.5 text-xs w-56 rounded-full!"
            />
          </div>
        </div>

        <div className="flex items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer select-none px-2">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            Auto (5s)
          </label>
          <button
            onClick={refresh}
            disabled={loading}
            className="m3-btn-tonal px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Aktualisieren
          </button>
        </div>
      </div>

      {/* Processes Table */}
      {subTab === 'processes' && (
        <div className="m3-card overflow-x-auto m3-enter">
          <table className="w-full text-left text-xs font-mono">
            <thead
              className="text-[10px] uppercase"
              style={{
                background: 'var(--md-surface-container)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <tr>
                <th className="px-4 py-3 font-semibold">PID</th>
                <th className="px-4 py-3 font-semibold">Name</th>
                <th className="px-4 py-3 font-semibold">CPU %</th>
                <th className="px-4 py-3 font-semibold">RAM</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Befehl</th>
                <th className="px-4 py-3 font-semibold text-right">Aktion</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
              {filteredProcesses.map((p) => (
                <tr key={p.pid} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-4 py-2.5 opacity-75">{p.pid}</td>
                  <td className="px-4 py-2.5 font-semibold">{p.name}</td>
                  <td
                    className="px-4 py-2.5 tabular-nums font-semibold"
                    style={{
                      color:
                        p.cpu_percent >= 50 ? 'var(--md-offline)' : 'var(--md-primary)',
                    }}
                  >
                    {p.cpu_percent.toFixed(1)}%
                  </td>
                  <td className="px-4 py-2.5 tabular-nums">{formatBytes(p.memory_bytes)}</td>
                  <td className="px-4 py-2.5 text-[11px] opacity-75">{p.status}</td>
                  <td
                    className="px-4 py-2.5 max-w-md truncate text-[11px]"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                    title={p.cmd}
                  >
                    {p.cmd || p.name}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                    {userRole !== 'viewer' && (
                      <>
                        <button
                          disabled={busyKey === `pid-${p.pid}`}
                          onClick={() => handleKill(p.pid, p.name, false)}
                          className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                          title="SIGTERM senden"
                        >
                          <XOctagon className="w-3 h-3" />
                          Kill
                        </button>
                        <button
                          disabled={busyKey === `pid-${p.pid}`}
                          onClick={() => handleKill(p.pid, p.name, true)}
                          className="m3-btn-danger p-1.5"
                          title="SIGKILL erzwingen (-9)"
                        >
                          <Skull className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Systemd Services Table */}
      {subTab === 'services' && (
        <div className="m3-card overflow-x-auto m3-enter">
          {!systemdAvailable ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              systemd (`systemctl`) ist auf diesem Host nicht verfügbar.
            </div>
          ) : (
            <table className="w-full text-left text-xs font-mono">
              <thead
                className="text-[10px] uppercase"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <tr>
                  <th className="px-4 py-3 font-semibold">Unit</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Beschreibung</th>
                  <th className="px-4 py-3 font-semibold text-right">Steuerung</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {filteredServices.map((s) => {
                  const isActive = s.active_state === 'active';
                  const isFailed = s.active_state === 'failed';
                  return (
                    <tr key={s.name} className="hover:bg-[var(--md-surface-low)] transition-colors">
                      <td className="px-4 py-2.5 font-semibold">{s.name}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                          style={
                            isActive
                              ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                              : isFailed
                                ? { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                                : {
                                    background: 'var(--md-surface-container)',
                                    color: 'var(--md-on-surface-muted)',
                                  }
                          }
                        >
                          {s.active_state} ({s.sub_state})
                        </span>
                      </td>
                      <td
                        className="px-4 py-2.5 font-sans text-xs max-w-md truncate"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        {s.description}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                        {userRole !== 'viewer' && (
                          <>
                            {!isActive && (
                              <button
                                disabled={busyKey === `svc-${s.name}`}
                                onClick={() => handleServiceAction(s.name, 'start')}
                                className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                              >
                                <Play className="w-3 h-3" />
                                Start
                              </button>
                            )}
                            <button
                              disabled={busyKey === `svc-${s.name}`}
                              onClick={() => handleServiceAction(s.name, 'restart')}
                              className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                            >
                              <RotateCw className="w-3 h-3" />
                              Restart
                            </button>
                            {isActive && (
                              <button
                                disabled={busyKey === `svc-${s.name}`}
                                onClick={() => handleServiceAction(s.name, 'stop')}
                                className="m3-btn-danger px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                              >
                                <Square className="w-3 h-3" />
                                Stop
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
