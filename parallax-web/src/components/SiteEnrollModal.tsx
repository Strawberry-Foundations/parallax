import { useState } from 'react';
import { Copy, Plus, Terminal, X } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { SiteSummary } from '../types';

interface SiteEnrollModalProps {
  open: boolean;
  site: SiteSummary;
  publicUrl: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

export function SiteEnrollModal({
  open,
  site,
  publicUrl,
  onClose,
  onToast,
}: SiteEnrollModalProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';

  const [tags, setTags] = useState(site.slug);
  const [maxUses, setMaxUses] = useState(10);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  async function generate() {
    setBusy(true);
    try {
      const rec = await api.createEnrollmentToken(
        maxUses,
        24 * 7,
        tags
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        site.id
      );
      setToken(rec.token);
      onToast(
        isDe
          ? `Enrollment-Token für „${site.name}“ erzeugt.`
          : `Enrollment token generated for "${site.name}".`
      );
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : isDe
            ? 'Token konnte nicht erzeugt werden'
            : 'Failed to generate token'
      );
    } finally {
      setBusy(false);
    }
  }

  const installCmd = token
    ? `curl -fsSL "${publicUrl}/install.sh?token=${token}" | sudo bash`
    : '';
  const winCmd = token ? `irm "${publicUrl}/install.ps1?token=${token}" | iex` : '';
  const manualCmd = token
    ? `parallax-agent --server "${publicUrl}" --enroll-token "${token}"`
    : '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(10, 10, 18, 0.5)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-[28px] border p-6 space-y-4 m3-pop"
        style={{
          background: 'var(--md-surface-card)',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-2)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold tracking-tight">
              {isDe
                ? `Gerät zu „${site.name}“ hinzufügen`
                : `Add device to "${site.name}"`}
            </h2>
            <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              {isDe
                ? 'Neue Agents mit diesem Token werden automatisch diesem Standort zugeordnet.'
                : 'New agents enrolled with this token are automatically assigned to this site.'}
            </p>
          </div>
          <button onClick={onClose} className="m3-btn-tonal p-2">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div className="sm:col-span-2">
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Standard-Tags' : 'Default Tags'}
            </label>
            <input
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              className="m3-input w-full px-3.5 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Max. Nutzungen' : 'Max Uses'}
            </label>
            <input
              type="number"
              min={1}
              value={maxUses}
              onChange={(e) => setMaxUses(Number(e.target.value))}
              className="m3-input w-full px-3.5 py-2 text-xs font-mono"
            />
          </div>
        </div>

        <button
          onClick={generate}
          disabled={busy}
          className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
        >
          <Plus className="w-3.5 h-3.5" />
          {token
            ? isDe
              ? 'Neues Token erzeugen'
              : 'Generate new token'
            : isDe
              ? 'Standort-Installer generieren'
              : 'Generate site installer'}
        </button>

        {token && (
          <div
            className="space-y-3 pt-2 border-t"
            style={{ borderColor: 'var(--md-outline-variant)' }}
          >
            <div className="space-y-1">
              <div className="text-[11px] font-bold flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
                Linux One-Liner (systemd)
              </div>
              <div className="flex items-center gap-2">
                <code
                  className="flex-1 rounded-2xl px-3.5 py-2 text-[11px] font-mono break-all"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {installCmd}
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(installCmd);
                    onToast(isDe ? 'Installer-Befehl kopiert.' : 'Installer command copied.');
                  }}
                  className="m3-btn-tonal p-2.5 shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-bold opacity-85">Windows One-Liner (PowerShell)</div>
              <div className="flex items-center gap-2">
                <code
                  className="flex-1 rounded-2xl px-3.5 py-2 text-[11px] font-mono break-all"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {winCmd}
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(winCmd);
                    onToast(isDe ? 'PowerShell-Befehl kopiert.' : 'PowerShell command copied.');
                  }}
                  className="m3-btn-tonal p-2.5 shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-bold opacity-75">
                {isDe ? 'Direkter Agent-Start (CLI)' : 'Direct Agent Start (CLI)'}
              </div>
              <div className="flex items-center gap-2">
                <code
                  className="flex-1 rounded-2xl px-3.5 py-2 text-[11px] font-mono break-all"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  {manualCmd}
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(manualCmd);
                    onToast(isDe ? 'Agent-Befehl kopiert.' : 'Agent command copied.');
                  }}
                  className="m3-btn-tonal p-2.5 shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
