import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { useI18n } from '../i18n';
import type { NodeSummary } from '../types';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  nodes: NodeSummary[];
  onSelectNode: (id: string) => void;
  onSwitchGlobal: (section: 'dashboard' | 'scripts' | 'replays' | 'users' | 'security') => void;
}

export function CommandPalette({
  open,
  onClose,
  nodes,
  onSelectNode,
  onSwitchGlobal,
}: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  if (!open) return null;

  const actions = [
    { id: 'v-dash', label: t('nav.dashboard'), category: t('cmdk.catView'), run: () => onSwitchGlobal('dashboard') },
    { id: 'v-scripts', label: t('nav.scripts'), category: t('cmdk.catView'), run: () => onSwitchGlobal('scripts') },
    { id: 'v-replays', label: t('nav.replays'), category: t('cmdk.catView'), run: () => onSwitchGlobal('replays') },
    { id: 'v-users', label: t('nav.users'), category: t('cmdk.catView'), run: () => onSwitchGlobal('users') },
    { id: 'v-security', label: t('nav.security'), category: t('cmdk.catView'), run: () => onSwitchGlobal('security') },
    ...nodes.map((n) => ({
      id: `n-${n.id}`,
      label: `${n.hostname} (${n.status}) — ${n.ip_address ?? n.arch}`,
      category: t('cmdk.catNode'),
      run: () => onSelectNode(n.id),
    })),
  ].filter((a) => a.label.toLowerCase().includes(query.toLowerCase()));

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[13vh] p-4"
      style={{ background: 'rgba(10, 10, 18, 0.48)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[26px] overflow-hidden border m3-pop"
        style={{
          background: 'var(--md-surface-card)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-2)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-3 px-5 py-3.5 border-b"
          style={{ borderColor: 'var(--md-outline-variant)' }}
        >
          <Search className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('cmdk.placeholder')}
            className="w-full bg-transparent text-sm focus:outline-none"
            style={{ color: 'var(--md-on-surface)' }}
          />
          <kbd
            className="text-[10px] font-mono px-2 py-0.5 rounded-full"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-muted)',
            }}
          >
            ESC
          </kbd>
        </div>
        <div className="max-h-80 overflow-y-auto p-2 space-y-1">
          {actions.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('cmdk.noMatches')}
            </div>
          ) : (
            actions.map((action) => (
              <button
                key={action.id}
                onClick={() => {
                  action.run();
                  onClose();
                }}
                className="w-full px-3.5 py-2.5 rounded-2xl text-left flex items-center justify-between text-xs cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
              >
                <span className="font-mono font-medium" style={{ color: 'var(--md-on-surface)' }}>
                  {action.label}
                </span>
                <span
                  className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full"
                  style={{
                    background: 'var(--md-surface-container)',
                    color: 'var(--md-on-surface-variant)',
                  }}
                >
                  {action.category}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
