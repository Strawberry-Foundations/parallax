import { useEffect, useState } from 'react';
import { CalendarClock, Pause, Play, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type {
  NodeSummary,
  Role,
  ScheduledJobRecord,
  ScriptRecord,
  ScriptRunRecord,
} from '../types';

interface ScriptsViewProps {
  nodes: NodeSummary[];
  userRole: Role;
  initialSelectedIds?: string[];
  onToast: (msg: string) => void;
}

export function ScriptsView({
  nodes,
  userRole,
  initialSelectedIds,
  onToast,
}: ScriptsViewProps) {
  const { t } = useI18n();
  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const [selectedIds, setSelectedIds] = useState<string[]>(initialSelectedIds ?? []);
  const [command, setCommand] = useState('uname -a && uptime');
  const [running, setRunning] = useState(false);
  const [latestRuns, setLatestRuns] = useState<ScriptRunRecord[]>([]);
  const [history, setHistory] = useState<ScriptRunRecord[]>([]);
  const [snippets, setSnippets] = useState<ScriptRecord[]>([]);
  const [jobs, setJobs] = useState<ScheduledJobRecord[]>([]);
  const [snippetName, setSnippetName] = useState('');
  const [snippetDesc, setSnippetDesc] = useState('');
  const [jobName, setJobName] = useState('');
  const [jobCron, setJobCron] = useState('0 3 * * 0');
  const [jobCommand, setJobCommand] = useState('docker system prune -f');
  const [jobTags, setJobTags] = useState('');

  async function loadAll() {
    try {
      const [s, r, j] = await Promise.all([
        api.listScripts(),
        api.listScriptRuns(),
        api.listScheduledJobs(),
      ]);
      setSnippets(s);
      setHistory(r);
      setJobs(j);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      setSelectedIds(initialSelectedIds);
    }
  }, [initialSelectedIds]);

  useEffect(() => {
    if (selectedIds.length === 0 && onlineNodes.length > 0) {
      setSelectedIds(onlineNodes.map((n) => n.id));
    }
  }, [onlineNodes.length]);

  function toggleNode(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  async function handleRun() {
    if (!command.trim() || selectedIds.length === 0) {
      onToast('Select at least one online node and enter a command.');
      return;
    }
    setRunning(true);
    try {
      const results = await api.runBulkScript(selectedIds, command);
      setLatestRuns(results);
      onToast(`Executed on ${results.length} node(s).`);
      loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Script execution failed');
    } finally {
      setRunning(false);
    }
  }

  async function handleSaveSnippet() {
    if (!snippetName.trim() || !command.trim()) {
      onToast('Provide a snippet name and command.');
      return;
    }
    try {
      await api.createScript(snippetName.trim(), snippetDesc.trim(), command);
      setSnippetName('');
      setSnippetDesc('');
      onToast('Snippet saved.');
      loadAll();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save snippet');
    }
  }

  const nodeName = (id: string) => nodes.find((n) => n.id === id)?.hostname ?? id.slice(0, 8);

  return (
    <div className="max-w-6xl space-y-5">
      <div className="px-1">
        <h1 className="text-3xl m3-display">{t('scripts.title')}</h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('scripts.subtitle')}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 m3-card p-5 space-y-3.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold">{t('scripts.targetFleet')}</span>
            <span
              className="font-mono px-2.5 py-0.5 rounded-full"
              style={{
                background: 'var(--md-surface-container)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              {selectedIds.length} / {onlineNodes.length} {t('scripts.selected')}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {onlineNodes.length === 0 ? (
              <span className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                {t('scripts.noOnline')}
              </span>
            ) : (
              onlineNodes.map((n) => {
                const active = selectedIds.includes(n.id);
                return (
                  <button
                    key={n.id}
                    onClick={() => toggleNode(n.id)}
                    className="px-3 py-1.5 rounded-full text-xs font-mono font-semibold cursor-pointer transition-all duration-200"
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
                    {n.hostname}
                  </button>
                );
              })
            )}
          </div>

          <textarea
            rows={4}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={t('scripts.placeholder')}
            className="m3-input w-full p-3.5 text-xs font-mono"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            {userRole === 'admin' ? (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={snippetName}
                  onChange={(e) => setSnippetName(e.target.value)}
                  placeholder={t('scripts.snippetName')}
                  className="m3-input px-3 py-1.5 text-xs font-mono w-32"
                />
                <input
                  value={snippetDesc}
                  onChange={(e) => setSnippetDesc(e.target.value)}
                  placeholder={t('scripts.snippetDesc')}
                  className="m3-input px-3 py-1.5 text-xs w-40"
                />
                <button
                  onClick={handleSaveSnippet}
                  className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t('scripts.saveSnippet')}
                </button>
              </div>
            ) : (
              <div />
            )}

            <button
              onClick={handleRun}
              disabled={running || selectedIds.length === 0 || userRole === 'viewer'}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Play className="w-3.5 h-3.5" />
              {running ? t('scripts.running') : t('scripts.run')}
            </button>
          </div>
        </div>

        <div className="m3-card p-5 space-y-3">
          <div className="text-sm font-bold tracking-tight">{t('scripts.savedSnippets')}</div>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {snippets.length === 0 ? (
              <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                {t('scripts.noSnippets')}
              </p>
            ) : (
              snippets.map((s) => (
                <button
                  key={s.id}
                  onClick={() => setCommand(s.content)}
                  className="w-full text-left p-3 rounded-[18px] cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="text-xs font-semibold">{s.name}</div>
                  {s.description && (
                    <div
                      className="text-[11px] truncate"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      {s.description}
                    </div>
                  )}
                  <div
                    className="text-[11px] font-mono truncate mt-1"
                    style={{ color: 'var(--md-primary)' }}
                  >
                    {s.content}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      </div>

      {latestRuns.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {latestRuns.map((r) => (
            <div key={r.id} className="m3-card p-4 space-y-2.5 m3-pop">
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="font-bold">{nodeName(r.node_id)}</span>
                <span
                  className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                  style={
                    r.exit_code === 0
                      ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                      : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                  }
                >
                  exit {r.exit_code ?? '?'}
                </span>
              </div>
              <pre
                className="rounded-2xl p-3 text-xs font-mono max-h-48 overflow-auto whitespace-pre-wrap"
                style={{
                  background: 'var(--md-surface-low)',
                  color: 'var(--md-on-surface)',
                }}
              >
                {r.stdout || '(empty stdout)'}
                {r.stderr ? `\n--- stderr ---\n${r.stderr}` : ''}
              </pre>
            </div>
          ))}
        </div>
      )}

      <div className="m3-card overflow-hidden">
        <div
          className="px-5 py-3 text-xs font-bold"
          style={{ background: 'var(--md-surface-container)' }}
        >
          {t('scripts.history')}
        </div>
        <table className="w-full text-left text-xs font-mono">
          <thead
            className="text-[11px] uppercase border-b"
            style={{
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface-muted)',
            }}
          >
            <tr>
              <th className="px-5 py-2.5 font-semibold">{t('scripts.colNode')}</th>
              <th className="px-5 py-2.5 font-semibold">{t('scripts.colCommand')}</th>
              <th className="px-5 py-2.5 font-semibold">{t('scripts.colExit')}</th>
              <th className="px-5 py-2.5 font-semibold">{t('scripts.colOutput')}</th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {history.slice(0, 20).map((r) => (
              <tr key={r.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                <td className="px-5 py-2.5 font-semibold">{nodeName(r.node_id)}</td>
                <td className="px-5 py-2.5 max-w-xs truncate" style={{ color: 'var(--md-primary)' }}>
                  {r.command}
                </td>
                <td
                  className="px-5 py-2.5 font-semibold"
                  style={{
                    color: r.exit_code === 0 ? 'var(--md-online)' : 'var(--md-offline)',
                  }}
                >
                  {r.exit_code ?? '-'}
                </td>
                <td
                  className="px-5 py-2.5 max-w-md truncate"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  {(r.stdout || r.stderr).replace(/\s+/g, ' ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Scheduled Cron Jobs */}
      <div className="m3-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold flex items-center gap-2">
              <CalendarClock className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              Zeitgesteuerte Cron-Jobs ({jobs.length})
            </h2>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
              Automatische Skript-Ausführung nach 5-Felder-Cron (UTC: Min Std Tag Monat Wochentag). Leer bei Tags = alle Online-Geräte.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
            {[
              { label: 'Stündlich', cron: '0 * * * *' },
              { label: 'Täglich 03:00', cron: '0 3 * * *' },
              { label: 'Sonntags 03:00', cron: '0 3 * * 0' },
            ].map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => setJobCron(p.cron)}
                className="m3-btn-tonal px-2.5 py-1 text-[10px]"
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {userRole === 'admin' && (
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5 items-end">
            <input
              value={jobName}
              onChange={(e) => setJobName(e.target.value)}
              placeholder="Job-Name (z. B. Docker Cleanup)"
              className="m3-input px-3 py-2 text-xs"
            />
            <input
              value={jobCron}
              onChange={(e) => setJobCron(e.target.value)}
              placeholder="0 3 * * 0"
              className="m3-input px-3 py-2 text-xs font-mono"
            />
            <input
              value={jobTags}
              onChange={(e) => setJobTags(e.target.value)}
              placeholder="Tags (z. B. homelab)"
              className="m3-input px-3 py-2 text-xs font-mono"
            />
            <input
              value={jobCommand}
              onChange={(e) => setJobCommand(e.target.value)}
              placeholder="Shell-Befehl…"
              className="m3-input px-3 py-2 text-xs font-mono"
            />
            <button
              onClick={async () => {
                if (!jobName.trim() || !jobCommand.trim()) {
                  return onToast('Name und Befehl erforderlich.');
                }
                try {
                  await api.createScheduledJob({
                    name: jobName.trim(),
                    cron_expr: jobCron.trim(),
                    command: jobCommand.trim(),
                    target_tags: jobTags
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  });
                  setJobName('');
                  setJobTags('');
                  onToast('Cron-Job angelegt.');
                  loadAll();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Cron-Job fehlgeschlagen');
                }
              }}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center justify-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Cron anlegen
            </button>
          </div>
        )}

        {jobs.length > 0 && (
          <div className="rounded-2xl border overflow-x-auto" style={{ borderColor: 'var(--md-outline-variant)' }}>
            <table className="w-full text-left text-xs font-mono">
              <thead
                className="text-[10px] uppercase"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <tr>
                  <th className="px-4 py-2.5">Job</th>
                  <th className="px-4 py-2.5">Zeitplan</th>
                  <th className="px-4 py-2.5">Ziel-Tags</th>
                  <th className="px-4 py-2.5">Befehl</th>
                  <th className="px-4 py-2.5">Letzter Lauf</th>
                  <th className="px-4 py-2.5 text-right">Aktionen</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {jobs.map((job) => (
                  <tr key={job.id} className="hover:bg-[var(--md-surface-low)]">
                    <td className="px-4 py-2.5 font-sans font-semibold">{job.name}</td>
                    <td className="px-4 py-2.5" style={{ color: 'var(--md-primary)' }}>
                      {job.cron_expr}
                    </td>
                    <td className="px-4 py-2.5">
                      {job.target_tags.length > 0 ? job.target_tags.join(', ') : 'Alle'}
                    </td>
                    <td className="px-4 py-2.5 max-w-[200px] truncate opacity-80">{job.command}</td>
                    <td className="px-4 py-2.5 text-[10px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                      {job.last_run_at
                        ? `${new Date(job.last_run_at).toLocaleString()} (${job.last_status ?? 'ok'})`
                        : 'noch nie'}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                      {userRole !== 'viewer' && (
                        <button
                          onClick={async () => {
                            const res = await api.runScheduledJobNow(job.id);
                            onToast(`Cron-Job gestartet (${res.nodes} Online-Nodes).`);
                            loadAll();
                          }}
                          className="m3-btn-tonal p-1.5"
                          title="Jetzt ausführen"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                      )}
                      {userRole === 'admin' && (
                        <>
                          <button
                            onClick={async () => {
                              await api.toggleScheduledJob(job.id, !job.enabled);
                              loadAll();
                            }}
                            className="m3-btn-tonal p-1.5"
                            title={job.enabled ? 'Pausieren' : 'Aktivieren'}
                          >
                            {job.enabled ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteScheduledJob(job.id);
                              loadAll();
                            }}
                            className="m3-btn-danger p-1.5"
                            title="Löschen"
                          >
                            <Trash2 className="w-3 h-3" />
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
      </div>
    </div>
  );
}
