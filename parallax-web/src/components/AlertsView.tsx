import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  CheckCircle2,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import type { AlertRuleRecord, FiringAlert, Role, ScriptRecord, SiteSummary } from '../types';

interface AlertsViewProps {
  userRole: Role;
  canManage?: boolean;
  activeSite: SiteSummary | null;
  firingAlerts: FiringAlert[];
  onOpenNode: (nodeId: string) => void;
  onToast: (msg: string) => void;
}

export function AlertsView({
  userRole,
  canManage,
  activeSite,
  firingAlerts,
  onOpenNode,
  onToast,
}: AlertsViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';
  const canEdit = canManage ?? userRole === 'admin';

  const [alerts, setAlerts] = useState<AlertRuleRecord[]>([]);
  const [scripts, setScripts] = useState<ScriptRecord[]>([]);
  const [includeGlobal, setIncludeGlobal] = useState(true);
  const [name, setName] = useState('High CPU');
  const [metric, setMetric] = useState('cpu');
  const [threshold, setThreshold] = useState(90);
  const [webhookType, setWebhookType] = useState('discord');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [remScriptId, setRemScriptId] = useState('');
  const [remCommand, setRemCommand] = useState('');

  async function refresh() {
    try {
      const [a, s] = await Promise.all([
        api.listAlerts(activeSite?.id ?? null, includeGlobal),
        api.listScripts(),
      ]);
      setAlerts(a);
      setScripts(s);
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : isDe
            ? 'Alerts konnten nicht geladen werden'
            : 'Failed to load alerts'
      );
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSite?.id, includeGlobal]);

  return (
    <div className="max-w-6xl space-y-5">
      <div className="px-1 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-3xl m3-display">Alerts & Webhooks</h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? 'Schwellenwert-Überwachung für CPU, RAM, Disk und Offline-Zeiten mit Discord, Ntfy, Gotify & Webhooks.'
              : 'Threshold monitoring for CPU, RAM, disk, and offline duration with Discord, Ntfy, Gotify & webhooks.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {activeSite && (
            <label
              className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-full cursor-pointer select-none"
              style={{ background: 'var(--md-surface-container)' }}
            >
              <input
                type="checkbox"
                checked={includeGlobal}
                onChange={(e) => setIncludeGlobal(e.target.checked)}
              />
              {isDe ? 'Globale Regeln anzeigen' : 'Include global rules'}
            </label>
          )}
          <span
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full"
            style={
              firingAlerts.length > 0
                ? { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                : { background: 'var(--md-online-container)', color: 'var(--md-online)' }
            }
          >
            {firingAlerts.length > 0 ? (
              <>
                <AlertTriangle className="w-3.5 h-3.5" />
                {firingAlerts.length} {isDe ? 'aktiv feuernd' : 'firing'}
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" />
                {isDe ? 'Alle Systeme normal' : 'All systems nominal'}
              </>
            )}
          </span>
        </div>
      </div>

      {/* Firing Alerts Banner */}
      {firingAlerts.length > 0 && (
        <div
          className="rounded-[26px] border p-5 space-y-3 m3-enter"
          style={{
            background: 'var(--md-offline-container)',
            borderColor: 'var(--md-offline)',
          }}
        >
          <div
            className="flex items-center gap-2 text-sm font-bold"
            style={{ color: 'var(--md-offline)' }}
          >
            <AlertTriangle className="w-4 h-4" />
            {isDe ? 'Aktive Alarme' : 'Firing Alerts'} ({firingAlerts.length})
          </div>
          <div className="space-y-2">
            {firingAlerts.map((a) => (
              <div
                key={`${a.rule_id}-${a.node_id}`}
                className="px-4 py-3 rounded-2xl flex flex-wrap items-center justify-between gap-3"
                style={{ background: 'var(--md-surface-card)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs font-bold">
                    <span style={{ color: 'var(--md-offline)' }}>{a.rule_name}</span>
                    <span className="opacity-40">·</span>
                    <span className="font-mono">{a.hostname}</span>
                  </div>
                  <div
                    className="text-xs font-mono mt-0.5"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    {a.message}
                  </div>
                </div>
                <button
                  onClick={() => onOpenNode(a.node_id)}
                  className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  {isDe ? 'Gerät öffnen' : 'Open device'}
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create Alert Rule */}
      {canEdit && (
        <div className="m3-card p-5 flex flex-wrap items-end gap-3">
          <div>
            <label
              className="block text-[11px] font-semibold mb-1.5 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Regelname' : 'Rule Name'}
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="m3-input px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1.5 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Metrik' : 'Metric'}
            </label>
            <select
              value={metric}
              onChange={(e) => setMetric(e.target.value)}
              className="m3-input px-3 py-2 text-xs font-mono"
            >
              <option value="offline">{isDe ? 'offline (Sek.)' : 'offline (sec)'}</option>
              <option value="cpu">cpu (%)</option>
              <option value="ram">ram (%)</option>
              <option value="disk">disk (%)</option>
            </select>
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1.5 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Schwellenwert' : 'Threshold'}
            </label>
            <input
              type="number"
              value={threshold}
              onChange={(e) => setThreshold(Number(e.target.value))}
              className="m3-input w-24 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label
              className="block text-[11px] font-semibold mb-1.5 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe ? 'Kanal' : 'Channel'}
            </label>
            <select
              value={webhookType}
              onChange={(e) => setWebhookType(e.target.value)}
              className="m3-input px-3 py-2 text-xs font-mono"
            >
              <option value="discord">Discord</option>
              <option value="ntfy">Ntfy</option>
              <option value="gotify">Gotify</option>
              <option value="generic">Generic JSON</option>
            </select>
          </div>
          <div className="flex-1 min-w-[200px]">
            <label
              className="block text-[11px] font-semibold mb-1.5 pl-1"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {isDe
                ? 'Webhook URL (optional bei Auto-Remediation)'
                : 'Webhook URL (optional with auto-remediation)'}
            </label>
            <input
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://ntfy.sh/parallax-alerts"
              className="m3-input w-full px-3 py-2 text-xs font-mono"
            />
          </div>
          <div
            className="w-full pt-2 border-t flex flex-wrap items-end gap-3"
            style={{ borderColor: 'var(--md-outline-variant)' }}
          >
            <div>
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {isDe
                  ? 'Auto-Remediation Skript (optional)'
                  : 'Auto-Remediation Script (optional)'}
              </label>
              <select
                value={remScriptId}
                onChange={(e) => {
                  const sid = e.target.value;
                  setRemScriptId(sid);
                  const found = scripts.find((s) => s.id === sid);
                  if (found) setRemCommand(found.content);
                }}
                className="m3-input px-3 py-2 text-xs"
              >
                <option value="">
                  {isDe ? 'Kein gespeichertes Skript' : 'No saved script'}
                </option>
                {scripts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1 min-w-[220px]">
              <label
                className="block text-[11px] font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {isDe
                  ? 'Self-Healing Shell-Befehl (wird automatisch auf dem Node ausgeführt)'
                  : 'Self-healing shell command (executed automatically on the node)'}
              </label>
              <input
                value={remCommand}
                onChange={(e) => setRemCommand(e.target.value)}
                placeholder={
                  isDe
                    ? 'z. B. docker system prune -f oder systemctl restart nginx'
                    : 'e.g. docker system prune -f or systemctl restart nginx'
                }
                className="m3-input w-full px-3 py-2 text-xs font-mono"
              />
            </div>
            <button
              onClick={async () => {
                if (!webhookUrl.trim() && !remCommand.trim()) {
                  return onToast(
                    isDe
                      ? 'Bitte Webhook-URL oder Auto-Remediation-Befehl angeben'
                      : 'Please provide a webhook URL or an auto-remediation command'
                  );
                }
                try {
                  await api.createAlert({
                    name: name.trim() || 'Alert',
                    metric,
                    threshold,
                    webhook_url: webhookUrl.trim(),
                    webhook_type: webhookType,
                    site_id: activeSite?.id ?? null,
                    remediation_script_id: remScriptId || null,
                    remediation_command: remCommand.trim() || null,
                  });
                  setWebhookUrl('');
                  setRemScriptId('');
                  setRemCommand('');
                  onToast(isDe ? 'Alert-Regel erstellt.' : 'Alert rule created.');
                  refresh();
                } catch (err) {
                  onToast(
                    err instanceof Error
                      ? err.message
                      : isDe
                        ? 'Fehler beim Erstellen'
                        : 'Failed to create rule'
                  );
                }
              }}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
            >
              <Bell className="w-3.5 h-3.5" />
              {isDe ? 'Regel hinzufügen' : 'Add Rule'}
            </button>
          </div>
        </div>
      )}

      {/* Rules Table */}
      <div className="m3-card overflow-hidden">
        <table className="w-full text-left text-xs font-mono">
          <thead
            className="text-[11px] uppercase"
            style={{
              background: 'var(--md-surface-container)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            <tr>
              <th className="px-5 py-3 font-semibold">{isDe ? 'Regel' : 'Rule'}</th>
              <th className="px-5 py-3 font-semibold">{isDe ? 'Bedingung' : 'Condition'}</th>
              <th className="px-5 py-3 font-semibold">{isDe ? 'Kanal' : 'Channel'}</th>
              <th className="px-5 py-3 font-semibold">Status</th>
              <th className="px-5 py-3 font-semibold text-right">
                {isDe ? 'Aktionen' : 'Actions'}
              </th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--md-outline-variant)' }}>
            {alerts.length === 0 ? (
              <tr>
                <td
                  colSpan={5}
                  className="px-5 py-8 text-center font-sans"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  {isDe
                    ? 'Noch keine Alert-Regeln konfiguriert.'
                    : 'No alert rules configured yet.'}
                </td>
              </tr>
            ) : (
              alerts.map((r) => {
                const ruleFiringCount = firingAlerts.filter((f) => f.rule_id === r.id).length;
                return (
                  <tr key={r.id} className="hover:bg-[var(--md-surface-low)] transition-colors">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">{r.name}</span>
                        <span
                          className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded-full"
                          style={{
                            background: r.site_id
                              ? 'var(--md-primary-container)'
                              : 'var(--md-surface-container)',
                            color: r.site_id
                              ? 'var(--md-on-primary-container)'
                              : 'var(--md-on-surface-muted)',
                          }}
                        >
                          {r.site_id ? (isDe ? 'Standort' : 'Site') : 'Global'}
                        </span>
                      </div>
                      {r.remediation_command && (
                        <div
                          className="text-[10px] mt-0.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--md-tertiary-container)',
                            color: 'var(--md-on-tertiary-container)',
                          }}
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                          Auto-Heal: {r.remediation_command.slice(0, 42)}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3" style={{ color: 'var(--md-primary)' }}>
                      {r.metric} ≥ {r.threshold}
                      {r.metric === 'offline' ? 's' : '%'}
                    </td>
                    <td className="px-5 py-3 uppercase text-[11px]">{r.webhook_type}</td>
                    <td className="px-5 py-3">
                      {ruleFiringCount > 0 ? (
                        <span
                          className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                          style={{
                            background: 'var(--md-offline-container)',
                            color: 'var(--md-offline)',
                          }}
                        >
                          FIRING ({ruleFiringCount})
                        </span>
                      ) : (
                        <span
                          className="px-2.5 py-0.5 rounded-full text-[10px] font-bold"
                          style={{
                            background: 'var(--md-online-container)',
                            color: 'var(--md-online)',
                          }}
                        >
                          OK
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-right space-x-2">
                      {canEdit && (
                        <>
                          <button
                            onClick={async () => {
                              try {
                                await api.testAlert(r.id);
                                onToast(
                                  isDe ? 'Test-Webhook gesendet!' : 'Test webhook dispatched!'
                                );
                              } catch (err) {
                                onToast(
                                  err instanceof Error
                                    ? err.message
                                    : isDe
                                      ? 'Test fehlgeschlagen'
                                      : 'Test failed'
                                );
                              }
                            }}
                            className="m3-btn-tonal px-3 py-1 text-xs inline-flex items-center gap-1"
                          >
                            <Send className="w-3 h-3" />
                            Test
                          </button>
                          <button
                            onClick={async () => {
                              await api.deleteAlert(r.id);
                              refresh();
                            }}
                            className="m3-btn-danger p-1.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
