import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Activity,
  ArrowUp,
  Download,
  File,
  FileCode2,
  Folder,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import { useI18n } from '../i18n';
import type { FileEntry, NodeSummary, Role } from '../types';

interface FilesViewProps {
  node: NodeSummary | null;
  nodes?: NodeSummary[];
  userRole: Role;
  onToast: (msg: string) => void;
}

const EDITABLE_EXT =
  /\.(conf|cfg|ini|toml|ya?ml|json|env|service|timer|socket|mount|sh|bash|zsh|py|rs|ts|tsx|js|jsx|css|html|xml|md|txt|log|sql|csv|properties|dockerfile)$/i;
const EDITABLE_NAMES = /^(caddyfile|dockerfile|makefile|hosts|fstab|crontab|sshd_config|nginx\.conf|resolv\.conf|\.bashrc|\.zshrc|\.profile)$/i;

function isLikelyTextFile(entry: FileEntry): boolean {
  if (entry.is_dir) return false;
  if (entry.size > 2 * 1024 * 1024) return false;
  return EDITABLE_EXT.test(entry.name) || EDITABLE_NAMES.test(entry.name);
}

function isLogFile(entry: FileEntry): boolean {
  if (entry.is_dir) return false;
  return /\.(log|out|err|txt)$/i.test(entry.name) || entry.path.includes('/var/log/');
}

function renderTailLine(line: string, idx: number) {
  const isErr = /\b(ERROR|ERR|FATAL|CRITICAL|PANIC|EXCEPTION|FAIL(ED)?)\b/i.test(line);
  const isWarn = !isErr && /\b(WARN(ING)?|DEPRECATED|RETRY)\b/i.test(line);
  return (
    <div
      key={idx}
      className="px-2 py-0.5 rounded whitespace-pre-wrap break-all"
      style={
        isErr
          ? { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
          : isWarn
            ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
            : undefined
      }
    >
      {line || ' '}
    </div>
  );
}

export function FilesView({ node, nodes = [], userRole, onToast }: FilesViewProps) {
  const { t, locale } = useI18n();
  const isDe = locale === 'de';
  const [path, setPath] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);

  // Code Editor state
  const [editorFile, setEditorFile] = useState<FileEntry | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [editorOriginal, setEditorOriginal] = useState('');
  const [editorLoading, setEditorLoading] = useState(false);
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorBackup, setEditorBackup] = useState(true);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');

  // Live Tail state
  const [tailFile, setTailFile] = useState<FileEntry | null>(null);
  const [tailLines, setTailLines] = useState<string[]>([]);
  const [tailPaused, setTailPaused] = useState(false);
  const [tailFilter, setTailFilter] = useState('');
  const [tailSize, setTailSize] = useState<number>(0);
  const tailOffsetRef = useRef<number | undefined>(undefined);
  const tailEndRef = useRef<HTMLDivElement | null>(null);

  // Remote-to-Remote Transfer state
  const [transferEntry, setTransferEntry] = useState<FileEntry | null>(null);
  const [transferTargetNodeId, setTransferTargetNodeId] = useState('');
  const [transferTargetPath, setTransferTargetPath] = useState('');
  const [transferring, setTransferring] = useState(false);

  const otherOnlineNodes = useMemo(
    () => nodes.filter((n) => n.status === 'online' && n.id !== node?.id),
    [nodes, node?.id]
  );

  async function loadDir(targetPath: string) {
    if (!node || node.status !== 'online') return;
    setLoading(true);
    try {
      const res = await api.listFiles(node.id, targetPath);
      setPath(res.path);
      setEntries(res.entries);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to list directory');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (node && node.status === 'online') loadDir('.');
    else setEntries([]);
    setEditorFile(null);
    setTailFile(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

  function goUp() {
    if (path === '/' || path === '.') return;
    const parts = path.replace(/\/+$/, '').split('/');
    parts.pop();
    loadDir(parts.length <= 1 ? '/' : parts.join('/'));
  }

  async function handleUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !node) return;
    const target = `${path.replace(/\/+$/, '')}/${file.name}`;
    try {
      const res = await api.uploadFile(node.id, target, await file.arrayBuffer());
      onToast(`Uploaded ${formatBytes(res.bytes)} to ${res.path}`);
      loadDir(path);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      e.target.value = '';
    }
  }

  async function openEditor(entry: FileEntry) {
    if (!node) return;
    setEditorFile(entry);
    setEditorLoading(true);
    setFindOpen(false);
    try {
      const text = await api.readTextFile(node.id, entry.path);
      setEditorContent(text);
      setEditorOriginal(text);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Datei konnte nicht geladen werden');
      setEditorFile(null);
    } finally {
      setEditorLoading(false);
    }
  }

  async function saveEditor() {
    if (!node || !editorFile || userRole === 'viewer') return;
    setEditorSaving(true);
    try {
      const res = await api.uploadFile(node.id, editorFile.path, editorContent, editorBackup);
      setEditorOriginal(editorContent);
      onToast(
        isDe
          ? `Gespeichert (${formatBytes(res.bytes)})${editorBackup ? ' · .bak erstellt' : ''}`
          : `Saved (${formatBytes(res.bytes)})${editorBackup ? ' · .bak created' : ''}`
      );
      loadDir(path);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Speichern fehlgeschlagen');
    } finally {
      setEditorSaving(false);
    }
  }

  async function restartSystemdUnit() {
    if (!node || !editorFile) return;
    try {
      const res = await api.nodeServiceAction(node.id, editorFile.name, 'restart');
      onToast(res.message || `${editorFile.name} neu gestartet`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Service-Neustart fehlgeschlagen');
    }
  }

  function openTail(entry: FileEntry) {
    setTailFile(entry);
    setTailLines([]);
    setTailPaused(false);
    setTailFilter('');
    tailOffsetRef.current = undefined;
  }

  // Live tail poller
  useEffect(() => {
    if (!tailFile || !node || tailPaused) return;
    let cancelled = false;

    async function pollTail() {
      if (!tailFile || !node) return;
      try {
        const res = await api.tailFile(node.id, tailFile.path, tailOffsetRef.current);
        if (cancelled) return;
        const rotated =
          tailOffsetRef.current !== undefined && res.next_offset < tailOffsetRef.current;
        tailOffsetRef.current = res.next_offset;
        setTailSize(res.file_size);
        if (res.content) {
          const chunk = res.content.split(/\r?\n/);
          setTailLines((prev) => {
            const base = rotated ? [] : prev;
            const merged = [...base, ...chunk];
            return merged.slice(-800);
          });
          window.setTimeout(() => {
            tailEndRef.current?.scrollIntoView({ behavior: 'auto' });
          }, 20);
        }
      } catch {
        // ignore transient tail errors
      }
    }

    pollTail();
    const timer = window.setInterval(pollTail, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tailFile, node, tailPaused]);

  function openTransfer(entry: FileEntry) {
    setTransferEntry(entry);
    setTransferTargetNodeId(otherOnlineNodes[0]?.id ?? '');
    setTransferTargetPath(entry.path);
  }

  async function executeTransfer() {
    if (!node || !transferEntry || !transferTargetNodeId || !transferTargetPath.trim()) return;
    setTransferring(true);
    try {
      const res = await api.transferFile(
        node.id,
        transferEntry.path,
        transferTargetNodeId,
        transferTargetPath.trim(),
        true
      );
      const targetName =
        otherOnlineNodes.find((n) => n.id === transferTargetNodeId)?.hostname ?? 'Ziel-Node';
      onToast(
        isDe
          ? `${formatBytes(res.bytes)} direkt an ${targetName} übertragen`
          : `Transferred ${formatBytes(res.bytes)} directly to ${targetName}`
      );
      setTransferEntry(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Transfer fehlgeschlagen');
    } finally {
      setTransferring(false);
    }
  }

  if (!node) {
    return (
      <div className="text-xs px-1" style={{ color: 'var(--md-on-surface-muted)' }}>
        {t('files.selectNode')}
      </div>
    );
  }

  const editorDirty = editorContent !== editorOriginal;
  const lineCount = editorContent.split('\n').length;
  const filteredTailLines = tailFilter.trim()
    ? tailLines.filter((l) => l.toLowerCase().includes(tailFilter.trim().toLowerCase()))
    : tailLines;

  return (
    <div className="max-w-6xl space-y-4">
      <div className="px-1">
        <h1 className="text-3xl m3-display">
          {t('files.title')} · {node.hostname}
        </h1>
      </div>

      <div className="m3-card p-3 flex flex-wrap items-center gap-2">
        <button onClick={goUp} className="m3-btn-tonal p-2" title="..">
          <ArrowUp className="w-4 h-4" />
        </button>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && loadDir(path)}
          className="m3-input flex-1 min-w-[220px] px-4 py-2 text-xs font-mono rounded-full!"
        />
        <button
          onClick={() => loadDir(path)}
          disabled={loading}
          className="m3-btn-tonal px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('common.refresh')}
        </button>
        {userRole !== 'viewer' && (
          <label className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            {t('files.upload')}
            <input type="file" onChange={handleUpload} className="hidden" />
          </label>
        )}
      </div>

      <div className="m3-card overflow-hidden">
        {entries.length === 0 ? (
          <div className="p-8 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
            {loading ? t('common.loading') : t('files.empty')}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {entries.map((entry) => {
              const editable = isLikelyTextFile(entry);
              const tailable = isLogFile(entry) || editable;
              return (
                <div
                  key={entry.path}
                  className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--md-surface-low)] transition-colors"
                >
                  <button
                    onClick={() => {
                      if (entry.is_dir) loadDir(entry.path);
                      else if (editable) openEditor(entry);
                    }}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer"
                  >
                    {entry.is_dir ? (
                      <Folder className="w-4 h-4 shrink-0" style={{ color: 'var(--md-primary)' }} />
                    ) : editable ? (
                      <FileCode2
                        className="w-4 h-4 shrink-0"
                        style={{ color: 'var(--md-primary)' }}
                      />
                    ) : (
                      <File className="w-4 h-4 shrink-0 opacity-60" />
                    )}
                    <span className="font-mono font-medium truncate">{entry.name}</span>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="text-[11px] font-mono tabular-nums"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      {entry.is_dir ? '—' : formatBytes(entry.size)}
                    </span>

                    {!entry.is_dir && (
                      <>
                        {editable && (
                          <button
                            onClick={() => openEditor(entry)}
                            className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                            title={isDe ? 'Im Editor öffnen' : 'Open in editor'}
                          >
                            <FileCode2 className="w-3 h-3" />
                            <span className="hidden sm:inline">Edit</span>
                          </button>
                        )}
                        {tailable && (
                          <button
                            onClick={() => openTail(entry)}
                            className="m3-btn-tonal px-2.5 py-1 text-[11px] inline-flex items-center gap-1"
                            title="Live Tail"
                          >
                            <Activity className="w-3 h-3" />
                            <span className="hidden sm:inline">Tail</span>
                          </button>
                        )}
                        {userRole !== 'viewer' && otherOnlineNodes.length > 0 && (
                          <button
                            onClick={() => openTransfer(entry)}
                            className="m3-btn-tonal p-1.5"
                            title={isDe ? 'An anderen Node senden' : 'Send to another node'}
                          >
                            <Send className="w-3 h-3" />
                          </button>
                        )}
                        <a
                          href={`/api/v1/nodes/${node.id}/files/download?path=${encodeURIComponent(entry.path)}`}
                          className="m3-btn-tonal p-1.5"
                          title={t('files.download')}
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Integrated Code / Config Editor Modal */}
      {editorFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10,10,18,0.6)', backdropFilter: 'blur(4px)' }}
          onClick={() => {
            if (!editorDirty || confirm(isDe ? 'Ungespeicherte Änderungen verwerfen?' : 'Discard unsaved changes?')) {
              setEditorFile(null);
            }
          }}
        >
          <div
            className="w-full max-w-5xl h-[82vh] rounded-[26px] border flex flex-col overflow-hidden m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                void saveEditor();
              } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                setFindOpen((o) => !o);
              }
            }}
          >
            {/* Editor Header */}
            <div
              className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <FileCode2 className="w-4 h-4 shrink-0" style={{ color: 'var(--md-primary)' }} />
                <span className="font-mono text-xs font-bold truncate">{editorFile.path}</span>
                {editorDirty && (
                  <span
                    className="text-[10px] font-mono px-2 py-0.5 rounded-full font-semibold"
                    style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                  >
                    {isDe ? 'Geändert' : 'Modified'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setFindOpen((o) => !o)}
                  className="m3-btn-tonal p-1.5"
                  title="Suchen & Ersetzen (Ctrl+F)"
                >
                  <Search className="w-3.5 h-3.5" />
                </button>
                {editorFile.name.endsWith('.service') && userRole !== 'viewer' && (
                  <button
                    type="button"
                    onClick={() => void restartSystemdUnit()}
                    className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    {isDe ? 'Unit neu starten' : 'Restart unit'}
                  </button>
                )}
                {userRole !== 'viewer' && (
                  <>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-mono cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={editorBackup}
                        onChange={(e) => setEditorBackup(e.target.checked)}
                      />
                      .bak
                    </label>
                    <button
                      type="button"
                      disabled={editorSaving || !editorDirty}
                      onClick={() => void saveEditor()}
                      className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {editorSaving
                        ? isDe
                          ? 'Speichere…'
                          : 'Saving…'
                        : isDe
                          ? 'Speichern (Ctrl+S)'
                          : 'Save (Ctrl+S)'}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setEditorFile(null)}
                  className="m3-btn-tonal p-1.5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Find & Replace Bar */}
            {findOpen && (
              <div
                className="px-5 py-2 border-b flex flex-wrap items-center gap-2 text-xs"
                style={{
                  background: 'var(--md-surface-container)',
                  borderColor: 'var(--md-outline-variant)',
                }}
              >
                <input
                  value={findText}
                  onChange={(e) => setFindText(e.target.value)}
                  placeholder={isDe ? 'Suchen…' : 'Find…'}
                  className="m3-input px-3 py-1 text-xs font-mono w-48"
                />
                <input
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  placeholder={isDe ? 'Ersetzen durch…' : 'Replace with…'}
                  className="m3-input px-3 py-1 text-xs font-mono w-48"
                />
                <button
                  type="button"
                  disabled={!findText}
                  onClick={() => {
                    if (!findText) return;
                    setEditorContent((prev) => prev.split(findText).join(replaceText));
                  }}
                  className="m3-btn-tonal px-3 py-1 text-xs"
                >
                  {isDe ? 'Alle ersetzen' : 'Replace all'}
                </button>
              </div>
            )}

            {/* Editor Body with Line Numbers */}
            <div className="flex-1 min-h-0 flex overflow-hidden" style={{ background: 'var(--md-surface-low)' }}>
              {editorLoading ? (
                <div className="flex-1 flex items-center justify-center text-xs opacity-60">
                  {t('common.loading')}
                </div>
              ) : (
                <>
                  <div
                    className="py-3 px-2.5 text-right text-[11px] font-mono select-none overflow-hidden border-r"
                    style={{
                      color: 'var(--md-on-surface-muted)',
                      borderColor: 'var(--md-outline-variant)',
                      minWidth: '3.2rem',
                      lineHeight: '1.45rem',
                    }}
                  >
                    {Array.from({ length: Math.min(lineCount, 4000) }, (_, i) => (
                      <div key={i}>{i + 1}</div>
                    ))}
                  </div>
                  <textarea
                    value={editorContent}
                    readOnly={userRole === 'viewer'}
                    onChange={(e) => setEditorContent(e.target.value)}
                    spellCheck={false}
                    className="flex-1 p-3 bg-transparent outline-none resize-none font-mono text-xs overflow-auto"
                    style={{ lineHeight: '1.45rem', color: 'var(--md-on-surface)' }}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Live Tail Modal */}
      {tailFile && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10,10,18,0.6)', backdropFilter: 'blur(4px)' }}
          onClick={() => setTailFile(null)}
        >
          <div
            className="w-full max-w-5xl h-[80vh] rounded-[26px] border flex flex-col overflow-hidden m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <Activity
                  className={`w-4 h-4 shrink-0 ${tailPaused ? '' : 'animate-pulse'}`}
                  style={{ color: tailPaused ? 'var(--md-on-surface-muted)' : 'var(--md-online)' }}
                />
                <span className="font-mono text-xs font-bold truncate">
                  Live Tail · {tailFile.path}
                </span>
                <span className="text-[11px] font-mono opacity-60">{formatBytes(tailSize)}</span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={tailFilter}
                  onChange={(e) => setTailFilter(e.target.value)}
                  placeholder={isDe ? 'Filter (z. B. ERROR)…' : 'Filter (e.g. ERROR)…'}
                  className="m3-input px-3 py-1 text-xs font-mono w-44"
                />
                <button
                  type="button"
                  onClick={() => setTailPaused((p) => !p)}
                  className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  {tailPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                  {tailPaused ? 'Resume' : 'Pause'}
                </button>
                <button
                  type="button"
                  onClick={() => setTailFile(null)}
                  className="m3-btn-tonal p-1.5"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              className="flex-1 overflow-auto p-3 font-mono text-[11px] space-y-0.5"
              style={{ background: 'var(--md-surface-low)', color: 'var(--md-on-surface)' }}
            >
              {filteredTailLines.length === 0 ? (
                <div className="opacity-60 p-4 text-center">
                  {isDe ? 'Warte auf neue Zeilen…' : 'Waiting for lines…'}
                </div>
              ) : (
                filteredTailLines.map((line, i) => renderTailLine(line, i))
              )}
              <div ref={tailEndRef} />
            </div>
          </div>
        </div>
      )}

      {/* Remote-to-Remote Transfer Modal (Node A -> Node B) */}
      {transferEntry && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10,10,18,0.55)', backdropFilter: 'blur(4px)' }}
          onClick={() => setTransferEntry(null)}
        >
          <div
            className="w-full max-w-md rounded-[26px] border p-5 space-y-4 m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Send className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                {isDe ? 'Direkt an anderen Node senden' : 'Transfer to another node'}
              </div>
              <button onClick={() => setTransferEntry(null)} className="m3-btn-tonal p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="opacity-65 mb-1">{isDe ? 'Quelle' : 'Source'}</div>
                <div
                  className="px-3 py-2 rounded-xl font-mono truncate"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {node.hostname}:{transferEntry.path}
                </div>
              </div>
              <div>
                <label className="block opacity-65 mb-1">{isDe ? 'Ziel-Node' : 'Target node'}</label>
                <select
                  value={transferTargetNodeId}
                  onChange={(e) => setTransferTargetNodeId(e.target.value)}
                  className="m3-input w-full px-3 py-2 text-xs font-mono"
                >
                  {otherOnlineNodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.hostname} ({n.ip_address ?? n.arch})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block opacity-65 mb-1">{isDe ? 'Zielpfad' : 'Target path'}</label>
                <input
                  value={transferTargetPath}
                  onChange={(e) => setTransferTargetPath(e.target.value)}
                  className="m3-input w-full px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTransferEntry(null)}
                className="m3-btn-tonal px-3.5 py-1.5 text-xs"
              >
                {isDe ? 'Abbrechen' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={transferring || !transferTargetNodeId || !transferTargetPath.trim()}
                onClick={() => void executeTransfer()}
                className="m3-btn-filled px-4 py-1.5 text-xs inline-flex items-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {transferring ? (isDe ? 'Übertrage…' : 'Transferring…') : isDe ? 'Senden' : 'Send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
