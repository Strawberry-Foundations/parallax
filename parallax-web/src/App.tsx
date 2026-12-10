import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  BellOff,
  BookOpen,
  Box,
  Check,
  ChevronRight,
  ChevronUp,
  Cog,
  Copy,
  Cpu,
  Download,
  DownloadCloud,
  FolderKanban,
  FolderOpen,
  HardDrive,
  History,
  Keyboard,
  LayoutDashboard,
  LogOut,
  MemoryStick,
  Monitor,
  Network,
  Plus,
  Power,
  RotateCw,
  Router,
  Save,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Shield,
  ShieldOff,
  Sparkles,
  Star,
  Tag,
  Terminal,
  Trash2,
  User,
  Wrench,
  X,
} from 'lucide-react';
import { api, formatBytes, formatNetRate, formatUptime } from './api';
import { AgentLogsView } from './components/AgentLogsView';
import { AuthScreen } from './components/AuthScreen';
import { CommandPalette } from './components/CommandPalette';
import { ContainersView } from './components/ContainersView';
import {
  DashboardView,
  type DashboardGlobalSection,
  type DashboardNodeTab,
} from './components/DashboardView';
import { DockedDrawer, type DrawerSession } from './components/DockedDrawer';
import { FilesView } from './components/FilesView';
import { NetworkDevicesView } from './components/NetworkDevicesView';
import { NodeChecksPanel, NodeChecksSummaryCard } from './components/NodeChecksPanel';
import { NodeScriptsView } from './components/NodeScriptsView';
import { ProcessServiceView } from './components/ProcessServiceView';
import { ProfileView } from './components/ProfileView';
import { RecordingsView } from './components/RecordingsView';
import { RingGauge } from './components/RingGauge';
import { ScriptsView } from './components/ScriptsView';
import { SettingsView, type SettingsTab } from './components/SettingsView';
import { SiteEnrollModal } from './components/SiteEnrollModal';
import { SiteSettingsView } from './components/SiteSettingsView';
import { Sparkline } from './components/Sparkline';
import { TerminalView } from './components/TerminalView';
import { TunnelsView } from './components/TunnelsView';
import { VncView } from './components/VncView';
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher';
import { useI18n } from './i18n';
import {
  applyTheme,
  loadInitialAmbient,
  loadInitialTheme,
  type AmbientColor,
  type ThemeMode,
} from './theme';
import type {
  ActiveTunnelInfo,
  AuthStatus,
  FiringAlert,
  NetworkDeviceWithStatus,
  NodeSparklineSeries,
  NodeSummary,
  SiteSummary,
  TelemetryPayload,
  TunnelPreset,
} from './types';

type GlobalSection = DashboardGlobalSection;
type NodeTab = DashboardNodeTab;

type AppRoute =
  | { kind: 'global'; section: GlobalSection }
  | { kind: 'node'; nodeId: string; tab: NodeTab };

function sectionToUrlSlug(section: GlobalSection): string {
  if (section === 'dashboard') return 'overview';
  if (section === 'site-settings') return 'settings';
  return section;
}

function urlSlugToSection(slug?: string): GlobalSection {
  switch (slug) {
    case 'netdev':
    case 'alerts':
    case 'tunnels':
    case 'updates':
    case 'scripts':
    case 'replays':
    case 'users':
    case 'security':
      return slug;
    case 'settings':
      return 'site-settings';
    default:
      return 'dashboard';
  }
}

function parseInitialPath(): { siteSlug: string | null; section: GlobalSection } {
  const path = window.location.pathname;
  if (path === '/profile') {
    return { siteSlug: null, section: 'profile' };
  }
  if (path === '/settings') {
    return { siteSlug: null, section: 'settings' };
  }
  const m = path.match(/^\/sites\/([^/]+)(?:\/([^/]+))?/);
  if (m) {
    return {
      siteSlug: decodeURIComponent(m[1]),
      section: urlSlugToSection(m[2]),
    };
  }
  return { siteSlug: null, section: 'dashboard' };
}

export default function App() {
  const { locale, t } = useI18n();
  const [theme, setTheme] = useState<ThemeMode>(loadInitialTheme);
  const [ambient, setAmbient] = useState<AmbientColor>(loadInitialAmbient);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('releases');

  const initialPath = useMemo(() => parseInitialPath(), []);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [route, setRoute] = useState<AppRoute>({ kind: 'global', section: initialPath.section });
  const [nodes, setNodes] = useState<NodeSummary[]>([]);
  const [networkDevices, setNetworkDevices] = useState<NetworkDeviceWithStatus[]>([]);
  const [sites, setSites] = useState<SiteSummary[]>([]);
  const [activeSiteId, setActiveSiteId] = useState<string | null>(null);
  const [pendingSiteSlug, setPendingSiteSlug] = useState<string | null>(initialPath.siteSlug);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [enrollModalOpen, setEnrollModalOpen] = useState(false);
  const [nodeHistories, setNodeHistories] = useState<Record<string, NodeSparklineSeries>>({});
  const [activeTunnels, setActiveTunnels] = useState<ActiveTunnelInfo[]>([]);
  const [firingAlerts, setFiringAlerts] = useState<FiringAlert[]>([]);
  const [bulkScriptPreselect, setBulkScriptPreselect] = useState<string[] | undefined>(undefined);
  const [history, setHistory] = useState<TelemetryPayload[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [customLocalPort, setCustomLocalPort] = useState('9000');
  const [customRemotePort, setCustomRemotePort] = useState('9000');
  const [presetNameDraft, setPresetNameDraft] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [notesDraft, setNotesDraft] = useState('');
  const [wolMac, setWolMac] = useState('');
  const [drawerSessions, setDrawerSessions] = useState<DrawerSession[]>([]);
  const [drawerActiveId, setDrawerActiveId] = useState<string | null>(null);
  const [drawerSecondaryId, setDrawerSecondaryId] = useState<string | null>(null);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [updatingOs, setUpdatingOs] = useState(false);
  const [updatingAgent, setUpdatingAgent] = useState(false);
  const [powerMenuOpen, setPowerMenuOpen] = useState(false);
  const [showAllInterfaces, setShowAllInterfaces] = useState(false);
  const [serverLive, setServerLive] = useState<{ online: boolean; latencyMs: number | null }>({
    online: true,
    latencyMs: null,
  });
  const [favoriteIds, setFavoriteIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('parallax_favorite_nodes_v1');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [recentNodeIds, setRecentNodeIds] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('parallax_recent_nodes_v1');
      return raw ? (JSON.parse(raw) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [persistentTermNodeId, setPersistentTermNodeId] = useState<string | null>(null);
  const gPrefixRef = useRef<number>(0);

  function toggleFavorite(nodeId: string) {
    setFavoriteIds((prev) => {
      const next = prev.includes(nodeId)
        ? prev.filter((id) => id !== nodeId)
        : [nodeId, ...prev];
      try {
        localStorage.setItem('parallax_favorite_nodes_v1', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function copyValue(value: string, label?: string) {
    if (!value) return;
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        showToast(
          label
            ? locale === 'de'
              ? `${label} kopiert`
              : `${label} copied`
            : locale === 'de'
              ? 'Kopiert'
              : 'Copied'
        );
      })
      .catch(() => {});
  }

  function openInDockedDrawer(
    node: NodeSummary,
    kind: 'terminal' | 'logs' = 'terminal',
    initialCommand?: string
  ) {
    const id = `${node.id}-${kind}-${Date.now()}`;
    const session: DrawerSession = {
      id,
      nodeId: node.id,
      hostname: node.hostname,
      kind,
      initialCommand,
    };
    setDrawerSessions((prev) => [...prev, session]);
    setDrawerActiveId(id);
    setDrawerCollapsed(false);
  }

  function closeDrawerSession(id: string) {
    setDrawerSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (drawerActiveId === id) {
        setDrawerActiveId(next[next.length - 1]?.id ?? null);
      }
      if (drawerSecondaryId === id) {
        setDrawerSecondaryId(null);
      }
      return next;
    });
  }

  useEffect(() => {
    applyTheme(theme, ambient);
  }, [theme, ambient]);

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800);
  }

  async function refreshAuth() {
    try {
      const status = await api.authStatus();
      setAuth(status);
    } catch {
      setAuth({ initialized: true, authenticated: false, user: null, public_url: location.origin });
    }
  }

  useEffect(() => {
    refreshAuth();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdkOpen((o) => !o);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setSwitcherOpen((o) => !o);
        return;
      }
      if (e.key === 'Escape') {
        setCmdkOpen(false);
        setUserMenuOpen(false);
        setActivityOpen(false);
        setShortcutsOpen(false);
        setSwitcherOpen(false);
        return;
      }

      // Skip single-key shortcuts when typing in inputs, textareas, or xterm
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable ||
        target?.classList?.contains('xterm-helper-textarea') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((o) => !o);
        return;
      }

      const key = e.key.toLowerCase();
      const now = Date.now();
      if (gPrefixRef.current && now - gPrefixRef.current < 900) {
        gPrefixRef.current = 0;
        const map: Record<string, DashboardGlobalSection> = {
          o: 'dashboard',
          s: 'scripts',
          r: 'replays',
          a: 'alerts',
          n: 'netdev',
          t: 'tunnels',
        };
        if (map[key]) {
          e.preventDefault();
          openGlobal(map[key]);
        }
        return;
      }
      if (key === 'g') {
        gPrefixRef.current = now;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Resolve initial /sites/:slug URL once sites list is loaded
  useEffect(() => {
    if (!pendingSiteSlug || sites.length === 0) return;
    const match = sites.find((s) => s.slug === pendingSiteSlug);
    if (match) {
      setActiveSiteId(match.id);
    }
    setPendingSiteSlug(null);
  }, [pendingSiteSlug, sites]);

  // Browser back/forward navigation support
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseInitialPath();
      if (parsed.siteSlug) {
        const match = sites.find((s) => s.slug === parsed.siteSlug);
        setActiveSiteId(match ? match.id : null);
        setRoute({ kind: 'global', section: match ? parsed.section : 'dashboard' });
      } else {
        setActiveSiteId(null);
        setRoute({ kind: 'global', section: 'dashboard' });
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [sites]);

  function pushUrl(site: SiteSummary | null, nextRoute: AppRoute) {
    let targetPath = '/';
    if (nextRoute.kind === 'global' && nextRoute.section === 'profile') {
      targetPath = '/profile';
    } else if (nextRoute.kind === 'global' && nextRoute.section === 'settings') {
      targetPath = '/settings';
    } else if (site) {
      targetPath =
        nextRoute.kind === 'global'
          ? `/sites/${encodeURIComponent(site.slug)}/${sectionToUrlSlug(nextRoute.section)}`
          : `/sites/${encodeURIComponent(site.slug)}/nodes/${nextRoute.nodeId}`;
    }
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
  }

  async function refreshNodesAndMeta() {
    try {
      const [list, hist, siteList, tuns, firing, netdevs] = await Promise.all([
        api.listNodes(),
        api.allNodesHistory(),
        api.listSites(),
        api.listActiveTunnels(),
        api.listFiringAlerts(),
        api.listNetworkDevices(),
      ]);
      setNodes(list);
      setNodeHistories(hist);
      setSites(siteList);
      setActiveTunnels(tuns);
      setFiringAlerts(firing);
      setNetworkDevices(netdevs);
    } catch {
      // ignore transient polling error
    }
  }

  useEffect(() => {
    if (!auth?.authenticated) return;
    let active = true;

    async function pollAll() {
      const started = performance.now();
      try {
        const [list, hist, siteList, tuns, firing, netdevs] = await Promise.all([
          api.listNodes(),
          api.allNodesHistory(),
          api.listSites(),
          api.listActiveTunnels(),
          api.listFiringAlerts(),
          api.listNetworkDevices(),
        ]);
        const elapsed = Math.max(1, Math.round(performance.now() - started));
        if (active) {
          setNodes(list);
          setNodeHistories(hist);
          setSites(siteList);
          setActiveTunnels(tuns);
          setFiringAlerts(firing);
          setNetworkDevices(netdevs);
          setServerLive({ online: true, latencyMs: elapsed });
        }
      } catch {
        if (active) {
          setServerLive((prev) => ({ online: false, latencyMs: prev.latencyMs }));
        }
      }
    }

    pollAll();
    const id = window.setInterval(pollAll, 2500);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [auth?.authenticated]);

  const activeNodeId = route.kind === 'node' ? route.nodeId : null;

  useEffect(() => {
    if (!auth?.authenticated || !activeNodeId) {
      setHistory([]);
      return;
    }
    let active = true;

    async function pollHistory() {
      try {
        const h = await api.nodeHistory(activeNodeId!);
        if (active) setHistory(h);
      } catch {
        // ignore
      }
    }

    pollHistory();
    const id = window.setInterval(pollHistory, 2000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [auth?.authenticated, activeNodeId]);

  const activeNode = useMemo(
    () => (activeNodeId ? nodes.find((n) => n.id === activeNodeId) ?? null : null),
    [nodes, activeNodeId]
  );

  useEffect(() => {
    setTagDraft(activeNode?.tags.join(', ') ?? '');
    setNotesDraft(activeNode?.notes ?? '');
    setWolMac(activeNode?.mac_address ?? '');
    setPowerMenuOpen(false);
    setShowAllInterfaces(false);
  }, [activeNode?.id]);

  // Keep TerminalView mounted when switching between tabs on the same node & track recent nodes
  useEffect(() => {
    if (route.kind === 'node') {
      setRecentNodeIds((prev) => {
        const next = [route.nodeId, ...prev.filter((id) => id !== route.nodeId)].slice(0, 6);
        try {
          localStorage.setItem('parallax_recent_nodes_v1', JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    }
    if (route.kind === 'node' && route.tab === 'terminal') {
      setPersistentTermNodeId(route.nodeId);
    } else if (route.kind === 'node' && persistentTermNodeId && persistentTermNodeId !== route.nodeId) {
      setPersistentTermNodeId(null);
    }
  }, [route, persistentTermNodeId]);

  const favoriteNodes = useMemo(
    () =>
      favoriteIds
        .map((id) => nodes.find((n) => n.id === id))
        .filter((n): n is NodeSummary => Boolean(n)),
    [favoriteIds, nodes]
  );

  const activeSite = useMemo(
    () => (activeSiteId ? sites.find((s) => s.id === activeSiteId) ?? null : null),
    [sites, activeSiteId]
  );

  const scopedNodes = useMemo(
    () =>
      activeSite
        ? nodes.filter((n) => (n.site_id ?? n.group_id) === activeSite.id)
        : nodes,
    [nodes, activeSite]
  );

  const scopedNodeIds = useMemo(() => new Set(scopedNodes.map((n) => n.id)), [scopedNodes]);

  const scopedNetDevs = useMemo(
    () =>
      activeSite
        ? networkDevices.filter((d) => (d.site_id ?? d.group_id) === activeSite.id)
        : networkDevices,
    [networkDevices, activeSite]
  );

  const scopedTunnels = useMemo(
    () =>
      activeSite
        ? activeTunnels.filter((t) => scopedNodeIds.has(t.node_id))
        : activeTunnels,
    [activeTunnels, activeSite, scopedNodeIds]
  );

  const scopedFiringAlerts = useMemo(
    () =>
      activeSite
        ? firingAlerts.filter((a) => scopedNodeIds.has(a.node_id))
        : firingAlerts,
    [firingAlerts, activeSite, scopedNodeIds]
  );

  const filteredNodes = useMemo(() => {
    const q = search.toLowerCase();
    return scopedNodes.filter((n) => {
      if (statusFilter !== 'all' && n.status !== statusFilter) return false;
      if (!q) return true;
      return (
        n.hostname.toLowerCase().includes(q) ||
        (n.ip_address ?? '').toLowerCase().includes(q) ||
        n.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [scopedNodes, search, statusFilter]);

  if (!auth) {
    return (
      <div
        className="min-h-screen m3-canvas flex items-center justify-center text-xs font-mono"
        style={{ color: 'var(--md-on-surface-muted)' }}
      >
        {t('common.loading')}
      </div>
    );
  }

  if (!auth.authenticated || !auth.user) {
    return (
      <AuthScreen
        initialized={auth.initialized}
        theme={theme}
        ambient={ambient}
        onToggleTheme={() => setTheme((cur) => (cur === 'dark' ? 'light' : 'dark'))}
        onChangeAmbient={setAmbient}
        onSuccess={refreshAuth}
      />
    );
  }

  const user = auth.user;
  const serverVersion = auth.server_version || '0.1.0';
  const publicUrl = auth.public_url || location.origin;
  const totalOnlineCount = nodes.filter((n) => n.status === 'online').length;
  const outdatedAgentCount = scopedNodes.filter(
    (n) => n.status === 'online' && n.agent_version && n.agent_version !== serverVersion
  ).length;

  function selectSite(site: SiteSummary | null) {
    setActiveSiteId(site?.id ?? null);
    const nextSection: GlobalSection =
      route.kind === 'global' && (site || route.section !== 'site-settings')
        ? route.section
        : 'dashboard';
    const nextRoute: AppRoute = { kind: 'global', section: nextSection };
    setRoute(nextRoute);
    pushUrl(site, nextRoute);
  }

  function openNode(nodeId: string, tab: NodeTab = 'overview') {
    const nextRoute: AppRoute = { kind: 'node', nodeId, tab };
    setRoute(nextRoute);
    pushUrl(activeSite, nextRoute);
  }

  function openGlobal(section: GlobalSection, subTab?: SettingsTab) {
    if (section !== 'scripts') setBulkScriptPreselect(undefined);
    let targetSection: GlobalSection = section;
    if (section === 'users') {
      setSettingsTab('users');
      targetSection = 'settings';
    } else if (section === 'security') {
      setSettingsTab('enrollment');
      targetSection = 'settings';
    } else if (section === 'updates') {
      setSettingsTab('releases');
      targetSection = 'settings';
    } else if (section === 'alerts') {
      setSettingsTab('alerts');
      targetSection = 'settings';
    } else if (section === 'settings' && subTab) {
      setSettingsTab(subTab);
    }
    const nextRoute: AppRoute = { kind: 'global', section: targetSection };
    setRoute(nextRoute);
    pushUrl(activeSite, nextRoute);
  }

  function copyTunnel(localPort: number | string, remotePort: number | string, remoteHost = '127.0.0.1') {
    if (!activeNode) return;
    const cmd = `parallax --server ${publicUrl} tunnel ${activeNode.hostname} ${localPort}:${remoteHost}:${remotePort}`;
    navigator.clipboard?.writeText(cmd);
    showToast(`${t('common.copied')}: ${cmd}`);
  }

  async function saveTunnelPresets(nextPresets: TunnelPreset[]) {
    if (!activeNode) return;
    try {
      await api.updateNode(activeNode.id, { tunnel_presets: nextPresets });
      showToast(locale === 'de' ? 'Tunnel-Presets gespeichert.' : 'Tunnel presets saved.');
      refreshNodesAndMeta();
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : locale === 'de'
            ? 'Fehler beim Speichern'
            : 'Failed to save'
      );
    }
  }

  async function addTunnelPreset() {
    if (!activeNode) return;
    const l = Number(customLocalPort);
    const r = Number(customRemotePort);
    if (!l || !r || l < 1 || l > 65535 || r < 1 || r > 65535) {
      return showToast(
        locale === 'de'
          ? 'Bitte gültige Ports (1–65535) angeben.'
          : 'Please enter valid ports (1–65535).'
      );
    }
    const preset: TunnelPreset = {
      id: `${Date.now()}`,
      name: presetNameDraft.trim() || `Port ${r}`,
      local_port: l,
      remote_host: '127.0.0.1',
      remote_port: r,
    };
    const next = [...(activeNode.tunnel_presets ?? []), preset];
    setPresetNameDraft('');
    await saveTunnelPresets(next);
  }

  async function saveNotes() {
    if (!activeNode) return;
    try {
      await api.updateNode(activeNode.id, { notes: notesDraft });
      showToast(locale === 'de' ? 'Notizen / Runbook gespeichert.' : 'Notes / runbook saved.');
      refreshNodesAndMeta();
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : locale === 'de'
            ? 'Fehler beim Speichern der Notizen'
            : 'Failed to save notes'
      );
    }
  }

  async function saveTags() {
    if (!activeNode) return;
    const tags = tagDraft
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api.updateNode(activeNode.id, { tags });
      showToast(t('node.tagsUpdated'));
      refreshNodesAndMeta();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update tags');
    }
  }

  async function handleNodePower(node: NodeSummary, action: 'reboot' | 'shutdown') {
    const label =
      locale === 'de'
        ? action === 'reboot'
          ? 'neu starten (Reboot)'
          : 'herunterfahren (Shutdown)'
        : action === 'reboot'
          ? 'reboot'
          : 'shut down';
    const prompt =
      locale === 'de'
        ? `Gerät „${node.hostname}“ wirklich ${label}?`
        : `Really ${label} device "${node.hostname}"?`;
    if (!confirm(prompt)) return;
    try {
      const res = await api.nodePowerAction(node.id, action);
      showToast(res.message);
    } catch (err) {
      showToast(
        err instanceof Error
          ? err.message
          : locale === 'de'
            ? 'Power-Aktion fehlgeschlagen'
            : 'Power action failed'
      );
    }
  }

  async function removeActiveNode() {
    if (!activeNode) return;
    if (!confirm(`${t('node.deleteConfirm')} (${activeNode.hostname})`)) return;
    try {
      await api.deleteNode(activeNode.id);
      openGlobal('dashboard');
      showToast(`${t('common.delete')}: ${activeNode.hostname}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete node');
    }
  }

  const cpuSeries = history.map((h) => h.cpu_usage_percent);
  const ramSeries = history.map((h) =>
    h.memory_total_bytes > 0 ? (h.memory_used_bytes / h.memory_total_bytes) * 100 : 0
  );
  const loadSeries = history.map((h) => h.load_avg_1m);

  const settingsAlertBadge = scopedFiringAlerts.length + outdatedAgentCount;

  const globalNav: {
    id: GlobalSection;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    badgeTone?: 'danger' | 'warn' | 'primary';
  }[] = [
    { id: 'dashboard', label: t('nav.dashboard'), icon: LayoutDashboard },
    {
      id: 'netdev',
      label: t('nav.netdev'),
      icon: Router,
      badge: scopedNetDevs.length,
      badgeTone: 'primary',
    },
    {
      id: 'tunnels',
      label: t('nav.tunnels'),
      icon: Network,
      badge: scopedTunnels.length,
      badgeTone: 'primary',
    },
    { id: 'scripts', label: t('nav.scripts'), icon: Wrench },
    { id: 'replays', label: t('nav.replays'), icon: History },
    ...(activeSite
      ? [
          {
            id: 'site-settings' as GlobalSection,
            label: locale === 'de' ? 'Standort-Settings' : 'Site Settings',
            icon: Settings,
          },
        ]
      : []),
    {
      id: 'settings',
      label: t('nav.settings'),
      icon: Settings,
      badge: settingsAlertBadge,
      badgeTone: scopedFiringAlerts.length > 0 ? 'danger' : 'warn',
    },
  ];

  const nodeTabs: { id: NodeTab; label: string; icon: typeof Activity }[] = [
    { id: 'overview', label: t('nav.nodeOverview'), icon: Activity },
    { id: 'terminal', label: t('nav.nodeTerminal'), icon: Terminal },
    { id: 'checks', label: t('nav.nodeChecks'), icon: ShieldCheck },
    { id: 'scripts', label: t('nav.nodeScripts'), icon: Wrench },
    { id: 'processes', label: t('nav.nodeProcesses'), icon: Cog },
    { id: 'containers', label: locale === 'de' ? 'Container' : 'Containers', icon: Box },
    { id: 'files', label: t('nav.nodeFiles'), icon: FolderOpen },
    { id: 'vnc', label: 'Desktop (VNC)', icon: Monitor },
    { id: 'logs', label: 'Logs', icon: ScrollText },
  ];

  const currentGlobalTitle =
    route.kind === 'global'
      ? route.section === 'profile'
        ? t('nav.profile')
        : route.section === 'settings'
          ? t('nav.settings')
          : globalNav.find((g) => g.id === route.section)?.label ?? ''
      : '';

  const viewKey =
    route.kind === 'global'
      ? `global-${route.section}`
      : `node-${route.nodeId}-${route.tab}`;

  return (
    <div className="h-screen flex m3-canvas overflow-hidden p-2.5 gap-2.5">
      {/* Left Expressive Sidebar: Global Control Plane + Device Fleet */}
      <aside
        className="w-72 shrink-0 flex flex-col rounded-[28px] border overflow-hidden"
        style={{
          background: 'var(--md-surface-low)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-1)',
        }}
      >
        {/* Workspace / Customer Tenant Switcher (Cmd/Ctrl + J) */}
        <WorkspaceSwitcher
          sites={sites}
          activeSite={activeSite}
          open={switcherOpen}
          onOpenChange={setSwitcherOpen}
          totalOnlineNodes={totalOnlineCount}
          totalNodes={nodes.length}
          userRole={user.role}
          userPermissions={user.extra_permissions ?? []}
          onSelectSite={selectSite}
          onSiteCreated={(created) => {
            refreshAuth();
            refreshNodesAndMeta();
            selectSite(created);
          }}
          onToast={showToast}
        />

        {/* Section 1: Global Control Plane Navigation */}
        <div className="px-2.5 pb-3 space-y-1">
          <div
            className="px-3 pt-1 pb-1 text-[10px] font-bold uppercase tracking-wider"
            style={{ color: 'var(--md-on-surface-muted)' }}
          >
            {t('nav.workspace')}
          </div>
          {globalNav.map((item) => {
            const Icon = item.icon;
            const active = route.kind === 'global' && route.section === item.id;
            const badgeStyle =
              item.badgeTone === 'danger'
                ? { background: 'var(--md-offline)', color: '#ffffff' }
                : item.badgeTone === 'warn'
                  ? { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
                  : { background: 'var(--md-primary)', color: 'var(--md-on-primary)' };
            return (
              <button
                key={item.id}
                onClick={() => openGlobal(item.id)}
                className="w-full px-3.5 py-2 rounded-[18px] inline-flex items-center justify-between gap-2 text-xs font-semibold cursor-pointer transition-all duration-200"
                style={
                  active
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : {
                        color: 'var(--md-on-surface-variant)',
                      }
                }
              >
                <span className="inline-flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded-full leading-none shrink-0"
                    style={badgeStyle}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Divider */}
        <div className="mx-4 border-t" style={{ borderColor: 'var(--md-outline-variant)' }} />

        {/* Section 2: Devices / Fleet */}
        <div className="px-3 pt-3 pb-2 space-y-2">
          <div className="flex items-center justify-between px-1">
            <span
              className="text-[10px] font-bold uppercase tracking-wider"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              {t('nav.fleet')} ({scopedNodes.length})
            </span>
            {(user.role === 'admin' || user.extra_permissions?.includes('enrollment.manage')) && (
              <button
                onClick={() => (activeSite ? setEnrollModalOpen(true) : openGlobal('security'))}
                className="m3-btn-tonal w-6 h-6 inline-flex items-center justify-center"
                title={
                  activeSite
                    ? locale === 'de'
                      ? `Gerät zu „${activeSite.name}“ hinzufügen`
                      : `Add device to "${activeSite.name}"`
                    : t('dash.addNode')
                }
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3.5 top-2.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('nav.searchFleet')}
              className="m3-input w-full pl-9 pr-3 py-1.5 text-xs rounded-full!"
            />
          </div>

          <div
            className="grid grid-cols-3 p-1 rounded-full gap-1"
            style={{ background: 'var(--md-surface-container)' }}
          >
            {(['all', 'online', 'offline'] as const).map((f) => {
              const active = statusFilter === f;
              return (
                <button
                  key={f}
                  onClick={() => setStatusFilter(f)}
                  className="py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-all duration-200"
                  style={
                    active
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : { color: 'var(--md-on-surface-variant)' }
                  }
                >
                  {f === 'all'
                    ? t('common.all')
                    : f === 'online'
                      ? t('common.online')
                      : t('common.offline')}
                </button>
              );
            })}
          </div>
        </div>

        {/* Scrollable Device List */}
        <div className="flex-1 overflow-y-auto px-2.5 pb-2 space-y-1">
          {/* Pinned Favorite Nodes across all sites */}
          {favoriteNodes.length > 0 && (
            <div className="mb-2 space-y-1">
              <div
                className="px-3 pt-1 pb-0.5 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5"
                style={{ color: 'var(--md-on-surface-muted)' }}
              >
                <Star className="w-3 h-3 fill-current" style={{ color: 'var(--md-primary)' }} />
                {locale === 'de' ? 'Favoriten' : 'Favorites'}
              </div>
              {favoriteNodes.map((n) => {
                const selected = route.kind === 'node' && route.nodeId === n.id;
                return (
                  <div
                    key={`fav-${n.id}`}
                    className="group relative flex items-center rounded-[18px] transition-all duration-200"
                    style={
                      selected
                        ? {
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                          }
                        : {
                            background: 'transparent',
                            color: 'var(--md-on-surface)',
                          }
                    }
                  >
                    <button
                      onClick={() => openNode(n.id, 'overview')}
                      className="flex-1 min-w-0 text-left px-3.5 py-2 cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              n.status === 'online' ? 'animate-pulse' : ''
                            }`}
                            style={{
                              background:
                                n.status !== 'online'
                                  ? 'var(--md-on-surface-muted)'
                                  : n.check_status === 'warn' || n.check_status === 'fail'
                                    ? 'var(--md-warn)'
                                    : 'var(--md-online)',
                            }}
                          />
                          <span className="text-xs font-semibold truncate">{n.hostname}</span>
                        </div>
                        {n.telemetry && (
                          <span className="text-[11px] font-mono font-semibold shrink-0 tabular-nums">
                            {n.telemetry.cpu_usage_percent.toFixed(0)}%
                          </span>
                        )}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFavorite(n.id);
                      }}
                      className="p-1.5 mr-1 rounded-full opacity-70 hover:opacity-100 cursor-pointer"
                      title={locale === 'de' ? 'Aus Favoriten entfernen' : 'Unpin favorite'}
                    >
                      <Star
                        className="w-3 h-3 fill-current"
                        style={{ color: 'var(--md-primary)' }}
                      />
                    </button>
                  </div>
                );
              })}
              <div
                className="mx-3 my-1.5 border-t"
                style={{ borderColor: 'var(--md-outline-variant)' }}
              />
            </div>
          )}

          {filteredNodes.length === 0 ? (
            <div
              className="px-4 py-6 text-center text-xs"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              {t('nav.noNodes')}
            </div>
          ) : (
            filteredNodes.map((n) => {
              const selected = route.kind === 'node' && route.nodeId === n.id;
              const isFav = favoriteIds.includes(n.id);
              return (
                <div
                  key={n.id}
                  className="group relative flex items-center rounded-[18px] transition-all duration-200"
                  style={
                    selected
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : {
                          background: 'transparent',
                          color: 'var(--md-on-surface)',
                        }
                  }
                >
                  <button
                    onClick={() => openNode(n.id, 'overview')}
                    className="flex-1 min-w-0 text-left px-3.5 py-2.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            n.status === 'online' ? 'animate-pulse' : ''
                          }`}
                          title={
                            n.status !== 'online'
                              ? 'Offline'
                              : n.check_status === 'fail'
                                ? locale === 'de'
                                  ? 'Check fehlgeschlagen'
                                  : 'Check failing'
                                : n.check_status === 'warn'
                                  ? locale === 'de'
                                    ? 'Check-Warnung aktiv'
                                    : 'Check warning active'
                                  : 'Online'
                          }
                          style={{
                            background:
                              n.status !== 'online'
                                ? 'var(--md-on-surface-muted)'
                                : n.check_status === 'warn' || n.check_status === 'fail'
                                  ? 'var(--md-warn)'
                                  : 'var(--md-online)',
                          }}
                        />
                        <span className="text-xs font-semibold truncate">{n.hostname}</span>
                      </div>
                      {n.telemetry && (
                        <span className="text-[11px] font-mono font-semibold shrink-0 tabular-nums">
                          {n.telemetry.cpu_usage_percent.toFixed(0)}%
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 pl-4 flex items-center justify-between text-[11px] font-mono opacity-75">
                      <span className="truncate">{n.ip_address ?? n.arch}</span>
                      <span>{n.arch}</span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(n.id);
                    }}
                    className={`p-1.5 mr-1 rounded-full cursor-pointer transition-opacity ${
                      isFav ? 'opacity-90' : 'opacity-0 group-hover:opacity-60 hover:!opacity-100'
                    }`}
                    title={
                      isFav
                        ? locale === 'de'
                          ? 'Aus Favoriten entfernen'
                          : 'Unpin favorite'
                        : locale === 'de'
                          ? 'Als Favorit anheften'
                          : 'Pin to favorites'
                    }
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${isFav ? 'fill-current' : ''}`}
                      style={isFav ? { color: 'var(--md-primary)' } : undefined}
                    />
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* User Footer with Popover Menu */}
        <div className="p-2.5 relative">
          {userMenuOpen && (
            <div
              className="absolute bottom-full left-2.5 right-2.5 mb-2 rounded-[22px] border p-2 z-40 space-y-1 m3-pop"
              style={{
                background: 'var(--md-surface-card)',
                borderColor: 'var(--md-outline-variant)',
                boxShadow: 'var(--md-elev-2)',
              }}
            >
              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  openGlobal('profile');
                }}
                className="w-full px-3 py-2 rounded-[14px] text-xs font-semibold flex items-center gap-2.5 cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
              >
                <User className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                <span>{t('user.profile')}</span>
              </button>
              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  openGlobal('settings');
                }}
                className="w-full px-3 py-2 rounded-[14px] text-xs font-semibold flex items-center gap-2.5 cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
              >
                <Settings className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                <span>{t('user.settings')}</span>
              </button>
              <button
                onClick={() => {
                  setUserMenuOpen(false);
                  setShortcutsOpen(true);
                }}
                className="w-full px-3 py-2 rounded-[14px] text-xs font-semibold flex items-center gap-2.5 cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
              >
                <Keyboard className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                <span>{t('user.shortcuts')}</span>
              </button>
              <div
                className="my-1 border-t"
                style={{ borderColor: 'var(--md-outline-variant)' }}
              />
              <button
                onClick={async () => {
                  setUserMenuOpen(false);
                  await api.logout();
                  refreshAuth();
                }}
                className="w-full px-3 py-2 rounded-[14px] text-xs font-semibold flex items-center gap-2.5 cursor-pointer transition-colors hover:bg-[var(--md-offline-container)]"
                style={{ color: 'var(--md-offline)' }}
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('common.signOut')}</span>
              </button>
            </div>
          )}

          <button
            onClick={() => setUserMenuOpen((o) => !o)}
            className="w-full px-3.5 py-2.5 rounded-[18px] flex items-center justify-between gap-2 cursor-pointer transition-colors hover:brightness-95"
            style={{ background: 'var(--md-surface-container)' }}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className="w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold shrink-0"
                style={{
                  background: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                {(user.display_name || user.username).slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 text-left">
                <div className="text-xs font-semibold truncate">
                  {user.display_name || user.username}
                </div>
                <div
                  className="text-[10px] font-mono uppercase font-semibold"
                  style={{ color: 'var(--md-primary)' }}
                >
                  {user.role}
                </div>
              </div>
            </div>
            <ChevronUp
              className={`w-4 h-4 opacity-60 transition-transform duration-200 ${
                userMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 gap-2.5">
        {/* Clean, Context-Aware Topbar */}
        <header
          className="px-4 py-2 rounded-full border flex items-center justify-between gap-3 shrink-0"
          style={{
            background: 'var(--md-surface-card)',
            borderColor: 'var(--md-outline-variant)',
            boxShadow: 'var(--md-elev-1)',
          }}
        >
          {/* Left: Context Breadcrumb + Node-Only Subtabs when inspecting a device */}
          <div className="flex items-center gap-3 min-w-0 overflow-x-auto">
            {route.kind === 'global' ? (
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <button
                  onClick={() => openGlobal('dashboard')}
                  className="opacity-60 hover:opacity-100 cursor-pointer"
                >
                  {activeSite ? activeSite.name : 'Parallax'}
                </button>
                <ChevronRight className="w-3.5 h-3.5 opacity-40" />
                <span>{currentGlobalTitle}</span>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5 text-xs font-semibold shrink-0">
                  <button
                    onClick={() => openGlobal('dashboard')}
                    className="opacity-60 hover:opacity-100 cursor-pointer"
                  >
                    {t('nav.fleet')}
                  </button>
                  <ChevronRight className="w-3.5 h-3.5 opacity-40" />
                  <span className="font-mono font-bold truncate max-w-[160px]">
                    {activeNode?.hostname ?? route.nodeId.slice(0, 8)}
                  </span>
                </div>

                <div
                  className="inline-flex items-center gap-1 p-1 rounded-full shrink-0"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  {nodeTabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = route.tab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        onClick={() => openNode(route.nodeId, tab.id)}
                        className="px-3 py-1 rounded-full inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer transition-all duration-200"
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
                        <span>{tab.label}</span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Right: Live Status Pill + Quick Jump + Notifications */}
          <div className="flex items-center gap-2 shrink-0">
            <span
              className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-mono border"
              style={{
                background: 'var(--md-surface-container)',
                borderColor: 'var(--md-outline-variant)',
                color: 'var(--md-on-surface-variant)',
              }}
              title={
                serverLive.online
                  ? locale === 'de'
                    ? 'Server-Verbindung aktiv'
                    : 'Server connection active'
                  : locale === 'de'
                    ? 'Server nicht erreichbar'
                    : 'Server unreachable'
              }
            >
              <span
                className={`w-2 h-2 rounded-full ${serverLive.online ? 'animate-pulse' : ''}`}
                style={{
                  background: serverLive.online ? 'var(--md-online)' : 'var(--md-offline)',
                }}
              />
              {serverLive.online
                ? serverLive.latencyMs != null
                  ? `Live · ${serverLive.latencyMs}ms`
                  : 'Live'
                : 'Offline'}
            </span>

            <button
              onClick={() => setCmdkOpen(true)}
              className="m3-btn-tonal inline-flex items-center gap-2 px-3 py-1.5 text-xs"
            >
              <Search className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('common.quickJump')}</span>
              <kbd className="text-[10px] font-mono opacity-70">⌘K</kbd>
            </button>

            {/* Live Activity & Notifications Popover */}
            <div className="relative">
              <button
                onClick={() => setActivityOpen((o) => !o)}
                className="m3-btn-tonal p-2 relative inline-flex items-center justify-center"
                title={t('activity.title')}
              >
                <Bell className="w-4 h-4" />
                {scopedFiringAlerts.length + scopedTunnels.length + outdatedAgentCount > 0 && (
                  <span
                    className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-mono font-bold flex items-center justify-center"
                    style={{
                      background:
                        scopedFiringAlerts.length > 0
                          ? 'var(--md-offline)'
                          : 'var(--md-primary)',
                      color: '#ffffff',
                    }}
                  >
                    {scopedFiringAlerts.length + scopedTunnels.length + outdatedAgentCount}
                  </span>
                )}
              </button>

              {activityOpen && (
                <div
                  className="absolute right-0 mt-2 w-80 rounded-[24px] border p-3 z-40 space-y-3 m3-pop"
                  style={{
                    background: 'var(--md-surface-card)',
                    borderColor: 'var(--md-outline-variant)',
                    boxShadow: 'var(--md-elev-2)',
                  }}
                >
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs font-bold">{t('activity.title')}</span>
                    <button
                      onClick={() => setActivityOpen(false)}
                      className="opacity-60 hover:opacity-100 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {scopedFiringAlerts.length === 0 &&
                  scopedTunnels.length === 0 &&
                  outdatedAgentCount === 0 ? (
                    <div
                      className="px-3 py-5 text-center text-xs rounded-2xl"
                      style={{
                        background: 'var(--md-surface-container)',
                        color: 'var(--md-on-surface-muted)',
                      }}
                    >
                      {t('activity.empty')}
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto">
                      {scopedFiringAlerts.map((a) => (
                        <button
                          key={`${a.rule_id}-${a.node_id}`}
                          onClick={() => {
                            setActivityOpen(false);
                            openNode(a.node_id, 'overview');
                          }}
                          className="w-full text-left p-2.5 rounded-2xl flex items-start gap-2.5 cursor-pointer"
                          style={{ background: 'var(--md-offline-container)' }}
                        >
                          <AlertTriangle
                            className="w-4 h-4 shrink-0 mt-0.5"
                            style={{ color: 'var(--md-offline)' }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-bold truncate">{a.rule_name}</div>
                            <div className="text-[11px] opacity-80 truncate">
                              {a.hostname}: {a.message}
                            </div>
                          </div>
                        </button>
                      ))}

                      {scopedTunnels.map((tun) => (
                        <button
                          key={tun.id}
                          onClick={() => {
                            setActivityOpen(false);
                            openGlobal('tunnels');
                          }}
                          className="w-full text-left p-2.5 rounded-2xl flex items-start gap-2.5 cursor-pointer"
                          style={{ background: 'var(--md-surface-container)' }}
                        >
                          <Network
                            className="w-4 h-4 shrink-0 mt-0.5"
                            style={{ color: 'var(--md-primary)' }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate">
                              Tunnel · {tun.hostname}
                            </div>
                            <div className="text-[11px] font-mono opacity-75 truncate">
                              {tun.target_host}:{tun.target_port} ({tun.username})
                            </div>
                          </div>
                        </button>
                      ))}

                      {outdatedAgentCount > 0 && (
                        <button
                          onClick={() => {
                            setActivityOpen(false);
                            openGlobal('settings', 'releases');
                          }}
                          className="w-full text-left p-2.5 rounded-2xl flex items-start gap-2.5 cursor-pointer"
                          style={{ background: 'var(--md-warn-container)' }}
                        >
                          <DownloadCloud
                            className="w-4 h-4 shrink-0 mt-0.5"
                            style={{ color: 'var(--md-warn)' }}
                          />
                          <div className="min-w-0">
                            <div className="text-xs font-bold">
                              {outdatedAgentCount}{' '}
                              {locale === 'de' ? 'veraltete Agenten' : 'outdated agent(s)'}
                            </div>
                            <div className="text-[11px] opacity-80">
                              {locale === 'de'
                                ? 'In Einstellungen → Releases aktualisieren'
                                : 'Update in Settings → Releases'}
                            </div>
                          </div>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main key={viewKey} className="flex-1 overflow-y-auto px-2 py-2 m3-enter">
          {route.kind === 'global' && route.section === 'dashboard' && (
            <DashboardView
              user={user}
              nodes={scopedNodes}
              sites={sites}
              activeSite={activeSite}
              onSelectSite={selectSite}
              onOpenEnrollModal={() => setEnrollModalOpen(true)}
              onOpenSiteSettings={() => openGlobal('site-settings')}
              nodeHistories={nodeHistories}
              serverVersion={serverVersion}
              publicUrl={publicUrl}
              onOpenNode={openNode}
              onOpenDockedTerminal={(n) => openInDockedDrawer(n, 'terminal')}
              onNavigateGlobal={openGlobal}
              onBulkRunScripts={(ids) => {
                setBulkScriptPreselect(ids);
                openGlobal('scripts');
              }}
              onRefreshNodes={refreshNodesAndMeta}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'netdev' && (
            <NetworkDevicesView
              devices={scopedNetDevs}
              nodes={scopedNodes}
              activeTunnels={scopedTunnels}
              sites={sites}
              activeSite={activeSite}
              userRole={user.role}
              userPermissions={user.extra_permissions ?? []}
              onSelectNode={(id) => openNode(id, 'overview')}
              onRefresh={refreshNodesAndMeta}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'tunnels' && (
            <TunnelsView
              tunnels={scopedTunnels}
              nodes={scopedNodes}
              userRole={user.role}
              publicUrl={publicUrl}
              onRefresh={refreshNodesAndMeta}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'scripts' && (
            <ScriptsView
              nodes={scopedNodes}
              sites={sites}
              activeSite={activeSite}
              userRole={user.role}
              userPermissions={user.extra_permissions ?? []}
              initialSelectedIds={bulkScriptPreselect}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'replays' && (
            <RecordingsView
              userRole={user.role}
              siteId={activeSite?.id ?? null}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'site-settings' && activeSite && (
            <SiteSettingsView
              site={activeSite}
              siteNodes={scopedNodes}
              userRole={user.role}
              userPermissions={user.extra_permissions ?? []}
              onSaved={refreshNodesAndMeta}
              onDeleted={() => {
                refreshNodesAndMeta();
                selectSite(null);
              }}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'profile' && (
            <ProfileView
              user={user}
              publicUrl={publicUrl}
              theme={theme}
              ambient={ambient}
              onChangeTheme={setTheme}
              onChangeAmbient={setAmbient}
              onAuthRefresh={refreshAuth}
              onToast={showToast}
            />
          )}

          {route.kind === 'global' && route.section === 'settings' && (
            <SettingsView
              initialTab={settingsTab}
              currentUserId={user.id}
              userRole={user.role}
              userPermissions={user.extra_permissions ?? []}
              serverVersion={serverVersion}
              publicUrl={publicUrl}
              nodes={scopedNodes}
              sites={sites}
              firingAlerts={scopedFiringAlerts}
              activeSite={activeSite}
              onOpenNode={(id) => openNode(id, 'overview')}
              onToast={showToast}
            />
          )}

          {route.kind === 'node' && route.tab === 'overview' && activeNode && (
            <div className="max-w-6xl space-y-4">
              {/* Node Hero Banner */}
              <div className="m3-expressive-hero p-6 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => copyValue(activeNode.hostname, 'Hostname')}
                      className="text-3xl m3-display hover:opacity-80 cursor-pointer text-left"
                      title={locale === 'de' ? 'Hostname kopieren' : 'Copy hostname'}
                    >
                      {activeNode.hostname}
                    </button>
                    <button
                      type="button"
                      onClick={() => toggleFavorite(activeNode.id)}
                      className="p-1.5 rounded-full hover:bg-black/10 cursor-pointer"
                      title={
                        favoriteIds.includes(activeNode.id)
                          ? locale === 'de'
                            ? 'Aus Favoriten entfernen'
                            : 'Remove from favorites'
                          : locale === 'de'
                            ? 'Als Favorit anheften'
                            : 'Pin to favorites'
                      }
                    >
                      <Star
                        className={`w-4 h-4 ${
                          favoriteIds.includes(activeNode.id) ? 'fill-current' : 'opacity-50'
                        }`}
                        style={
                          favoriteIds.includes(activeNode.id)
                            ? { color: 'var(--md-primary)' }
                            : undefined
                        }
                      />
                    </button>
                    <span
                      className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1 rounded-full"
                      style={
                        activeNode.status === 'online'
                          ? {
                              background: 'var(--md-online-container)',
                              color: 'var(--md-online)',
                            }
                          : {
                              background: 'var(--md-offline-container)',
                              color: 'var(--md-offline)',
                            }
                      }
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          activeNode.status === 'online' ? 'animate-pulse' : ''
                        }`}
                        style={{
                          background:
                            activeNode.status === 'online'
                              ? 'var(--md-online)'
                              : 'var(--md-offline)',
                        }}
                      />
                      {activeNode.status === 'online' ? t('common.online') : t('common.offline')}
                    </span>
                  </div>
                  <p
                    className="text-xs font-mono flex flex-wrap items-center gap-1.5"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    <span>
                      {activeNode.os_info} · {activeNode.arch} ·
                    </span>
                    {activeNode.ip_address ? (
                      <button
                        type="button"
                        onClick={() => copyValue(activeNode.ip_address!, 'IP')}
                        className="inline-flex items-center gap-1 hover:underline cursor-pointer font-semibold"
                        title={locale === 'de' ? 'IP-Adresse kopieren' : 'Copy IP address'}
                      >
                        {activeNode.ip_address}
                        <Copy className="w-3 h-3 opacity-60" />
                      </button>
                    ) : (
                      <span>—</span>
                    )}
                    {activeNode.agent_version && (
                      <span>· Agent v{activeNode.agent_version.replace(/^v/i, '')}</span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => openInDockedDrawer(activeNode, 'terminal')}
                    disabled={activeNode.status !== 'online' || user.role === 'viewer'}
                    className="m3-btn-filled px-5 py-2.5 text-xs inline-flex items-center gap-2"
                    title={
                      locale === 'de'
                        ? 'Terminal im globalen Bottom-Drawer öffnen'
                        : 'Open terminal in bottom drawer'
                    }
                  >
                    <Terminal className="w-4 h-4" />
                    {t('node.openTerminal')}
                  </button>
                  {activeNode.status === 'online' && user.role !== 'viewer' && (
                    <a
                      href={api.supportBundleUrl(activeNode.id)}
                      className="m3-btn-tonal px-3.5 py-2.5 text-xs inline-flex items-center gap-1.5"
                      title={
                        locale === 'de'
                          ? 'Diagnose-Paket (uname, df, ip, ss, journalctl, dmesg) laden'
                          : 'Download diagnostic support bundle'
                      }
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">
                        {locale === 'de' ? 'Diagnose-Paket' : 'Support Bundle'}
                      </span>
                    </a>
                  )}
                  <button
                    onClick={() => openNode(activeNode.id, 'scripts')}
                    disabled={user.role === 'viewer'}
                    className="m3-btn-tonal px-4 py-2.5 text-xs inline-flex items-center gap-2"
                  >
                    <Wrench className="w-4 h-4" />
                    {locale === 'de' ? 'Skript ausführen' : 'Run Script'}
                  </button>
                  <button
                    onClick={() => openNode(activeNode.id, 'files')}
                    disabled={activeNode.status !== 'online' || user.role === 'viewer'}
                    className="m3-btn-tonal px-4 py-2.5 text-xs inline-flex items-center gap-2"
                  >
                    <FolderOpen className="w-4 h-4" />
                    {t('node.files')}
                  </button>
                  <button
                    onClick={async () => {
                      const inMaint =
                        activeNode.maintenance_until &&
                        new Date(activeNode.maintenance_until) > new Date();
                      await api.setNodeMaintenance(activeNode.id, inMaint ? 0 : 120);
                      showToast(
                        inMaint
                          ? 'Maintenance mode ended — alerts resumed.'
                          : 'Alerts muted for 2 hours (Maintenance Mode).'
                      );
                    }}
                    disabled={user.role === 'viewer'}
                    className="m3-btn-tonal px-3.5 py-2.5 text-xs inline-flex items-center gap-1.5"
                    title="Toggle 2h alert maintenance window"
                  >
                    <BellOff className="w-4 h-4" />
                    {activeNode.maintenance_until &&
                    new Date(activeNode.maintenance_until) > new Date()
                      ? `Muted until ${new Date(activeNode.maintenance_until).toLocaleTimeString()}`
                      : 'Mute 2h'}
                  </button>
                  {(user.role === 'admin' || user.extra_permissions?.includes('nodes.manage')) && (
                    <>
                      <div className="relative">
                        <button
                          onClick={() => setPowerMenuOpen((v) => !v)}
                          disabled={activeNode.status !== 'online' && !activeNode.mac_address}
                          className="m3-btn-tonal px-3.5 py-2.5 text-xs inline-flex items-center gap-1.5"
                          title={locale === 'de' ? 'Power-Optionen (Neustart / Herunterfahren)' : 'Power options (Reboot / Shutdown)'}
                        >
                          <Power className="w-4 h-4" />
                          <span>Power</span>
                        </button>
                        {powerMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-30"
                              onClick={() => setPowerMenuOpen(false)}
                            />
                            <div
                              className="absolute right-0 mt-1.5 w-48 rounded-2xl border p-1.5 z-40 space-y-1 m3-pop"
                              style={{
                                background: 'var(--md-surface-card)',
                                borderColor: 'var(--md-outline-variant)',
                                boxShadow: 'var(--md-elev-2)',
                              }}
                            >
                              {activeNode.status === 'online' && (
                                <>
                                  <button
                                    onClick={() => {
                                      setPowerMenuOpen(false);
                                      handleNodePower(activeNode, 'reboot');
                                    }}
                                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center gap-2 cursor-pointer hover:bg-[var(--md-secondary-container)]"
                                  >
                                    <RotateCw className="w-3.5 h-3.5" style={{ color: 'var(--md-warn)' }} />
                                    {locale === 'de' ? 'Neustarten (Reboot)' : 'Reboot'}
                                  </button>
                                  <button
                                    onClick={() => {
                                      setPowerMenuOpen(false);
                                      handleNodePower(activeNode, 'shutdown');
                                    }}
                                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center gap-2 cursor-pointer hover:bg-[var(--md-offline-container)]"
                                    style={{ color: 'var(--md-offline)' }}
                                  >
                                    <Power className="w-3.5 h-3.5" />
                                    {locale === 'de' ? 'Herunterfahren' : 'Shutdown'}
                                  </button>
                                </>
                              )}
                              {activeNode.status !== 'online' && activeNode.mac_address && (
                                <button
                                  onClick={async () => {
                                    setPowerMenuOpen(false);
                                    const relay = scopedNodes.find(
                                      (n) => n.status === 'online' && n.id !== activeNode.id
                                    );
                                    if (!relay) {
                                      return showToast(
                                        locale === 'de'
                                          ? 'Kein Online-Relay-Gerät für Wake-on-LAN verfügbar.'
                                          : 'No online relay device available for Wake-on-LAN.'
                                      );
                                    }
                                    await api.wakeOnLan(relay.id, activeNode.mac_address!);
                                    showToast(
                                      locale === 'de'
                                        ? `Wake-on-LAN Magic Packet via ${relay.hostname} gesendet.`
                                        : `Wake-on-LAN magic packet sent via ${relay.hostname}.`
                                    );
                                  }}
                                  className="w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center gap-2 cursor-pointer hover:bg-[var(--md-online-container)]"
                                  style={{ color: 'var(--md-online)' }}
                                >
                                  <Power className="w-3.5 h-3.5" />
                                  Wake-on-LAN
                                </button>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                      <button
                        onClick={async () => {
                          if (!confirm(`Revoke node token for '${activeNode.hostname}' and disconnect immediately?`)) return;
                          await api.revokeNode(activeNode.id);
                          showToast(`Revoked token for '${activeNode.hostname}'.`);
                        }}
                        className="m3-btn-outlined p-2.5"
                        title="Revoke node token"
                      >
                        <ShieldOff className="w-4 h-4" />
                      </button>
                      <button
                        onClick={removeActiveNode}
                        className="m3-btn-danger p-2.5"
                        title={t('common.delete')}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Agent Self-Update Banner */}
              {(() => {
                const curVer = (activeNode.agent_version ?? '').trim().replace(/^v/i, '');
                const hostedVer = (activeNode.available_agent_version ?? '').trim().replace(/^v/i, '');
                const srvVer = (serverVersion ?? '').trim().replace(/^v/i, '');
                const targetVer = hostedVer || srvVer;
                const needsUpdate = Boolean(curVer && targetVer && curVer !== targetVer);
                const canUpdateAgent =
                  user.role === 'admin' || Boolean(user.extra_permissions?.includes('updates.manage'));
                if (!needsUpdate) return null;
                return (
                  <div
                    className="m3-card p-4 flex flex-wrap items-center justify-between gap-3 m3-enter"
                    style={{
                      background: 'var(--md-warn-container)',
                      color: 'var(--md-on-surface)',
                    }}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className="w-10 h-10 rounded-2xl flex items-center justify-center shrink-0"
                        style={{
                          background: 'var(--md-surface-card)',
                          color: 'var(--md-warn)',
                        }}
                      >
                        <Download className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold">
                          {locale === 'de'
                            ? `Agent-Update verfügbar: v${curVer} → v${targetVer}`
                            : `Agent update available: v${curVer} → v${targetVer}`}
                        </div>
                        <div className="text-xs opacity-80">
                          {hostedVer
                            ? locale === 'de'
                              ? `Passendes Binary (${activeNode.arch}) liegt im Release-Store bereit — inkl. SHA-256-Prüfung & automatischem Rollback.`
                              : `Matching binary (${activeNode.arch}) is ready in the Release Store — with SHA-256 verification & automatic rollback.`
                            : locale === 'de'
                              ? `Noch kein Binary für ${activeNode.arch} im lokalen Release-Store. Bitte unter Einstellungen → Agent-Releases synchronisieren oder hochladen.`
                              : `No binary hosted for ${activeNode.arch} yet. Sync or upload one in Settings → Agent Releases.`}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {hostedVer && canUpdateAgent ? (
                        <button
                          disabled={activeNode.status !== 'online' || updatingAgent}
                          onClick={async () => {
                            setUpdatingAgent(true);
                            try {
                              const res = await api.triggerAgentUpdate([activeNode.id]);
                              if (res.dispatched.length > 0) {
                                showToast(
                                  locale === 'de'
                                    ? `Agent-Update v${hostedVer} an ${activeNode.hostname} gesendet — Agent startet neu…`
                                    : `Dispatched agent update v${hostedVer} to ${activeNode.hostname} — restarting…`
                                );
                                setTimeout(refreshNodesAndMeta, 6000);
                              } else {
                                showToast(
                                  locale === 'de'
                                    ? 'Update konnte nicht gesendet werden (Gerät offline?).'
                                    : 'Could not dispatch update (device offline?).'
                                );
                              }
                            } catch (err) {
                              showToast(
                                err instanceof Error ? err.message : 'Agent-Update fehlgeschlagen'
                              );
                            } finally {
                              setUpdatingAgent(false);
                            }
                          }}
                          className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {updatingAgent
                            ? locale === 'de'
                              ? 'Update läuft…'
                              : 'Updating…'
                            : locale === 'de'
                              ? 'Agent jetzt updaten'
                              : 'Update agent now'}
                        </button>
                      ) : !hostedVer && user.role === 'admin' ? (
                        <button
                          onClick={() => {
                            setSettingsTab('releases');
                            openGlobal('settings');
                          }}
                          className="m3-btn-tonal px-4 py-2 text-xs"
                        >
                          {locale === 'de' ? 'Zu Agent-Releases' : 'Open Agent Releases'}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })()}

              {/* Expressive Metric Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
                <div
                  className="m3-card m3-card-interactive group p-5 space-y-3 m3-enter"
                  style={{ animationDelay: '30ms' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div
                        className="text-xs font-semibold"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        {t('node.cpuLoad')}
                      </div>
                      <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
                        {activeNode.telemetry
                          ? `${activeNode.telemetry.cpu_usage_percent.toFixed(1)}%`
                          : '—'}
                      </div>
                    </div>
                    {activeNode.telemetry ? (
                      <RingGauge percent={activeNode.telemetry.cpu_usage_percent} size={58} />
                    ) : (
                      <div
                        className="w-10 h-10 rounded-2xl flex items-center justify-center"
                        style={{
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }}
                      >
                        <Cpu className="w-4 h-4" />
                      </div>
                    )}
                  </div>
                  <Sparkline values={cpuSeries} max={100} />
                </div>

                <div
                  className="m3-card m3-card-interactive group p-5 space-y-3 m3-enter"
                  style={{ animationDelay: '80ms' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div
                        className="text-xs font-semibold"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        {t('node.memory')}
                      </div>
                      <div className="text-2xl m3-display font-mono mt-1 tabular-nums">
                        {activeNode.telemetry
                          ? formatBytes(activeNode.telemetry.memory_used_bytes)
                          : '—'}
                      </div>
                      <div
                        className="text-[11px] font-mono"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        {activeNode.telemetry
                          ? `${t('node.of')} ${formatBytes(activeNode.telemetry.memory_total_bytes)}`
                          : t('common.offline')}
                      </div>
                    </div>
                    {activeNode.telemetry && activeNode.telemetry.memory_total_bytes > 0 ? (
                      <RingGauge
                        percent={
                          (activeNode.telemetry.memory_used_bytes /
                            activeNode.telemetry.memory_total_bytes) *
                          100
                        }
                        size={58}
                      />
                    ) : (
                      <div
                        className="w-10 h-10 rounded-2xl flex items-center justify-center"
                        style={{
                          background: 'var(--md-secondary-container)',
                          color: 'var(--md-on-secondary-container)',
                        }}
                      >
                        <MemoryStick className="w-4 h-4" />
                      </div>
                    )}
                  </div>
                  <Sparkline values={ramSeries} max={100} />
                </div>

                <div
                  className="m3-card m3-card-interactive p-5 space-y-2.5 m3-enter"
                  style={{ animationDelay: '130ms' }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-xs font-semibold"
                      style={{ color: 'var(--md-on-surface-variant)' }}
                    >
                      {t('node.storage')}
                    </span>
                    <div
                      className="w-8 h-8 rounded-2xl flex items-center justify-center"
                      style={{
                        background: 'var(--md-tertiary-container)',
                        color: 'var(--md-on-tertiary-container)',
                      }}
                    >
                      <HardDrive className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl m3-display font-mono tabular-nums">
                    {activeNode.telemetry
                      ? formatBytes(activeNode.telemetry.disk_used_bytes)
                      : '—'}
                  </div>
                  <div
                    className="text-[11px] font-mono"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {activeNode.telemetry
                      ? `${t('node.of')} ${formatBytes(activeNode.telemetry.disk_total_bytes)}`
                      : t('common.offline')}
                  </div>
                  {activeNode.telemetry && activeNode.telemetry.disk_total_bytes > 0 && (
                    <div
                      className="w-full h-3 rounded-full overflow-hidden mt-3"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-500 ease-out"
                        style={{
                          background: 'var(--md-primary)',
                          width: `${Math.min(
                            100,
                            (activeNode.telemetry.disk_used_bytes /
                              activeNode.telemetry.disk_total_bytes) *
                              100
                          )}%`,
                        }}
                      />
                    </div>
                  )}
                </div>

                <div
                  className="m3-card m3-card-interactive p-5 space-y-2.5 m3-enter"
                  style={{ animationDelay: '180ms' }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-xs font-semibold"
                      style={{ color: 'var(--md-on-surface-variant)' }}
                    >
                      {t('node.loadUptime')}
                    </span>
                    <div
                      className="w-8 h-8 rounded-2xl flex items-center justify-center"
                      style={{
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }}
                    >
                      <Activity className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-3xl m3-display font-mono tabular-nums">
                    {activeNode.telemetry ? activeNode.telemetry.load_avg_1m.toFixed(2) : '—'}
                  </div>
                  <div
                    className="text-[11px] font-mono"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {activeNode.telemetry
                      ? `5m ${activeNode.telemetry.load_avg_5m.toFixed(2)} · up ${formatUptime(activeNode.telemetry.uptime_secs)} · ↓${formatNetRate(activeNode.telemetry.net_rx_bytes_per_sec ?? 0)} ↑${formatNetRate(activeNode.telemetry.net_tx_bytes_per_sec ?? 0)}`
                      : t('common.offline')}
                  </div>
                  <Sparkline values={loadSeries} max={8} />
                </div>
              </div>

              {/* Hardware, OS Details & Patch Management */}
              {activeNode.host_details && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  {/* Hardware & OS Specs */}
                  <div className="lg:col-span-2 m3-card p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-sm font-bold flex items-center gap-2">
                        <Cpu className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                        Hardware & Betriebssystem
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          copyValue(activeNode.host_details!.kernel_version, 'Kernel')
                        }
                        className="text-[11px] font-mono inline-flex items-center gap-1 hover:underline cursor-pointer"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                        title={locale === 'de' ? 'Kernel-Version kopieren' : 'Copy kernel version'}
                      >
                        Kernel {activeNode.host_details.kernel_version}
                        <Copy className="w-3 h-3 opacity-60" />
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                      <div className="p-3 rounded-2xl" style={{ background: 'var(--md-surface-low)' }}>
                        <div className="text-[10px] opacity-65">CPU</div>
                        <div className="font-semibold truncate mt-0.5" title={activeNode.host_details.cpu_brand}>
                          {activeNode.host_details.cpu_brand}
                        </div>
                      </div>
                      <div className="p-3 rounded-2xl" style={{ background: 'var(--md-surface-low)' }}>
                        <div className="text-[10px] opacity-65">Kerne / Threads</div>
                        <div className="font-semibold mt-0.5">
                          {activeNode.host_details.cpu_cores}C / {activeNode.host_details.cpu_threads}T
                          {activeNode.host_details.cpu_freq_mhz > 0
                            ? ` · ${(activeNode.host_details.cpu_freq_mhz / 1000).toFixed(2)} GHz`
                            : ''}
                        </div>
                      </div>
                      <div className="p-3 rounded-2xl" style={{ background: 'var(--md-surface-low)' }}>
                        <div className="text-[10px] opacity-65">RAM / Swap</div>
                        <div className="font-semibold mt-0.5">
                          {formatBytes(activeNode.host_details.total_memory_bytes)} /{' '}
                          {formatBytes(activeNode.host_details.total_swap_bytes)}
                        </div>
                      </div>
                      <div className="p-3 rounded-2xl" style={{ background: 'var(--md-surface-low)' }}>
                        <div className="text-[10px] opacity-65">Betriebssystem</div>
                        <div className="font-semibold truncate mt-0.5" title={activeNode.host_details.os_pretty}>
                          {activeNode.host_details.os_pretty}
                        </div>
                      </div>
                    </div>

                    {/* Disk Partitions (deduplicates identical Btrfs/ZFS subvolumes) */}
                    {activeNode.host_details.disks.length > 0 && (() => {
                      const grouped = new Map<
                        string,
                        {
                          primary: (typeof activeNode.host_details.disks)[number];
                          mounts: string[];
                        }
                      >();
                      for (const d of activeNode.host_details.disks) {
                        const isSubvolFs =
                          d.fs_type.toLowerCase() === 'btrfs' || d.fs_type.toLowerCase() === 'zfs';
                        const key = isSubvolFs
                          ? `${d.fs_type}|${d.name}|${d.total_bytes}|${d.used_bytes}`
                          : `${d.mount_point}|${d.name}`;
                        const existing = grouped.get(key);
                        if (!existing) {
                          grouped.set(key, { primary: d, mounts: [d.mount_point] });
                        } else {
                          existing.mounts.push(d.mount_point);
                          // Prefer `/` or shorter mountpoint as primary label
                          if (
                            d.mount_point === '/' ||
                            (existing.primary.mount_point !== '/' &&
                              d.mount_point.length < existing.primary.mount_point.length)
                          ) {
                            existing.primary = d;
                          }
                        }
                      }
                      const deduped = Array.from(grouped.values()).slice(0, 6);
                      return (
                        <div className="space-y-1.5">
                          <div className="text-[10px] font-bold uppercase tracking-wider opacity-65">
                            Partitionen & Dateisysteme
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {deduped.map(({ primary: d, mounts }) => {
                              const pct = d.total_bytes > 0 ? (d.used_bytes / d.total_bytes) * 100 : 0;
                              const extraCount = mounts.length - 1;
                              return (
                                <div
                                  key={d.mount_point}
                                  className="p-2.5 rounded-xl text-[11px] font-mono space-y-1"
                                  style={{ background: 'var(--md-surface-low)' }}
                                  title={extraCount > 0 ? mounts.join(', ') : d.mount_point}
                                >
                                  <div className="flex justify-between gap-2">
                                    <span className="font-semibold truncate">
                                      {d.mount_point}{' '}
                                      <span className="opacity-60">({d.fs_type})</span>
                                      {extraCount > 0 && (
                                        <span
                                          className="ml-1 text-[10px] px-1.5 py-0.5 rounded-full"
                                          style={{
                                            background: 'var(--md-surface-container)',
                                            color: 'var(--md-on-surface-muted)',
                                          }}
                                        >
                                          +{extraCount}
                                        </span>
                                      )}
                                    </span>
                                    <span className="shrink-0">
                                      {formatBytes(d.used_bytes)} / {formatBytes(d.total_bytes)}
                                    </span>
                                  </div>
                                  <div
                                    className="w-full h-1.5 rounded-full overflow-hidden"
                                    style={{ background: 'var(--md-surface-container)' }}
                                  >
                                    <div
                                      className="h-full rounded-full"
                                      style={{
                                        width: `${Math.min(100, pct)}%`,
                                        background: pct >= 90 ? 'var(--md-offline)' : 'var(--md-primary)',
                                      }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    {/* Network Interfaces (hides virtual Docker/bridge/veth interfaces by default) */}
                    {activeNode.host_details.net_interfaces.length > 0 && (() => {
                      const isVirtualIface = (name: string) =>
                        /^(veth|br-|docker\d*|virbr|lo$|cni|flannel|cali|podman|dummy)/i.test(name);
                      const allIfaces = activeNode.host_details.net_interfaces;
                      const physicalIfaces = allIfaces.filter((i) => !isVirtualIface(i.name));
                      const hiddenCount = allIfaces.length - physicalIfaces.length;
                      const shown =
                        showAllInterfaces || physicalIfaces.length === 0
                          ? allIfaces
                          : physicalIfaces;
                      return (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {shown.map((iface) => (
                              <span
                                key={iface.name}
                                className="inline-flex items-center gap-1 text-[10px] font-mono px-2.5 py-1 rounded-full"
                                style={{
                                  background: 'var(--md-surface-container)',
                                  color: 'var(--md-on-surface-variant)',
                                }}
                              >
                                <strong>{iface.name}</strong>
                                {iface.ips.length > 0 && (
                                  <>
                                    <span>·</span>
                                    <button
                                      type="button"
                                      onClick={() => copyValue(iface.ips[0], `IP (${iface.name})`)}
                                      className="hover:underline cursor-pointer"
                                      title={locale === 'de' ? 'IP kopieren' : 'Copy IP'}
                                    >
                                      {iface.ips[0]}
                                    </button>
                                  </>
                                )}
                                {iface.mac && (
                                  <>
                                    <span>·</span>
                                    <button
                                      type="button"
                                      onClick={() => copyValue(iface.mac, `MAC (${iface.name})`)}
                                      className="hover:underline cursor-pointer opacity-80"
                                      title={locale === 'de' ? 'MAC kopieren' : 'Copy MAC'}
                                    >
                                      {iface.mac}
                                    </button>
                                  </>
                                )}
                              </span>
                            ))}
                            {hiddenCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setShowAllInterfaces((v) => !v)}
                                className="text-[10px] font-semibold px-2.5 py-1 rounded-full cursor-pointer hover:underline"
                                style={{ color: 'var(--md-primary)' }}
                              >
                                {showAllInterfaces
                                  ? locale === 'de'
                                    ? 'Virtuelle ausblenden'
                                    : 'Hide virtual'
                                  : locale === 'de'
                                    ? `Alle Interfaces anzeigen (+${hiddenCount})`
                                    : `Show all interfaces (+${hiddenCount})`}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Patch Status & OS Updates */}
                  <div className="m3-card p-5 flex flex-col justify-between gap-3">
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-bold flex items-center gap-2">
                          <Download className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                          System-Updates
                        </div>
                        {activeNode.host_details.package_manager && (
                          <span
                            className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full"
                            style={{
                              background: 'var(--md-surface-container)',
                              color: 'var(--md-on-surface-variant)',
                            }}
                          >
                            {activeNode.host_details.package_manager}
                          </span>
                        )}
                      </div>

                      <div className="text-2xl m3-display font-mono">
                        {activeNode.host_details.pending_updates_count != null
                          ? activeNode.host_details.pending_updates_count === 0
                            ? 'Aktuell'
                            : `${activeNode.host_details.pending_updates_count} verfügbar`
                          : 'Unbekannt'}
                      </div>

                      {activeNode.host_details.pending_updates_sample.length > 0 && (
                        <div
                          className="max-h-28 overflow-y-auto rounded-xl p-2.5 text-[10px] font-mono space-y-0.5"
                          style={{
                            background: 'var(--md-surface-low)',
                            color: 'var(--md-on-surface-variant)',
                          }}
                        >
                          {activeNode.host_details.pending_updates_sample.map((pkg) => (
                            <div key={pkg} className="truncate">
                              {pkg}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {user.role !== 'viewer' && (
                        <button
                          disabled={activeNode.status !== 'online' || updatingOs}
                          onClick={async () => {
                            setUpdatingOs(true);
                            try {
                              const res = await api.checkNodeUpdates(activeNode.id);
                              showToast(res.message);
                              refreshNodesAndMeta();
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'Prüfung fehlgeschlagen');
                            } finally {
                              setUpdatingOs(false);
                            }
                          }}
                          className="m3-btn-tonal px-3 py-1.5 text-xs"
                        >
                          Prüfen
                        </button>
                      )}
                      {(user.role === 'admin' || user.extra_permissions?.includes('updates.manage')) && (
                        <button
                          disabled={activeNode.status !== 'online' || updatingOs}
                          onClick={async () => {
                            if (!confirm(`Alle verfügbaren OS-Updates auf „${activeNode.hostname}“ installieren?`)) return;
                            setUpdatingOs(true);
                            showToast(`OS-Updates auf ${activeNode.hostname} gestartet…`);
                            try {
                              const res = await api.installNodeUpdates(activeNode.id);
                              showToast(res.message);
                              refreshNodesAndMeta();
                            } catch (err) {
                              showToast(err instanceof Error ? err.message : 'Update fehlgeschlagen');
                            } finally {
                              setUpdatingOs(false);
                            }
                          }}
                          className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Updates installieren
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Saved Tunnel Presets, Group/Tags & Runbook Notes */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="lg:col-span-2 space-y-4">
                  {/* Ephemeral Tunnels + Saved Presets per Node */}
                  <div className="m3-card p-5 space-y-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold tracking-tight">
                        <Network className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                        {t('node.tunnelsTitle')} & Presets
                      </div>
                    </div>

                    {/* Saved Favorites for this Node */}
                    {(activeNode.tunnel_presets?.length ?? 0) > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {activeNode.tunnel_presets!.map((preset) => (
                          <div
                            key={preset.id}
                            className="inline-flex items-center rounded-full pl-3 pr-1.5 py-1.5 text-xs font-mono gap-1.5"
                            style={{
                              background: 'var(--md-primary-container)',
                              color: 'var(--md-on-primary-container)',
                            }}
                          >
                            <button
                              onClick={() =>
                                copyTunnel(preset.local_port, preset.remote_port, preset.remote_host)
                              }
                              className="inline-flex items-center gap-1.5 cursor-pointer font-semibold"
                              title="CLI-Tunnel-Befehl kopieren"
                            >
                              <Copy className="w-3 h-3 opacity-80" />
                              {preset.name} :{preset.local_port}→:{preset.remote_port}
                            </button>
                            {user.role !== 'viewer' && (
                              <button
                                onClick={() =>
                                  saveTunnelPresets(
                                    (activeNode.tunnel_presets ?? []).filter(
                                      (p) => p.id !== preset.id
                                    )
                                  )
                                }
                                className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer"
                                title="Preset entfernen"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Built-in Quick Snippets */}
                    <div className="flex flex-wrap gap-2">
                      {[
                        { label: 'SSH :2222 → :22', l: 2222, r: 22 },
                        { label: 'Portainer :9000 → :9000', l: 9000, r: 9000 },
                        { label: 'Home Assistant :8123 → :8123', l: 8123, r: 8123 },
                        { label: 'PostgreSQL :5432 → :5432', l: 5432, r: 5432 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          onClick={() => copyTunnel(p.l, p.r)}
                          className="m3-btn-tonal px-3 py-1.5 text-xs font-mono inline-flex items-center gap-1.5"
                        >
                          <Copy className="w-3 h-3 opacity-70" />
                          {p.label}
                        </button>
                      ))}
                    </div>

                    {/* Add Custom Preset or Copy */}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        value={presetNameDraft}
                        onChange={(e) => setPresetNameDraft(e.target.value)}
                        placeholder="Preset-Name (z. B. Portainer)"
                        className="m3-input w-44 px-3 py-1.5 text-xs"
                      />
                      <input
                        value={customLocalPort}
                        onChange={(e) => setCustomLocalPort(e.target.value)}
                        placeholder="Local"
                        className="m3-input w-20 px-3 py-1.5 text-xs font-mono"
                      />
                      <span
                        className="text-xs font-mono"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        →
                      </span>
                      <input
                        value={customRemotePort}
                        onChange={(e) => setCustomRemotePort(e.target.value)}
                        placeholder="Remote"
                        className="m3-input w-20 px-3 py-1.5 text-xs font-mono"
                      />
                      {user.role !== 'viewer' && (
                        <button
                          onClick={addTunnelPreset}
                          className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Als Preset speichern
                        </button>
                      )}
                      <button
                        onClick={() => copyTunnel(customLocalPort, customRemotePort)}
                        className="m3-btn-outlined px-3 py-1.5 text-xs"
                      >
                        {t('node.copyCliCmd')}
                      </button>
                    </div>
                  </div>

                  {/* Interactive Runbook / Notes per Node */}
                  <div className="m3-card p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-bold tracking-tight">
                        <BookOpen className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                        Notizen & Runbook
                      </div>
                      {user.role !== 'viewer' && (
                        <button
                          onClick={saveNotes}
                          className="m3-btn-filled px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5"
                        >
                          <Save className="w-3.5 h-3.5" />
                          {t('common.save')}
                        </button>
                      )}
                    </div>
                    <textarea
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      disabled={user.role === 'viewer'}
                      rows={5}
                      placeholder="Hardware-Specs, verbaute SSDs, statische IP-Reservierungen, Wartungsnotizen (Markdown)…"
                      className="m3-input w-full px-3.5 py-2.5 text-xs font-mono leading-relaxed resize-y disabled:opacity-60"
                    />
                  </div>
                </div>

                {/* Right Column: Group/Site, Tags, WoL */}
                <div className="m3-card p-5 space-y-4 h-fit">
                  {/* Site / Customer Workspace Assignment */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-sm font-bold tracking-tight">
                        <FolderKanban className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                        {locale === 'de' ? 'Standort / Kunde' : 'Site / Client'}
                      </div>
                      {user.role === 'admin' && (
                        <button
                          onClick={() => setSwitcherOpen(true)}
                          className="text-[11px] font-semibold cursor-pointer hover:underline"
                          style={{ color: 'var(--md-primary)' }}
                        >
                          {locale === 'de' ? 'Wechseln' : 'Switch'}
                        </button>
                      )}
                    </div>
                    <select
                      value={activeNode.site_id ?? activeNode.group_id ?? ''}
                      disabled={
                        user.role !== 'admin' && !user.extra_permissions?.includes('nodes.manage')
                      }
                      onChange={async (e) => {
                        const sid = e.target.value || null;
                        await api.updateNode(activeNode.id, { site_id: sid });
                        showToast(locale === 'de' ? 'Standort aktualisiert.' : 'Site updated.');
                        refreshNodesAndMeta();
                      }}
                      className="m3-input w-full px-3.5 py-2 text-xs disabled:opacity-60"
                    >
                      <option value="">{locale === 'de' ? 'Ohne Standort' : 'No site'}</option>
                      {sites.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Tags */}
                  <div
                    className="pt-3 border-t space-y-2.5"
                    style={{ borderColor: 'var(--md-outline-variant)' }}
                  >
                    <div className="flex items-center gap-2 text-sm font-bold tracking-tight">
                      <Tag className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                      {t('node.tagsTitle')}
                    </div>
                    <input
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      disabled={
                        user.role !== 'admin' && !user.extra_permissions?.includes('nodes.manage')
                      }
                      placeholder="production, eu-central"
                      className="m3-input w-full px-3.5 py-2 text-xs font-mono disabled:opacity-60"
                    />
                    {(user.role === 'admin' || user.extra_permissions?.includes('nodes.manage')) && (
                      <button onClick={saveTags} className="m3-btn-filled px-4 py-2 text-xs">
                        {t('node.saveTags')}
                      </button>
                    )}
                  </div>

                  {/* Terminal Security Mode (Login Prompt / Specific User / Direct Root) */}
                  <div
                    className="pt-3 border-t space-y-2.5"
                    style={{ borderColor: 'var(--md-outline-variant)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <Shield className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                        {locale === 'de' ? 'Terminal-Sicherheit' : 'Terminal Security'}
                      </div>
                      {(() => {
                        const pol = activeNode.agent_policy;
                        if (!pol) {
                          return (
                            <span
                              className="text-[10px] font-mono px-2 py-0.5 rounded-full font-semibold"
                              style={{
                                background: 'var(--md-surface-container-high)',
                                color: 'var(--md-on-surface-muted)',
                              }}
                            >
                              {locale === 'de' ? 'Agent < 0.1.6' : 'Agent < 0.1.6'}
                            </span>
                          );
                        }
                        if (pol.error) {
                          return (
                            <span
                              className="text-[10px] font-mono px-2 py-0.5 rounded-full font-semibold"
                              style={{
                                background: 'var(--md-offline-container)',
                                color: 'var(--md-offline)',
                              }}
                            >
                              LOCKDOWN
                            </span>
                          );
                        }
                        const isRisky = pol.terminal_enabled && pol.terminal_mode === 'shell';
                        return (
                          <span
                            className="text-[10px] font-mono px-2 py-0.5 rounded-full font-semibold"
                            style={
                              isRisky
                                ? {
                                    background: 'var(--md-offline-container)',
                                    color: 'var(--md-offline)',
                                  }
                                : {
                                    background: 'var(--md-online-container)',
                                    color: 'var(--md-online)',
                                  }
                            }
                          >
                            {!pol.terminal_enabled
                              ? 'terminal: off'
                              : pol.terminal_mode === 'login'
                                ? 'login:'
                                : pol.terminal_mode === 'user'
                                  ? `user: ${pol.terminal_user || '?'}`
                                  : 'shell (direct)'}
                          </span>
                        );
                      })()}
                    </div>

                    {activeNode.agent_policy ? (
                      <div className="space-y-2 text-[11px]">
                        {activeNode.agent_policy.error && (
                          <div
                            className="p-2 rounded-xl font-mono text-[11px]"
                            style={{
                              background: 'var(--md-offline-container)',
                              color: 'var(--md-offline)',
                            }}
                          >
                            {activeNode.agent_policy.error}
                          </div>
                        )}
                        <div className="grid grid-cols-2 gap-1.5">
                          <div
                            className="p-2 rounded-xl border"
                            style={{
                              background: 'var(--md-surface-container)',
                              borderColor: 'var(--md-outline-variant)',
                            }}
                          >
                            <div style={{ color: 'var(--md-on-surface-muted)' }}>Terminal</div>
                            <div className="font-semibold font-mono">
                              {!activeNode.agent_policy.terminal_enabled
                                ? locale === 'de'
                                  ? 'Deaktiviert'
                                  : 'Disabled'
                                : activeNode.agent_policy.terminal_mode === 'login'
                                  ? 'Login-Prompt'
                                  : activeNode.agent_policy.terminal_mode === 'user'
                                    ? `User (${activeNode.agent_policy.terminal_user || '?'})`
                                    : 'Direct Shell'}
                            </div>
                          </div>
                          <div
                            className="p-2 rounded-xl border"
                            style={{
                              background: 'var(--md-surface-container)',
                              borderColor: 'var(--md-outline-variant)',
                            }}
                          >
                            <div style={{ color: 'var(--md-on-surface-muted)' }}>
                              {locale === 'de' ? 'Skripte' : 'Scripts'}
                            </div>
                            <div className="font-semibold font-mono">
                              {!activeNode.agent_policy.scripts_enabled
                                ? locale === 'de'
                                  ? 'Deaktiviert'
                                  : 'Disabled'
                                : activeNode.agent_policy.scripts_allow_unsigned
                                  ? locale === 'de'
                                    ? 'Unsigniert erlaubt'
                                    : 'Unsigned allowed'
                                  : locale === 'de'
                                    ? `Signiert (${activeNode.agent_policy.trusted_keys.length} Keys)`
                                    : `Signed (${activeNode.agent_policy.trusted_keys.length} keys)`}
                            </div>
                          </div>
                        </div>
                        <div
                          className="text-[10px] font-mono break-all"
                          style={{ color: 'var(--md-on-surface-muted)' }}
                        >
                          {activeNode.agent_policy.source}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* Wake-on-LAN & MAC Address */}
                  <div
                    className="pt-3 border-t space-y-2"
                    style={{ borderColor: 'var(--md-outline-variant)' }}
                  >
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <Power className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                      Wake-on-LAN & MAC-Adresse
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        value={wolMac}
                        onChange={(e) => setWolMac(e.target.value)}
                        placeholder="AA:BB:CC:DD:EE:FF"
                        className="m3-input flex-1 px-3 py-1.5 text-xs font-mono"
                      />
                      {user.role !== 'viewer' && (
                        <button
                          onClick={async () => {
                            await api.updateNode(activeNode.id, {
                              mac_address: wolMac.trim() || null,
                            });
                            showToast('MAC-Adresse gespeichert.');
                            refreshNodesAndMeta();
                          }}
                          className="m3-btn-outlined px-2.5 py-1.5 text-xs"
                          title="MAC speichern"
                        >
                          <Save className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        disabled={activeNode.status !== 'online' || !wolMac.trim() || user.role === 'viewer'}
                        onClick={async () => {
                          try {
                            await api.wakeOnLan(activeNode.id, wolMac.trim());
                            showToast(`Sent WoL magic packet via ${activeNode.hostname}`);
                          } catch (err) {
                            showToast(err instanceof Error ? err.message : 'WoL failed');
                          }
                        }}
                        className="m3-btn-tonal px-3 py-1.5 text-xs"
                      >
                        Wake
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Compact Check Status Card on Device Overview */}
              <NodeChecksSummaryCard
                node={activeNode}
                onOpenChecksTab={() => openNode(activeNode.id, 'checks')}
              />
            </div>
          )}

          {route.kind === 'node' &&
            (route.tab === 'terminal' || persistentTermNodeId === route.nodeId) && (
              <div className={route.tab === 'terminal' ? 'h-full' : 'hidden'}>
                <TerminalView node={activeNode} nodes={scopedNodes} theme={theme} history={history} />
              </div>
            )}

          {route.kind === 'node' && route.tab === 'checks' && activeNode && (
            <NodeChecksPanel
              node={activeNode}
              userRole={user.role}
              userPermissions={user.extra_permissions ?? []}
              onToast={showToast}
            />
          )}

          {route.kind === 'node' && route.tab === 'scripts' && activeNode && (
            <NodeScriptsView node={activeNode} userRole={user.role} onToast={showToast} />
          )}

          {route.kind === 'node' && route.tab === 'processes' && (
            <ProcessServiceView node={activeNode} userRole={user.role} onToast={showToast} />
          )}

          {route.kind === 'node' && route.tab === 'containers' && (
            <ContainersView
              node={activeNode}
              userRole={user.role}
              onExecInDrawer={(n, cmd) => openInDockedDrawer(n, 'terminal', cmd)}
              onToast={showToast}
            />
          )}

          {route.kind === 'node' && route.tab === 'files' && (
            <FilesView
              node={activeNode}
              nodes={scopedNodes}
              userRole={user.role}
              onToast={showToast}
            />
          )}

          {route.kind === 'node' && route.tab === 'vnc' && (
            <VncView node={activeNode} onToast={showToast} />
          )}

          {route.kind === 'node' && route.tab === 'logs' && (
            <AgentLogsView node={activeNode} onToast={showToast} />
          )}
        </main>

        <DockedDrawer
          sessions={drawerSessions}
          activeId={drawerActiveId}
          secondaryId={drawerSecondaryId}
          collapsed={drawerCollapsed}
          nodes={nodes}
          theme={theme}
          onSelectActive={setDrawerActiveId}
          onSelectSecondary={setDrawerSecondaryId}
          onAddSession={(n, kind) => openInDockedDrawer(n, kind)}
          onCloseSession={closeDrawerSession}
          onToggleCollapse={() => setDrawerCollapsed((c) => !c)}
          onCloseAll={() => {
            setDrawerSessions([]);
            setDrawerActiveId(null);
            setDrawerSecondaryId(null);
          }}
        />
      </div>

      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        nodes={nodes}
        recentNodeIds={recentNodeIds}
        networkDevices={networkDevices}
        sites={sites}
        userRole={user.role}
        onSelectNode={(id, tab) => openNode(id, tab ?? 'overview')}
        onSwitchGlobal={(s) => openGlobal(s)}
        onSelectSite={selectSite}
        onCopyTunnel={(n) => {
          const preset = n.tunnel_presets?.[0];
          const cmd = `parallax --server ${publicUrl} tunnel ${n.hostname} ${preset?.local_port ?? 9000}:${preset?.remote_host ?? '127.0.0.1'}:${preset?.remote_port ?? 9000}`;
          navigator.clipboard?.writeText(cmd);
          showToast(`${t('common.copied')}: ${cmd}`);
        }}
        onCopyText={(text, label) => {
          navigator.clipboard?.writeText(text);
          showToast(`${t('common.copied')} (${label}): ${text}`);
        }}
        onRebootNode={(n) => handleNodePower(n, 'reboot')}
      />

      {activeSite && (
        <SiteEnrollModal
          open={enrollModalOpen}
          site={activeSite}
          publicUrl={publicUrl}
          onClose={() => setEnrollModalOpen(false)}
          onToast={showToast}
        />
      )}

      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(4px)' }}
          onClick={() => setShortcutsOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-[28px] border p-5 space-y-4 m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                <h3 className="text-base font-bold">{t('user.shortcuts')}</h3>
              </div>
              <button
                onClick={() => setShortcutsOpen(false)}
                className="m3-btn-tonal p-1.5"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs">
              {[
                {
                  keys: '⌘K / Ctrl+K',
                  desc: locale === 'de' ? 'Schnellsuche & Command Palette' : 'Quick Jump & Command Palette',
                },
                {
                  keys: '⌘J / Ctrl+J',
                  desc: locale === 'de' ? 'Standort / Workspace wechseln' : 'Switch Site / Workspace',
                },
                {
                  keys: '?',
                  desc: locale === 'de' ? 'Tastaturkürzel anzeigen' : 'Show keyboard shortcuts',
                },
                {
                  keys: 'G → O',
                  desc: locale === 'de' ? 'Zur Übersicht' : 'Go to Overview',
                },
                {
                  keys: 'G → S',
                  desc: locale === 'de' ? 'Zu Skripte & Automation' : 'Go to Scripts & Automation',
                },
                {
                  keys: 'G → R',
                  desc: locale === 'de' ? 'Zu Aufzeichnungen' : 'Go to Recordings',
                },
                {
                  keys: 'G → A / N / T',
                  desc: locale === 'de' ? 'Zu Alerts / Netzwerk / Tunnel' : 'Go to Alerts / Network / Tunnels',
                },
                {
                  keys: 'Esc',
                  desc: locale === 'de' ? 'Offene Menüs & Dialoge schließen' : 'Close open menus & dialogs',
                },
              ].map((row) => (
                <div
                  key={row.keys}
                  className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span>{row.desc}</span>
                  <kbd className="font-mono font-bold text-[11px] px-2 py-0.5 rounded-lg opacity-80">
                    {row.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-full text-xs font-semibold inline-flex items-center gap-2 m3-pop"
          style={{
            background: 'var(--md-on-surface)',
            color: 'var(--md-surface)',
            boxShadow: 'var(--md-elev-2)',
          }}
        >
          <Check className="w-3.5 h-3.5" style={{ color: 'var(--md-online)' }} />
          {toast}
        </div>
      )}
    </div>
  );
}
