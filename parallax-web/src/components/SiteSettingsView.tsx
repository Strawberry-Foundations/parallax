import { useEffect, useState } from 'react';
import { BookOpen, Network, Save, Server, Trash2 } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { NodeSummary, Role, SiteSummary } from '../types';
import { SITE_ICONS } from './WorkspaceSwitcher';

interface SiteSettingsViewProps {
  site: SiteSummary;
  siteNodes: NodeSummary[];
  userRole: Role;
  userPermissions?: string[];
  onSaved: () => void;
  onDeleted: () => void;
  onToast: (msg: string) => void;
}

export function SiteSettingsView({
  site,
  siteNodes,
  userRole,
  userPermissions = [],
  onSaved,
  onDeleted,
  onToast,
}: SiteSettingsViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';
  const canManageSites = userRole === 'admin' || userPermissions.includes('sites.manage');

  const [name, setName] = useState(site.name);
  const [slug, setSlug] = useState(site.slug);
  const [icon, setIcon] = useState(site.icon);
  const [clientInfo, setClientInfo] = useState(site.client_info);
  const [subnetCidr, setSubnetCidr] = useState(site.subnet_cidr);
  const [gatewayNodeId, setGatewayNodeId] = useState(site.gateway_node_id ?? '');
  const [notes, setNotes] = useState(site.notes);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(site.name);
    setSlug(site.slug);
    setIcon(site.icon);
    setClientInfo(site.client_info);
    setSubnetCidr(site.subnet_cidr);
    setGatewayNodeId(site.gateway_node_id ?? '');
    setNotes(site.notes);
  }, [site.id]);

  async function handleSave() {
    if (!name.trim()) {
      return onToast(isDe ? 'Name darf nicht leer sein.' : 'Name cannot be empty.');
    }
    setSaving(true);
    try {
      await api.updateSite(site.id, {
        name: name.trim(),
        slug: slug.trim(),
        icon,
        client_info: clientInfo.trim(),
        subnet_cidr: subnetCidr.trim(),
        notes,
        gateway_node_id: gatewayNodeId || null,
      });
      onToast(isDe ? 'Standort-Einstellungen gespeichert.' : 'Site settings saved.');
      onSaved();
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : isDe
            ? 'Speichern fehlgeschlagen'
            : 'Failed to save'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-4xl space-y-5">
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">
            {isDe ? 'Standort-Settings' : 'Site Settings'} · {site.name}
          </h1>
          <p className="text-xs mt-0.5 font-mono" style={{ color: 'var(--md-on-surface-variant)' }}>
            /sites/{site.slug}/overview
          </p>
        </div>
        {canManageSites && (
          <button
            onClick={handleSave}
            disabled={saving}
            className="m3-btn-filled px-5 py-2.5 text-xs inline-flex items-center gap-1.5"
          >
            <Save className="w-4 h-4" />
            {isDe ? 'Änderungen speichern' : 'Save Changes'}
          </button>
        )}
      </div>

      {/* Master Data */}
      <div className="m3-card p-6 space-y-4">
        <div className="text-sm font-bold flex items-center gap-2">
          <Server className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          {isDe ? 'Standort- & Kunden-Stammdaten' : 'Site & Client Details'}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Standort / Kundenname' : 'Site / Client Name'}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={!canManageSites}
              className="m3-input w-full px-3.5 py-2 text-xs disabled:opacity-60"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              URL-Slug
            </label>
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              disabled={!canManageSites}
              className="m3-input w-full px-3.5 py-2 text-xs font-mono disabled:opacity-60"
            />
          </div>
        </div>

        <div>
          <label
            className="block text-[11px] font-semibold mb-1 pl-1"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            {isDe
              ? 'Ansprechpartner, Adresse, ISP & Notfall-Kontakt'
              : 'Contact Person, Address, ISP & Emergency Info'}
          </label>
          <input
            value={clientInfo}
            onChange={(e) => setClientInfo(e.target.value)}
            disabled={!canManageSites}
            placeholder={
              isDe
                ? 'z. B. Max Mustermann (+49 …) · Musterstr. 1 · Telekom Business 1G'
                : 'e.g. Jane Doe (+1 …) · Main St 1 · Fiber Business 1G'
            }
            className="m3-input w-full px-3.5 py-2 text-xs disabled:opacity-60"
          />
        </div>

        <div>
          <label
            className="block text-[11px] font-semibold mb-1.5 pl-1"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            Workspace Icon
          </label>
          <div className="flex flex-wrap gap-1.5">
            {SITE_ICONS.map((opt) => {
              const Icon = opt.icon;
              const active = icon === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!canManageSites}
                  onClick={() => setIcon(opt.id)}
                  title={opt.label}
                  className="p-2 rounded-xl cursor-pointer transition-all disabled:opacity-60"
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

      {/* Network & Gateway */}
      <div className="m3-card p-6 space-y-4">
        <div className="text-sm font-bold flex items-center gap-2">
          <Network className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          {isDe ? 'Subnetz & Standort-Gateway (Jump-Host)' : 'Subnet & Site Gateway (Jump Host)'}
        </div>
        <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
          {isDe
            ? 'Der Gateway-Node wird automatisch als bevorzugtes Relay für Wake-on-LAN-Pakete und LAN-Subnetz-Scans in diesem Standort verwendet.'
            : 'The gateway node is automatically used as the preferred relay for Wake-on-LAN packets and LAN subnet scans at this site.'}
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Subnetz-CIDR' : 'Subnet CIDR'}
            </label>
            <input
              value={subnetCidr}
              onChange={(e) => setSubnetCidr(e.target.value)}
              disabled={!canManageSites}
              placeholder="192.168.178.0/24"
              className="m3-input w-full px-3.5 py-2 text-xs font-mono disabled:opacity-60"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Primärer Gateway-Node' : 'Primary Gateway Node'}
            </label>
            <select
              value={gatewayNodeId}
              onChange={(e) => setGatewayNodeId(e.target.value)}
              disabled={!canManageSites}
              className="m3-input w-full px-3.5 py-2 text-xs disabled:opacity-60"
            >
              <option value="">
                {isDe ? 'Automatisch (erster Online-Node)' : 'Automatic (first online node)'}
              </option>
              {siteNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.hostname} ({n.ip_address ?? n.arch}) · {n.status}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Site Runbook */}
      <div className="m3-card p-6 space-y-3">
        <div className="text-sm font-bold flex items-center gap-2">
          <BookOpen className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
          {isDe
            ? 'Standort-Runbook & Dokumentation (Markdown)'
            : 'Site Runbook & Documentation (Markdown)'}
        </div>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          disabled={!canManageSites}
          rows={7}
          placeholder={
            isDe
              ? 'VLAN-Plan, VPN-Zugangsdaten-Hinweise, Rack-Belegung, Notfall-Prozeduren…'
              : 'VLAN layout, VPN notes, rack diagram, emergency procedures…'
          }
          className="m3-input w-full px-3.5 py-2.5 text-xs font-mono leading-relaxed resize-y disabled:opacity-60"
        />
      </div>

      {/* Danger Zone */}
      {canManageSites && (
        <div className="m3-card p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold" style={{ color: 'var(--md-offline)' }}>
              {isDe ? 'Standort löschen' : 'Delete Site'}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
              {isDe
                ? 'Entfernt nur den Workspace – zugeordnete Geräte bleiben erhalten und werden keinem Standort mehr zugeordnet.'
                : 'Only removes the workspace — assigned devices remain registered and become unassigned.'}
            </div>
          </div>
          <button
            onClick={async () => {
              if (
                !confirm(
                  isDe
                    ? `Standort „${site.name}“ wirklich löschen?`
                    : `Really delete site "${site.name}"?`
                )
              )
                return;
              await api.deleteSite(site.id);
              onToast(
                isDe ? `Standort „${site.name}“ gelöscht.` : `Site "${site.name}" deleted.`
              );
              onDeleted();
            }}
            className="m3-btn-danger px-4 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {isDe ? 'Standort löschen' : 'Delete Site'}
          </button>
        </div>
      )}
    </div>
  );
}
