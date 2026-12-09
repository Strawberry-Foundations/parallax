import { useState } from 'react';
import {
  Cloud,
  Cpu,
  FolderKanban,
  Home,
  Laptop,
  Network,
  Plus,
  Server,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { NodeGroup } from '../types';

export const GROUP_ICONS: { id: string; label: string; icon: typeof Server }[] = [
  { id: 'server', label: 'Serverschrank', icon: Server },
  { id: 'laptop', label: 'Workstation', icon: Laptop },
  { id: 'smartphone', label: 'Mobil', icon: Smartphone },
  { id: 'home', label: 'Homelab', icon: Home },
  { id: 'cloud', label: 'Cloud', icon: Cloud },
  { id: 'network', label: 'Netzwerk', icon: Network },
  { id: 'cpu', label: 'Edge / Pi', icon: Cpu },
  { id: 'folder', label: 'Gruppe', icon: FolderKanban },
];

export function renderGroupIcon(iconId: string, className = 'w-3.5 h-3.5') {
  const found = GROUP_ICONS.find((i) => i.id === iconId) ?? GROUP_ICONS[0];
  const Icon = found.icon;
  return <Icon className={className} />;
}

interface GroupsModalProps {
  open: boolean;
  onClose: () => void;
  groups: NodeGroup[];
  onChanged: () => void;
  onToast: (msg: string) => void;
}

export function GroupsModal({
  open,
  onClose,
  groups,
  onChanged,
  onToast,
}: GroupsModalProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [icon, setIcon] = useState('server');

  if (!open) return null;

  async function handleCreate() {
    if (!name.trim()) return onToast('Bitte einen Gruppennamen eingeben.');
    try {
      await api.createGroup({ name: name.trim(), description: description.trim(), icon });
      setName('');
      setDescription('');
      onToast(`Gruppe „${name.trim()}“ erstellt.`);
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Gruppe konnte nicht erstellt werden');
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[28px] border p-6 space-y-5 m3-pop"
        style={{
          background: 'var(--md-surface-card)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-2)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold tracking-tight">Gruppen & Standorte (Sites)</h2>
            <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              Organisiere Geräte nach Standort oder Zweck (z. B. Serverschrank, Mobile Geräte, Cloud).
            </p>
          </div>
          <button onClick={onClose} className="m3-btn-tonal p-2" aria-label="Schließen">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Create new group */}
        <div
          className="p-4 rounded-2xl space-y-3"
          style={{ background: 'var(--md-surface-low)' }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name (z. B. Serverschrank)"
              className="m3-input px-3.5 py-2 text-xs"
            />
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Beschreibung (optional)"
              className="m3-input px-3.5 py-2 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {GROUP_ICONS.map((item) => {
                const Icon = item.icon;
                const active = icon === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setIcon(item.id)}
                    title={item.label}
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
                    <Icon className="w-3.5 h-3.5" />
                  </button>
                );
              })}
            </div>
            <button
              onClick={handleCreate}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              Anlegen
            </button>
          </div>
        </div>

        {/* Existing groups */}
        <div className="space-y-2 max-h-60 overflow-y-auto">
          {groups.length === 0 ? (
            <p className="text-xs text-center py-4" style={{ color: 'var(--md-on-surface-muted)' }}>
              Noch keine Gruppen angelegt.
            </p>
          ) : (
            groups.map((g) => (
              <div
                key={g.id}
                className="px-4 py-2.5 rounded-2xl flex items-center justify-between gap-3"
                style={{ background: 'var(--md-surface-low)' }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                    style={{
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }}
                  >
                    {renderGroupIcon(g.icon, 'w-4 h-4')}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{g.name}</div>
                    {g.description && (
                      <div
                        className="text-[11px] truncate"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        {g.description}
                      </div>
                    )}
                  </div>
                </div>
                <button
                  onClick={async () => {
                    if (!confirm(`Gruppe „${g.name}“ löschen? Geräte werden nicht gelöscht.`)) return;
                    await api.deleteGroup(g.id);
                    onToast(`Gruppe „${g.name}“ gelöscht.`);
                    onChanged();
                  }}
                  className="m3-btn-danger p-1.5 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
