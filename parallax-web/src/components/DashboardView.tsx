import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BellOff,
  BookOpen,
  Copy,
  Download,
  FolderOpen,
  Globe,
  HardDrive,
  History,
  LayoutGrid,
  Monitor,
  Network,
  Plus,
  Power,
  RotateCw,
  ScrollText,
  Server,
  Settings,
  Sparkles,
  Table2,
  Tag,
  Terminal,
  Wrench,
  Zap,
} from 'lucide-react';
import { api, formatBytes, formatNetRate, formatUptime } from '../api';
import { useI18n } from '../i18n';
import type {
  AuditLogRecord,
  AuthUser,
  NodeSparklineSeries,
  NodeSummary,
  SiteSummary,
  TerminalSessionSummary,
} from '../types';
import { RingGauge } from './RingGauge';
import { Sparkline } from './Sparkline';
import { renderSiteIcon } from './WorkspaceSwitcher';

export type DashboardNodeTab =
  | 'overview'
  | 'terminal'
  | 'checks'
  | 'scripts'
  | 'processes'
  | 'containers'
  | 'files'
  | 'vnc'
  | 'logs';
export type DashboardGlobalSection =
  | 'dashboard'
  | 'netdev'
  | 'alerts'
  | 'tunnels'
  | 'updates'
  | 'scripts'
  | 'replays'
  | 'users'
  | 'security'
  | 'site-settings'
  | 'settings'
  | 'profile';

interface DashboardViewProps {
  user: AuthUser;
  nodes: NodeSummary[];
  sites: SiteSummary[];
  activeSite: SiteSummary | null;
  onSelectSite: (site: SiteSummary | null) => void;
  onOpenEnrollModal: () => void;
  onOpenSiteSettings: () => void;
  nodeHistories: Record<string, NodeSparklineSeries>;
  serverVersion: string;
  publicUrl: string;
  onOpenNode: (nodeId: string, tab?: DashboardNodeTab) => void;
  onOpenDockedTerminal: (node: NodeSummary) => void;
  onNavigateGlobal: (section: DashboardGlobalSection) => void;
  onBulkRunScripts: (nodeIds: string[]) => void;
  onRefreshNodes: () => void;
  onToast: (msg: string) => void;
}

const VIEW_MODE_KEY = 'parallax.dashboard.viewMode';

export function DashboardView({
  user,
  nodes,
  sites,
  activeSite,
  onSelectSite,
  onOpenEnrollModal,
  onOpenSiteSettings,
  nodeHistories,
  serverVersion,
  publicUrl,
  onOpenNode,
  onOpenDockedTerminal,
  onNavigateGlobal,
  onBulkRunScripts,
  onRefreshNodes,
  onToast,
}: DashboardViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';
  const [recordings, setRecordings] = useState<TerminalSessionSummary[]>([]);
  const [audit, setAudit] = useState<AuditLogRecord[]>([]);
  const [scriptNames, setScriptNames] = useState<Map<string, string>>(new Map());
  const [uptimeMap, setUptimeMap] = useState<
    Record<string, ('up' | 'down' | 'partial' | 'unknown')[]>
  >({});
  const [loadingActivity, setLoadingActivity] = useState(true);
  const [viewMode, setViewMode] = useState<'cards' | 'table'>(() =>
    localStorage.getItem(VIEW_MODE_KEY) === 'table' ? 'table' : 'cards'
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [powerMenuNodeId, setPowerMenuNodeId] = useState<string | null>(null);
  const [bulkTagDraft, setBulkTagDraft] = useState('');

  useEffect(() => {
    localStorage.setItem(VIEW_MODE_KEY, viewMode);
  }, [viewMode]);

  useEffect(() => {
    setLoadingActivity(true);
    Promise.all([
      api.listRecordings(activeSite?.id ?? null).then(setRecordings).catch(() => {}),
      api.listAuditLogs().then(setAudit).catch(() => {}),
      api.nodesUptime24h().then(setUptimeMap).catch(() => {}),
      api
        .listScripts()
        .then((list) => {
          const m = new Map<string, string>();
          for (const s of list) m.set(s.id, s.name);
          setScriptNames(m);
        })
        .catch(() => {}),
    ]).finally(() => setLoadingActivity(false));
    setSelectedIds([]);
  }, [activeSite?.id]);

  useEffect(() => {
    const closeMenu = () => setPowerMenuNodeId(null);
    window.addEventListener('click', closeMenu);
    return () => window.removeEventListener('click', closeMenu);
  }, []);

  const siteMap = useMemo(() => {
    const m = new Map<string, SiteSummary>();
    for (const s of sites) m.set(s.id, s);
    return m;
  }, [sites]);

  const nodeById = useMemo(() => {
    const m = new Map<string, NodeSummary>();
    for (const n of nodes) m.set(n.id, n);
    return m;
  }, [nodes]);

  // Nodes passed into DashboardView are already scoped to activeSite by App.tsx
  const scopedNodes = nodes;

  const scopedAudit = useMemo(() => {
    if (!activeSite) return audit;
    const hostnames = new Set(scopedNodes.map((n) => n.hostname.toLowerCase()));
    const ids = new Set(scopedNodes.map((n) => n.id.toLowerCase()));
    return audit.filter((log) => {
      const target = (log.target ?? '').toLowerCase();
      return (
        target.includes(activeSite.name.toLowerCase()) ||
        target.includes(activeSite.slug.toLowerCase()) ||
        Array.from(hostnames).some((h) => target.includes(h)) ||
        Array.from(ids).some((id) => target.includes(id))
      );
    });
  }, [audit, activeSite, scopedNodes]);

  const gatewayNode = useMemo(
    () =>
      activeSite?.gateway_node_id
        ? scopedNodes.find((n) => n.id === activeSite.gateway_node_id) ?? null
        : null,
    [activeSite?.gateway_node_id, scopedNodes]
  );

  const onlineNodes = scopedNodes.filter((n) => n.status === 'online');
  const withTelemetry = onlineNodes.filter((n) => n.telemetry);
  const avgCpu =
    withTelemetry.length > 0
      ? withTelemetry.reduce((sum, n) => sum + (n.telemetry?.cpu_usage_percent ?? 0), 0) /
        withTelemetry.length
      : 0;

  const totalRamUsed = withTelemetry.reduce(
    (sum, n) => sum + (n.telemetry?.memory_used_bytes ?? 0),
    0
  );
  const totalRamMax = withTelemetry.reduce(
    (sum, n) => sum + (n.telemetry?.memory_total_bytes ?? 0),
    0
  );
  const ramPct = totalRamMax > 0 ? (totalRamUsed / totalRamMax) * 100 : 0;

  // Compute aggregate fleet/site CPU & RAM sparkline series from the 60-point ring buffers
  const { aggCpuSeries, aggRamSeries } = useMemo(() => {
    const seriesList = scopedNodes
      .map((n) => nodeHistories[n.id])
      .filter((s): s is NodeSparklineSeries => Boolean(s && s.cpu.length > 0));
    if (seriesList.length === 0) return { aggCpuSeries: [] as number[], aggRamSeries: [] as number[] };
    const maxLen = Math.max(...seriesList.map((s) => s.cpu.length));
    const cpuArr: number[] = [];
    const ramArr: number[] = [];
    for (let i = 0; i < maxLen; i++) {
      let cSum = 0;
      let cCount = 0;
      let rSum = 0;
      let rCount = 0;
      for (const s of seriesList) {
        const cIdx = s.cpu.length - maxLen + i;
        if (cIdx >= 0 && cIdx < s.cpu.length) {
          cSum += s.cpu[cIdx];
          cCount++;
        }
        const rIdx = s.ram.length - maxLen + i;
        if (rIdx >= 0 && rIdx < s.ram.length) {
          rSum += s.ram[rIdx];
          rCount++;
        }
      }
      if (cCount > 0) cpuArr.push(cSum / cCount);
      if (rCount > 0) ramArr.push(rSum / rCount);
    }
    return { aggCpuSeries: cpuArr, aggRamSeries: ramArr };
  }, [scopedNodes, nodeHistories]);

  function copyTunnelSnippet(node: NodeSummary) {
    const preset = node.tunnel_presets?.[0];
    const localPort = preset?.local_port ?? 9000;
    const remoteHost = preset?.remote_host ?? '127.0.0.1';
    const remotePort = preset?.remote_port ?? 9000;
    const cmd = `parallax --server ${publicUrl} tunnel ${node.hostname} ${localPort}:${remoteHost}:${remotePort}`;
    navigator.clipboard?.writeText(cmd);
    onToast(`${t('common.copied')}: ${cmd}`);
  }

  async function handlePower(node: NodeSummary, action: 'reboot' | 'shutdown') {
    const label = action === 'reboot' ? 'neu starten (Reboot)' : 'herunterfahren (Shutdown)';
    if (!confirm(`Gerät „${node.hostname}“ wirklich ${label}?`)) return;
    try {
      const res = await api.nodePowerAction(node.id, action);
      onToast(res.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Power-Aktion fehlgeschlagen');
    }
  }

  async function handleWol(node: NodeSummary) {
    const preferredGateway =
      activeSite?.gateway_node_id
        ? nodes.find(
            (n) =>
              n.id === activeSite.gateway_node_id &&
              n.status === 'online' &&
              n.id !== node.id
          )
        : undefined;
    const relay = preferredGateway ?? nodes.find((n) => n.status === 'online' && n.id !== node.id);
    if (!relay) {
      return onToast('Kein Online-Relay-Gerät für Wake-on-LAN verfügbar.');
    }
    const mac = node.mac_address || prompt(`MAC-Adresse für ${node.hostname} eingeben (AA:BB:CC:DD:EE:FF):`);
    if (!mac?.trim()) return;
    try {
      await api.wakeOnLan(relay.id, mac.trim());
      onToast(`WoL-Paket für ${node.hostname} über ${relay.hostname} gesendet.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'WoL fehlgeschlagen');
    }
  }

  function toggleSelect(nodeId: string) {
    setSelectedIds((prev) =>
      prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId]
    );
  }

  async function handleBulkAssignSite(targetSiteId: string) {
    const sid = targetSiteId === '' ? null : targetSiteId;
    try {
      await Promise.all(selectedIds.map((id) => api.updateNode(id, { site_id: sid })));
      onToast(`${selectedIds.length} Gerät(e) verschoben.`);
      setSelectedIds([]);
      onRefreshNodes();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Zuweisung fehlgeschlagen');
    }
  }

  async function handleBulkAddTag() {
    const tag = bulkTagDraft.trim();
    if (!tag) return;
    try {
      await Promise.all(
        selectedIds.map((id) => {
          const n = nodes.find((x) => x.id === id);
          if (!n) return Promise.resolve();
          const nextTags = Array.from(new Set([...n.tags, tag]));
          return api.updateNode(id, { tags: nextTags });
        })
      );
      setBulkTagDraft('');
      onToast(`Tag „${tag}“ zu ${selectedIds.length} Gerät(en) hinzugefügt.`);
      onRefreshNodes();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Tag-Update fehlgeschlagen');
    }
  }

  function renderPowerPopover(node: NodeSummary) {
    if (powerMenuNodeId !== node.id) return null;
    const isOnline = node.status === 'online';
    return (
      <div
        className="absolute right-0 bottom-full mb-2 w-48 rounded-[20px] border p-1.5 z-40 space-y-0.5 m3-pop"
        style={{
          background: 'var(--md-surface-card)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-2)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider"
          style={{ color: 'var(--md-on-surface-muted)' }}
        >
          Power · {node.hostname}
        </div>
        {isOnline && user.role === 'admin' && (
          <>
            <button
              onClick={() => {
                setPowerMenuNodeId(null);
                handlePower(node, 'reboot');
              }}
              className="w-full px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer hover:bg-[var(--md-secondary-container)]"
            >
              <RotateCw className="w-3.5 h-3.5" style={{ color: 'var(--md-warn)' }} />
              Reboot
            </button>
            <button
              onClick={() => {
                setPowerMenuNodeId(null);
                handlePower(node, 'shutdown');
              }}
              className="w-full px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer hover:bg-[var(--md-offline-container)]"
              style={{ color: 'var(--md-offline)' }}
            >
              <Power className="w-3.5 h-3.5" />
              Shutdown
            </button>
          </>
        )}
        {!isOnline && user.role !== 'viewer' && (
          <button
            onClick={() => {
              setPowerMenuNodeId(null);
              handleWol(node);
            }}
            className="w-full px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer hover:bg-[var(--md-online-container)]"
            style={{ color: 'var(--md-online)' }}
          >
            <Zap className="w-3.5 h-3.5" />
            Wake-on-LAN
          </button>
        )}
        {user.role !== 'viewer' && (
          <button
            onClick={async () => {
              setPowerMenuNodeId(null);
              const inMaint =
                node.maintenance_until && new Date(node.maintenance_until) > new Date();
              await api.setNodeMaintenance(node.id, inMaint ? 0 : 120);
              onToast(inMaint ? 'Wartungsmodus beendet.' : 'Alerts für 2h stummgeschaltet.');
              onRefreshNodes();
            }}
            className="w-full px-2.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-2 cursor-pointer hover:bg-[var(--md-secondary-container)]"
          >
            <BellOff className="w-3.5 h-3.5" />
            {node.maintenance_until && new Date(node.maintenance_until) > new Date()
              ? 'Wartung beenden'
              : 'Wartung (2h)'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-7xl space-y-5">
      {/* Expressive Landing Hero (Global Fleet vs. Dedicated Customer/Site Workspace) */}
      <div className="m3-expressive-hero p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              {activeSite ? (
                renderSiteIcon(activeSite.icon, 'w-3.5 h-3.5')
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              {activeSite ? `Workspace · ${activeSite.slug}` : t('dash.badge')}
            </span>
            {activeSite?.subnet_cidr && (
              <span
                className="text-[11px] font-mono px-2.5 py-0.5 rounded-full"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                {activeSite.subnet_cidr}
              </span>
            )}
            {gatewayNode && (
              <span
                className="text-[11px] font-mono px-2.5 py-0.5 rounded-full inline-flex items-center gap-1"
                style={{
                  background:
                    gatewayNode.status === 'online'
                      ? 'var(--md-online-container)'
                      : 'var(--md-offline-container)',
                  color:
                    gatewayNode.status === 'online' ? 'var(--md-online)' : 'var(--md-offline)',
                }}
              >
                <Zap className="w-3 h-3" />
                GW: {gatewayNode.hostname}
              </span>
            )}
          </div>
          <h1 className="text-2xl sm:text-3xl m3-display">
            {activeSite
              ? activeSite.name
              : `${t('dash.greeting')}, ${user.display_name || user.username}`}
          </h1>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
            {activeSite
              ? activeSite.client_info ||
                (isDe
                  ? `Isolierter Standort-Workspace · ${onlineNodes.length}/${scopedNodes.length} Geräte online`
                  : `Isolated Site Workspace · ${onlineNodes.length}/${scopedNodes.length} devices online`)
              : t('dash.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(user.role === 'admin' || user.extra_permissions?.includes('enrollment.manage')) && (
            <button
              onClick={() => (activeSite ? onOpenEnrollModal() : onNavigateGlobal('security'))}
              className="m3-btn-filled px-4 py-2.5 text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              {activeSite
                ? isDe
                  ? 'Gerät zu diesem Standort hinzufügen'
                  : 'Add device to this site'
                : t('dash.addNode')}
            </button>
          )}
          <button
            onClick={() => onNavigateGlobal('scripts')}
            className="m3-btn-tonal px-4 py-2.5 text-xs inline-flex items-center gap-1.5"
          >
            <Wrench className="w-4 h-4" />
            {t('dash.runScript')}
          </button>
          {activeSite && (user.role === 'admin' || user.extra_permissions?.includes('sites.manage')) && (
            <button
              onClick={onOpenSiteSettings}
              className="m3-btn-tonal px-3.5 py-2.5 text-xs inline-flex items-center gap-1.5"
              title={
                isDe
                  ? 'Standort-Einstellungen, Subnetz, Gateway & Runbook'
                  : 'Site settings, subnet, gateway & runbook'
              }
            >
              <Settings className="w-4 h-4" />
              {isDe ? 'Einstellungen' : 'Settings'}
            </button>
          )}
        </div>
      </div>

      {/* Fleet / Site KPI Bento with Historical Sparklines */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div
          className="m3-card p-5 flex flex-col justify-between gap-2.5 m3-enter"
          style={{ animationDelay: '30ms' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('dash.kpiOnline')}
              </div>
              <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
                {onlineNodes.length}
                <span className="text-base opacity-50">/{scopedNodes.length}</span>
              </div>
            </div>
            <div
              className="w-11 h-11 rounded-[18px] flex items-center justify-center"
              style={{
                background: 'var(--md-online-container)',
                color: 'var(--md-online)',
              }}
            >
              <Server className="w-5 h-5" />
            </div>
          </div>
          <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--md-surface-container)' }}>
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${scopedNodes.length > 0 ? (onlineNodes.length / scopedNodes.length) * 100 : 0}%`,
                background: 'var(--md-online)',
              }}
            />
          </div>
        </div>

        <div
          className="m3-card p-5 flex flex-col justify-between gap-2 m3-enter"
          style={{ animationDelay: '70ms' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('dash.kpiAvgCpu')}
              </div>
              <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
                {withTelemetry.length > 0 ? `${avgCpu.toFixed(1)}%` : '—'}
              </div>
            </div>
            <RingGauge percent={avgCpu} size={50} />
          </div>
          <Sparkline values={aggCpuSeries} max={100} height={26} color="var(--md-primary)" compact />
        </div>

        <div
          className="m3-card p-5 flex flex-col justify-between gap-2 m3-enter"
          style={{ animationDelay: '110ms' }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('dash.kpiTotalRam')}
              </div>
              <div className="text-2xl m3-display font-mono mt-1 tabular-nums">
                {totalRamMax > 0 ? formatBytes(totalRamUsed) : '—'}
              </div>
              {totalRamMax > 0 && (
                <div className="text-[11px] font-mono" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {t('node.of')} {formatBytes(totalRamMax)}
                </div>
              )}
            </div>
            <RingGauge percent={ramPct} size={50} />
          </div>
          <Sparkline values={aggRamSeries} max={100} height={26} color="var(--md-tertiary)" compact />
        </div>

        <button
          onClick={() => onNavigateGlobal('replays')}
          className="m3-card m3-card-interactive p-5 flex flex-col justify-between gap-2.5 text-left cursor-pointer m3-enter"
          style={{ animationDelay: '150ms' }}
        >
          <div className="flex items-center justify-between gap-3 w-full">
            <div>
              <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('dash.kpiRecordings')}
              </div>
              <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
                {recordings.length}
              </div>
            </div>
            <div
              className="w-11 h-11 rounded-[18px] flex items-center justify-center"
              style={{
                background: 'var(--md-tertiary-container)',
                color: 'var(--md-on-tertiary-container)',
              }}
            >
              <History className="w-5 h-5" />
            </div>
          </div>
          <div className="text-[11px] font-mono" style={{ color: 'var(--md-on-surface-muted)' }}>
            Asciicast v2 · Zstd
          </div>
        </button>
      </div>

      {/* Site Runbook Card (when inside a site workspace with notes) */}
      {activeSite && activeSite.notes.trim() !== '' && (
        <div className="m3-card p-5 space-y-2.5 m3-enter">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-bold flex items-center gap-2">
              <BookOpen className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {isDe ? 'Standort-Runbook' : 'Site Runbook'} · {activeSite.name}
            </div>
            {user.role === 'admin' && (
              <button
                onClick={onOpenSiteSettings}
                className="m3-btn-tonal px-2.5 py-1 text-[11px]"
              >
                {t('common.edit')}
              </button>
            )}
          </div>
          <pre
            className="text-xs font-mono whitespace-pre-wrap leading-relaxed rounded-2xl p-3.5"
            style={{
              background: 'var(--md-surface-low)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            {activeSite.notes}
          </pre>
        </div>
      )}

      {/* Global Mode: Sites / Customers Health Overview */}
      {!activeSite && sites.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
              <Globe className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {isDe ? 'Standorte & Kunden' : 'Sites & Clients'}
              <span className="text-xs font-mono opacity-60">({sites.length})</span>
            </h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
            {sites.map((s) => {
              const healthColor =
                s.health_score >= 90
                  ? 'var(--md-online)'
                  : s.health_score >= 60
                    ? 'var(--md-warn)'
                    : 'var(--md-offline)';
              const healthBg =
                s.health_score >= 90
                  ? 'var(--md-online-container)'
                  : s.health_score >= 60
                    ? 'var(--md-warn-container)'
                    : 'var(--md-offline-container)';
              return (
                <button
                  key={s.id}
                  onClick={() => onSelectSite(s)}
                  className="m3-card m3-card-interactive p-4 text-left space-y-3 cursor-pointer m3-enter"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
                        style={{
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }}
                      >
                        {renderSiteIcon(s.icon, 'w-4 h-4')}
                      </div>
                      <div className="min-w-0">
                        <div className="font-bold text-sm truncate">{s.name}</div>
                        <div
                          className="text-[11px] font-mono truncate"
                          style={{ color: 'var(--md-on-surface-muted)' }}
                        >
                          {s.subnet_cidr || s.client_info || s.slug}
                        </div>
                      </div>
                    </div>
                    <span
                      className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full shrink-0"
                      style={{ background: healthBg, color: healthColor }}
                    >
                      {s.health_score}%
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-[11px] font-mono">
                    <div
                      className="rounded-xl px-2.5 py-1.5"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="text-[9px] uppercase opacity-65">Agents</div>
                      <div className="font-bold tabular-nums">
                        {s.online_nodes}/{s.total_nodes}
                      </div>
                    </div>
                    <div
                      className="rounded-xl px-2.5 py-1.5"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="text-[9px] uppercase opacity-65">Ø CPU</div>
                      <div className="font-bold tabular-nums">{s.avg_cpu.toFixed(0)}%</div>
                    </div>
                    <div
                      className="rounded-xl px-2.5 py-1.5"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="text-[9px] uppercase opacity-65">Alerts</div>
                      <div
                        className="font-bold tabular-nums inline-flex items-center gap-1"
                        style={{
                          color: s.firing_alerts > 0 ? 'var(--md-offline)' : 'var(--md-online)',
                        }}
                      >
                        {s.firing_alerts > 0 && <AlertTriangle className="w-3 h-3" />}
                        {s.firing_alerts}
                      </div>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Connected Devices Section with Cards <-> Compact Table Switch */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
            <Activity className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            {t('dash.fleetTitle')}
            <span className="text-xs font-mono opacity-60">({scopedNodes.length})</span>
          </h2>

          {/* View Mode Toggle: Cards vs Compact Table */}
          <div
            className="inline-flex items-center p-1 rounded-full gap-1"
            style={{ background: 'var(--md-surface-container)' }}
          >
            <button
              onClick={() => setViewMode('cards')}
              className="px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
              style={
                viewMode === 'cards'
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { color: 'var(--md-on-surface-variant)' }
              }
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Cards
            </button>
            <button
              onClick={() => setViewMode('table')}
              className="px-3 py-1 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
              style={
                viewMode === 'table'
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { color: 'var(--md-on-surface-variant)' }
              }
            >
              <Table2 className="w-3.5 h-3.5" />
              Tabelle
            </button>
          </div>
        </div>

        {/* Bulk Action Bar (Table Mode when rows selected) */}
        {selectedIds.length > 0 && (
          <div
            className="m3-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 m3-pop"
            style={{ background: 'var(--md-primary-container)' }}
          >
            <div className="text-xs font-bold" style={{ color: 'var(--md-on-primary-container)' }}>
              {selectedIds.length} {isDe ? 'Gerät(e) ausgewählt' : 'device(s) selected'}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {user.role !== 'viewer' && (
                <button
                  onClick={() => onBulkRunScripts(selectedIds)}
                  className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  {t('dash.runScript')}
                </button>
              )}
              {(user.role === 'admin' || user.extra_permissions?.includes('updates.manage')) && (
                <button
                  onClick={async () => {
                    if (
                      !confirm(
                        isDe
                          ? `OS-Updates auf ${selectedIds.length} Gerät(en) installieren?`
                          : `Install OS updates on ${selectedIds.length} device(s)?`
                      )
                    )
                      return;
                    onToast(
                      isDe
                        ? `Starte OS-Updates auf ${selectedIds.length} Gerät(en)…`
                        : `Starting OS updates on ${selectedIds.length} device(s)…`
                    );
                    await Promise.allSettled(selectedIds.map((id) => api.installNodeUpdates(id)));
                    onToast(isDe ? 'OS-Updates abgeschlossen.' : 'OS updates finished.');
                    onRefreshNodes();
                  }}
                  className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  OS Updates
                </button>
              )}
              {(user.role === 'admin' || user.extra_permissions?.includes('nodes.manage')) && (
                <>
                  <select
                    defaultValue="__placeholder__"
                    onChange={(e) => {
                      if (e.target.value !== '__placeholder__') {
                        handleBulkAssignSite(e.target.value);
                        e.target.value = '__placeholder__';
                      }
                    }}
                    className="m3-input px-3 py-1.5 text-xs"
                  >
                    <option value="__placeholder__" disabled>
                      {isDe ? 'Standort zuweisen…' : 'Assign site…'}
                    </option>
                    <option value="">{isDe ? 'Ohne Standort' : 'No site'}</option>
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <div className="flex items-center gap-1">
                    <input
                      value={bulkTagDraft}
                      onChange={(e) => setBulkTagDraft(e.target.value)}
                      placeholder="Tag hinzufügen…"
                      className="m3-input w-32 px-2.5 py-1.5 text-xs font-mono"
                    />
                    <button
                      onClick={handleBulkAddTag}
                      disabled={!bulkTagDraft.trim()}
                      className="m3-btn-tonal p-1.5"
                      title="Tag zuweisen"
                    >
                      <Tag className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </>
              )}
              <button
                onClick={() => setSelectedIds([])}
                className="m3-btn-outlined px-3 py-1.5 text-xs"
              >
                Abwählen
              </button>
            </div>
          </div>
        )}

        {scopedNodes.length === 0 ? (
          <div className="m3-card p-10 text-center space-y-3">
            <div
              className="w-14 h-14 rounded-[20px] mx-auto flex items-center justify-center"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Server className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold">{t('dash.fleetEmptyTitle')}</h3>
            <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.fleetEmptyDesc')}
            </p>
          </div>
        ) : viewMode === 'cards' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {scopedNodes.map((node, idx) => {
              const tel = node.telemetry;
              const cpu = tel?.cpu_usage_percent ?? 0;
              const ram =
                tel && tel.memory_total_bytes > 0
                  ? (tel.memory_used_bytes / tel.memory_total_bytes) * 100
                  : 0;
              const disk =
                tel && tel.disk_total_bytes > 0
                  ? (tel.disk_used_bytes / tel.disk_total_bytes) * 100
                  : 0;
              const hist = nodeHistories[node.id];
              const siteObj = (node.site_id ?? node.group_id)
                ? siteMap.get((node.site_id ?? node.group_id)!)
                : null;
              const outdated =
                node.status === 'online' &&
                node.agent_version &&
                serverVersion &&
                node.agent_version !== serverVersion;

              return (
                <div
                  key={node.id}
                  className="m3-card m3-card-interactive p-5 flex flex-col justify-between gap-3.5 m3-enter"
                  style={{ animationDelay: `${idx * 30}ms` }}
                >
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            node.status === 'online' ? 'animate-pulse' : ''
                          }`}
                          style={{
                            background:
                              node.status === 'online'
                                ? 'var(--md-online)'
                                : 'var(--md-on-surface-muted)',
                          }}
                        />
                        <h3 className="font-bold text-base truncate">{node.hostname}</h3>
                        {(node.host_details?.pending_updates_count ?? 0) > 0 && (
                          <span
                            className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full shrink-0 inline-flex items-center gap-1"
                            style={{
                              background: 'var(--md-warn-container)',
                              color: 'var(--md-warn)',
                            }}
                            title={`${node.host_details?.pending_updates_count} OS-Updates verfügbar (${node.host_details?.package_manager ?? 'pkg'})`}
                          >
                            <Download className="w-2.5 h-2.5" />
                            {node.host_details?.pending_updates_count}
                          </span>
                        )}
                        {outdated && (
                          <span
                            className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full shrink-0"
                            style={{
                              background: 'var(--md-warn-container)',
                              color: 'var(--md-warn)',
                            }}
                            title={`Agent v${node.agent_version} (Server v${serverVersion})`}
                          >
                            v{node.agent_version}
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[11px] font-mono mt-0.5 truncate"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        {node.os_info} · {node.arch}
                        {node.ip_address ? ` · ${node.ip_address}` : ''}
                      </div>
                    </div>

                    <span
                      className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                      style={
                        node.status === 'online'
                          ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                          : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                      }
                    >
                      {node.status === 'online' ? t('common.online') : t('common.offline')}
                    </span>
                  </div>

                  {/* Dense Telemetry Panel with Sparklines, Disk, Load, Uptime, Net RX/TX */}
                  {tel ? (
                    <div
                      className="rounded-2xl p-3 space-y-2.5 text-[11px] font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      {/* CPU + Sparkline */}
                      <div className="grid grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span style={{ color: 'var(--md-on-surface-variant)' }}>CPU</span>
                            <span className="font-semibold tabular-nums">{cpu.toFixed(1)}%</span>
                          </div>
                          <div
                            className="w-full h-1.5 rounded-full overflow-hidden"
                            style={{ background: 'var(--md-surface-container)' }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-500"
                              style={{
                                width: `${Math.min(100, cpu)}%`,
                                background: cpu >= 85 ? 'var(--md-offline)' : 'var(--md-primary)',
                              }}
                            />
                          </div>
                          <Sparkline
                            values={hist?.cpu ?? []}
                            max={100}
                            height={20}
                            color="var(--md-primary)"
                            compact
                          />
                        </div>

                        {/* RAM + Sparkline */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span style={{ color: 'var(--md-on-surface-variant)' }}>RAM</span>
                            <span className="font-semibold tabular-nums">
                              {ram.toFixed(0)}%
                            </span>
                          </div>
                          <div
                            className="w-full h-1.5 rounded-full overflow-hidden"
                            style={{ background: 'var(--md-surface-container)' }}
                          >
                            <div
                              className="h-full rounded-full transition-all duration-500"
                              style={{
                                width: `${Math.min(100, ram)}%`,
                                background: ram >= 90 ? 'var(--md-offline)' : 'var(--md-tertiary)',
                              }}
                            />
                          </div>
                          <Sparkline
                            values={hist?.ram ?? []}
                            max={100}
                            height={20}
                            color="var(--md-tertiary)"
                            compact
                          />
                        </div>
                      </div>

                      {/* Homelab Essentials: Disk (/), Load, Uptime, Network RX/TX */}
                      <div
                        className="pt-2 border-t grid grid-cols-2 gap-x-3 gap-y-1 text-[10px]"
                        style={{
                          borderColor: 'var(--md-outline-variant)',
                          color: 'var(--md-on-surface-variant)',
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <span className="inline-flex items-center gap-1 opacity-75">
                            <HardDrive className="w-3 h-3" /> Disk /
                          </span>
                          <span className="font-semibold tabular-nums">{disk.toFixed(0)}%</span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="opacity-75">Load</span>
                          <span className="font-semibold tabular-nums">
                            {tel.load_avg_1m.toFixed(2)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="opacity-75">Uptime</span>
                          <span className="font-semibold tabular-nums">
                            {formatUptime(tel.uptime_secs)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="inline-flex items-center text-[10px] tabular-nums" title="Network RX">
                            <ArrowDown className="w-2.5 h-2.5 mr-0.5" style={{ color: 'var(--md-online)' }} />
                            {formatNetRate(tel.net_rx_bytes_per_sec ?? 0)}
                          </span>
                          <span className="inline-flex items-center text-[10px] tabular-nums" title="Network TX">
                            <ArrowUp className="w-2.5 h-2.5 mr-0.5" style={{ color: 'var(--md-primary)' }} />
                            {formatNetRate(tel.net_tx_bytes_per_sec ?? 0)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="rounded-2xl p-3 text-[11px] font-mono text-center"
                      style={{
                        background: 'var(--md-surface-low)',
                        color: 'var(--md-on-surface-muted)',
                      }}
                    >
                      {node.last_seen
                        ? `Zuletzt gesehen: ${new Date(node.last_seen).toLocaleString()}`
                        : 'Keine Telemetrie'}
                    </div>
                  )}

                  {/* 24h Uptime Status Bar (Uptime Kuma style) */}
                  {uptimeMap[node.id] && uptimeMap[node.id].length > 0 && (() => {
                    const segs = uptimeMap[node.id];
                    const known = segs.filter((s) => s !== 'unknown');
                    const upScore =
                      known.length > 0
                        ? Math.round(
                            (known.reduce((acc, s) => acc + (s === 'up' ? 1 : s === 'partial' ? 0.5 : 0), 0) /
                              known.length) *
                              100
                          )
                        : node.status === 'online'
                          ? 100
                          : 0;
                    return (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] font-mono">
                          <span style={{ color: 'var(--md-on-surface-muted)' }}>24h Uptime</span>
                          <span
                            className="font-semibold tabular-nums"
                            style={{
                              color:
                                upScore >= 95
                                  ? 'var(--md-online)'
                                  : upScore >= 70
                                    ? 'var(--md-warn)'
                                    : 'var(--md-offline)',
                            }}
                          >
                            {upScore}%
                          </span>
                        </div>
                        <div className="flex items-center gap-[2px] h-2">
                          {segs.map((st, idx) => (
                            <span
                              key={idx}
                              className="flex-1 h-full rounded-[2px]"
                              title={`-${24 - idx}h: ${st}`}
                              style={{
                                background:
                                  st === 'up'
                                    ? 'var(--md-online)'
                                    : st === 'partial'
                                      ? 'var(--md-warn)'
                                      : st === 'down'
                                        ? 'var(--md-offline)'
                                        : 'var(--md-surface-container)',
                                opacity: st === 'unknown' ? 0.55 : 0.9,
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Footer: Group + Tags + Quick-Actions */}
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1 min-w-0">
                      {siteObj && !activeSite && (
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
                          style={{
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                          }}
                        >
                          {renderSiteIcon(siteObj.icon, 'w-2.5 h-2.5')}
                          {siteObj.name}
                        </span>
                      )}
                      {node.tags.slice(0, 2).map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface-variant)',
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>

                    {/* Direct Quick-Action Buttons */}
                    <div className="flex items-center gap-1 shrink-0 relative">
                      <button
                        onClick={() => onOpenNode(node.id, 'overview')}
                        className="m3-btn-tonal px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                        title={t('dash.openNode')}
                      >
                        {t('dash.openNode')}
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>

                      {node.status === 'online' && user.role !== 'viewer' && (
                        <button
                          onClick={() => onOpenDockedTerminal(node)}
                          className="m3-btn-filled p-1.5"
                          title="Terminal im Bottom-Drawer öffnen"
                        >
                          <Terminal className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        onClick={() => copyTunnelSnippet(node)}
                        className="m3-btn-tonal p-1.5"
                        title="Tunnel-Befehl kopieren"
                      >
                        <Network className="w-3.5 h-3.5" />
                      </button>

                      {node.status === 'online' && (
                        <>
                          <button
                            onClick={() => onOpenNode(node.id, 'files')}
                            className="m3-btn-tonal p-1.5"
                            title="Dateimanager"
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => onOpenNode(node.id, 'logs')}
                            className="m3-btn-tonal p-1.5"
                            title="Agent-Logs"
                          >
                            <ScrollText className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}

                      {user.role !== 'viewer' && (
                        <div className="relative">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setPowerMenuNodeId((cur) => (cur === node.id ? null : node.id));
                            }}
                            className="m3-btn-tonal p-1.5"
                            title="Power-Menü (Reboot / Shutdown / WoL)"
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                          {renderPowerPopover(node)}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* Compact RMM Table View */
          <div className="m3-card overflow-x-auto">
            <table className="w-full text-left text-xs font-mono">
              <thead
                className="text-[10px] uppercase"
                style={{
                  background: 'var(--md-surface-container)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                <tr>
                  <th className="px-3.5 py-3 w-9">
                    <input
                      type="checkbox"
                      checked={
                        scopedNodes.length > 0 && selectedIds.length === scopedNodes.length
                      }
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? scopedNodes.map((n) => n.id) : [])
                      }
                    />
                  </th>
                  <th className="px-3.5 py-3 font-semibold">
                    {isDe ? 'Gerät / Site' : 'Device / Site'}
                  </th>
                  <th className="px-3.5 py-3 font-semibold">Status</th>
                  <th className="px-3.5 py-3 font-semibold">CPU</th>
                  <th className="px-3.5 py-3 font-semibold">RAM</th>
                  <th className="px-3.5 py-3 font-semibold">Disk /</th>
                  <th className="px-3.5 py-3 font-semibold">{isDe ? 'Netzwerk' : 'Network'}</th>
                  <th className="px-3.5 py-3 font-semibold">Uptime / Load</th>
                  <th className="px-3.5 py-3 font-semibold text-right">
                    {isDe ? 'Aktionen' : 'Actions'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {scopedNodes.map((node) => {
                  const tel = node.telemetry;
                  const cpu = tel?.cpu_usage_percent ?? 0;
                  const ram =
                    tel && tel.memory_total_bytes > 0
                      ? (tel.memory_used_bytes / tel.memory_total_bytes) * 100
                      : 0;
                  const disk =
                    tel && tel.disk_total_bytes > 0
                      ? (tel.disk_used_bytes / tel.disk_total_bytes) * 100
                      : 0;
                  const hist = nodeHistories[node.id];
                  const siteObj = (node.site_id ?? node.group_id)
                ? siteMap.get((node.site_id ?? node.group_id)!)
                : null;

                  return (
                    <tr
                      key={node.id}
                      className="hover:bg-[var(--md-surface-low)] transition-colors"
                    >
                      <td className="px-3.5 py-2.5">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(node.id)}
                          onChange={() => toggleSelect(node.id)}
                        />
                      </td>
                      <td className="px-3.5 py-2.5">
                        <button
                          onClick={() => onOpenNode(node.id, 'overview')}
                          className="text-left cursor-pointer hover:underline"
                        >
                          <div className="font-bold font-sans text-xs flex items-center gap-1.5">
                            <span>{node.hostname}</span>
                            {siteObj && !activeSite && (
                              <span
                                className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full"
                                style={{
                                  background: 'var(--md-primary-container)',
                                  color: 'var(--md-on-primary-container)',
                                }}
                              >
                                {siteObj.name}
                              </span>
                            )}
                          </div>
                          <div
                            className="text-[10px]"
                            style={{ color: 'var(--md-on-surface-muted)' }}
                          >
                            {node.ip_address ?? node.arch} · {node.arch}
                          </div>
                        </button>
                      </td>
                      <td className="px-3.5 py-2.5">
                        <span
                          className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full"
                          style={
                            node.status === 'online'
                              ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                              : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                          }
                        >
                          {node.status === 'online' ? 'Online' : 'Offline'}
                        </span>
                      </td>
                      <td className="px-3.5 py-2.5 tabular-nums">
                        {tel ? (
                          <div className="flex items-center gap-2">
                            <span className="w-10">{cpu.toFixed(0)}%</span>
                            <div className="w-14">
                              <Sparkline
                                values={hist?.cpu ?? []}
                                max={100}
                                height={16}
                                color="var(--md-primary)"
                                compact
                              />
                            </div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 tabular-nums">
                        {tel ? `${ram.toFixed(0)}%` : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 tabular-nums">
                        {tel ? `${disk.toFixed(0)}%` : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 tabular-nums whitespace-nowrap text-[10px]">
                        {tel ? (
                          <span>
                            ↓{formatNetRate(tel.net_rx_bytes_per_sec ?? 0)} ↑
                            {formatNetRate(tel.net_tx_bytes_per_sec ?? 0)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 tabular-nums whitespace-nowrap text-[11px]">
                        {tel ? `${formatUptime(tel.uptime_secs)} · ${tel.load_avg_1m.toFixed(2)}` : '—'}
                      </td>
                      <td className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1 relative">
                          {node.status === 'online' && user.role !== 'viewer' && (
                            <button
                              onClick={() => onOpenNode(node.id, 'terminal')}
                              className="m3-btn-filled p-1.5"
                              title="Terminal"
                            >
                              <Terminal className="w-3 h-3" />
                            </button>
                          )}
                          <button
                            onClick={() => copyTunnelSnippet(node)}
                            className="m3-btn-tonal p-1.5"
                            title="Tunnel kopieren"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                          {node.status === 'online' && (
                            <button
                              onClick={() => onOpenNode(node.id, 'vnc')}
                              className="m3-btn-tonal p-1.5"
                              title="Desktop (VNC)"
                            >
                              <Monitor className="w-3 h-3" />
                            </button>
                          )}
                          {user.role !== 'viewer' && (
                            <div className="relative">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPowerMenuNodeId((cur) => (cur === node.id ? null : node.id));
                                }}
                                className="m3-btn-tonal p-1.5"
                                title="Power-Menü"
                              >
                                <Power className="w-3 h-3" />
                              </button>
                              {renderPowerPopover(node)}
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Bottom 2-Column Bento: Recent Activity + Recent Replays */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="m3-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <ScrollText className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {t('dash.recentActivity')}
            </h3>
            <button
              onClick={() => onNavigateGlobal('security')}
              className="m3-btn-tonal px-3 py-1 text-[11px]"
            >
              Audit Log
            </button>
          </div>
          {loadingActivity && scopedAudit.length === 0 ? (
            <div className="space-y-2">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-9 rounded-2xl animate-pulse"
                  style={{ background: 'var(--md-surface-low)' }}
                />
              ))}
            </div>
          ) : scopedAudit.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('dash.noActivity')}
            </p>
          ) : (
            <div className="space-y-2">
              {scopedAudit.slice(0, 5).map((log) => {
                const matchedNode = nodeById.get(log.target);
                const matchedScript = scriptNames.get(log.target);
                const detailHost = !matchedNode
                  ? log.details?.match(/hostname=([^\s]+)/)?.[1]
                  : undefined;
                return (
                  <div
                    key={log.id}
                    className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-xs font-mono"
                    style={{ background: 'var(--md-surface-low)' }}
                  >
                    <div className="min-w-0 truncate">
                      <span className="font-semibold">{log.actor_username}</span>{' '}
                      <span style={{ color: 'var(--md-primary)' }}>{log.action}</span>{' '}
                      {matchedNode ? (
                        <button
                          type="button"
                          onClick={() => onOpenNode(matchedNode.id, 'overview')}
                          className="underline decoration-dotted hover:decoration-solid font-semibold cursor-pointer"
                          style={{ color: 'var(--md-on-surface)' }}
                          title={matchedNode.id}
                        >
                          {matchedNode.hostname}
                        </button>
                      ) : matchedScript ? (
                        <button
                          type="button"
                          onClick={() => onNavigateGlobal('scripts')}
                          className="underline decoration-dotted hover:decoration-solid font-semibold cursor-pointer"
                          style={{ color: 'var(--md-on-surface)' }}
                          title={log.target}
                        >
                          {matchedScript}
                        </button>
                      ) : (
                        <span style={{ color: 'var(--md-on-surface-muted)' }} title={log.target}>
                          {detailHost ?? log.target}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] shrink-0" style={{ color: 'var(--md-on-surface-muted)' }}>
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="m3-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <History className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {t('dash.recentReplays')}
            </h3>
            <button
              onClick={() => onNavigateGlobal('replays')}
              className="m3-btn-tonal px-3 py-1 text-[11px]"
            >
              {t('nav.replays')}
            </button>
          </div>
          {loadingActivity && recordings.length === 0 ? (
            <div className="space-y-2">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-9 rounded-2xl animate-pulse"
                  style={{ background: 'var(--md-surface-low)' }}
                />
              ))}
            </div>
          ) : recordings.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('dash.noReplays')}
            </p>
          ) : (
            <div className="space-y-2">
              {recordings.slice(0, 5).map((rec) => (
                <div
                  key={rec.id}
                  className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-xs font-mono"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="min-w-0 truncate">
                    <span className="font-semibold">{rec.hostname ?? rec.node_id.slice(0, 8)}</span>{' '}
                    <span style={{ color: 'var(--md-on-surface-muted)' }}>· {rec.user_id}</span>
                  </div>
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {new Date(rec.started_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
