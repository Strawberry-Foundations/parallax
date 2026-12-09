import { useEffect, useState } from 'react';
import {
  Ban,
  Check,
  CheckCircle2,
  KeyRound,
  LogOut,
  Pencil,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Tag,
  Trash2,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { Role, RoleDefinition, SiteSummary, UserRecord } from '../types';

interface UsersRolesViewProps {
  currentUserId: string;
  userRole: Role;
  onToast: (msg: string) => void;
}

const DELEGATED_PERMISSIONS: {
  key: string;
  labelDe: string;
  labelEn: string;
  descDe: string;
  descEn: string;
}[] = [
  {
    key: 'enrollment.manage',
    labelDe: 'Enrollment-Keys & Geräte hinzufügen',
    labelEn: 'Enrollment Keys & Add Devices',
    descDe: 'Enrollment-Tokens für freigegebene Standorte erstellen, Geräte anbinden & Tokens widerrufen',
    descEn: 'Create enrollment tokens for allowed sites, onboard devices & revoke tokens',
  },
  {
    key: 'sites.manage',
    labelDe: 'Standorte erstellen & verwalten',
    labelEn: 'Create & Manage Sites',
    descDe: 'Neue eigene Standorte anlegen sowie freigegebene Standorte bearbeiten oder löschen',
    descEn: 'Create new sites (auto-assigned to this user) and edit or delete allowed sites',
  },
  {
    key: 'nodes.manage',
    labelDe: 'Geräte verwalten',
    labelEn: 'Manage Nodes',
    descDe: 'Tags bearbeiten, Geräte widerrufen oder entfernen (im eigenen Scope)',
    descEn: 'Edit tags, revoke tokens, or delete nodes (within allowed scope)',
  },
  {
    key: 'scripts.manage',
    labelDe: 'Skript-Bibliothek & Tasks',
    labelEn: 'Script Library & Tasks',
    descDe: 'Gespeicherte Skripte und geplante Tasks anlegen, bearbeiten & löschen',
    descEn: 'Create, edit & delete library scripts and scheduled tasks',
  },
  {
    key: 'checks.manage',
    labelDe: 'Monitoring-Checks',
    labelEn: 'Monitoring Checks',
    descDe: 'Service-, Disk-, Port- und Script-Checks verwalten',
    descEn: 'Create, toggle & delete service, disk, port & script checks',
  },
  {
    key: 'alerts.manage',
    labelDe: 'Alerts & Webhooks',
    labelEn: 'Alerts & Webhooks',
    descDe: 'Alert-Regeln und Webhook-Ziele erstellen, testen & entfernen',
    descEn: 'Create, test & delete alert rules and webhook targets',
  },
  {
    key: 'netdev.manage',
    labelDe: 'Netzwerkgeräte',
    labelEn: 'Network Devices',
    descDe: 'SNMP-Geräte & Switches hinzufügen, bearbeiten & neu starten',
    descEn: 'Add, edit, delete & reboot SNMP devices and switches',
  },
  {
    key: 'updates.manage',
    labelDe: 'Agent-Updates',
    labelEn: 'Agent Updates',
    descDe: 'Self-Updates auf freigegebenen Agenten auslösen',
    descEn: 'Trigger self-updates on allowed online agents',
  },
];

const ROLE_COPY_DE: Record<
  Role,
  { title: string; description: string; permissions: string[] }
> = {
  admin: {
    title: 'Administrator',
    description:
      'Vollständige Kontrolle über Flotte, Sicherheitsrichtlinien, Benutzer, API-Keys und Datei-Uploads.',
    permissions: [
      'Benutzer, Rollen & Tag-Scopes verwalten',
      'Enrollment-Tokens & CLI API-Keys erstellen und widerrufen',
      'Dateien hochladen, Geräte-Tags bearbeiten & Geräte entfernen',
      'Live-Terminals, Port-Tunnel öffnen & Bulk-Skripte ausführen',
      'Telemetrie, Session-Replays & Audit-Logs einsehen',
    ],
  },
  operator: {
    title: 'Operator',
    description:
      'Täglicher Betrieb auf freigegebenen Geräten ohne Änderungen an Benutzern, Rollen oder Flotten-Mitgliedschaft.',
    permissions: [
      'Interaktive Live-Terminals öffnen (aufgezeichnet)',
      'Ephemere TCP-Port-Tunnel per CLI öffnen',
      'Bulk-Skripte auf freigegebenen Geräten ausführen',
      'Dateien auf Zielgeräten durchsuchen & herunterladen',
      'Telemetrie, Session-Replays & Audit-Logs einsehen',
    ],
  },
  viewer: {
    title: 'Viewer / Auditor',
    description:
      'Reiner Lesezugriff für Monitoring-Dashboards, Session-Replays und Compliance-Prüfungen.',
    permissions: [
      'Live-Flottenstatus & Telemetrie-Charts einsehen',
      'Vergangene Asciicast-Session-Replays abspielen',
      'Skript-Ausführungshistorie einsehen',
      'Sicherheits-Audit-Logs lesen',
    ],
  },
};

export function UsersRolesView({
  currentUserId,
  userRole,
  onToast,
}: UsersRolesViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';
  const [roles, setRoles] = useState<RoleDefinition[]>([]);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [sites, setSites] = useState<SiteSummary[]>([]);
  const [createOpen, setCreateOpen] = useState(false);

  // Create form (non-admin defaults to restricted site scope = no sites allowed until assigned)
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('operator');
  const [tagsCsv, setTagsCsv] = useState('');
  const [unrestrictedSites, setUnrestrictedSites] = useState(false);
  const [selectedSiteIds, setSelectedSiteIds] = useState<string[]>([]);
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);

  // Edit modal
  const [editing, setEditing] = useState<UserRecord | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<Role>('operator');
  const [editTagsCsv, setEditTagsCsv] = useState('');
  const [editUnrestrictedSites, setEditUnrestrictedSites] = useState(false);
  const [editSiteIds, setEditSiteIds] = useState<string[]>([]);
  const [editPermissions, setEditPermissions] = useState<string[]>([]);
  const [editDisabled, setEditDisabled] = useState(false);
  const [editPassword, setEditPassword] = useState('');

  async function refresh() {
    try {
      const [r, st] = await Promise.all([api.listRoles(), api.listSites()]);
      setRoles(r);
      setSites(st);
      if (userRole === 'admin') {
        const u = await api.listUsers();
        setUsers(u);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load users & roles');
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userRole]);

  function openEdit(u: UserRecord) {
    setEditing(u);
    setEditDisplayName(u.display_name);
    setEditRole(u.role);
    setEditTagsCsv(u.allowed_tags.join(', '));
    setEditUnrestrictedSites(u.allowed_site_ids === null || u.allowed_site_ids === undefined);
    setEditSiteIds(u.allowed_site_ids ?? []);
    setEditPermissions(u.extra_permissions ?? []);
    setEditDisabled(u.disabled);
    setEditPassword('');
  }

  function toggleItem(id: string, list: string[], setter: (v: string[]) => void) {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  async function handleCreate() {
    if (username.trim().length < 2 || password.length < 8) {
      return onToast(
        isDe
          ? 'Benutzername (>= 2 Zeichen) und Passwort (>= 8 Zeichen) erforderlich.'
          : 'Username (>= 2 chars) and password (>= 8 chars) required.'
      );
    }
    const tags = tagsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const siteScope = role === 'admin' || unrestrictedSites ? null : selectedSiteIds;
    const perms = role === 'admin' ? [] : selectedPermissions;
    try {
      await api.createUser(
        username.trim(),
        displayName.trim(),
        password,
        role,
        tags,
        siteScope,
        perms
      );
      setUsername('');
      setDisplayName('');
      setPassword('');
      setTagsCsv('');
      setUnrestrictedSites(false);
      setSelectedSiteIds([]);
      setSelectedPermissions([]);
      setCreateOpen(false);
      onToast(isDe ? 'Benutzerkonto erstellt.' : 'User account created.');
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to create user');
    }
  }

  async function handleSaveEdit() {
    if (!editing) return;
    const tags = editTagsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const isAllSites = editRole === 'admin' || editUnrestrictedSites;
    try {
      await api.updateUser(editing.id, {
        display_name: editDisplayName.trim(),
        role: editRole,
        disabled: editDisabled,
        allowed_tags: tags,
        unrestricted_sites: isAllSites,
        allowed_site_ids: isAllSites ? undefined : editSiteIds,
        extra_permissions: editRole === 'admin' ? [] : editPermissions,
        password: editPassword.trim() ? editPassword : undefined,
      });
      setEditing(null);
      onToast(isDe ? `„${editing.username}“ aktualisiert.` : `Updated '${editing.username}'.`);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update user');
    }
  }

  async function handleRevokeSessions(u: UserRecord) {
    try {
      const res = await api.revokeUserSessions(u.id);
      onToast(`Revoked ${res.count} active session(s) for ${u.username}.`);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to revoke sessions');
    }
  }

  async function handleDelete(u: UserRecord) {
    if (!confirm(`Permanently delete user '${u.username}'?`)) return;
    try {
      await api.deleteUser(u.id);
      onToast(`Deleted user '${u.username}'.`);
      refresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete user');
    }
  }

  function roleBadgeStyle(r: Role) {
    if (r === 'admin') {
      return {
        background: 'var(--md-primary-container)',
        color: 'var(--md-on-primary-container)',
      };
    }
    if (r === 'operator') {
      return {
        background: 'var(--md-tertiary-container)',
        color: 'var(--md-on-tertiary-container)',
      };
    }
    return {
      background: 'var(--md-secondary-container)',
      color: 'var(--md-on-secondary-container)',
    };
  }

  function roleIcon(r: Role) {
    if (r === 'admin') return <ShieldAlert className="w-4 h-4" />;
    if (r === 'operator') return <ShieldCheck className="w-4 h-4" />;
    return <Shield className="w-4 h-4" />;
  }

  return (
    <div className="max-w-6xl space-y-6">
      {/* Expressive Header */}
      <div className="m3-expressive-hero p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold mb-2"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <Users className="w-3.5 h-3.5" />
            {t('users.badge')}
          </span>
          <h1 className="text-3xl m3-display">{t('users.title')}</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
            {t('users.subtitle')}
          </p>
        </div>

        {userRole === 'admin' && (
          <button
            onClick={() => setCreateOpen((o) => !o)}
            className="m3-btn-filled px-5 py-3 text-xs inline-flex items-center gap-2"
          >
            <UserPlus className="w-4 h-4" />
            {createOpen ? t('users.closeForm') : t('users.newUser')}
          </button>
        )}
      </div>

      {/* Create User Drawer Card */}
      {createOpen && userRole === 'admin' && (
        <div className="m3-card p-6 space-y-4 m3-pop">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold">{t('users.createTitle')}</h2>
            <button onClick={() => setCreateOpen(false)} className="m3-btn-tonal p-2">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('auth.username')}
              </label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="j.doe"
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('users.displayName')}
              </label>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Jane Doe"
                className="m3-input w-full px-3.5 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('auth.password')}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('users.role')}
              </label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              >
                <option value="viewer">viewer</option>
                <option value="operator">operator</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold mb-1.5 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                {t('users.tagScope')}
              </label>
              <input
                value={tagsCsv}
                onChange={(e) => setTagsCsv(e.target.value)}
                placeholder="staging, web"
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
            </div>
          </div>

          {/* Site Access Scope */}
          {role !== 'admin' && (
            <div
              className="p-4 rounded-2xl space-y-2.5"
              style={{ background: 'var(--md-surface-low)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold">
                  {isDe ? 'Standort-Zugriff (Site Scope)' : 'Site Access Scope'}
                </span>
                <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={unrestrictedSites}
                    onChange={(e) => setUnrestrictedSites(e.target.checked)}
                  />
                  <span>{isDe ? 'Alle Standorte erlauben' : 'Allow all sites'}</span>
                </label>
              </div>
              {!unrestrictedSites && (
                <div className="space-y-2">
                  <p className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {selectedSiteIds.length === 0
                      ? isDe
                        ? 'Kein Standort ausgewählt — dieser Benutzer sieht keinen deiner Standorte.'
                        : 'No sites selected — this user cannot access any of your sites.'
                      : isDe
                        ? `Zugriff beschränkt auf ${selectedSiteIds.length} ausgewählte(n) Standort(e).`
                        : `Access restricted to ${selectedSiteIds.length} selected site(s).`}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {sites.map((s) => {
                      const active = selectedSiteIds.includes(s.id);
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => toggleItem(s.id, selectedSiteIds, setSelectedSiteIds)}
                          className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer border transition-all"
                          style={
                            active
                              ? {
                                  background: 'var(--md-primary-container)',
                                  color: 'var(--md-on-primary-container)',
                                  borderColor: 'var(--md-primary)',
                                }
                              : {
                                  background: 'var(--md-surface-container)',
                                  borderColor: 'var(--md-outline-variant)',
                                }
                          }
                        >
                          {s.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Delegated Permission Scopes */}
          {role !== 'admin' && (
            <div
              className="p-4 rounded-2xl space-y-2.5"
              style={{ background: 'var(--md-surface-low)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold">
                  {isDe
                    ? 'Zusätzliche Berechtigungen (Permission Scopes)'
                    : 'Delegated Permissions (Permission Scopes)'}
                </span>
                <span className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {isDe
                    ? 'Optionale Admin-Rechte ohne volle Admin-Rolle'
                    : 'Optional admin capabilities without full admin role'}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {DELEGATED_PERMISSIONS.map((perm) => {
                  const active = selectedPermissions.includes(perm.key);
                  return (
                    <button
                      key={perm.key}
                      type="button"
                      title={isDe ? perm.descDe : perm.descEn}
                      onClick={() =>
                        toggleItem(perm.key, selectedPermissions, setSelectedPermissions)
                      }
                      className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer border transition-all inline-flex items-center gap-1.5"
                      style={
                        active
                          ? {
                              background: 'var(--md-tertiary-container)',
                              color: 'var(--md-on-tertiary-container)',
                              borderColor: 'var(--md-tertiary)',
                            }
                          : {
                              background: 'var(--md-surface-container)',
                              borderColor: 'var(--md-outline-variant)',
                            }
                      }
                    >
                      {active && <Check className="w-3 h-3" />}
                      <span>{isDe ? perm.labelDe : perm.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button onClick={handleCreate} className="m3-btn-filled px-5 py-2.5 text-xs">
              {t('users.createBtn')}
            </button>
          </div>
        </div>
      )}

      {/* User Directory (Admin only) */}
      {userRole === 'admin' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-base font-bold tracking-tight">
              {t('users.directory')} ({users.length} {t('users.accounts')})
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {users.map((u, idx) => {
              const initials = (u.display_name || u.username)
                .split(/\s+/)
                .map((p) => p[0])
                .join('')
                .slice(0, 2)
                .toUpperCase();
              const isSelf = u.id === currentUserId;

              return (
                <div
                  key={u.id}
                  className="m3-card m3-card-interactive p-5 flex flex-col justify-between gap-4 m3-enter"
                  style={{ animationDelay: `${idx * 40}ms` }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className="w-12 h-12 rounded-[18px] flex items-center justify-center font-bold text-sm shrink-0"
                        style={roleBadgeStyle(u.role)}
                      >
                        {initials}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-sm truncate">{u.display_name}</span>
                          {isSelf && (
                            <span
                              className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                              style={{
                                background: 'var(--md-surface-container)',
                                color: 'var(--md-on-surface-variant)',
                              }}
                            >
                              {t('common.you')}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-xs font-mono truncate"
                          style={{ color: 'var(--md-on-surface-muted)' }}
                        >
                          @{u.username}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold capitalize"
                        style={roleBadgeStyle(u.role)}
                      >
                        {roleIcon(u.role)}
                        {u.role}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold"
                        style={
                          u.disabled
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
                        {u.disabled ? (
                          <Ban className="w-3 h-3" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3" />
                        )}
                        {u.disabled ? t('common.disabled') : t('common.active')}
                      </span>
                    </div>
                  </div>

                  {/* Scope & Session Metadata */}
                  <div
                    className="rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
                    style={{
                      background: 'var(--md-surface-low)',
                      color: 'var(--md-on-surface-variant)',
                    }}
                  >
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Tag className="w-3 h-3" style={{ color: 'var(--md-primary)' }} />
                      {u.role === 'admin' || u.allowed_site_ids === null || u.allowed_site_ids === undefined ? (
                        <span
                          className="px-2 py-0.5 rounded-full"
                          style={{ background: 'var(--md-surface-container)' }}
                        >
                          {isDe ? 'Alle Standorte' : 'All sites'}
                        </span>
                      ) : u.allowed_site_ids.length === 0 ? (
                        <span
                          className="px-2 py-0.5 rounded-full font-bold"
                          style={{
                            background: 'var(--md-warn-container)',
                            color: 'var(--md-warn)',
                          }}
                        >
                          {isDe ? 'Keine Standorte' : 'No sites'}
                        </span>
                      ) : (
                        u.allowed_site_ids.map((sid) => {
                          const sname = sites.find((s) => s.id === sid)?.name ?? sid.slice(0, 8);
                          return (
                            <span
                              key={sid}
                              className="px-2 py-0.5 rounded-full"
                              style={{
                                background: 'var(--md-primary-container)',
                                color: 'var(--md-on-primary-container)',
                              }}
                            >
                              {sname}
                            </span>
                          );
                        })
                      )}
                      {u.allowed_tags.map((tag) => (
                        <span
                          key={tag}
                          className="px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface)',
                          }}
                        >
                          #{tag}
                        </span>
                      ))}
                      {(u.extra_permissions ?? []).map((permKey) => {
                        const meta = DELEGATED_PERMISSIONS.find((p) => p.key === permKey);
                        return (
                          <span
                            key={permKey}
                            className="px-2 py-0.5 rounded-full font-semibold"
                            style={{
                              background: 'var(--md-tertiary-container)',
                              color: 'var(--md-on-tertiary-container)',
                            }}
                            title={meta ? (isDe ? meta.descDe : meta.descEn) : permKey}
                          >
                            +{meta ? (isDe ? meta.labelDe : meta.labelEn) : permKey}
                          </span>
                        );
                      })}
                    </div>
                    <span>
                      {u.active_sessions}{' '}
                      {u.active_sessions === 1 ? t('users.session') : t('users.sessions')}
                    </span>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span
                      className="text-[11px] font-mono"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      {t('users.lastLogin')}:{' '}
                      {u.last_login_at
                        ? new Date(u.last_login_at).toLocaleString()
                        : t('common.never')}
                    </span>

                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => openEdit(u)}
                        className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        {t('common.edit')}
                      </button>
                      {u.active_sessions > 0 && (
                        <button
                          onClick={() => handleRevokeSessions(u)}
                          className="m3-btn-outlined p-1.5"
                          title={t('users.revokeSessions')}
                        >
                          <LogOut className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {!isSelf && (
                        <button
                          onClick={() => handleDelete(u)}
                          className="m3-btn-danger p-1.5"
                          title={t('common.delete')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Role Permission Matrix */}
      <div className="space-y-3">
        <div className="px-1">
          <h2 className="text-base font-bold tracking-tight">{t('users.matrixTitle')}</h2>
          <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
            {t('users.matrixSubtitle')}
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {roles.map((r, idx) => {
            const localized = locale === 'de' ? ROLE_COPY_DE[r.role] : null;
            const title = localized?.title ?? r.title;
            const description = localized?.description ?? r.description;
            const permissions = localized?.permissions ?? r.permissions;
            return (
              <div
                key={r.role}
                className="m3-card p-5 space-y-3.5 m3-enter"
                style={{ animationDelay: `${idx * 50}ms` }}
              >
                <div className="flex items-center justify-between">
                  <span
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold"
                    style={roleBadgeStyle(r.role)}
                  >
                    {roleIcon(r.role)}
                    {title}
                  </span>
                  <span
                    className="text-[11px] font-mono uppercase"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {r.role}
                  </span>
                </div>
                <p
                  className="text-xs leading-relaxed"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  {description}
                </p>
                <ul className="space-y-2 pt-1">
                  {permissions.map((perm) => (
                    <li key={perm} className="flex items-start gap-2 text-xs">
                      <span
                        className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                        style={{
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }}
                      >
                        <Check className="w-2.5 h-2.5" />
                      </span>
                      <span>{perm}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>

      {/* Edit User Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
          onClick={() => setEditing(null)}
        >
          <div
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto m3-card p-6 space-y-4 m3-pop"
            style={{ boxShadow: 'var(--md-elev-2)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold">
                  {t('users.editTitle')} @{editing.username}
                </h3>
                <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {t('users.editSubtitle')}
                </p>
              </div>
              <button onClick={() => setEditing(null)} className="m3-btn-tonal p-2">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {t('users.displayName')}
                </label>
                <input
                  value={editDisplayName}
                  onChange={(e) => setEditDisplayName(e.target.value)}
                  className="m3-input w-full px-3.5 py-2 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {t('users.role')}
                </label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as Role)}
                  disabled={editing.id === currentUserId}
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono disabled:opacity-50"
                >
                  <option value="viewer">viewer</option>
                  <option value="operator">operator</option>
                  <option value="admin">admin</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {t('users.tagScope')}
                </label>
                <input
                  value={editTagsCsv}
                  onChange={(e) => setEditTagsCsv(e.target.value)}
                  placeholder="staging, eu-central"
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
              </div>

              {editRole !== 'admin' && (
                <div
                  className="p-3.5 rounded-2xl space-y-2"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold">
                      {isDe ? 'Standort-Zugriff' : 'Site Access'}
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editUnrestrictedSites}
                        onChange={(e) => setEditUnrestrictedSites(e.target.checked)}
                      />
                      <span>{isDe ? 'Alle Standorte' : 'All sites'}</span>
                    </label>
                  </div>
                  {!editUnrestrictedSites && (
                    <div className="flex flex-wrap gap-1.5">
                      {sites.length === 0 ? (
                        <span className="text-[11px] opacity-70">
                          {isDe ? 'Keine Standorte vorhanden' : 'No sites available'}
                        </span>
                      ) : (
                        sites.map((s) => {
                          const active = editSiteIds.includes(s.id);
                          return (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => toggleItem(s.id, editSiteIds, setEditSiteIds)}
                              className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer border"
                              style={
                                active
                                  ? {
                                      background: 'var(--md-primary-container)',
                                      color: 'var(--md-on-primary-container)',
                                      borderColor: 'var(--md-primary)',
                                    }
                                  : {
                                      background: 'var(--md-surface-container)',
                                      borderColor: 'var(--md-outline-variant)',
                                    }
                              }
                            >
                              {s.name}
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              )}

              {editRole !== 'admin' && (
                <div
                  className="p-3.5 rounded-2xl space-y-2"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold">
                      {isDe ? 'Zusätzliche Berechtigungen' : 'Delegated Permissions'}
                    </span>
                    <span className="text-[10px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                      {editPermissions.length}{' '}
                      {isDe ? 'aktiv' : 'active'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DELEGATED_PERMISSIONS.map((perm) => {
                      const active = editPermissions.includes(perm.key);
                      return (
                        <button
                          key={perm.key}
                          type="button"
                          title={isDe ? perm.descDe : perm.descEn}
                          onClick={() =>
                            toggleItem(perm.key, editPermissions, setEditPermissions)
                          }
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer border inline-flex items-center gap-1"
                          style={
                            active
                              ? {
                                  background: 'var(--md-tertiary-container)',
                                  color: 'var(--md-on-tertiary-container)',
                                  borderColor: 'var(--md-tertiary)',
                                }
                              : {
                                  background: 'var(--md-surface-container)',
                                  borderColor: 'var(--md-outline-variant)',
                                }
                          }
                        >
                          {active && <Check className="w-3 h-3" />}
                          <span>{isDe ? perm.labelDe : perm.labelEn}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[11px] font-semibold mb-1 pl-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {t('users.resetPassword')}
                </label>
                <div className="relative">
                  <KeyRound
                    className="w-3.5 h-3.5 absolute left-3.5 top-2.5"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  />
                  <input
                    type="password"
                    value={editPassword}
                    onChange={(e) => setEditPassword(e.target.value)}
                    placeholder={t('users.resetPasswordHint')}
                    className="m3-input w-full pl-9 pr-3.5 py-2 text-xs font-mono"
                  />
                </div>
              </div>

              {editing.id !== currentUserId && (
                <label
                  className="flex items-center justify-between px-4 py-3 rounded-2xl cursor-pointer"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div>
                    <div className="text-xs font-semibold">{t('users.disableAccount')}</div>
                    <div className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                      {t('users.disableDesc')}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={editDisabled}
                    onChange={(e) => setEditDisabled(e.target.checked)}
                    className="w-4 h-4 accent-[var(--md-primary)]"
                  />
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setEditing(null)} className="m3-btn-tonal px-4 py-2 text-xs">
                {t('common.cancel')}
              </button>
              <button onClick={handleSaveEdit} className="m3-btn-filled px-5 py-2 text-xs">
                {t('users.saveChanges')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
