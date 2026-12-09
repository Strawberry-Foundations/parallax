import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HardDrive,
  HelpCircle,
  Network,
  Play,
  Plus,
  RefreshCw,
  ServerCog,
  Terminal,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { NodeCheckWithStatus, NodeSummary, Role, ScriptRecord } from '../types';

interface NodeChecksPanelProps {
  node: NodeSummary;
  userRole: Role;
  onToast: (msg: string) => void;
}

export function NodeChecksPanel({ node, userRole, onToast }: NodeChecksPanelProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';

  const [checks, setChecks] = useState<NodeCheckWithStatus[]>([]);
  const [scripts, setScripts] = useState<ScriptRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // New check form
  const [name, setName] = useState('');
  const [checkType, setCheckType] = useState<'service' | 'disk' | 'port' | 'script'>('service');
  const [scope, setScope] = useState<'node' | 'tag' | 'site'>('node');
  const [scopeTag, setScopeTag] = useState(node.tags[0] ?? '');
  const [target, setTarget] = useState('docker');
  const [scriptId, setScriptId] = useState('');
  const [warnThreshold, setWarnThreshold] = useState(80);
  const [critThreshold, setCritThreshold] = useState(90);
  const [intervalSecs, setIntervalSecs] = useState(300);
  const [autoRestart, setAutoRestart] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      const [list, sc] = await Promise.all([api.listNodeChecks(node.id), api.listScripts()]);
      setChecks(list);
      setScripts(sc);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      return onToast(isDe ? 'Bitte einen Check-Namen angeben.' : 'Please enter a check name.');
    }
    try {
      await api.createCheck({
        name: name.trim(),
        check_type: checkType,
        node_id: scope === 'node' ? node.id : null,
        tag: scope === 'tag' ? scopeTag.trim() || null : null,
        site_id: scope === 'site' ? node.site_id ?? node.group_id ?? null : null,
        target: target.trim(),
        script_id: checkType === 'script' && scriptId ? scriptId : null,
        warn_threshold: warnThreshold,
        crit_threshold: critThreshold,
        interval_secs: intervalSecs,
        auto_restart: checkType === 'service' ? autoRestart : false,
      });
      setCreateOpen(false);
      setName('');
      onToast(isDe ? 'Check angelegt & erste Prüfung gestartet.' : 'Check created & initial run started.');
      window.setTimeout(refresh, 900);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function handleRunNow(checkId: string) {
    setRunningId(checkId);
    try {
      await api.runCheckNow(checkId);
      await refresh();
      onToast(isDe ? 'Check ausgeführt.' : 'Check evaluated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setRunningId(null);
    }
  }

  function typeIcon(t: string) {
    if (t === 'service') return <ServerCog className="w-3.5 h-3.5" />;
    if (t === 'disk') return <HardDrive className="w-3.5 h-3.5" />;
    if (t === 'port') return <Network className="w-3.5 h-3.5" />;
    return <Terminal className="w-3.5 h-3.5" />;
  }

  function statusBadge(status: string) {
    if (status === 'pass') {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full"
          style={{ background: 'var(--md-online-container)', color: 'var(--md-online)' }}
        >
          <CheckCircle2 className="w-3 h-3" /> PASS
        </span>
      );
    }
    if (status === 'warn') {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full"
          style={{ background: 'var(--md-warn-container)', color: 'var(--md-warn)' }}
        >
          <AlertTriangle className="w-3 h-3" /> WARN
        </span>
      );
    }
    if (status === 'fail') {
      return (
        <span
          className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full"
          style={{ background: 'var(--md-offline-container)', color: 'var(--md-offline)' }}
        >
          <XCircle className="w-3 h-3" /> FAIL
        </span>
      );
    }
    return (
      <span
        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full"
        style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface-muted)' }}
      >
        <HelpCircle className="w-3 h-3" /> {isDe ? 'AUSSTEHEND' : 'PENDING'}
      </span>
    );
  }

  return (
    <div className="m3-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h3 className="text-sm font-bold tracking-tight">
            {isDe ? 'Monitoring-Checks (Service / Disk / Port / Script)' : 'Monitoring Checks (Service / Disk / Port / Script)'}
          </h3>
          {checks.length > 0 && (
            <div className="flex items-center gap-1.5 text-[11px] font-mono">
              <span
                className="px-2 py-0.5 rounded-full font-bold"
                style={{ background: 'var(--md-online-container)', color: 'var(--md-online)' }}
              >
                {passCount} OK
              </span>
              {warnCount > 0 && (
                <span
                  className="px-2 py-0.5 rounded-full font-bold"
                  style={{ background: 'var(--md-warn-container)', color: 'var(--md-warn)' }}
                >
                  {warnCount} WARN
                </span>
              )}
              {failCount > 0 && (
                <span
                  className="px-2 py-0.5 rounded-full font-bold"
                  style={{ background: 'var(--md-offline-container)', color: 'var(--md-offline)' }}
                >
                  {failCount} FAIL
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={refresh}
            disabled={loading}
            className="m3-btn-tonal p-2"
            title={isDe ? 'Aktualisieren' : 'Refresh'}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {userRole === 'admin' && (
            <button
              onClick={() => setCreateOpen((v) => !v)}
              className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
            >
              {createOpen ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{isDe ? 'Check hinzufügen' : 'Add Check'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Add Check Inline Form */}
      {createOpen && userRole === 'admin' && (
        <form
          onSubmit={handleCreate}
          className="p-4 rounded-2xl border space-y-3"
          style={{
            background: 'var(--md-surface-container)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isDe ? 'Check-Name (z. B. Docker Service)' : 'Check name (e.g. Docker Service)'}
              className="m3-input px-3 py-2 text-xs"
              required
            />
            <select
              value={checkType}
              onChange={(e) => {
                const v = e.target.value as 'service' | 'disk' | 'port' | 'script';
                setCheckType(v);
                if (v === 'service') setTarget('docker');
                if (v === 'disk') setTarget('/');
                if (v === 'port') setTarget('127.0.0.1:80');
                if (v === 'script') setTarget('');
              }}
              className="m3-input px-3 py-2 text-xs"
            >
              <option value="service">Systemd Service Check</option>
              <option value="disk">{isDe ? 'Disk Mountpoint Check' : 'Disk Mountpoint Check'}</option>
              <option value="port">TCP Port / LAN Check</option>
              <option value="script">Custom Script Check (0/1/2)</option>
            </select>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'node' | 'tag' | 'site')}
              className="m3-input px-3 py-2 text-xs"
            >
              <option value="node">{isDe ? 'Nur dieses Gerät' : 'This device only'}</option>
              <option value="tag">{isDe ? 'Vererben per Tag' : 'Inherit via Tag'}</option>
              {(node.site_id || node.group_id) && (
                <option value="site">{isDe ? 'Vererben im Standort' : 'Inherit in Site'}</option>
              )}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-center">
            {checkType === 'script' ? (
              <select
                value={scriptId}
                onChange={(e) => {
                  setScriptId(e.target.value);
                  const found = scripts.find((s) => s.id === e.target.value);
                  if (found) {
                    setTarget(found.content);
                    if (!name) setName(found.name);
                  }
                }}
                className="m3-input px-3 py-2 text-xs sm:col-span-2"
              >
                <option value="">{isDe ? '— Library-Skript wählen —' : '— Select Library Script —'}</option>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    [{s.shell}] {s.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                placeholder={
                  checkType === 'service'
                    ? 'docker.service / nginx'
                    : checkType === 'disk'
                      ? '/ oder /mnt/nas'
                      : '127.0.0.1:5432'
                }
                className="m3-input px-3 py-2 text-xs font-mono sm:col-span-2"
                required
              />
            )}

            <div className="flex items-center gap-2">
              <input
                type="number"
                min={30}
                value={intervalSecs}
                onChange={(e) => setIntervalSecs(Number(e.target.value) || 300)}
                className="m3-input w-24 px-3 py-2 text-xs font-mono"
                title={isDe ? 'Intervall in Sekunden' : 'Interval in seconds'}
              />
              <span className="text-[11px] opacity-70">sec</span>
            </div>
          </div>

          {scope === 'tag' && (
            <input
              value={scopeTag}
              onChange={(e) => setScopeTag(e.target.value)}
              placeholder={isDe ? 'Ziel-Tag (z. B. production)' : 'Target tag (e.g. production)'}
              className="m3-input w-full sm:w-64 px-3 py-2 text-xs font-mono"
              required
            />
          )}

          {checkType === 'disk' && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex items-center gap-1.5">
                <span>Warn %:</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={warnThreshold}
                  onChange={(e) => setWarnThreshold(Number(e.target.value) || 80)}
                  className="m3-input w-20 px-2.5 py-1 text-xs font-mono"
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span>Crit %:</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={critThreshold}
                  onChange={(e) => setCritThreshold(Number(e.target.value) || 90)}
                  className="m3-input w-20 px-2.5 py-1 text-xs font-mono"
                />
              </label>
            </div>
          )}

          {checkType === 'service' && (
            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={autoRestart}
                onChange={(e) => setAutoRestart(e.target.checked)}
              />
              <span>
                {isDe
                  ? 'Auto-Restart bei Ausfall (systemctl restart)'
                  : 'Auto-restart on failure (systemctl restart)'}
              </span>
            </label>
          )}

          <div className="flex justify-end">
            <button type="submit" className="m3-btn-filled px-4 py-1.5 text-xs">
              {isDe ? 'Check speichern' : 'Save Check'}
            </button>
          </div>
        </form>
      )}

      {/* Checks List */}
      {checks.length === 0 ? (
        <div
          className="px-4 py-5 rounded-2xl text-xs"
          style={{
            background: 'var(--md-surface-container)',
            color: 'var(--md-on-surface-muted)',
          }}
        >
          {isDe
            ? 'Noch keine Checks konfiguriert. Überwache systemd-Services (inkl. Auto-Restart), Mountpoints, Ports oder eigene Script-Checks.'
            : 'No checks configured yet. Monitor systemd services (with auto-restart), disk mountpoints, ports, or custom script checks.'}
        </div>
      ) : (
        <div className="space-y-2">
          {checks.map((chk) => (
            <div
              key={chk.id}
              className="px-4 py-3 rounded-2xl flex flex-wrap items-center justify-between gap-3"
              style={{ background: 'var(--md-surface-container)' }}
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span style={{ color: 'var(--md-primary)' }}>{typeIcon(chk.check_type)}</span>
                  <span className="text-xs font-bold">{chk.name}</span>
                  {statusBadge(chk.status)}
                  {chk.inherited_from !== 'direct' && (
                    <span
                      className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      {isDe ? 'Vererbt:' : 'Inherited:'} {chk.inherited_from}
                      {chk.tag ? ` (${chk.tag})` : ''}
                    </span>
                  )}
                  {chk.auto_restart && (
                    <span
                      className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--md-surface-card)' }}
                    >
                      auto-restart
                    </span>
                  )}
                </div>
                <div
                  className="text-[11px] font-mono truncate max-w-xl"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  {chk.target} · {chk.message}
                  {chk.checked_at
                    ? ` · ${new Date(chk.checked_at).toLocaleTimeString()}`
                    : ''}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                {userRole !== 'viewer' && (
                  <button
                    onClick={() => handleRunNow(chk.id)}
                    disabled={runningId === chk.id || node.status !== 'online'}
                    className="m3-btn-tonal px-2.5 py-1.5 text-[11px] inline-flex items-center gap-1"
                    title={isDe ? 'Jetzt prüfen' : 'Run now'}
                  >
                    <Play className="w-3 h-3" />
                    <span>{isDe ? 'Prüfen' : 'Run'}</span>
                  </button>
                )}
                {userRole === 'admin' && (
                  <button
                    onClick={async () => {
                      await api.deleteCheck(chk.id);
                      refresh();
                    }}
                    className="m3-btn-tonal p-1.5"
                    title={isDe ? 'Löschen' : 'Delete'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
