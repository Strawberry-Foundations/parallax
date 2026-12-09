import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  HardDrive,
  HelpCircle,
  Network,
  Play,
  Plus,
  RefreshCw,
  ServerCog,
  ShieldCheck,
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
  userPermissions?: string[];
  onToast: (msg: string) => void;
}

/** Compact check status card for the Device Overview tab */
export function NodeChecksSummaryCard({
  node,
  onOpenChecksTab,
}: {
  node: NodeSummary;
  onOpenChecksTab: () => void;
}) {
  const { locale } = useI18n();
  const isDe = locale === 'de';
  const [checks, setChecks] = useState<NodeCheckWithStatus[]>([]);

  useEffect(() => {
    api
      .listNodeChecks(node.id)
      .then(setChecks)
      .catch(() => {});
  }, [node.id]);

  const passCount = checks.filter((c) => c.status === 'pass').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const failCount = checks.filter((c) => c.status === 'fail').length;
  const issues = checks.filter((c) => c.status === 'fail' || c.status === 'warn');

  return (
    <div className="m3-card p-5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold tracking-tight">
          <ShieldCheck className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          <span>{isDe ? 'Monitoring-Checks' : 'Monitoring Checks'}</span>
        </div>
        <button
          onClick={onOpenChecksTab}
          className="m3-btn-tonal px-3 py-1 text-[11px] inline-flex items-center gap-1"
        >
          <span>{isDe ? 'Alle Checks' : 'Manage Checks'}</span>
          <ArrowUpRight className="w-3 h-3" />
        </button>
      </div>

      {checks.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
          {isDe
            ? 'Noch keine Checks aktiv. Lege im Tab „Checks“ Service-, Disk-, Port- oder Script-Checks an.'
            : 'No checks configured yet. Add Service, Disk, Port, or Script checks in the Checks tab.'}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span
              className="px-2.5 py-1 rounded-full font-bold inline-flex items-center gap-1"
              style={{ background: 'var(--md-online-container)', color: 'var(--md-online)' }}
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> {passCount} PASS
            </span>
            <span
              className="px-2.5 py-1 rounded-full font-bold inline-flex items-center gap-1"
              style={
                warnCount > 0
                  ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
                  : { background: 'var(--md-surface-container)', color: 'var(--md-on-surface-muted)' }
              }
            >
              <AlertTriangle className="w-3.5 h-3.5" /> {warnCount} WARN
            </span>
            <span
              className="px-2.5 py-1 rounded-full font-bold inline-flex items-center gap-1"
              style={
                failCount > 0
                  ? { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                  : { background: 'var(--md-surface-container)', color: 'var(--md-on-surface-muted)' }
              }
            >
              <XCircle className="w-3.5 h-3.5" /> {failCount} FAIL
            </span>
          </div>
          {issues.length > 0 && (
            <div className="space-y-1.5 pt-1">
              {issues.slice(0, 3).map((chk) => (
                <div
                  key={chk.id}
                  className="px-3 py-2 rounded-xl text-xs font-mono flex items-center justify-between gap-2"
                  style={{
                    background:
                      chk.status === 'fail'
                        ? 'var(--md-offline-container)'
                        : 'var(--md-warn-container)',
                    color: chk.status === 'fail' ? 'var(--md-offline)' : 'var(--md-warn)',
                  }}
                >
                  <span className="font-bold truncate">{chk.name}</span>
                  <span className="truncate opacity-85">{chk.message}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Full-page Checks Tab for a specific device */
export function NodeChecksPanel({
  node,
  userRole,
  userPermissions = [],
  onToast,
}: NodeChecksPanelProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';
  const canManageChecks = userRole === 'admin' || userPermissions.includes('checks.manage');

  const [checks, setChecks] = useState<NodeCheckWithStatus[]>([]);
  const [scripts, setScripts] = useState<ScriptRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  // New check modal form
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
      onToast(
        isDe
          ? 'Check angelegt & erste Prüfung gestartet.'
          : 'Check created & initial run started.'
      );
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

  function typeIcon(type: string) {
    if (type === 'service') return <ServerCog className="w-4 h-4" />;
    if (type === 'disk') return <HardDrive className="w-4 h-4" />;
    if (type === 'port') return <Network className="w-4 h-4" />;
    return <Terminal className="w-4 h-4" />;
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
    <div className="max-w-6xl space-y-5 pb-8">
      {/* Header */}
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl m3-display">
            Checks · {node.hostname}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? 'Service-Checks (inkl. Auto-Restart), Mountpoint-Disk-Limits, Port-Checks und Custom-Script-Checks (Exit 0/1/2).'
              : 'Service checks (with auto-restart), disk mountpoint limits, port checks, and custom script checks (Exit 0/1/2).'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={refresh}
            disabled={loading}
            className="m3-btn-tonal p-2"
            title={t('common.refresh')}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {canManageChecks && (
            <button
              onClick={() => setCreateOpen(true)}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isDe ? 'Check erstellen' : 'Create Check'}</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Pills */}
      {checks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs font-mono px-1">
          <span
            className="px-3 py-1 rounded-full font-bold"
            style={{ background: 'var(--md-online-container)', color: 'var(--md-online)' }}
          >
            {passCount} PASS
          </span>
          <span
            className="px-3 py-1 rounded-full font-bold"
            style={{ background: 'var(--md-warn-container)', color: 'var(--md-warn)' }}
          >
            {warnCount} WARN
          </span>
          <span
            className="px-3 py-1 rounded-full font-bold"
            style={{ background: 'var(--md-offline-container)', color: 'var(--md-offline)' }}
          >
            {failCount} FAIL
          </span>
        </div>
      )}

      {/* Checks List */}
      {checks.length === 0 ? (
        <div className="m3-card p-8 text-center space-y-3">
          <ShieldCheck
            className="w-8 h-8 mx-auto opacity-50"
            style={{ color: 'var(--md-primary)' }}
          />
          <div className="text-sm font-bold">
            {isDe ? 'Noch keine Checks für dieses Gerät' : 'No checks for this device yet'}
          </div>
          <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--md-on-surface-muted)' }}>
            {isDe
              ? 'Erstelle deinen ersten Service-, Disk-, Port- oder Script-Check — direkt für dieses Gerät oder vererbbar per Tag / Standort.'
              : 'Create your first Service, Disk, Port, or Script check — directly for this device or inherited via Tag / Site.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {checks.map((chk) => (
            <div key={chk.id} className="m3-card p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span style={{ color: 'var(--md-primary)' }}>{typeIcon(chk.check_type)}</span>
                    <span className="text-sm font-bold">{chk.name}</span>
                    {statusBadge(chk.status)}
                    <span
                      className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      {chk.check_type}
                    </span>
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
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        auto-restart
                      </span>
                    )}
                  </div>
                  <div
                    className="text-xs font-mono"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    {chk.target} · {chk.message}
                    {chk.checked_at
                      ? ` · ${new Date(chk.checked_at).toLocaleString()}`
                      : ''}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {userRole !== 'viewer' && (
                    <button
                      onClick={() => handleRunNow(chk.id)}
                      disabled={runningId === chk.id || node.status !== 'online'}
                      className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                    >
                      <Play className="w-3 h-3" />
                      <span>{isDe ? 'Jetzt prüfen' : 'Run now'}</span>
                    </button>
                  )}
                  {canManageChecks && (
                    <button
                      onClick={async () => {
                        await api.deleteCheck(chk.id);
                        refresh();
                      }}
                      className="m3-btn-tonal p-2"
                      title={t('common.delete')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {chk.output && (
                <pre
                  className="rounded-2xl p-3 text-[11px] font-mono whitespace-pre-wrap max-h-40 overflow-auto"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {chk.output}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}

      {/* + Check erstellen Modal */}
      {createOpen && canManageChecks && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
          onClick={() => setCreateOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            className="w-full max-w-xl rounded-[28px] border p-6 space-y-4 m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">
                {isDe ? 'Neuen Check erstellen' : 'Create Monitoring Check'}
              </h2>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="m3-btn-tonal p-2"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  isDe ? 'Check-Name (z. B. Docker Service / Root Disk)' : 'Check name'
                }
                className="m3-input w-full px-3.5 py-2 text-xs"
                required
              />

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                  <option value="disk">Disk Mountpoint Check</option>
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
                    <option value="site">
                      {isDe ? 'Vererben im Standort' : 'Inherit in Site'}
                    </option>
                  )}
                </select>
              </div>

              {scope === 'tag' && (
                <input
                  value={scopeTag}
                  onChange={(e) => setScopeTag(e.target.value)}
                  placeholder={isDe ? 'Ziel-Tag (z. B. production)' : 'Target tag'}
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  required
                />
              )}

              {checkType === 'script' ? (
                <div className="space-y-2">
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
                    className="m3-input w-full px-3 py-2 text-xs"
                  >
                    <option value="">
                      {isDe ? '— Library-Skript wählen (optional) —' : '— Pick Library Script (optional) —'}
                    </option>
                    {scripts.map((s) => (
                      <option key={s.id} value={s.id}>
                        [{s.shell}] {s.name}
                      </option>
                    ))}
                  </select>
                  <textarea
                    rows={3}
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    placeholder="echo OK && exit 0"
                    className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                    required
                  />
                </div>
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
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  required
                />
              )}

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5">
                  <span>{isDe ? 'Intervall (s):' : 'Interval (s):'}</span>
                  <input
                    type="number"
                    min={30}
                    value={intervalSecs}
                    onChange={(e) => setIntervalSecs(Number(e.target.value) || 300)}
                    className="m3-input w-24 px-2.5 py-1.5 text-xs font-mono"
                  />
                </label>
                {checkType === 'disk' && (
                  <>
                    <label className="inline-flex items-center gap-1.5">
                      <span>Warn %:</span>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={warnThreshold}
                        onChange={(e) => setWarnThreshold(Number(e.target.value) || 80)}
                        className="m3-input w-20 px-2.5 py-1.5 text-xs font-mono"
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
                        className="m3-input w-20 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </label>
                  </>
                )}
              </div>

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
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                className="m3-btn-outlined px-4 py-2 text-xs"
              >
                {t('common.cancel')}
              </button>
              <button type="submit" className="m3-btn-filled px-5 py-2 text-xs">
                {isDe ? 'Check erstellen' : 'Create Check'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
