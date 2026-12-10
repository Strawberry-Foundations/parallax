import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Cable,
  Clock,
  Cpu,
  FolderOpen,
  Gauge,
  Globe,
  HardDrive,
  MemoryStick,
  Monitor,
  Network,
  RotateCw,
  Router,
  ScrollText,
  Search,
  Terminal,
  Wifi,
} from 'lucide-react';
import { formatBytes, formatNetRate, formatUptime } from '../api';
import { useI18n } from '../i18n';
import type { NetworkDeviceWithStatus, NodeSummary, Role, SiteSummary } from '../types';
import type { DashboardGlobalSection, DashboardNodeTab } from './DashboardView';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  nodes: NodeSummary[];
  networkDevices: NetworkDeviceWithStatus[];
  sites: SiteSummary[];
  userRole: Role;
  onSelectNode: (id: string, tab?: DashboardNodeTab) => void;
  onSwitchGlobal: (section: DashboardGlobalSection) => void;
  onSelectSite: (site: SiteSummary | null) => void;
  onCopyTunnel: (node: NodeSummary) => void;
  onCopyText: (text: string, label: string) => void;
  onRebootNode: (node: NodeSummary) => void;
  recentNodeIds?: string[];
}

interface PaletteItem {
  id: string;
  label: string;
  sublabel?: string;
  valueBadge?: string;
  valueTone?: 'primary' | 'online' | 'warn' | 'danger' | 'neutral';
  category: string;
  searchKey: string;
  icon?: typeof Terminal;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  nodes,
  networkDevices,
  sites,
  userRole,
  onSelectNode,
  onSwitchGlobal,
  onSelectSite,
  onCopyTunnel,
  onCopyText,
  onRebootNode,
  recentNodeIds = [],
}: CommandPaletteProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [open]);

  const actions = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const list: PaletteItem[] = [];

    // Recently visited nodes at the top when query is empty
    if (!q && recentNodeIds.length > 0) {
      for (const rid of recentNodeIds.slice(0, 5)) {
        const rn = nodes.find((n) => n.id === rid);
        if (!rn) continue;
        list.push({
          id: `recent-${rn.id}`,
          label: `${rn.hostname}`,
          sublabel: `${rn.ip_address ?? rn.arch} · ${rn.status}`,
          valueBadge: rn.status === 'online' ? 'Online' : 'Offline',
          valueTone: rn.status === 'online' ? 'online' : 'danger',
          category: 'Zuletzt',
          searchKey: `${rn.hostname} recent zuletzt`,
          icon: Clock,
          run: () => onSelectNode(rn.id, 'overview'),
        });
      }
    }

    list.push(
      {
        id: 'v-dash',
        label: t('nav.dashboard'),
        category: t('cmdk.catView'),
        searchKey: `dashboard übersicht home ${t('nav.dashboard')}`,
        run: () => onSwitchGlobal('dashboard'),
      },
      {
        id: 'v-netdev',
        label: t('nav.netdev'),
        category: t('cmdk.catView'),
        searchKey: 'network devices netzwerk snmp switch zyxel tplink sg108e ap',
        icon: Router,
        run: () => onSwitchGlobal('netdev'),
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
      }
    );

    // Sites / Workspaces quick switch
    list.push({
      id: 'site-all',
      label: 'Workspace → Alle Standorte (Flotte)',
      category: t('cmdk.catGroup'),
      searchKey: 'workspace all sites alle standorte flotte global',
      run: () => {
        onSelectSite(null);
        onSwitchGlobal('dashboard');
      },
    });
    for (const s of sites) {
      list.push({
        id: `site-${s.id}`,
        label: `Workspace → ${s.name}`,
        sublabel: `${s.online_nodes}/${s.total_nodes} online · ${s.subnet_cidr || s.slug}`,
        valueBadge: `${s.health_score}%`,
        valueTone: s.health_score >= 90 ? 'online' : s.health_score >= 60 ? 'warn' : 'danger',
        category: t('cmdk.catGroup'),
        searchKey: `workspace site standort kunde ${s.name} ${s.slug} ${s.subnet_cidr} ${s.client_info}`,
        run: () => {
          onSelectSite(s);
          onSwitchGlobal('dashboard');
        },
      });
    }

    // Fleet-wide live metrics when searching
    if (q.length > 0 && nodes.length > 0) {
      const online = nodes.filter((n) => n.status === 'online');
      const withTel = online.filter((n) => n.telemetry);
      const avgCpu =
        withTel.length > 0
          ? withTel.reduce((s, n) => s + (n.telemetry?.cpu_usage_percent ?? 0), 0) / withTel.length
          : 0;
      const ramUsed = withTel.reduce((s, n) => s + (n.telemetry?.memory_used_bytes ?? 0), 0);
      const ramTotal = withTel.reduce((s, n) => s + (n.telemetry?.memory_total_bytes ?? 0), 0);
      const ramPct = ramTotal > 0 ? (ramUsed / ramTotal) * 100 : 0;

      list.push({
        id: 'fleet-cpu',
        label: 'Flotte · Ø CPU-Auslastung',
        sublabel: `${withTel.length} aktive Hosts`,
        valueBadge: withTel.length > 0 ? `${avgCpu.toFixed(1)}%` : '—',
        valueTone: avgCpu >= 85 ? 'danger' : avgCpu >= 60 ? 'warn' : 'primary',
        category: 'Metrik',
        searchKey: 'fleet flotte avg cpu auslastung processor',
        icon: Cpu,
        run: () => onSwitchGlobal('dashboard'),
      });
      list.push({
        id: 'fleet-ram',
        label: 'Flotte · Gesamter Arbeitsspeicher',
        sublabel: ramTotal > 0 ? `${formatBytes(ramUsed)} / ${formatBytes(ramTotal)}` : 'keine Daten',
        valueBadge: ramTotal > 0 ? `${ramPct.toFixed(0)}%` : '—',
        valueTone: ramPct >= 90 ? 'danger' : ramPct >= 75 ? 'warn' : 'primary',
        category: 'Metrik',
        searchKey: 'fleet flotte ram memory speicher arbeitsspeicher',
        icon: MemoryStick,
        run: () => onSwitchGlobal('dashboard'),
      });
    }

    // Raycast/Linear-style Node Live Metrics + Direct Actions
    for (const n of nodes) {
      const baseSearch = `${n.hostname} ${n.ip_address ?? ''} ${n.arch} ${n.tags.join(' ')}`;
      const tel = n.telemetry;

      list.push({
        id: `n-${n.id}-overview`,
        label: `${n.hostname} → Übersicht`,
        sublabel: `${n.status} · ${n.ip_address ?? n.arch}`,
        valueBadge: tel ? `${tel.cpu_usage_percent.toFixed(0)}% CPU` : n.status,
        valueTone: n.status === 'online' ? 'online' : 'neutral',
        category: t('cmdk.catNode'),
        searchKey: `${baseSearch} overview übersicht status`,
        icon: Activity,
        run: () => onSelectNode(n.id, 'overview'),
      });

      if (q.length > 0) {
        // Live Metrics for this host
        if (tel) {
          const cpu = tel.cpu_usage_percent;
          const ramPct =
            tel.memory_total_bytes > 0
              ? (tel.memory_used_bytes / tel.memory_total_bytes) * 100
              : 0;
          const diskPct =
            tel.disk_total_bytes > 0 ? (tel.disk_used_bytes / tel.disk_total_bytes) * 100 : 0;

          list.push({
            id: `m-${n.id}-cpu`,
            label: `${n.hostname} · CPU-Auslastung`,
            sublabel: `Load 1m: ${tel.load_avg_1m.toFixed(2)} · 5m: ${tel.load_avg_5m.toFixed(2)}`,
            valueBadge: `${cpu.toFixed(1)}%`,
            valueTone: cpu >= 85 ? 'danger' : cpu >= 60 ? 'warn' : 'online',
            category: 'Metrik',
            searchKey: `${baseSearch} cpu auslastung processor prozessoren last`,
            icon: Cpu,
            run: () => onSelectNode(n.id, 'overview'),
          });

          list.push({
            id: `m-${n.id}-ram`,
            label: `${n.hostname} · Arbeitsspeicher (RAM)`,
            sublabel: `${formatBytes(tel.memory_used_bytes)} von ${formatBytes(tel.memory_total_bytes)}`,
            valueBadge: `${ramPct.toFixed(1)}%`,
            valueTone: ramPct >= 90 ? 'danger' : ramPct >= 75 ? 'warn' : 'primary',
            category: 'Metrik',
            searchKey: `${baseSearch} ram mem memory arbeitsspeicher speicher`,
            icon: MemoryStick,
            run: () => onSelectNode(n.id, 'overview'),
          });

          list.push({
            id: `m-${n.id}-disk`,
            label: `${n.hostname} · Speicherplatz (Disk /)`,
            sublabel: `${formatBytes(tel.disk_used_bytes)} von ${formatBytes(tel.disk_total_bytes)}`,
            valueBadge: `${diskPct.toFixed(1)}%`,
            valueTone: diskPct >= 90 ? 'danger' : diskPct >= 80 ? 'warn' : 'primary',
            category: 'Metrik',
            searchKey: `${baseSearch} disk ssd hdd storage festplatte speicherplatz`,
            icon: HardDrive,
            run: () => onSelectNode(n.id, 'overview'),
          });

          list.push({
            id: `m-${n.id}-net`,
            label: `${n.hostname} · Netzwerk-Traffic`,
            sublabel: 'Live RX / TX Durchsatz',
            valueBadge: `↓${formatNetRate(tel.net_rx_bytes_per_sec ?? 0)} · ↑${formatNetRate(
              tel.net_tx_bytes_per_sec ?? 0
            )}`,
            valueTone: 'primary',
            category: 'Metrik',
            searchKey: `${baseSearch} net network netzwerk traffic rx tx bandbreite speed`,
            icon: Network,
            run: () => onSelectNode(n.id, 'overview'),
          });

          list.push({
            id: `m-${n.id}-load`,
            label: `${n.hostname} · Load Average`,
            sublabel: '1m / 5m / 15m',
            valueBadge: `${tel.load_avg_1m.toFixed(2)} / ${tel.load_avg_5m.toFixed(
              2
            )} / ${tel.load_avg_15m.toFixed(2)}`,
            valueTone: 'neutral',
            category: 'Metrik',
            searchKey: `${baseSearch} load average last`,
            icon: Gauge,
            run: () => onSelectNode(n.id, 'overview'),
          });

          list.push({
            id: `m-${n.id}-uptime`,
            label: `${n.hostname} · Uptime`,
            sublabel: `OS: ${n.os_info}`,
            valueBadge: formatUptime(tel.uptime_secs),
            valueTone: 'online',
            category: 'Metrik',
            searchKey: `${baseSearch} uptime laufzeit online zeit`,
            icon: Clock,
            run: () => onSelectNode(n.id, 'overview'),
          });
        }

        if (n.ip_address) {
          list.push({
            id: `m-${n.id}-ip`,
            label: `${n.hostname} · IP-Adresse kopieren`,
            sublabel: `${n.os_info} · ${n.arch}`,
            valueBadge: n.ip_address,
            valueTone: 'neutral',
            category: 'Metrik',
            searchKey: `${baseSearch} ip address adresse host`,
            icon: Globe,
            run: () => onCopyText(n.ip_address!, `IP (${n.hostname})`),
          });
        }

        // Direct Actions for this host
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

    // Network Devices (SNMP APs & TP-Link Switches) live metrics when searching
    if (q.length > 0) {
      for (const dev of networkDevices) {
        const snap = dev.snapshot;
        const baseSearch = `${dev.name} ${dev.host} ${dev.device_type} snmp switch ap netzwerk`;
        const isSwitch = dev.device_type === 'tplink_sg108e';

        list.push({
          id: `nd-${dev.id}-open`,
          label: `${dev.name} → Netzwerkgeräte`,
          sublabel: `${dev.host}:${dev.port}${snap?.firmware ? ` · ${snap.firmware}` : ''}`,
          valueBadge: snap?.online ? 'Online' : 'Offline',
          valueTone: snap?.online ? 'online' : 'danger',
          category: 'Netzwerk',
          searchKey: `${baseSearch} status overview`,
          icon: isSwitch ? Cable : Wifi,
          run: () => onSwitchGlobal('netdev'),
        });

        if (snap?.online) {
          if (snap.cpu_percent != null) {
            list.push({
              id: `nd-${dev.id}-cpu`,
              label: `${dev.name} · CPU-Auslastung`,
              valueBadge: `${snap.cpu_percent.toFixed(0)}%`,
              valueTone: snap.cpu_percent >= 85 ? 'danger' : 'online',
              category: 'Metrik',
              searchKey: `${baseSearch} cpu auslastung`,
              icon: Cpu,
              run: () => onSwitchGlobal('netdev'),
            });
          }
          if (snap.memory_percent != null) {
            list.push({
              id: `nd-${dev.id}-ram`,
              label: `${dev.name} · Arbeitsspeicher (RAM)`,
              valueBadge: `${snap.memory_percent.toFixed(0)}%`,
              valueTone: snap.memory_percent >= 90 ? 'danger' : 'primary',
              category: 'Metrik',
              searchKey: `${baseSearch} ram mem memory speicher`,
              icon: MemoryStick,
              run: () => onSwitchGlobal('netdev'),
            });
          }
          if (snap.uptime_secs != null) {
            list.push({
              id: `nd-${dev.id}-uptime`,
              label: `${dev.name} · Uptime`,
              valueBadge: formatUptime(snap.uptime_secs),
              valueTone: 'online',
              category: 'Metrik',
              searchKey: `${baseSearch} uptime laufzeit`,
              icon: Clock,
              run: () => onSwitchGlobal('netdev'),
            });
          }
          if (snap.wlan_clients != null) {
            list.push({
              id: `nd-${dev.id}-wlan`,
              label: `${dev.name} · WLAN-Clients`,
              valueBadge: `${snap.wlan_clients} verbunden`,
              valueTone: 'primary',
              category: 'Metrik',
              searchKey: `${baseSearch} wlan wifi clients stations`,
              icon: Wifi,
              run: () => onSwitchGlobal('netdev'),
            });
          }
          if (snap.ports.length > 0) {
            const upCount = snap.ports.filter((p) => p.link_up).length;
            list.push({
              id: `nd-${dev.id}-ports`,
              label: `${dev.name} · Aktive Ports / Interfaces`,
              valueBadge: `${upCount} / ${snap.ports.length} up`,
              valueTone: upCount > 0 ? 'online' : 'neutral',
              category: 'Metrik',
              searchKey: `${baseSearch} ports interfaces link`,
              icon: Cable,
              run: () => onSwitchGlobal('netdev'),
            });
          }
          list.push({
            id: `nd-${dev.id}-net`,
            label: `${dev.name} · Netzwerk-Traffic`,
            valueBadge: `↓${formatNetRate(snap.total_rx_bps)} · ↑${formatNetRate(snap.total_tx_bps)}`,
            valueTone: 'primary',
            category: 'Metrik',
            searchKey: `${baseSearch} net traffic rx tx`,
            icon: Network,
            run: () => onSwitchGlobal('netdev'),
          });
        }

        list.push({
          id: `nd-${dev.id}-ip`,
          label: `${dev.name} · IP-Adresse kopieren`,
          valueBadge: dev.host,
          valueTone: 'neutral',
          category: 'Metrik',
          searchKey: `${baseSearch} ip address adresse`,
          icon: Globe,
          run: () => onCopyText(dev.host, `IP (${dev.name})`),
        });
      }
    }

    if (!q) return list;
    const tokens = q.split(/\s+/).filter(Boolean);
    return list.filter((a) => {
      const hay = `${a.label} ${a.sublabel ?? ''} ${a.searchKey}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [
    query,
    nodes,
    networkDevices,
    sites,
    userRole,
    t,
    onSwitchGlobal,
    onSelectSite,
    onSelectNode,
    onCopyTunnel,
    onCopyText,
    onRebootNode,
    recentNodeIds,
  ]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex, open]);

  if (!open) return null;

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(Math.min(actions.length, 30) - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && actions[selectedIndex]) {
      e.preventDefault();
      actions[selectedIndex].run();
      onClose();
    }
  }

  function badgeColors(tone: PaletteItem['valueTone']) {
    switch (tone) {
      case 'online':
        return { background: 'var(--md-online-container)', color: 'var(--md-online)' };
      case 'warn':
        return { background: 'var(--md-warn-container)', color: 'var(--md-warn)' };
      case 'danger':
        return { background: 'var(--md-offline-container)', color: 'var(--md-offline)' };
      case 'primary':
        return { background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' };
      default:
        return { background: 'var(--md-surface-container)', color: 'var(--md-on-surface-variant)' };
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
            placeholder="Suche z. B. 'thinkbook cpu', 'zyxel uptime', 'pi terminal'…"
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
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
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
                  <div className="flex items-center gap-1.5 shrink-0">
                    {action.valueBadge && (
                      <span
                        className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full tabular-nums"
                        style={
                          isSelected
                            ? { background: 'var(--md-surface-card)', color: 'var(--md-on-surface)' }
                            : badgeColors(action.valueTone)
                        }
                      >
                        {action.valueBadge}
                      </span>
                    )}
                    <span
                      className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full"
                      style={{
                        background: isSelected
                          ? 'var(--md-surface-card)'
                          : 'var(--md-surface-container)',
                        color: 'var(--md-on-surface-variant)',
                      }}
                    >
                      {action.category}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
