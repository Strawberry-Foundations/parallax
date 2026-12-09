import { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Check,
  ChevronsUpDown,
  Cloud,
  Cpu,
  Globe,
  Home,
  Laptop,
  Network,
  Plus,
  Server,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { Role, SiteSummary } from '../types';

export const SITE_ICONS: { id: string; label: string; icon: typeof Building2 }[] = [
  { id: 'building', label: 'Kunde / Firma', icon: Building2 },
  { id: 'server', label: 'Serverschrank', icon: Server },
  { id: 'home', label: 'Homelab', icon: Home },
  { id: 'laptop', label: 'Workstations', icon: Laptop },
  { id: 'smartphone', label: 'Mobil', icon: Smartphone },
  { id: 'cloud', label: 'Cloud', icon: Cloud },
  { id: 'network', label: 'Netzwerk', icon: Network },
  { id: 'cpu', label: 'Edge / Pi', icon: Cpu },
];

export function renderSiteIcon(iconId: string, className = 'w-4 h-4') {
  const found = SITE_ICONS.find((i) => i.id === iconId) ?? SITE_ICONS[0];
  const Icon = found.icon;
  return <Icon className={className} />;
}

interface WorkspaceSwitcherProps {
  sites: SiteSummary[];
  activeSite: SiteSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  totalOnlineNodes: number;
  totalNodes: number;
  userRole: Role;
  onSelectSite: (site: SiteSummary | null) => void;
  onSiteCreated: (site: SiteSummary) => void;
  onToast: (msg: string) => void;
}

export function WorkspaceSwitcher({
  sites,
  activeSite,
  open,
  onOpenChange,
  totalOnlineNodes,
  totalNodes,
  userRole,
  onSelectSite,
  onSiteCreated,
  onToast,
}: WorkspaceSwitcherProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [clientInfo, setClientInfo] = useState('');
  const [subnetCidr, setSubnetCidr] = useState('');
  const [icon, setIcon] = useState('building');

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onOpenChange(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [onOpenChange]);

  async function handleCreateSite() {
    if (!name.trim()) return onToast('Bitte einen Standort- oder Kundennamen eingeben.');
    try {
      const created = await api.createSite({
        name: name.trim(),
        icon,
        client_info: clientInfo.trim(),
        subnet_cidr: subnetCidr.trim(),
      });
      setName('');
      setClientInfo('');
      setSubnetCidr('');
      setCreateOpen(false);
      onOpenChange(false);
      onToast(`Standort „${created.name}“ erstellt.`);
      onSiteCreated(created);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Standort konnte nicht erstellt werden');
    }
  }

  return (
    <div ref={ref} className="relative px-3 pt-3 pb-2">
      <button
        onClick={() => onOpenChange(!open)}
        className="w-full px-3 py-2.5 rounded-[20px] flex items-center justify-between gap-2 text-left cursor-pointer transition-all hover:bg-[var(--md-surface-container)]"
        style={{
          background: open ? 'var(--md-surface-container)' : 'transparent',
        }}
        title="Workspace wechseln (⌘J)"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0 shadow-sm"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            {activeSite ? renderSiteIcon(activeSite.icon, 'w-4 h-4') : <Sparkles className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight leading-none truncate">
              {activeSite ? activeSite.name : 'Alle Standorte'}
            </div>
            <div
              className="text-[11px] font-mono mt-1 flex items-center gap-1.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              <span>
                {activeSite
                  ? `${activeSite.online_nodes}/${activeSite.total_nodes} online`
                  : `${totalOnlineNodes}/${totalNodes} online`}
              </span>
              <span className="opacity-50">·</span>
              <span className="text-[10px]">⌘J</span>
            </div>
          </div>
        </div>
        <ChevronsUpDown className="w-4 h-4 shrink-0 opacity-60" />
      </button>

      {/* Dropdown Popover */}
      {open && (
        <div
          className="absolute left-3 right-3 top-full mt-1 rounded-[22px] border p-2 z-50 space-y-1 m3-pop"
          style={{
            background: 'var(--md-surface-card)',
            borderColor: 'var(--md-outline-variant)',
            boxShadow: 'var(--md-elev-2)',
          }}
        >
          <div
            className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider flex items-center justify-between"
            style={{ color: 'var(--md-on-surface-muted)' }}
          >
            <span>Workspace / Kunde</span>
            <kbd className="font-mono opacity-75">⌘J</kbd>
          </div>

          {/* Global Fleet Mode */}
          <button
            onClick={() => {
              onSelectSite(null);
              onOpenChange(false);
            }}
            className="w-full px-2.5 py-2 rounded-2xl flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors hover:bg-[var(--md-surface-low)]"
            style={
              !activeSite
                ? {
                    background: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }
                : undefined
            }
          >
            <span className="flex items-center gap-2 min-w-0">
              <Globe className="w-4 h-4 shrink-0" />
              <span className="font-semibold truncate">Alle Standorte (Flotte)</span>
            </span>
            <span className="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
              <span>
                {totalOnlineNodes}/{totalNodes}
              </span>
              {!activeSite && <Check className="w-3.5 h-3.5" />}
            </span>
          </button>

          {sites.length > 0 && (
            <div className="my-1 border-t" style={{ borderColor: 'var(--md-outline-variant)' }} />
          )}

          {/* Sites List */}
          <div className="max-h-60 overflow-y-auto space-y-0.5">
            {sites.map((site) => {
              const selected = activeSite?.id === site.id;
              const healthColor =
                site.health_score >= 90
                  ? 'var(--md-online)'
                  : site.health_score >= 60
                    ? 'var(--md-warn)'
                    : 'var(--md-offline)';
              return (
                <button
                  key={site.id}
                  onClick={() => {
                    onSelectSite(site);
                    onOpenChange(false);
                  }}
                  className="w-full px-2.5 py-2 rounded-2xl flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors hover:bg-[var(--md-surface-low)]"
                  style={
                    selected
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : undefined
                  }
                >
                  <span className="flex items-center gap-2 min-w-0">
                    {renderSiteIcon(site.icon, 'w-3.5 h-3.5 shrink-0')}
                    <span className="font-semibold truncate">{site.name}</span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0 font-mono text-[10px]">
                    <span
                      className="w-1.5 h-1.5 rounded-full"
                      style={{ background: healthColor }}
                      title={`Health: ${site.health_score}%`}
                    />
                    <span>
                      {site.online_nodes}/{site.total_nodes}
                    </span>
                    {selected && <Check className="w-3.5 h-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>

          {userRole === 'admin' && (
            <>
              <div className="my-1 border-t" style={{ borderColor: 'var(--md-outline-variant)' }} />
              <button
                onClick={() => {
                  onOpenChange(false);
                  setCreateOpen(true);
                }}
                className="w-full px-2.5 py-2 rounded-2xl flex items-center gap-2 text-xs font-semibold cursor-pointer transition-colors hover:bg-[var(--md-secondary-container)]"
                style={{ color: 'var(--md-primary)' }}
              >
                <Plus className="w-3.5 h-3.5" />
                Neuer Standort / Kunde
              </button>
            </>
          )}
        </div>
      )}

      {/* Create New Site Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
          onClick={() => setCreateOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-[28px] border p-6 space-y-4 m3-pop"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
              boxShadow: 'var(--md-elev-2)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold tracking-tight">Neuer Standort / Kunde</h2>
                <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Erstelle einen isolierten Workspace (z. B. netyard AG, Homelab, Serverschrank).
                </p>
              </div>
              <button onClick={() => setCreateOpen(false)} className="m3-btn-tonal p-2">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Name
                </label>
                <input
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="z. B. netyard AG oder Homelab"
                  className="m3-input w-full px-3.5 py-2 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Subnetz-CIDR (optional)
                </label>
                <input
                  value={subnetCidr}
                  onChange={(e) => setSubnetCidr(e.target.value)}
                  placeholder="z. B. 192.168.178.0/24 oder 10.10.20.0/24"
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Kunden-Stammdaten / Kontakt (optional)
                </label>
                <input
                  value={clientInfo}
                  onChange={(e) => setClientInfo(e.target.value)}
                  placeholder="z. B. Max Mustermann · Berlin · Telekom Glasfaser"
                  className="m3-input w-full px-3.5 py-2 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Icon
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {SITE_ICONS.map((opt) => {
                    const Icon = opt.icon;
                    const active = icon === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setIcon(opt.id)}
                        title={opt.label}
                        className="p-2 rounded-xl cursor-pointer transition-all"
                        style={
                          active
                            ? {
                                background: 'var(--md-primary-container)',
                                color: 'var(--md-on-primary-container)',
                              }
                            : {
                                background: 'var(--md-surface-container)',
                                color: 'var(--md-on-surface-variant)',
                              }
                        }
                      >
                        <Icon className="w-4 h-4" />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setCreateOpen(false)} className="m3-btn-tonal px-4 py-2 text-xs">
                Abbrechen
              </button>
              <button onClick={handleCreateSite} className="m3-btn-filled px-5 py-2 text-xs">
                Workspace anlegen
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
