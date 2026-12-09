import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Cpu,
  FolderOpen,
  Monitor,
  Network,
  RotateCw,
  ScrollText,
  Search,
  Terminal,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { NodeGroup, NodeSummary, Role } from '../types';
import type { DashboardGlobalSection, DashboardNodeTab } from './DashboardView';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  nodes: NodeSummary[];
  groups: NodeGroup[];
  userRole: Role;
  onSelectNode: (id: string, tab?: DashboardNodeTab) => void;
  onSwitchGlobal: (section: DashboardGlobalSection) => void;
  onSelectGroup: (groupId: string) => void;
  onCopyTunnel: (node: NodeSummary) => void;
  onRebootNode: (node: NodeSummary) => void;
}

interface PaletteItem {
  id: string;
  label: string;
  sublabel?: string;
  category: string;
  searchKey: string;
  icon?: typeof Terminal;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  nodes,
  groups,
  userRole,
  onSelectNode,
  onSwitchGlobal,
  onSelectGroup,
  onCopyTunnel,
  onRebootNode,
}: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [open]);

  const actions = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [
      {
        id: 'v-dash',
        label: t('nav.dashboard'),
        category: t('cmdk.catView'),
        searchKey: `dashboard übersicht home ${t('nav.dashboard')}`,
        run: () => onSwitchGlobal('dashboard'),
      },
      {
        id: 'v-alerts',
        label: t('nav.alerts'),
        category: t('cmdk.catView'),
        searchKey: 'alerts webhooks alarms',
        run: () => onSwitchGlobal('alerts'),
      },
      {
        id: 'v-tunnels',
        label: t('nav.tunnels'),
        category: t('cmdk.catView'),
        searchKey: 'tunnels ports forwards',
        run: () => onSwitchGlobal('tunnels'),
      },
      {
        id: 'v-updates',
        label: t('nav.updates'),
        category: t('cmdk.catView'),
        searchKey: 'agent updates releases version',
        run: () => onSwitchGlobal('updates'),
      },
      {
        id: 'v-scripts',
        label: t('nav.scripts'),
        category: t('cmdk.catView'),
        searchKey: `scripts bulk ${t('nav.scripts')}`,
        run: () => onSwitchGlobal('scripts'),
      },
      {
        id: 'v-replays',
        label: t('nav.replays'),
        category: t('cmdk.catView'),
        searchKey: `replays recordings aufzeichnungen ${t('nav.replays')}`,
        run: () => onSwitchGlobal('replays'),
      },
      {
        id: 'v-users',
        label: t('nav.users'),
        category: t('cmdk.catView'),
        searchKey: `users roles benutzer ${t('nav.users')}`,
        run: () => onSwitchGlobal('users'),
      },
      {
        id: 'v-security',
        label: t('nav.security'),
        category: t('cmdk.catView'),
        searchKey: `security tokens api keys audit 2fa ${t('nav.security')}`,
        run: () => onSwitchGlobal('security'),
      },
    ];

    // Groups / Sites quick jump
    for (const g of groups) {
      list.push({
        id: `g-${g.id}`,
        label: `${g.name}`,
        sublabel: g.description || 'Site-Filter aktivieren',
        category: t('cmdk.catGroup'),
        searchKey: `group site gruppe ${g.name} ${g.description}`,
        run: () => {
          onSelectGroup(g.id);
          onSwitchGlobal('dashboard');
        },
      });
    }

    // Raycast/Linear-style Node + Direct Sub-Actions
    for (const n of nodes) {
      const baseSearch = `${n.hostname} ${n.ip_address ?? ''} ${n.arch} ${n.tags.join(' ')}`;
      list.push({
        id: `n-${n.id}-overview`,
        label: `${n.hostname} → Übersicht`,
        sublabel: `${n.status} · ${n.ip_address ?? n.arch}`,
        category: t('cmdk.catNode'),
        searchKey: `${baseSearch} overview übersicht`,
        icon: Activity,
        run: () => onSelectNode(n.id, 'overview'),
      });

      // Only expand all sub-actions when the user is actively typing a query (keeps empty view clean)
      if (q.length > 0) {
        if (n.status === 'online' && userRole !== 'viewer') {
          list.push({
            id: `n-${n.id}-term`,
            label: `${n.hostname} → Terminal öffnen`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} terminal shell ssh bash`,
            icon: Terminal,
            run: () => onSelectNode(n.id, 'terminal'),
          });
        }
        if (n.status === 'online') {
          list.push({
            id: `n-${n.id}-proc`,
            label: `${n.hostname} → Prozesse & Services`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} processes services systemd top`,
            icon: Cpu,
            run: () => onSelectNode(n.id, 'processes'),
          });
          list.push({
            id: `n-${n.id}-logs`,
            label: `${n.hostname} → Logs anzeigen`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} logs journal`,
            icon: ScrollText,
            run: () => onSelectNode(n.id, 'logs'),
          });
          list.push({
            id: `n-${n.id}-files`,
            label: `${n.hostname} → Dateien öffnen`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} files dateien sftp`,
            icon: FolderOpen,
            run: () => onSelectNode(n.id, 'files'),
          });
          list.push({
            id: `n-${n.id}-vnc`,
            label: `${n.hostname} → Desktop (VNC)`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} vnc desktop remote`,
            icon: Monitor,
            run: () => onSelectNode(n.id, 'vnc'),
          });
        }
        list.push({
          id: `n-${n.id}-tunnel`,
          label: `${n.hostname} → Tunnel-Befehl kopieren`,
          category: t('cmdk.catAction'),
          searchKey: `${baseSearch} tunnel port forward`,
          icon: Network,
          run: () => onCopyTunnel(n),
        });
        if (n.status === 'online' && userRole === 'admin') {
          list.push({
            id: `n-${n.id}-reboot`,
            label: `${n.hostname} → Reboot`,
            category: t('cmdk.catAction'),
            searchKey: `${baseSearch} reboot restart power neustart`,
            icon: RotateCw,
            run: () => onRebootNode(n),
          });
        }
      }
    }

    if (!q) return list;
    const tokens = q.split(/\s+/).filter(Boolean);
    return list.filter((a) => {
      const hay = `${a.label} ${a.searchKey}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [
    query,
    nodes,
    groups,
    userRole,
    t,
    onSwitchGlobal,
    onSelectGroup,
    onSelectNode,
    onCopyTunnel,
    onRebootNode,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!open) return null;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(actions.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && actions[selectedIndex]) {
      e.preventDefault();
      actions[selectedIndex].run();
      onClose();
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] p-4"
      style={{ background: 'rgba(10, 10, 18, 0.48)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-[26px] overflow-hidden border m3-pop"
        style={{
          background: 'var(--md-surface-card)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-2)',
        }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div
          className="flex items-center gap-3 px-5 py-3.5 border-b"
          style={{ borderColor: 'var(--md-outline-variant)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--md-primary)' }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Suche z. B. 'pi terminal', 'pi logs', 'pi reboot' oder Bereich…"
            className="w-full bg-transparent text-sm focus:outline-none"
            style={{ color: 'var(--md-on-surface)' }}
          />
          <kbd
            className="text-[10px] font-mono px-2 py-0.5 rounded-full shrink-0"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-muted)',
            }}
          >
            ESC
          </kbd>
        </div>
        <div className="max-h-96 overflow-y-auto p-2 space-y-1">
          {actions.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('cmdk.noMatches')}
            </div>
          ) : (
            actions.slice(0, 30).map((action, idx) => {
              const Icon = action.icon;
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={action.id}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => {
                    action.run();
                    onClose();
                  }}
                  className="w-full px-3.5 py-2.5 rounded-2xl text-left flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors"
                  style={
                    isSelected
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : { color: 'var(--md-on-surface)' }
                  }
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {Icon && <Icon className="w-3.5 h-3.5 shrink-0 opacity-80" />}
                    <div className="min-w-0">
                      <div className="font-mono font-medium truncate">{action.label}</div>
                      {action.sublabel && (
                        <div className="text-[10px] opacity-70 truncate">{action.sublabel}</div>
                      )}
                    </div>
                  </div>
                  <span
                    className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full shrink-0"
                    style={{
                      background: isSelected
                        ? 'var(--md-surface-card)'
                        : 'var(--md-surface-container)',
                      color: 'var(--md-on-surface-variant)',
                    }}
                  >
                    {action.category}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
