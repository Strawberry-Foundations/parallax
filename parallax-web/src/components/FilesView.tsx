import { useEffect, useState, type ChangeEvent } from 'react';
import { ArrowUp, Download, File, Folder, RefreshCw, Upload } from 'lucide-react';
import { api, formatBytes } from '../api';
import { useI18n } from '../i18n';
import type { FileEntry, NodeSummary, Role } from '../types';

interface FilesViewProps {
  node: NodeSummary | null;
  userRole: Role;
  onToast: (msg: string) => void;
}

export function FilesView({ node, userRole, onToast }: FilesViewProps) {
  const { t } = useI18n();
  const [path, setPath] = useState('.');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);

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

  if (!node) {
    return (
      <div className="text-xs px-1" style={{ color: 'var(--md-on-surface-muted)' }}>
        {t('files.selectNode')}
      </div>
    );
  }

  return (
    <div className="max-w-6xl space-y-4">
      <div className="px-1">
        <h1 className="text-3xl m3-display">
          {t('files.title')} · {node.hostname}
        </h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
          {t('files.subtitle')}
        </p>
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
          className="m3-btn-tonal px-4 py-2 text-xs inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('files.list')}
        </button>
        {userRole === 'admin' && (
          <label className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5">
            <Upload className="w-3.5 h-3.5" />
            {t('files.upload')}
            <input type="file" className="hidden" onChange={handleUpload} />
          </label>
        )}
      </div>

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
              <th className="px-5 py-3 font-semibold">{t('files.colName')}</th>
              <th className="px-5 py-3 font-semibold">{t('files.colSize')}</th>
              <th className="px-5 py-3 font-semibold">{t('files.colModified')}</th>
              <th className="px-5 py-3 font-semibold text-right">{t('files.colAction')}</th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {entries.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="px-5 py-10 text-center"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  {node.status === 'online' ? t('files.empty') : t('common.offline')}
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr key={entry.path} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-5 py-2.5">
                    {entry.is_dir ? (
                      <button
                        onClick={() => loadDir(entry.path)}
                        className="inline-flex items-center gap-2 hover:underline cursor-pointer font-semibold"
                        style={{ color: 'var(--md-primary)' }}
                      >
                        <Folder className="w-4 h-4" />
                        {entry.name}
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <File
                          className="w-4 h-4"
                          style={{ color: 'var(--md-on-surface-muted)' }}
                        />
                        {entry.name}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {entry.is_dir ? '—' : formatBytes(entry.size)}
                  </td>
                  <td className="px-5 py-2.5" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {entry.modified ? new Date(entry.modified * 1000).toLocaleString() : '—'}
                  </td>
                  <td className="px-5 py-2.5 text-right">
                    {!entry.is_dir && (
                      <a
                        href={`/api/v1/nodes/${node.id}/files/download?path=${encodeURIComponent(entry.path)}`}
                        className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3 h-3" />
                        {t('files.download')}
                      </a>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
