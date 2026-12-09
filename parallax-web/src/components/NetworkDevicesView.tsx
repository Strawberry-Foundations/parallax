import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Cable,
  ExternalLink,
  Pencil,
  Plus,
  Power,
  Radar,
  RefreshCw,
  RotateCw,
  Router,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { api, formatBytes, formatNetRate, formatUptime } from '../api';
import type {
  ActiveTunnelInfo,
  DiscoveredHost,
  NetworkDeviceWithStatus,
  NodeSummary,
  Role,
  SiteSummary,
} from '../types';
import { renderSiteIcon } from './WorkspaceSwitcher';
import { Sparkline } from './Sparkline';
import { TopologyMap } from './TopologyMap';

interface NetworkDevicesViewProps {
  devices: NetworkDeviceWithStatus[];
  nodes: NodeSummary[];
  activeTunnels: ActiveTunnelInfo[];
  sites: SiteSummary[];
  activeSite: SiteSummary | null;
  userRole: Role;
  userPermissions?: string[];
  onSelectNode: (nodeId: string) => void;
  onRefresh: () => void;
  onToast: (msg: string) => void;
}

export function NetworkDevicesView({
  devices,
  nodes,
  activeTunnels,
  sites,
  activeSite,
  userRole,
  userPermissions = [],
  onSelectNode,
  onRefresh,
  onToast,
}: NetworkDevicesViewProps) {
  const canManageNetdev = userRole === 'admin' || userPermissions.includes('netdev.manage');
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [deviceType, setDeviceType] = useState<'snmp' | 'tplink_sg108e'>('snmp');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(161);
  const [groupId, setGroupId] = useState<string>(activeSite?.id ?? '');
  const [community, setCommunity] = useState('public');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const onlineAgents = nodes.filter((n) => n.status === 'online');
  const [scannerNodeId, setScannerNodeId] = useState<string>('');
  const [subnetInput, setSubnetInput] = useState(activeSite?.subnet_cidr ?? '');
  const [scanning, setScanning] = useState(false);
  const [scannedSubnet, setScannedSubnet] = useState<string | null>(null);
  const [discoveredHosts, setDiscoveredHosts] = useState<DiscoveredHost[]>([]);

  useEffect(() => {
    setSubnetInput(activeSite?.subnet_cidr ?? '');
    if (!editingId) {
      setGroupId(activeSite?.id ?? '');
    }
    setScannerNodeId('');
  }, [activeSite?.id, activeSite?.subnet_cidr]);

  const gatewayOnline = activeSite?.gateway_node_id
    ? onlineAgents.find((n) => n.id === activeSite.gateway_node_id)
    : undefined;
  const effectiveScannerId = scannerNodeId || gatewayOnline?.id || onlineAgents[0]?.id || '';

  async function runDiscoveryScan() {
    if (!effectiveScannerId) return onToast('Kein Online-Agent zum Scannen verfügbar.');
    setScanning(true);
    try {
      const res = await api.scanNodeSubnet(effectiveScannerId, subnetInput.trim() || undefined);
      setScannedSubnet(res.subnet);
      setDiscoveredHosts(res.hosts);
      onToast(`Scan (${res.subnet}) abgeschlossen: ${res.hosts.length} Host(s) entdeckt.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Subnetz-Scan fehlgeschlagen');
    } finally {
      setScanning(false);
    }
  }

  function importDiscoveredHost(h: DiscoveredHost) {
    setEditingId(null);
    setShowAdd(true);
    const isTpLink = (h.vendor ?? '').toLowerCase().includes('tp-link');
    setName(h.vendor ? `${h.vendor} (${h.ip})` : `Host ${h.ip}`);
    setDeviceType(isTpLink ? 'tplink_sg108e' : 'snmp');
    setHost(h.ip);
    setPort(isTpLink ? 80 : 161);
    setCommunity('public');
    setUsername('admin');
    setPassword('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const siteMap = new Map(sites.map((s) => [s.id, s]));
  const hasZyxel = devices.some(
    (d) => d.host === '192.168.178.3' || d.name.toLowerCase().includes('zyxel')
  );
  const hasTpLink = devices.some(
    (d) => d.host === '192.168.178.4' || d.device_type === 'tplink_sg108e'
  );

  function startEdit(dev: NetworkDeviceWithStatus) {
    setEditingId(dev.id);
    setShowAdd(true);
    setName(dev.name);
    setDeviceType(dev.device_type === 'tplink_sg108e' ? 'tplink_sg108e' : 'snmp');
    setHost(dev.host);
    setPort(dev.port);
    setGroupId(dev.site_id ?? dev.group_id ?? activeSite?.id ?? '');
    setCommunity(dev.snmp_community || 'public');
    setUsername(dev.username || 'admin');
    setPassword('');
  }

  function applyPreset(preset: 'zyxel' | 'tplink') {
    setEditingId(null);
    setShowAdd(true);
    if (preset === 'zyxel') {
      setName('Zyxel NWA5123-AC');
      setDeviceType('snmp');
      setHost('192.168.178.3');
      setPort(161);
      setCommunity('public');
      setUsername('admin');
      setPassword('');
    } else {
      setName('TP-Link TL-SG108E');
      setDeviceType('tplink_sg108e');
      setHost('192.168.178.4');
      setPort(80);
      setUsername('admin');
      setPassword('');
    }
  }

  async function handleSave() {
    if (!name.trim() || !host.trim()) {
      return onToast('Bitte Name und IP/Hostname angeben.');
    }
    try {
      if (editingId) {
        await api.updateNetworkDevice(editingId, {
          name: name.trim(),
          host: host.trim(),
          port,
          group_id: groupId || null,
          site_id: groupId || null,
          snmp_community: community.trim() || 'public',
          username: username.trim() || 'admin',
          ...(password ? { password } : {}),
        });
        const idToPoll = editingId;
        setEditingId(null);
        setShowAdd(false);
        setPassword('');
        onToast('Netzwerkgerät aktualisiert — Poll läuft…');
        api.pollNetworkDevice(idToPoll).then(onRefresh).catch(() => onRefresh());
      } else {
        await api.createNetworkDevice({
          name: name.trim(),
          device_type: deviceType,
          host: host.trim(),
          port,
          group_id: groupId || activeSite?.id || null,
          site_id: groupId || activeSite?.id || null,
          snmp_community: community.trim() || 'public',
          username: username.trim() || 'admin',
          password,
        });
        setShowAdd(false);
        setName('');
        setHost('');
        setPassword('');
        onToast('Netzwerkgerät hinzugefügt — erster Poll läuft…');
        onRefresh();
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler beim Speichern');
    }
  }

  async function handlePollNow(dev: NetworkDeviceWithStatus) {
    setBusyId(dev.id);
    try {
      await api.pollNetworkDevice(dev.id);
      onRefresh();
      onToast(`${dev.name} aktualisiert.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Poll fehlgeschlagen');
    } finally {
      setBusyId(null);
    }
  }

  async function handleTogglePort(
    dev: NetworkDeviceWithStatus,
    portNum: number,
    nextEnabled: boolean
  ) {
    if (
      !confirm(
        `Port ${portNum} auf ${dev.name} wirklich ${nextEnabled ? 'aktivieren' : 'deaktivieren'}?`
      )
    ) {
      return;
    }
    setBusyId(`${dev.id}-p${portNum}`);
    try {
      const res = await api.setNetworkDevicePort(dev.id, portNum, nextEnabled);
      onToast(res.message);
      window.setTimeout(onRefresh, 650);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Port-Umschaltung fehlgeschlagen');
    } finally {
      setBusyId(null);
    }
  }

  async function handleReboot(dev: NetworkDeviceWithStatus) {
    if (!confirm(`Switch „${dev.name}“ wirklich neu starten?`)) return;
    try {
      const res = await api.rebootNetworkDevice(dev.id);
      onToast(res.message);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reboot fehlgeschlagen');
    }
  }

  return (
    <div className="max-w-7xl space-y-5">
      {/* Header */}
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">Netzwerkgeräte</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            Agentless Monitoring & Steuerung für SNMPv2c-Geräte (Access Points, Router, NAS) und TP-Link Easy Smart Switches.
          </p>
        </div>

        {canManageNetdev && (
          <div className="flex flex-wrap items-center gap-2">
            {!hasZyxel && (
              <button
                onClick={() => applyPreset('zyxel')}
                className="m3-btn-tonal px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Wifi className="w-3.5 h-3.5" />+ Zyxel NWA5123-AC
              </button>
            )}
            {!hasTpLink && (
              <button
                onClick={() => applyPreset('tplink')}
                className="m3-btn-tonal px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
              >
                <Cable className="w-3.5 h-3.5" />+ TP-Link TL-SG108E
              </button>
            )}
            <button
              onClick={() => {
                setEditingId(null);
                setShowAdd((s) => !s);
              }}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              {showAdd ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              {showAdd ? 'Schließen' : 'Gerät hinzufügen'}
            </button>
          </div>
        )}
      </div>

      {/* Add Device Form */}
      {showAdd && canManageNetdev && (
        <div className="m3-card p-5 space-y-4 m3-pop">
          <div className="text-sm font-bold flex items-center gap-2">
            <Router className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            {editingId ? 'Netzwerkgerät bearbeiten' : 'Neues Netzwerkgerät einbinden'}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label
                className="block text-[11px] font-semibold mb-1 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                Gerätename
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="z. B. Zyxel NWA5123-AC"
                className="m3-input w-full px-3.5 py-2 text-xs"
              />
            </div>

            <div>
              <label
                className="block text-[11px] font-semibold mb-1 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                Protokoll / Typ
              </label>
              <select
                value={deviceType}
                onChange={(e) => {
                  const next = e.target.value as 'snmp' | 'tplink_sg108e';
                  setDeviceType(next);
                  setPort(next === 'tplink_sg108e' ? 80 : 161);
                }}
                className="m3-input w-full px-3.5 py-2 text-xs"
              >
                <option value="snmp">SNMPv2c (Zyxel AP, Router, Switch, NAS)</option>
                <option value="tplink_sg108e">TP-Link TL-SG108E (HTTP Easy Smart)</option>
              </select>
            </div>

            <div>
              <label
                className="block text-[11px] font-semibold mb-1 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                IP-Adresse / Hostname
              </label>
              <input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="192.168.178.3"
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
            </div>

            <div>
              <label
                className="block text-[11px] font-semibold mb-1 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                Port
              </label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
            {deviceType === 'snmp' ? (
              <div>
                <label
                  className="block text-[11px] font-semibold mb-1 pl-1"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  SNMPv2c Community
                </label>
                <input
                  value={community}
                  onChange={(e) => setCommunity(e.target.value)}
                  placeholder="public"
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
              </div>
            ) : (
              <>
                <div>
                  <label
                    className="block text-[11px] font-semibold mb-1 pl-1"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    Switch Benutzername
                  </label>
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  />
                </div>
                <div>
                  <label
                    className="block text-[11px] font-semibold mb-1 pl-1"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    Switch Passwort
                  </label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                  />
                </div>
              </>
            )}

            <div>
              <label
                className="block text-[11px] font-semibold mb-1 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                Standort / Kunde
              </label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="m3-input w-full px-3.5 py-2 text-xs"
              >
                <option value="">Ohne Standort</option>
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <button
                onClick={handleSave}
                className="m3-btn-filled w-full px-4 py-2 text-xs inline-flex items-center justify-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                {editingId ? 'Änderungen speichern' : 'Speichern & verbinden'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Device Cards */}
      {devices.length === 0 ? (
        <div className="m3-card p-10 text-center space-y-3">
          <div
            className="w-14 h-14 rounded-[20px] mx-auto flex items-center justify-center"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <Router className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold">Noch keine Netzwerkgeräte eingebunden</h3>
          <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--md-on-surface-variant)' }}>
            Nutze oben die 1-Klick-Vorlagen für deinen Zyxel NWA5123-AC (`192.168.178.3`) und TP-Link TL-SG108E (`192.168.178.4`), um sie direkt im Parallax-UI zu überwachen.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {devices.map((dev) => {
            const snap = dev.snapshot;
            const isOnline = Boolean(snap?.online);
            const isSwitch = dev.device_type === 'tplink_sg108e';
            const siteObj = (dev.site_id ?? dev.group_id) ? siteMap.get((dev.site_id ?? dev.group_id)!) : null;
            const activePorts = snap?.ports.filter((p) => p.link_up).length ?? 0;

            return (
              <div key={dev.id} className="m3-card p-6 space-y-5 m3-enter">
                {/* Device Header */}
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div
                      className="w-12 h-12 rounded-[20px] flex items-center justify-center shrink-0"
                      style={{
                        background: isOnline
                          ? 'var(--md-primary-container)'
                          : 'var(--md-surface-container)',
                        color: isOnline
                          ? 'var(--md-on-primary-container)'
                          : 'var(--md-on-surface-muted)',
                      }}
                    >
                      {isSwitch ? <Cable className="w-6 h-6" /> : <Wifi className="w-6 h-6" />}
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-xl font-bold tracking-tight">{dev.name}</h2>
                        <span
                          className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                          style={
                            isOnline
                              ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                              : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                          }
                        >
                          {isOnline ? 'Online' : 'Offline'}
                        </span>
                        <span
                          className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface-variant)',
                          }}
                        >
                          {isSwitch ? 'TP-Link HTTP' : 'SNMPv2c'}
                        </span>
                        {siteObj && (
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
                      </div>

                      <div
                        className="text-xs font-mono mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        <span>
                          {dev.host}:{dev.port}
                        </span>
                        {snap?.mac_address && <span>· MAC {snap.mac_address}</span>}
                        {snap?.firmware && <span>· FW {snap.firmware}</span>}
                        {snap?.sys_descr && !snap?.firmware && (
                          <span className="truncate max-w-md">· {snap.sys_descr}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Header Actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <a
                      href={`http://${dev.host}/`}
                      target="_blank"
                      rel="noreferrer"
                      className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                      title="Original-Web-UI im Browser öffnen"
                    >
                      Web-UI
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <button
                      onClick={() => handlePollNow(dev)}
                      disabled={busyId === dev.id}
                      className="m3-btn-tonal p-2"
                      title="Jetzt aktualisieren"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${busyId === dev.id ? 'animate-spin' : ''}`}
                      />
                    </button>
                    {isSwitch && canManageNetdev && (
                      <button
                        onClick={() => handleReboot(dev)}
                        className="m3-btn-tonal p-2"
                        title="Switch neu starten"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {canManageNetdev && (
                      <>
                        <button
                          onClick={() => startEdit(dev)}
                          className="m3-btn-tonal p-2"
                          title="Konfiguration / Passwort bearbeiten"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={async () => {
                            if (!confirm(`Netzwerkgerät „${dev.name}“ entfernen?`)) return;
                            await api.deleteNetworkDevice(dev.id);
                            onToast(`${dev.name} entfernt.`);
                            onRefresh();
                          }}
                          className="m3-btn-danger p-2"
                          title="Entfernen"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Error Banner if Offline */}
                {snap?.error && (
                  <div
                    className="rounded-2xl px-4 py-2.5 text-xs font-mono flex items-center gap-2"
                    style={{
                      background: 'var(--md-offline-container)',
                      color: 'var(--md-offline)',
                    }}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {snap.error}
                  </div>
                )}

                {/* Live Summary Strip + Sparklines */}
                {snap && snap.online && (
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                    <div
                      className="rounded-2xl p-3.5 space-y-1 font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="text-[10px] uppercase opacity-70">
                        {isSwitch ? 'Aktive Ports' : 'Uptime'}
                      </div>
                      <div className="text-lg font-bold tabular-nums">
                        {isSwitch
                          ? `${activePorts} / ${snap.ports.length}`
                          : snap.uptime_secs != null
                            ? formatUptime(snap.uptime_secs)
                            : '—'}
                      </div>
                    </div>

                    <div
                      className="rounded-2xl p-3.5 space-y-1 font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="text-[10px] uppercase opacity-70">
                        {snap.cpu_percent != null
                          ? 'CPU / RAM · WLAN'
                          : snap.wlan_clients != null
                            ? 'WLAN-Clients'
                            : 'Interfaces'}
                      </div>
                      <div className="text-sm font-bold tabular-nums">
                        {snap.cpu_percent != null
                          ? `${snap.cpu_percent.toFixed(0)}% / ${
                              snap.memory_percent != null
                                ? `${snap.memory_percent.toFixed(0)}%`
                                : '—'
                            }${
                              snap.wlan_clients != null
                                ? ` · ${snap.wlan_clients} Clients`
                                : ''
                            }`
                          : snap.wlan_clients != null
                            ? `${snap.wlan_clients} verbunden`
                            : `${activePorts}/${snap.ports.length} up`}
                      </div>
                    </div>

                    <div
                      className="rounded-2xl p-3.5 space-y-1 font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="flex items-center justify-between text-[10px] uppercase opacity-70">
                        <span className="inline-flex items-center gap-1">
                          <ArrowDown className="w-3 h-3" style={{ color: 'var(--md-online)' }} />
                          RX Live
                        </span>
                        <span className="font-bold opacity-100">
                          {formatNetRate(snap.total_rx_bps)}
                        </span>
                      </div>
                      <Sparkline
                        values={dev.history_rx_bps}
                        max={Math.max(1024, ...dev.history_rx_bps)}
                        height={24}
                        color="var(--md-online)"
                        compact
                      />
                    </div>

                    <div
                      className="rounded-2xl p-3.5 space-y-1 font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="flex items-center justify-between text-[10px] uppercase opacity-70">
                        <span className="inline-flex items-center gap-1">
                          <ArrowUp className="w-3 h-3" style={{ color: 'var(--md-primary)' }} />
                          TX Live
                        </span>
                        <span className="font-bold opacity-100">
                          {formatNetRate(snap.total_tx_bps)}
                        </span>
                      </div>
                      <Sparkline
                        values={dev.history_tx_bps}
                        max={Math.max(1024, ...dev.history_tx_bps)}
                        height={24}
                        color="var(--md-primary)"
                        compact
                      />
                    </div>
                  </div>
                )}

                {/* Visual 8-Port Switch Panel (TP-Link TL-SG108E) */}
                {isSwitch && snap && snap.ports.length > 0 && (
                  <div className="space-y-2.5">
                    <div className="text-xs font-bold uppercase tracking-wider opacity-70">
                      Switch-Ports (Live-Status & Steuerung)
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
                      {snap.ports.map((p) => {
                        const isGigabit = p.speed_label.includes('1000');
                        const hasErrors = p.rx_errors > 0 || p.tx_errors > 0;
                        const ledColor = !p.admin_up
                          ? 'var(--md-offline)'
                          : !p.link_up
                            ? 'var(--md-on-surface-muted)'
                            : isGigabit
                              ? 'var(--md-online)'
                              : 'var(--md-warn)';

                        return (
                          <div
                            key={p.index}
                            className="rounded-2xl border p-3 flex flex-col justify-between gap-2 transition-all"
                            style={{
                              background: p.link_up
                                ? 'var(--md-surface-low)'
                                : 'var(--md-surface)',
                              borderColor: p.link_up
                                ? 'var(--md-outline)'
                                : 'var(--md-outline-variant)',
                              opacity: p.admin_up ? 1 : 0.6,
                            }}
                          >
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-mono font-bold">P{p.index}</span>
                              <span
                                className={`w-2.5 h-2.5 rounded-full ${
                                  p.link_up ? 'animate-pulse' : ''
                                }`}
                                style={{ background: ledColor }}
                                title={p.admin_up ? p.speed_label : 'Deaktiviert'}
                              />
                            </div>

                            <div className="space-y-0.5 font-mono text-[10px]">
                              <div
                                className="font-semibold truncate"
                                style={{
                                  color: p.link_up
                                    ? 'var(--md-on-surface)'
                                    : 'var(--md-on-surface-muted)',
                                }}
                              >
                                {p.admin_up ? p.speed_label : 'Disabled'}
                              </div>
                              <div className="opacity-70 truncate">
                                ↓ {p.rx_packets.toLocaleString()} pkts
                              </div>
                              <div className="opacity-70 truncate">
                                ↑ {p.tx_packets.toLocaleString()} pkts
                              </div>
                              {hasErrors && (
                                <div style={{ color: 'var(--md-offline)' }} className="font-bold">
                                  Err: {p.rx_errors + p.tx_errors}
                                </div>
                              )}
                            </div>

                            {canManageNetdev && (
                              <button
                                disabled={busyId === `${dev.id}-p${p.index}`}
                                onClick={() => handleTogglePort(dev, p.index, !p.admin_up)}
                                className="w-full py-1 rounded-xl text-[10px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                style={
                                  p.admin_up
                                    ? {
                                        background: 'var(--md-surface-container)',
                                        color: 'var(--md-on-surface-variant)',
                                      }
                                    : {
                                        background: 'var(--md-offline-container)',
                                        color: 'var(--md-offline)',
                                      }
                                }
                                title={p.admin_up ? 'Port deaktivieren' : 'Port aktivieren'}
                              >
                                <Power className="w-2.5 h-2.5" />
                                {p.admin_up ? 'An' : 'Aus'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* SNMP Interfaces Table (Zyxel NWA5123-AC & generic SNMP devices) */}
                {!isSwitch && snap && snap.ports.length > 0 && (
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
                          <th className="px-4 py-2.5 font-semibold">Interface</th>
                          <th className="px-4 py-2.5 font-semibold">Status</th>
                          <th className="px-4 py-2.5 font-semibold">Speed</th>
                          <th className="px-4 py-2.5 font-semibold">Live RX / TX</th>
                          <th className="px-4 py-2.5 font-semibold">Gesamt RX / TX</th>
                          <th className="px-4 py-2.5 font-semibold">Fehler</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                        {snap.ports.map((p) => (
                          <tr key={p.index} className="hover:bg-[var(--md-surface-low)]">
                            <td className="px-4 py-2 font-semibold">{p.name}</td>
                            <td className="px-4 py-2">
                              <span
                                className="px-2 py-0.5 rounded-full text-[10px] font-bold"
                                style={
                                  p.link_up
                                    ? {
                                        background: 'var(--md-online-container)',
                                        color: 'var(--md-online)',
                                      }
                                    : {
                                        background: 'var(--md-surface-container)',
                                        color: 'var(--md-on-surface-muted)',
                                      }
                                }
                              >
                                {p.link_up ? 'UP' : 'DOWN'}
                              </span>
                            </td>
                            <td className="px-4 py-2">{p.speed_label}</td>
                            <td className="px-4 py-2 tabular-nums whitespace-nowrap">
                              ↓{formatNetRate(p.rx_bps)} · ↑{formatNetRate(p.tx_bps)}
                            </td>
                            <td className="px-4 py-2 tabular-nums whitespace-nowrap opacity-75">
                              {formatBytes(p.rx_bytes)} / {formatBytes(p.tx_bytes)}
                            </td>
                            <td
                              className="px-4 py-2 tabular-nums"
                              style={{
                                color:
                                  p.rx_errors + p.tx_errors > 0
                                    ? 'var(--md-offline)'
                                    : 'var(--md-on-surface-muted)',
                              }}
                            >
                              {p.rx_errors + p.tx_errors}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* LAN Discovery Scanner via Online Agent */}
      <div className="m3-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold flex items-center gap-2">
              <Radar className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              LAN Discovery-Scanner (Subnetz & OUI-Herstellererkennung)
            </h2>
            <p className="text-[11px] mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
              Ein Online-Agent scannt sein lokales /24-Subnetz nach offenen Ports (22, 80, 443, 8080, 9100), ARP-MACs und Herstellern.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={effectiveScannerId}
              onChange={(e) => setScannerNodeId(e.target.value)}
              className="m3-input px-3 py-1.5 text-xs"
            >
              {onlineAgents.length === 0 ? (
                <option value="">Kein Online-Agent</option>
              ) : (
                onlineAgents.map((n) => (
                  <option key={n.id} value={n.id}>
                    Agent: {n.hostname}
                  </option>
                ))
              )}
            </select>
            <input
              value={subnetInput}
              onChange={(e) => setSubnetInput(e.target.value)}
              placeholder="Subnetz (leer = auto, z. B. 192.168.178.0/24)"
              className="m3-input w-56 px-3 py-1.5 text-xs font-mono"
            />
            <button
              onClick={runDiscoveryScan}
              disabled={scanning || !effectiveScannerId || userRole === 'viewer'}
              className="m3-btn-filled px-4 py-1.5 text-xs inline-flex items-center gap-1.5"
            >
              <Radar className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
              {scanning ? 'Scanne Subnetz…' : 'Subnetz scannen'}
            </button>
          </div>
        </div>

        {discoveredHosts.length > 0 && (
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
                  <th className="px-4 py-2.5">IP ({scannedSubnet})</th>
                  <th className="px-4 py-2.5">MAC</th>
                  <th className="px-4 py-2.5">Hersteller</th>
                  <th className="px-4 py-2.5">Latenz</th>
                  <th className="px-4 py-2.5">Offene Ports</th>
                  <th className="px-4 py-2.5 text-right">Import</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
                {discoveredHosts.map((h) => {
                  const alreadyAdded = devices.some((d) => d.host === h.ip);
                  return (
                    <tr key={h.ip} className="hover:bg-[var(--md-surface-low)]">
                      <td className="px-4 py-2 font-semibold">{h.ip}</td>
                      <td className="px-4 py-2 opacity-75">{h.mac ?? '—'}</td>
                      <td className="px-4 py-2 font-sans">{h.vendor ?? 'Unbekannt'}</td>
                      <td className="px-4 py-2 tabular-nums">
                        {h.latency_ms != null ? `${h.latency_ms} ms` : 'ARP'}
                      </td>
                      <td className="px-4 py-2" style={{ color: 'var(--md-primary)' }}>
                        {h.open_ports.length > 0 ? h.open_ports.join(', ') : '—'}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {alreadyAdded ? (
                          <span className="text-[10px] opacity-60">Bereits eingebunden</span>
                        ) : (
                          canManageNetdev && (
                            <button
                              onClick={() => importDiscoveredHost(h)}
                              className="m3-btn-tonal px-2.5 py-1 text-[11px]"
                            >
                              + Importieren
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Interactive Network Topology Map */}
      <TopologyMap
        nodes={nodes}
        networkDevices={devices}
        activeTunnels={activeTunnels}
        discoveredHosts={discoveredHosts}
        scannerNodeId={effectiveScannerId || null}
        onSelectNode={onSelectNode}
      />
    </div>
  );
}
