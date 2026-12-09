import { useEffect, useRef, useState } from 'react';
import * as AsciinemaPlayer from 'asciinema-player';
import { Pin, PinOff, Play, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { Role, TerminalSessionSummary } from '../types';

interface RecordingsViewProps {
  userRole: Role;
  siteId?: string | null;
  onToast: (msg: string) => void;
}

export function RecordingsView({ userRole, siteId, onToast }: RecordingsViewProps) {
  const { t } = useI18n();
  const [recordings, setRecordings] = useState<TerminalSessionSummary[]>([]);
  const [active, setActive] = useState<TerminalSessionSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const mountRef = useRef<HTMLDivElement | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      setRecordings(await api.listRecordings(siteId));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [siteId]);

  useEffect(() => {
    if (!active || !mountRef.current) return;
    mountRef.current.innerHTML = '';
    const player = AsciinemaPlayer.create(
      `/api/v1/recordings/${active.id}/cast`,
      mountRef.current,
      { autoPlay: true, theme: 'monokai', fit: 'width' }
    );
    return () => {
      player?.dispose?.();
    };
  }, [active]);

  async function togglePin(rec: TerminalSessionSummary) {
    try {
      await api.pinRecording(rec.id, !rec.pinned);
      onToast(!rec.pinned ? 'Recording pinned (protected from auto-cleanup).' : 'Recording unpinned.');
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update pin');
    }
  }

  async function handleDelete(rec: TerminalSessionSummary) {
    if (!confirm(`Permanently delete recording ${rec.id.slice(0, 8)}?`)) return;
    try {
      await api.deleteRecording(rec.id);
      if (active?.id === rec.id) setActive(null);
      onToast('Recording deleted.');
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete recording');
    }
  }

  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex items-center justify-between px-1">
        <div>
          <h1 className="text-3xl m3-display">{t('rec.title')}</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {t('rec.subtitle')}
          </p>
        </div>
        <button
          onClick={refresh}
          className="m3-btn-tonal px-4 py-2 text-xs inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {t('common.refresh')}
        </button>
      </div>

      {active && (
        <div className="m3-card p-5 space-y-3 m3-pop">
          <div className="flex items-center justify-between text-xs font-mono">
            <span style={{ color: 'var(--md-on-surface-variant)' }}>
              <strong style={{ color: 'var(--md-on-surface)' }}>
                {active.hostname ?? active.node_id}
              </strong>{' '}
              · {active.user_id} · {new Date(active.started_at).toLocaleString()}
            </span>
            <button onClick={() => setActive(null)} className="m3-btn-tonal px-3 py-1 text-xs">
              {t('rec.closePlayer')}
            </button>
          </div>
          <div ref={mountRef} className="rounded-2xl overflow-hidden" />
        </div>
      )}

      <div className="m3-card overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead
            className="text-[11px] uppercase tracking-wider"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            <tr>
              <th className="px-5 py-3 font-semibold">{t('rec.colSession')}</th>
              <th className="px-5 py-3 font-semibold">{t('rec.colNode')}</th>
              <th className="px-5 py-3 font-semibold">{t('rec.colOperator')}</th>
              <th className="px-5 py-3 font-semibold">{t('rec.colStarted')}</th>
              <th className="px-5 py-3 font-semibold">{t('rec.colEnded')}</th>
              <th className="px-5 py-3 font-semibold text-right">{t('rec.colReplay')}</th>
            </tr>
          </thead>
          <tbody className="divide-y font-mono" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {recordings.length === 0 ? (
              <tr>
                <td
                  colSpan={6}
                  className="px-5 py-10 text-center"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  {t('rec.empty')}
                </td>
              </tr>
            ) : (
              recordings.map((rec) => (
                <tr key={rec.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                  <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-variant)' }}>
                    <span className="inline-flex items-center gap-1.5">
                      {rec.pinned && (
                        <Pin className="w-3 h-3" style={{ color: 'var(--md-primary)' }} />
                      )}
                      {rec.id.slice(0, 8)}
                    </span>
                  </td>
                  <td className="px-5 py-3 font-semibold">
                    {rec.hostname ?? rec.node_id.slice(0, 8)}
                  </td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>
                    {rec.user_id}
                  </td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {new Date(rec.started_at).toLocaleString()}
                  </td>
                  <td className="px-5 py-3" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {rec.ended_at ? new Date(rec.ended_at).toLocaleString() : t('common.active')}
                  </td>
                  <td className="px-5 py-3 text-right space-x-1.5">
                    <button
                      onClick={() => setActive(rec)}
                      className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                    >
                      <Play className="w-3 h-3" />
                      {t('rec.play')}
                    </button>
                    {userRole !== 'viewer' && (
                      <button
                        onClick={() => togglePin(rec)}
                        className="m3-btn-outlined p-1.5"
                        title={rec.pinned ? 'Unpin recording' : 'Pin (keep forever)'}
                      >
                        {rec.pinned ? (
                          <PinOff className="w-3.5 h-3.5" />
                        ) : (
                          <Pin className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                    {userRole === 'admin' && (
                      <button
                        onClick={() => handleDelete(rec)}
                        className="m3-btn-danger p-1.5"
                        title={t('common.delete')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
