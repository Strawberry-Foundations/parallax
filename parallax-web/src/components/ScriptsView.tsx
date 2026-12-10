import { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  CalendarClock,
  Clock,
  Copy,
  Eye,
  EyeOff,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  NodeSummary,
  PendingTaskRecord,
  Role,
  ScheduledJobRecord,
  ScriptEnvVar,
  ScriptRecord,
  ScriptRunRecord,
  SiteSummary,
} from '../types';

interface ScriptsViewProps {
  nodes: NodeSummary[];
  sites?: SiteSummary[];
  activeSite?: SiteSummary | null;
  userRole: Role;
  userPermissions?: string[];
  initialSelectedIds?: string[];
  onToast: (msg: string) => void;
}

type ScriptsTab = 'library' | 'tasks' | 'history';

const CATEGORIES = [
  { id: 'all', de: 'Alle', en: 'All' },
  { id: 'diagnostics', de: 'Diagnose', en: 'Diagnostics' },
  { id: 'maintenance', de: 'Wartung', en: 'Maintenance' },
  { id: 'security', de: 'Security', en: 'Security' },
  { id: 'deployment', de: 'Deployment', en: 'Deployment' },
  { id: 'general', de: 'Allgemein', en: 'General' },
];

export function ScriptsView({
  nodes,
  sites = [],
  activeSite = null,
  userRole,
  userPermissions = [],
  initialSelectedIds,
  onToast,
}: ScriptsViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';
  const canManageScripts = userRole === 'admin' || userPermissions.includes('scripts.manage');
  const [tab, setTab] = useState<ScriptsTab>('library');

  // Data
  const [scripts, setScripts] = useState<ScriptRecord[]>([]);
  const [history, setHistory] = useState<ScriptRunRecord[]>([]);
  const [jobs, setJobs] = useState<ScheduledJobRecord[]>([]);
  const [queue, setQueue] = useState<PendingTaskRecord[]>([]);

  // Library state
  const [catFilter, setCatFilter] = useState('all');
  const [libSearch, setLibSearch] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [edName, setEdName] = useState('');
  const [edDesc, setEdDesc] = useState('');
  const [edCat, setEdCat] = useState('maintenance');
  const [edShell, setEdShell] = useState('bash');
  const [edContent, setEdContent] = useState('');
  const [edArgs, setEdArgs] = useState('');
  const [edTimeout, setEdTimeout] = useState(60);
  const [edSignature, setEdSignature] = useState('');
  const [edEnvVars, setEdEnvVars] = useState<ScriptEnvVar[]>([]);

  // Bulk Run Modal state
  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const [runModalOpen, setRunModalOpen] = useState(
    Boolean(initialSelectedIds && initialSelectedIds.length > 0)
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds ?? []);
  const [activeScript, setActiveScript] = useState<ScriptRecord | null>(null);
  const [runCommand, setRunCommand] = useState('uname -a && uptime');
  const [runShell, setRunShell] = useState('bash');
  const [runArgs, setRunArgs] = useState('');
  const [runTimeout, setRunTimeout] = useState(60);
  const [queueOffline, setQueueOffline] = useState(true);
  const [running, setRunning] = useState(false);

  // History & Output Modal state
  const [histFilter, setHistFilter] = useState<'all' | 'ok' | 'fail'>('all');
  const [histSearch, setHistSearch] = useState('');
  const [modalRun, setModalRun] = useState<ScriptRunRecord | null>(null);

  // Scheduled Task Builder
  const [jobName, setJobName] = useState('');
  const [jobScriptId, setJobScriptId] = useState('');
  const [jobCommand, setJobCommand] = useState('');
  const [jobShell, setJobShell] = useState('bash');
  const [jobTimeout, setJobTimeout] = useState(120);
  const [schedulePreset, setSchedulePreset] = useState<'interval' | 'daily' | 'weekly' | 'cron'>(
    'daily'
  );
  const [intervalMins, setIntervalMins] = useState(30);
  const [dailyHour, setDailyHour] = useState(3);
  const [dailyMin, setDailyMin] = useState(0);
  const [weeklyDow, setWeeklyDow] = useState(0);
  const [customCron, setCustomCron] = useState('0 3 * * 0');
  const [jobTags, setJobTags] = useState('');
  const [jobSiteId, setJobSiteId] = useState<string>(activeSite?.id ?? '');
  const [runIfOffline, setRunIfOffline] = useState(true);

  async function loadAll() {
    const [s, r, j, q] = await Promise.allSettled([
      api.listScripts(),
      api.listScriptRuns(),
      api.listScheduledJobs(),
      api.listPendingQueue(),
    ]);
    if (s.status === 'fulfilled') setScripts(s.value);
    if (r.status === 'fulfilled') setHistory(r.value);
    if (j.status === 'fulfilled') setJobs(j.value);
    if (q.status === 'fulfilled') setQueue(q.value);
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      setSelectedIds(initialSelectedIds);
      setRunModalOpen(true);
    }
  }, [initialSelectedIds]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, NodeSummary>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  const filteredScripts = useMemo(() => {
    const q = libSearch.trim().toLowerCase();
    return scripts.filter((s) => {
      if (catFilter !== 'all' && s.category !== catFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.shell.toLowerCase().includes(q)
      );
    });
  }, [scripts, catFilter, libSearch]);

  const filteredHistory = useMemo(() => {
    const q = histSearch.trim().toLowerCase();
    return history.filter((r) => {
      if (histFilter === 'ok' && r.exit_code !== 0) return false;
      if (histFilter === 'fail' && r.exit_code === 0) return false;
      if (!q) return true;
      const host = nodeMap.get(r.node_id)?.hostname ?? r.node_id;
      return (
        host.toLowerCase().includes(q) ||
        r.command.toLowerCase().includes(q) ||
        r.stdout.toLowerCase().includes(q) ||
        r.stderr.toLowerCase().includes(q)
      );
    });
  }, [history, histFilter, histSearch, nodeMap]);

  function openNewScript() {
    setEditingId(null);
    setEdName('');
    setEdDesc('');
    setEdCat('maintenance');
    setEdShell('bash');
    setEdContent('#!/usr/bin/env bash\nset -euo pipefail\n');
    setEdArgs('');
    setEdTimeout(60);
    setEdSignature('');
    setEdEnvVars([]);
    setEditorOpen(true);
  }

  function openEditScript(s: ScriptRecord) {
    setEditingId(s.id);
    setEdName(s.name);
    setEdDesc(s.description);
    setEdCat(s.category || 'general');
    setEdShell(s.shell || 'bash');
    setEdContent(s.content);
    setEdArgs((s.default_args ?? []).join(' '));
    setEdTimeout(s.timeout_secs || 60);
    setEdSignature(s.signature ?? '');
    setEdEnvVars(s.env_vars ?? []);
    setEditorOpen(true);
  }

  function openBulkRunForScript(s: ScriptRecord) {
    setActiveScript(s);
    setRunCommand(s.content);
    setRunShell(s.shell || 'bash');
    setRunArgs((s.default_args ?? []).join(' '));
    setRunTimeout(s.timeout_secs || 60);
    if (selectedIds.length === 0 && onlineNodes.length > 0) {
      setSelectedIds(onlineNodes.map((n) => n.id));
    }
    setRunModalOpen(true);
  }

  async function saveScript(e: React.FormEvent) {
    e.preventDefault();
    if (!edName.trim() || !edContent.trim()) {
      return onToast(
        isDe
          ? 'Name und Skript-Inhalt sind erforderlich.'
          : 'Name and script content are required.'
      );
    }
    const argsList = edArgs
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanEnv = edEnvVars.filter((v) => v.key.trim() !== '');
    try {
      if (editingId) {
        await api.updateScript(editingId, {
          name: edName.trim(),
          description: edDesc.trim(),
          content: edContent,
          category: edCat,
          shell: edShell,
          default_args: argsList,
          env_vars: cleanEnv,
          timeout_secs: edTimeout,
          signature: edSignature.trim() || null,
        });
        onToast(isDe ? 'Skript aktualisiert.' : 'Script updated.');
      } else {
        await api.createScript(edName.trim(), edDesc.trim(), edContent, {
          category: edCat,
          shell: edShell,
          default_args: argsList,
          env_vars: cleanEnv,
          timeout_secs: edTimeout,
          signature: edSignature.trim() || null,
        });
        onToast(isDe ? 'Skript in Bibliothek gespeichert.' : 'Script saved to library.');
      }
      setEditorOpen(false);
      loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function handleBulkRun() {
    if (!runCommand.trim() || selectedIds.length === 0) {
      return onToast(
        isDe
          ? 'Mindestens ein Zielgerät auswählen und einen Befehl eingeben.'
          : 'Select at least one target device and enter a command.'
      );
    }
    setRunning(true);
    try {
      const argsList = runArgs
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const results = await api.runBulkScript(selectedIds, runCommand, activeScript?.id, {
        shell: runShell,
        args: argsList,
        timeout_secs: runTimeout,
        queue_offline: queueOffline,
      });
      const queuedCount = results.filter((r) => r.status === 'queued').length;
      const doneCount = results.length - queuedCount;
      onToast(
        isDe
          ? `Ausgeführt auf ${doneCount} Gerät(en)${queuedCount > 0 ? `, ${queuedCount} in Offline-Queue` : ''}.`
          : `Executed on ${doneCount} device(s)${queuedCount > 0 ? `, ${queuedCount} queued for offline` : ''}.`
      );
      setRunModalOpen(false);
      setTab('history');
      if (results.length === 1) {
        setModalRun(results[0]);
      }
      loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setRunning(false);
    }
  }

  function computeCronExpr(): string {
    if (schedulePreset === 'interval') {
      const m = Math.max(1, Math.min(59, intervalMins));
      return `*/${m} * * * *`;
    }
    if (schedulePreset === 'daily') {
      return `${dailyMin} ${dailyHour} * * *`;
    }
    if (schedulePreset === 'weekly') {
      return `${dailyMin} ${dailyHour} * * ${weeklyDow}`;
    }
    return customCron.trim();
  }

  async function handleCreateJob(e: React.FormEvent) {
    e.preventDefault();
    const cron = computeCronExpr();
    if (!jobName.trim() || !jobCommand.trim()) {
      return onToast(
        isDe ? 'Task-Name und Befehl sind erforderlich.' : 'Task name and command are required.'
      );
    }
    try {
      await api.createScheduledJob({
        name: jobName.trim(),
        cron_expr: cron,
        command: jobCommand,
        script_id: jobScriptId || null,
        target_tags: jobTags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        site_id: jobSiteId || null,
        run_if_offline: runIfOffline,
        schedule_kind: schedulePreset,
        shell: jobShell,
        timeout_secs: jobTimeout,
      });
      setJobName('');
      onToast(isDe ? 'Geplanter Task erstellt.' : 'Scheduled task created.');
      loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  function toggleNode(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  const tabs: { id: ScriptsTab; label: string; icon: typeof BookMarked; badge?: number }[] = [
    {
      id: 'library',
      label: isDe ? 'Bibliothek' : 'Library',
      icon: BookMarked,
      badge: scripts.length,
    },
    {
      id: 'tasks',
      label: isDe ? 'Geplante Tasks' : 'Scheduled Tasks',
      icon: CalendarClock,
      badge: jobs.filter((j) => j.enabled).length,
    },
    {
      id: 'history',
      label: isDe ? 'Run-Historie' : 'Run History',
      icon: History,
      badge: history.length,
    },
  ];

  return (
    <div className="max-w-7xl space-y-5 pb-8">
      {/* Header & 3 Clear Tabs */}
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">{t('nav.scripts')}</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? 'Zentrale Script-Bibliothek (Bash, Python, PowerShell), zeitgesteuerte Tasks inkl. Offline-Queue und globale Run-Historie.'
              : 'Central script library (Bash, Python, PowerShell), scheduled tasks with offline catch-up queue, and fleet-wide run history.'}
          </p>
        </div>

        <div
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-full"
          style={{ background: 'var(--md-surface-container)' }}
        >
          {tabs.map((tb) => {
            const Icon = tb.icon;
            const active = tab === tb.id;
            return (
              <button
                key={tb.id}
                onClick={() => setTab(tb.id)}
                className="px-4 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all duration-200"
                style={
                  active
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-on-surface-variant)' }
                }
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tb.label}</span>
                {tb.badge !== undefined && tb.badge > 0 && (
                  <span className="text-[10px] font-mono font-bold opacity-75">({tb.badge})</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: BIBLIOTHEK */}
      {tab === 'library' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {CATEGORIES.map((c) => {
                const active = catFilter === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => setCatFilter(c.id)}
                    className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer transition-all"
                    style={
                      active
                        ? {
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                          }
                        : {
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface-variant)',
                          }
                    }
                  >
                    {isDe ? c.de : c.en}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <div className="relative">
                <Search
                  className="w-3.5 h-3.5 absolute left-3 top-2.5"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                />
                <input
                  value={libSearch}
                  onChange={(e) => setLibSearch(e.target.value)}
                  placeholder={isDe ? 'Skripte suchen…' : 'Search scripts…'}
                  className="m3-input pl-8 pr-3 py-1.5 text-xs rounded-full!"
                />
              </div>
              {canManageScripts && (
                <button
                  onClick={openNewScript}
                  className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isDe ? 'Neues Skript' : 'New Script'}</span>
                </button>
              )}
            </div>
          </div>

          {/* Create / Edit Script Form */}
          {editorOpen && canManageScripts && (
            <form onSubmit={saveScript} className="m3-card p-5 space-y-4 m3-enter">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold">
                  {editingId
                    ? isDe
                      ? 'Skript bearbeiten'
                      : 'Edit Script'
                    : isDe
                      ? 'Neues Skript anlegen'
                      : 'Create New Script'}
                </h2>
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="m3-btn-tonal p-1.5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  value={edName}
                  onChange={(e) => setEdName(e.target.value)}
                  placeholder={isDe ? 'Skript-Name' : 'Script name'}
                  className="m3-input px-3.5 py-2 text-xs md:col-span-2"
                  required
                />
                <select
                  value={edCat}
                  onChange={(e) => setEdCat(e.target.value)}
                  className="m3-input px-3 py-2 text-xs"
                >
                  {CATEGORIES.filter((c) => c.id !== 'all').map((c) => (
                    <option key={c.id} value={c.id}>
                      {isDe ? c.de : c.en}
                    </option>
                  ))}
                </select>
                <select
                  value={edShell}
                  onChange={(e) => setEdShell(e.target.value)}
                  className="m3-input px-3 py-2 text-xs font-mono"
                >
                  <option value="bash">bash</option>
                  <option value="sh">sh</option>
                  <option value="python3">python3</option>
                  <option value="powershell">powershell</option>
                </select>
              </div>

              <input
                value={edDesc}
                onChange={(e) => setEdDesc(e.target.value)}
                placeholder={isDe ? 'Kurzbeschreibung' : 'Short description'}
                className="m3-input w-full px-3.5 py-2 text-xs"
              />

              <textarea
                rows={7}
                value={edContent}
                onChange={(e) => setEdContent(e.target.value)}
                className="m3-input w-full px-3.5 py-2.5 text-xs font-mono"
                required
              />

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  value={edArgs}
                  onChange={(e) => setEdArgs(e.target.value)}
                  placeholder={isDe ? 'Standard-Argumente (z. B. --force)' : 'Default CLI args'}
                  className="m3-input px-3.5 py-2 text-xs font-mono md:col-span-2"
                />
                <div className="flex items-center gap-2">
                  <span className="text-xs opacity-75">Timeout (s):</span>
                  <input
                    type="number"
                    min={5}
                    max={3600}
                    value={edTimeout}
                    onChange={(e) => setEdTimeout(Number(e.target.value) || 60)}
                    className="m3-input flex-1 px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              {/* Offline Ed25519 Signature */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">
                    {isDe ? 'Ed25519-Signatur (Offline)' : 'Ed25519 Signature (Offline)'}
                  </span>
                  <span className="text-[10px] font-mono opacity-70">
                    parallax-cli sign --key parallax-signing.key --shell {edShell} --file script.sh
                  </span>
                </div>
                <input
                  value={edSignature}
                  onChange={(e) => setEdSignature(e.target.value)}
                  placeholder={
                    isDe
                      ? 'Base64 Ed25519-Signatur einfügen (erforderlich auf abgesicherten Clients)'
                      : 'Paste base64 Ed25519 signature (required by hardened clients)'
                  }
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
              </div>

              {/* Env Vars & Secrets */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">
                    {isDe ? 'Umgebungsvariablen & Secrets' : 'Environment Variables & Secrets'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEdEnvVars((prev) => [...prev, { key: '', value: '', is_secret: false }])
                    }
                    className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" /> Variable
                  </button>
                </div>
                {edEnvVars.map((ev, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <input
                      value={ev.key}
                      onChange={(e) =>
                        setEdEnvVars((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, key: e.target.value } : x))
                        )
                      }
                      placeholder="KEY"
                      className="m3-input w-40 px-3 py-1.5 text-xs font-mono"
                    />
                    <input
                      type={ev.is_secret ? 'password' : 'text'}
                      value={ev.value}
                      onChange={(e) =>
                        setEdEnvVars((prev) =>
                          prev.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x))
                        )
                      }
                      placeholder="value"
                      className="m3-input flex-1 px-3 py-1.5 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEdEnvVars((prev) =>
                          prev.map((x, idx) =>
                            idx === i ? { ...x, is_secret: !x.is_secret } : x
                          )
                        )
                      }
                      className="m3-btn-tonal p-1.5"
                      title={isDe ? 'Als Secret maskieren' : 'Mask as secret'}
                    >
                      {ev.is_secret ? (
                        <EyeOff className="w-3.5 h-3.5" />
                      ) : (
                        <Eye className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEdEnvVars((prev) => prev.filter((_, idx) => idx !== i))}
                      className="m3-btn-tonal p-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="m3-btn-outlined px-4 py-2 text-xs"
                >
                  {t('common.cancel')}
                </button>
                <button type="submit" className="m3-btn-filled px-5 py-2 text-xs">
                  {t('common.save')}
                </button>
              </div>
            </form>
          )}

          {/* Script Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredScripts.map((s) => (
              <div key={s.id} className="m3-card p-5 flex flex-col justify-between gap-3">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-sm leading-snug">{s.name}</div>
                    <span
                      className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full shrink-0"
                      style={{
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      {s.shell}
                    </span>
                  </div>
                  <p
                    className="text-xs leading-relaxed"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    {s.description || '—'}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-mono">
                    <span
                      className="px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      {s.category}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      {s.timeout_secs}s timeout
                    </span>
                    {s.is_builtin && (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
                        style={{
                          background: 'var(--md-online-container)',
                          color: 'var(--md-online)',
                        }}
                      >
                        <Sparkles className="w-2.5 h-2.5" /> Built-in
                      </span>
                    )}
                  </div>
                </div>

                <div
                  className="flex items-center justify-between gap-2 pt-2 border-t"
                  style={{ borderColor: 'var(--md-outline-variant)' }}
                >
                  {userRole !== 'viewer' && (
                    <button
                      onClick={() => openBulkRunForScript(s)}
                      className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                    >
                      <Play className="w-3 h-3" />
                      <span>{isDe ? 'Ausführen' : 'Run'}</span>
                    </button>
                  )}
                  {canManageScripts && (
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => openEditScript(s)}
                        className="m3-btn-tonal p-1.5"
                        title={t('common.edit')}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={async () => {
                          if (
                            !confirm(
                              isDe ? `Skript „${s.name}“ löschen?` : `Delete script "${s.name}"?`
                            )
                          )
                            return;
                          await api.deleteScript(s.id);
                          loadAll();
                        }}
                        className="m3-btn-tonal p-1.5"
                        title={t('common.delete')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: GEPLANTE TASKS (+ Offline Queue) */}
      {tab === 'tasks' && (
        <div className="space-y-5">
          {canManageScripts && (
            <form onSubmit={handleCreateJob} className="m3-card p-5 space-y-4">
              <div className="text-sm font-bold">
                {isDe ? 'Neuen geplanten Task erstellen' : 'Create Scheduled Task'}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  value={jobName}
                  onChange={(e) => setJobName(e.target.value)}
                  placeholder={isDe ? 'Task-Name (z. B. Nächtlicher Docker Prune)' : 'Task name'}
                  className="m3-input px-3.5 py-2 text-xs"
                  required
                />
                <select
                  value={jobScriptId}
                  onChange={(e) => {
                    setJobScriptId(e.target.value);
                    const found = scripts.find((s) => s.id === e.target.value);
                    if (found) {
                      setJobCommand(found.content);
                      setJobShell(found.shell);
                      setJobTimeout(found.timeout_secs);
                      if (!jobName) setJobName(found.name);
                    }
                  }}
                  className="m3-input px-3 py-2 text-xs"
                >
                  <option value="">
                    {isDe ? '— Aus Bibliothek wählen —' : '— Pick from Library —'}
                  </option>
                  {scripts.map((s) => (
                    <option key={s.id} value={s.id}>
                      [{s.shell}] {s.name}
                    </option>
                  ))}
                </select>
                <select
                  value={schedulePreset}
                  onChange={(e) =>
                    setSchedulePreset(e.target.value as 'interval' | 'daily' | 'weekly' | 'cron')
                  }
                  className="m3-input px-3 py-2 text-xs"
                >
                  <option value="interval">
                    {isDe ? 'Intervall (alle X Min.)' : 'Interval (every X min)'}
                  </option>
                  <option value="daily">{isDe ? 'Täglich (UTC)' : 'Daily (UTC)'}</option>
                  <option value="weekly">{isDe ? 'Wöchentlich (UTC)' : 'Weekly (UTC)'}</option>
                  <option value="cron">{isDe ? 'Eigener Cron-Ausdruck' : 'Custom Cron'}</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                {schedulePreset === 'interval' && (
                  <label className="inline-flex items-center gap-2">
                    <span>{isDe ? 'Alle' : 'Every'}</span>
                    <input
                      type="number"
                      min={1}
                      max={59}
                      value={intervalMins}
                      onChange={(e) => setIntervalMins(Number(e.target.value) || 15)}
                      className="m3-input w-20 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <span>{isDe ? 'Minuten' : 'minutes'}</span>
                  </label>
                )}
                {(schedulePreset === 'daily' || schedulePreset === 'weekly') && (
                  <>
                    {schedulePreset === 'weekly' && (
                      <select
                        value={weeklyDow}
                        onChange={(e) => setWeeklyDow(Number(e.target.value))}
                        className="m3-input px-3 py-1.5 text-xs"
                      >
                        <option value={0}>{isDe ? 'Sonntag' : 'Sunday'}</option>
                        <option value={1}>{isDe ? 'Montag' : 'Monday'}</option>
                        <option value={2}>{isDe ? 'Dienstag' : 'Tuesday'}</option>
                        <option value={3}>{isDe ? 'Mittwoch' : 'Wednesday'}</option>
                        <option value={4}>{isDe ? 'Donnerstag' : 'Thursday'}</option>
                        <option value={5}>{isDe ? 'Freitag' : 'Friday'}</option>
                        <option value={6}>{isDe ? 'Samstag' : 'Saturday'}</option>
                      </select>
                    )}
                    <label className="inline-flex items-center gap-1.5">
                      <span>{isDe ? 'Uhrzeit (UTC):' : 'Time (UTC):'}</span>
                      <input
                        type="number"
                        min={0}
                        max={23}
                        value={dailyHour}
                        onChange={(e) => setDailyHour(Number(e.target.value) || 0)}
                        className="m3-input w-16 px-2.5 py-1.5 text-xs font-mono"
                      />
                      <span>:</span>
                      <input
                        type="number"
                        min={0}
                        max={59}
                        value={dailyMin}
                        onChange={(e) => setDailyMin(Number(e.target.value) || 0)}
                        className="m3-input w-16 px-2.5 py-1.5 text-xs font-mono"
                      />
                    </label>
                  </>
                )}
                {schedulePreset === 'cron' && (
                  <input
                    value={customCron}
                    onChange={(e) => setCustomCron(e.target.value)}
                    placeholder="0 3 * * 0"
                    className="m3-input w-48 px-3 py-1.5 text-xs font-mono"
                  />
                )}
                <span className="font-mono opacity-60">cron: {computeCronExpr()}</span>
              </div>

              <textarea
                rows={3}
                value={jobCommand}
                onChange={(e) => setJobCommand(e.target.value)}
                placeholder={isDe ? 'Befehl oder Skript…' : 'Command or script…'}
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                required
              />

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center">
                <input
                  value={jobTags}
                  onChange={(e) => setJobTags(e.target.value)}
                  placeholder={isDe ? 'Ziel-Tags (leer = alle)' : 'Target tags (empty = all)'}
                  className="m3-input px-3.5 py-2 text-xs font-mono"
                />
                <select
                  value={jobSiteId}
                  onChange={(e) => setJobSiteId(e.target.value)}
                  className="m3-input px-3 py-2 text-xs"
                >
                  <option value="">{isDe ? 'Alle Standorte' : 'All Sites'}</option>
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={runIfOffline}
                    onChange={(e) => setRunIfOffline(e.target.checked)}
                  />
                  <span>
                    {isDe
                      ? 'Nachholen, sobald Gerät wieder online ist'
                      : 'Run when back online (Offline Queue)'}
                  </span>
                </label>
              </div>

              <div className="flex justify-end">
                <button type="submit" className="m3-btn-filled px-5 py-2 text-xs">
                  {isDe ? 'Task planen' : 'Schedule Task'}
                </button>
              </div>
            </form>
          )}

          {/* Jobs List */}
          <div className="space-y-2.5">
            {jobs.map((j) => (
              <div
                key={j.id}
                className="m3-card p-4 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold">{j.name}</span>
                    <code
                      className="text-[11px] font-mono px-2 py-0.5 rounded-full"
                      style={{
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      {j.cron_expr}
                    </code>
                    {j.run_if_offline && (
                      <span
                        className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        {isDe ? 'Offline-Queue aktiv' : 'Run when back online'}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] font-mono opacity-75 truncate max-w-2xl">
                    {j.command.split('\n')[0]}
                  </div>
                  {j.last_status && (
                    <div className="text-[11px] opacity-70">
                      {isDe ? 'Letzter Lauf:' : 'Last run:'} {j.last_status}
                    </div>
                  )}
                </div>

                {canManageScripts && (
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={async () => {
                        const res = await api.runScheduledJobNow(j.id);
                        onToast(
                          isDe
                            ? `Task an ${res.nodes} Gerät(e) übergeben.`
                            : `Dispatched/queued for ${res.nodes} device(s).`
                        );
                        loadAll();
                      }}
                      className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                    >
                      <Play className="w-3 h-3" /> {isDe ? 'Jetzt' : 'Run'}
                    </button>
                    <button
                      onClick={async () => {
                        await api.toggleScheduledJob(j.id, !j.enabled);
                        loadAll();
                      }}
                      className="m3-btn-tonal p-1.5"
                      title={j.enabled ? 'Pause' : 'Resume'}
                    >
                      {j.enabled ? (
                        <Pause className="w-3.5 h-3.5" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                    </button>
                    <button
                      onClick={async () => {
                        await api.deleteScheduledJob(j.id);
                        loadAll();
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

          {/* Pending Offline Queue */}
          {queue.length > 0 && (
            <div className="m3-card p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Clock className="w-4 h-4" style={{ color: 'var(--md-warn)' }} />
                <span>
                  {isDe ? 'Offline-Warteschlange' : 'Pending Offline Queue'} ({queue.length})
                </span>
              </div>
              <div className="space-y-2">
                {queue.map((item) => (
                  <div
                    key={item.id}
                    className="px-4 py-2.5 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold">
                        {item.hostname ?? item.node_id.slice(0, 8)}
                      </span>{' '}
                      · <span>{item.label || item.command.split('\n')[0]}</span>
                    </div>
                    {userRole !== 'viewer' && (
                      <button
                        onClick={async () => {
                          await api.cancelPendingTask(item.id);
                          loadAll();
                        }}
                        className="m3-btn-tonal px-2.5 py-1 text-[11px]"
                      >
                        {t('common.cancel')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: RUN-HISTORIE */}
      {tab === 'history' && (
        <div className="m3-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-bold">
              <History className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              <span>
                {isDe ? 'Alle Ausführungen' : 'All Executions'} ({filteredHistory.length})
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={histSearch}
                onChange={(e) => setHistSearch(e.target.value)}
                placeholder={
                  isDe ? 'Host, Befehl oder Output filtern…' : 'Filter host, command or output…'
                }
                className="m3-input px-3 py-1.5 text-xs rounded-full!"
              />
              {(['all', 'ok', 'fail'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setHistFilter(f)}
                  className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                  style={
                    histFilter === f
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : { background: 'var(--md-surface-container)' }
                  }
                >
                  {f === 'all' ? t('common.all') : f === 'ok' ? 'OK (0)' : 'Fail'}
                </button>
              ))}
              <button onClick={loadAll} className="m3-btn-tonal p-1.5">
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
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
                  <th className="py-2 pr-3">{isDe ? 'Gerät' : 'Device'}</th>
                  <th className="py-2 pr-3">{isDe ? 'Befehl' : 'Command'}</th>
                  <th className="py-2 pr-3">Exit</th>
                  <th className="py-2 pr-3">{isDe ? 'Dauer' : 'Duration'}</th>
                  <th className="py-2 pr-3">{isDe ? 'Zeitpunkt' : 'Timestamp'}</th>
                  <th className="py-2 text-right">Output</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b last:border-b-0 hover:bg-[var(--md-surface-low)] transition-colors"
                    style={{ borderColor: 'var(--md-outline-variant)' }}
                  >
                    <td className="py-2.5 pr-3 font-mono font-semibold whitespace-nowrap">
                      {nodeMap.get(r.node_id)?.hostname ?? r.node_id.slice(0, 8)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono truncate max-w-sm opacity-85">
                      {r.command.split('\n')[0]}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold"
                        style={
                          r.exit_code === 0
                            ? {
                                background: 'var(--md-online-container)',
                                color: 'var(--md-online)',
                              }
                            : r.exit_code === null
                              ? {
                                  background: 'var(--md-warn-container)',
                                  color: 'var(--md-warn)',
                                }
                              : {
                                  background: 'var(--md-offline-container)',
                                  color: 'var(--md-offline)',
                                }
                        }
                      >
                        {r.exit_code === null ? 'RUN' : r.exit_code}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3 font-mono opacity-75 whitespace-nowrap">
                      {r.duration_ms != null ? `${r.duration_ms} ms` : '—'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono opacity-75 whitespace-nowrap">
                      {new Date(r.started_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        onClick={() => setModalRun(r)}
                        className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                      >
                        <Terminal className="w-3 h-3" />
                        <span>{isDe ? 'Anzeigen' : 'View'}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* BULK RUN MODAL (triggered from Library or Dashboard Bulk Action) */}
      {runModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
          onClick={() => setRunModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-[28px] border p-6 space-y-4 m3-pop max-h-[90vh] overflow-y-auto"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold">
                  {activeScript
                    ? activeScript.name
                    : isDe
                      ? 'Skript auf Geräten ausführen'
                      : 'Run Script on Devices'}
                </h2>
                <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {selectedIds.length} / {nodes.length}{' '}
                  {isDe ? 'Geräte ausgewählt' : 'devices selected'}
                </p>
              </div>
              <button onClick={() => setRunModalOpen(false)} className="m3-btn-tonal p-2">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {nodes.map((n) => {
                const sel = selectedIds.includes(n.id);
                return (
                  <button
                    key={n.id}
                    onClick={() => toggleNode(n.id)}
                    className="px-3 py-1 rounded-full text-xs font-mono inline-flex items-center gap-1.5 cursor-pointer border"
                    style={
                      sel
                        ? {
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                            borderColor: 'var(--md-primary)',
                          }
                        : {
                            background: 'var(--md-surface-container)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{
                        background:
                          n.status === 'online'
                            ? 'var(--md-online)'
                            : 'var(--md-on-surface-muted)',
                      }}
                    />
                    {n.hostname}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <select
                value={runShell}
                onChange={(e) => setRunShell(e.target.value)}
                className="m3-input px-3 py-2 text-xs font-mono"
              >
                <option value="bash">bash</option>
                <option value="sh">sh</option>
                <option value="python3">python3</option>
                <option value="powershell">powershell</option>
              </select>
              <input
                value={runArgs}
                onChange={(e) => setRunArgs(e.target.value)}
                placeholder={isDe ? 'Argumente…' : 'CLI args…'}
                className="m3-input px-3 py-2 text-xs font-mono sm:col-span-2"
              />
              <input
                type="number"
                min={5}
                max={3600}
                value={runTimeout}
                onChange={(e) => setRunTimeout(Number(e.target.value) || 60)}
                className="m3-input px-3 py-2 text-xs font-mono"
                title="Timeout (s)"
              />
            </div>

            <textarea
              rows={5}
              value={runCommand}
              onChange={(e) => setRunCommand(e.target.value)}
              className="m3-input w-full px-3.5 py-2 text-xs font-mono"
            />

            <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={queueOffline}
                onChange={(e) => setQueueOffline(e.target.checked)}
              />
              <span>
                {isDe
                  ? 'Offline-Geräte in Warteschlange einreihen'
                  : 'Queue offline devices for reconnect'}
              </span>
            </label>

            <div className="flex justify-end gap-2">
              <button
                onClick={() => setRunModalOpen(false)}
                className="m3-btn-outlined px-4 py-2 text-xs"
              >
                {t('common.cancel')}
              </button>
              <button
                onClick={handleBulkRun}
                disabled={running || selectedIds.length === 0}
                className="m3-btn-filled px-5 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{running ? t('scripts.running') : t('scripts.run')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* OUTPUT MODAL */}
      {modalRun && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
          onClick={() => setModalRun(null)}
        >
          <div
            className="w-full max-w-3xl rounded-[28px] border p-6 space-y-4 m3-pop max-h-[85vh] flex flex-col"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-sm">
                    {nodeMap.get(modalRun.node_id)?.hostname ?? modalRun.node_id.slice(0, 8)}
                  </span>
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold"
                    style={
                      modalRun.exit_code === 0
                        ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                        : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                    }
                  >
                    EXIT {modalRun.exit_code ?? '—'}
                  </span>
                  {modalRun.duration_ms != null && (
                    <span className="text-xs font-mono opacity-70">{modalRun.duration_ms} ms</span>
                  )}
                </div>
                <div className="text-[11px] font-mono opacity-70 truncate mt-0.5">
                  {modalRun.command.split('\n')[0]}
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(`${modalRun.stdout}\n${modalRun.stderr}`.trim());
                    onToast(t('common.copied'));
                  }}
                  className="m3-btn-tonal p-2"
                  title={t('common.copy')}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button onClick={() => setModalRun(null)} className="m3-btn-tonal p-2">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="overflow-y-auto space-y-3 flex-1">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1 opacity-60">
                  STDOUT
                </div>
                <pre
                  className="rounded-2xl p-3.5 text-xs font-mono whitespace-pre-wrap overflow-x-auto"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {modalRun.stdout || (isDe ? '(keine Ausgabe)' : '(empty)')}
                </pre>
              </div>
              {modalRun.stderr && (
                <div>
                  <div
                    className="text-[10px] font-bold uppercase tracking-wider mb-1"
                    style={{ color: 'var(--md-offline)' }}
                  >
                    STDERR
                  </div>
                  <pre
                    className="rounded-2xl p-3.5 text-xs font-mono whitespace-pre-wrap overflow-x-auto"
                    style={{
                      background: 'var(--md-offline-container)',
                      color: 'var(--md-offline)',
                    }}
                  >
                    {modalRun.stderr}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
