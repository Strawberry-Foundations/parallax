import { useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Copy,
  History,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { NodeSummary, Role, ScriptRecord, ScriptRunRecord } from '../types';

interface NodeScriptsViewProps {
  node: NodeSummary;
  userRole: Role;
  onToast: (msg: string) => void;
}

export function NodeScriptsView({ node, userRole, onToast }: NodeScriptsViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';

  const [scripts, setScripts] = useState<ScriptRecord[]>([]);
  const [runs, setRuns] = useState<ScriptRunRecord[]>([]);
  const [search, setSearch] = useState('');

  // Selected script / ad-hoc runner
  const [selectedScript, setSelectedScript] = useState<ScriptRecord | null>(null);
  const [command, setCommand] = useState('uname -a && uptime');
  const [shell, setShell] = useState('bash');
  const [argsStr, setArgsStr] = useState('');
  const [timeoutSecs, setTimeoutSecs] = useState(60);
  const [queueOffline, setQueueOffline] = useState(true);
  const [running, setRunning] = useState(false);
  const [liveResult, setLiveResult] = useState<ScriptRunRecord | null>(null);
  const [modalRun, setModalRun] = useState<ScriptRunRecord | null>(null);

  async function refresh() {
    try {
      const [sc, allRuns] = await Promise.all([api.listScripts(), api.listScriptRuns()]);
      setScripts(sc);
      setRuns(allRuns.filter((r) => r.node_id === node.id));
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    refresh();
    setLiveResult(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  const filteredScripts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return scripts;
    return scripts.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q)
    );
  }, [scripts, search]);

  function pickScript(s: ScriptRecord) {
    setSelectedScript(s);
    setCommand(s.content);
    setShell(s.shell || 'bash');
    setArgsStr((s.default_args ?? []).join(' '));
    setTimeoutSecs(s.timeout_secs || 60);
  }

  async function executeOnNode() {
    if (!command.trim()) {
      return onToast(isDe ? 'Bitte ein Skript oder einen Befehl angeben.' : 'Please provide a script or command.');
    }
    setRunning(true);
    try {
      const argsList = argsStr
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.runBulkScript([node.id], command, selectedScript?.id, {
        shell,
        args: argsList,
        timeout_secs: timeoutSecs,
        queue_offline: queueOffline,
      });
      if (res[0]) {
        setLiveResult(res[0]);
        onToast(
          res[0].status === 'queued'
            ? isDe
              ? `Gerät offline — Skript in Offline-Queue eingereiht.`
              : `Device offline — script queued for reconnect.`
            : isDe
              ? `Ausgeführt (Exit ${res[0].exit_code}, ${res[0].duration_ms ?? 0} ms)`
              : `Executed (Exit ${res[0].exit_code}, ${res[0].duration_ms ?? 0} ms)`
        );
      }
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="max-w-7xl space-y-5 pb-8">
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl m3-display">
            {isDe ? 'Skripte ausführen' : 'Run Scripts'} · {node.hostname}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? 'Wähle ein gespeichertes Skript aus der Bibliothek oder starte einen Ad-hoc-Befehl direkt auf diesem Gerät.'
              : 'Pick a saved script from the library or run an ad-hoc command directly on this device.'}
          </p>
        </div>
        <button onClick={refresh} className="m3-btn-tonal px-3 py-2 text-xs inline-flex items-center gap-1.5">
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{t('common.refresh')}</span>
        </button>
      </div>

      {/* Main Split: Library Picker (Left) + Runner & Live Output (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Script Library Picker */}
        <div className="lg:col-span-4 m3-card p-4 space-y-3 flex flex-col max-h-[600px]">
          <div className="flex items-center gap-2 text-sm font-bold px-1">
            <BookMarked className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            <span>{isDe ? 'Script-Bibliothek' : 'Script Library'} ({scripts.length})</span>
          </div>
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-2.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isDe ? 'Bibliothek durchsuchen…' : 'Search library…'}
              className="m3-input w-full pl-8 pr-3 py-1.5 text-xs rounded-full!"
            />
          </div>
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
            {filteredScripts.map((s) => {
              const active = selectedScript?.id === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() => pickScript(s)}
                  className="w-full text-left p-3 rounded-2xl border cursor-pointer transition-all"
                  style={
                    active
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                          borderColor: 'var(--md-primary)',
                        }
                      : {
                          background: 'var(--md-surface-container)',
                          borderColor: 'transparent',
                        }
                  }
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold truncate">{s.name}</span>
                    <span className="text-[10px] font-mono opacity-80 shrink-0">{s.shell}</span>
                  </div>
                  <div className="text-[11px] opacity-75 truncate mt-0.5">{s.description}</div>
                  <div className="flex items-center gap-1.5 mt-1.5 text-[10px] font-mono opacity-75">
                    <span>{s.category}</span>
                    <span>·</span>
                    <span>{s.timeout_secs}s</span>
                    {s.is_builtin && (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-0.5">
                          <Sparkles className="w-2.5 h-2.5" /> Built-in
                        </span>
                      </>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Runner + Live Output */}
        <div className="lg:col-span-8 space-y-4">
          <div className="m3-card p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Terminal className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                <span>
                  {selectedScript
                    ? selectedScript.name
                    : isDe
                      ? 'Ad-hoc Befehl'
                      : 'Ad-hoc Command'}
                </span>
              </div>
              {selectedScript && (
                <button
                  onClick={() => setSelectedScript(null)}
                  className="text-[11px] opacity-70 hover:opacity-100 cursor-pointer"
                >
                  {isDe ? 'Auswahl aufheben' : 'Clear selection'}
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <select
                value={shell}
                onChange={(e) => setShell(e.target.value)}
                className="m3-input px-3 py-2 text-xs font-mono"
              >
                <option value="bash">bash</option>
                <option value="sh">sh</option>
                <option value="python3">python3</option>
                <option value="powershell">powershell</option>
              </select>
              <input
                value={argsStr}
                onChange={(e) => setArgsStr(e.target.value)}
                placeholder={isDe ? 'Parameter / Argumente (optional)' : 'CLI arguments (optional)'}
                className="m3-input px-3 py-2 text-xs font-mono sm:col-span-2"
              />
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] opacity-70">Timeout:</span>
                <input
                  type="number"
                  min={5}
                  max={3600}
                  value={timeoutSecs}
                  onChange={(e) => setTimeoutSecs(Number(e.target.value) || 60)}
                  className="m3-input flex-1 px-2.5 py-2 text-xs font-mono"
                />
              </div>
            </div>

            <textarea
              rows={5}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              className="m3-input w-full px-3.5 py-2.5 text-xs font-mono"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              {node.status !== 'online' ? (
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={queueOffline}
                    onChange={(e) => setQueueOffline(e.target.checked)}
                  />
                  <span>
                    {isDe
                      ? 'Gerät offline — bei Reconnect automatisch ausführen'
                      : 'Device offline — queue for reconnect'}
                  </span>
                </label>
              ) : (
                <span className="text-xs font-mono" style={{ color: 'var(--md-online)' }}>
                  ● {node.hostname} {isDe ? 'bereit' : 'ready'}
                </span>
              )}

              {userRole !== 'viewer' && (
                <button
                  onClick={executeOnNode}
                  disabled={running || (node.status !== 'online' && !queueOffline)}
                  className="m3-btn-filled px-5 py-2 text-xs inline-flex items-center gap-2"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>
                    {running
                      ? t('scripts.running')
                      : isDe
                        ? 'Auf diesem Gerät ausführen'
                        : 'Run on this device'}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* Live Output Box */}
          {liveResult && (
            <div className="m3-card p-5 space-y-3 m3-enter">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold">
                    {isDe ? 'Live-Output' : 'Live Output'}
                  </span>
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold uppercase"
                    style={
                      liveResult.status === 'queued'
                        ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
                        : liveResult.exit_code === 0
                          ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                          : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                    }
                  >
                    {liveResult.status === 'queued' ? 'QUEUED' : `EXIT ${liveResult.exit_code}`}
                  </span>
                  {liveResult.duration_ms != null && (
                    <span className="text-xs font-mono opacity-70">{liveResult.duration_ms} ms</span>
                  )}
                </div>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(
                      `${liveResult.stdout}\n${liveResult.stderr}`.trim()
                    );
                    onToast(t('common.copied'));
                  }}
                  className="m3-btn-tonal p-1.5"
                  title={t('common.copy')}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
              <pre
                className="rounded-2xl p-4 text-xs font-mono whitespace-pre-wrap max-h-80 overflow-auto"
                style={{ background: 'var(--md-surface-low)' }}
              >
                {liveResult.stdout || (isDe ? '(keine stdout-Ausgabe)' : '(no stdout)')}
              </pre>
              {liveResult.stderr && (
                <pre
                  className="rounded-2xl p-4 text-xs font-mono whitespace-pre-wrap max-h-60 overflow-auto"
                  style={{
                    background: 'var(--md-offline-container)',
                    color: 'var(--md-offline)',
                  }}
                >
                  {liveResult.stderr}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Local Run History for this Device */}
      <div className="m3-card p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold">
          <History className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          <span>
            {isDe ? 'Lokale Run-Historie' : 'Device Run History'} ({runs.length})
          </span>
        </div>

        {runs.length === 0 ? (
          <div
            className="p-4 rounded-2xl text-xs"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-muted)',
            }}
          >
            {isDe
              ? 'Noch keine Skript-Ausführungen auf diesem Gerät.'
              : 'No script executions recorded for this device yet.'}
          </div>
        ) : (
          <div className="space-y-1.5">
            {runs.slice(0, 30).map((r) => (
              <button
                key={r.id}
                onClick={() => setModalRun(r)}
                className="w-full px-4 py-2.5 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs text-left cursor-pointer hover:brightness-95 transition-all"
                style={{ background: 'var(--md-surface-container)' }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold shrink-0"
                    style={
                      r.exit_code === 0
                        ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                        : r.exit_code === null
                          ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
                          : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                    }
                  >
                    {r.exit_code === null ? 'RUN' : r.exit_code}
                  </span>
                  <span className="font-mono truncate max-w-xl">
                    {r.command.split('\n')[0]}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[11px] font-mono opacity-70 shrink-0">
                  {r.duration_ms != null && <span>{r.duration_ms} ms</span>}
                  <span>{new Date(r.started_at).toLocaleString()}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Output Modal */}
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
              <div className="flex items-center gap-2">
                <span className="font-mono font-bold text-sm">{node.hostname}</span>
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
              <button onClick={() => setModalRun(null)} className="m3-btn-tonal p-2">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto space-y-3 flex-1">
              <pre
                className="rounded-2xl p-3.5 text-xs font-mono whitespace-pre-wrap"
                style={{ background: 'var(--md-surface-low)' }}
              >
                {modalRun.stdout || (isDe ? '(keine Ausgabe)' : '(empty)')}
              </pre>
              {modalRun.stderr && (
                <pre
                  className="rounded-2xl p-3.5 text-xs font-mono whitespace-pre-wrap"
                  style={{
                    background: 'var(--md-offline-container)',
                    color: 'var(--md-offline)',
                  }}
                >
                  {modalRun.stderr}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
