import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Globe,
  Key,
  Laptop,
  Lock,
  Moon,
  Palette,
  Plus,
  QrCode,
  ShieldCheck,
  Sun,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { AMBIENT_OPTIONS, type AmbientColor, type ThemeMode } from '../theme';
import type { ApiKeyRecord, AuthUser, UserSessionInfo } from '../types';

interface ProfileViewProps {
  user: AuthUser;
  publicUrl: string;
  theme: ThemeMode;
  ambient: AmbientColor;
  onChangeTheme: (mode: ThemeMode) => void;
  onChangeAmbient: (color: AmbientColor) => void;
  onAuthRefresh: () => void;
  onToast: (msg: string) => void;
}

export function ProfileView({
  user,
  publicUrl,
  theme,
  ambient,
  onChangeTheme,
  onChangeAmbient,
  onAuthRefresh,
  onToast,
}: ProfileViewProps) {
  const { locale, setLocale } = useI18n();
  const isDe = locale === 'de';

  const [displayName, setDisplayName] = useState(user.display_name || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // 2FA state
  const [totpData, setTotpData] = useState<{
    secret: string;
    otpauth_url: string;
    qr_base64: string;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');

  // Personal API keys
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  // Active sessions
  const [sessions, setSessions] = useState<UserSessionInfo[]>([]);

  useEffect(() => {
    setDisplayName(user.display_name || '');
  }, [user.display_name]);

  async function refreshSelfData() {
    try {
      const [keys, sess] = await Promise.all([api.listOwnApiKeys(), api.listOwnSessions()]);
      setApiKeys(keys);
      setSessions(sess);
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    refreshSelfData();
  }, []);

  async function saveDisplayName(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await api.updateProfile({ display_name: displayName.trim() });
      onToast(isDe ? 'Anzeigename gespeichert.' : 'Display name updated.');
      onAuthRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setSavingProfile(false);
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword.length < 8) {
      return onToast(
        isDe
          ? 'Das neue Passwort muss mindestens 8 Zeichen haben.'
          : 'New password must be at least 8 characters.'
      );
    }
    if (newPassword !== confirmPassword) {
      return onToast(
        isDe ? 'Passwörter stimmen nicht überein.' : 'Passwords do not match.'
      );
    }
    setSavingProfile(true);
    try {
      await api.updateProfile({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onToast(isDe ? 'Passwort erfolgreich geändert.' : 'Password updated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    } finally {
      setSavingProfile(false);
    }
  }

  async function createPersonalKey(e: React.FormEvent) {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    try {
      const res = await api.createOwnApiKey(newKeyName.trim());
      setCreatedToken(res.token);
      setNewKeyName('');
      onToast(isDe ? 'Persönlicher CLI-Token erstellt.' : 'Personal CLI token created.');
      refreshSelfData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function deletePersonalKey(id: string) {
    try {
      await api.deleteOwnApiKey(id);
      onToast(isDe ? 'API-Token widerrufen.' : 'API token revoked.');
      refreshSelfData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  async function revokeOthers() {
    try {
      const res = await api.revokeOtherSessions();
      onToast(
        isDe
          ? `${res.revoked} andere Sitzung(en) beendet.`
          : `Revoked ${res.revoked} other session(s).`
      );
      refreshSelfData();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Fehler');
    }
  }

  const initials = (user.display_name || user.username || 'U')
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="max-w-5xl space-y-6 pb-8">
      {/* Header Card */}
      <div className="m3-card p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div
            className="w-16 h-16 rounded-[24px] flex items-center justify-center text-xl font-bold tracking-tight shrink-0"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            {initials}
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="text-2xl m3-display">{user.display_name || user.username}</h1>
              <span
                className="text-[11px] font-mono uppercase font-bold px-2.5 py-0.5 rounded-full"
                style={{
                  background: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }}
              >
                {user.role}
              </span>
              {user.totp_enabled && (
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                  style={{
                    background: 'var(--md-online-container)',
                    color: 'var(--md-online)',
                  }}
                >
                  <ShieldCheck className="w-3 h-3" /> 2FA
                </span>
              )}
            </div>
            <p className="text-xs font-mono mt-1" style={{ color: 'var(--md-on-surface-muted)' }}>
              @{user.username} · {isDe ? 'Persönliche Kontoeinstellungen, Sprache, 2FA & CLI-Tokens' : 'Personal account preferences, language, 2FA & CLI tokens'}
            </p>
          </div>
        </div>
      </div>

      {/* Row 1: Identity & Appearance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Profile & Password */}
        <div className="m3-card p-5 space-y-5">
          <div className="flex items-center gap-2">
            <UserIcon className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            <h2 className="text-sm font-bold">
              {isDe ? 'Profil & Passwort' : 'Profile & Password'}
            </h2>
          </div>

          <form onSubmit={saveDisplayName} className="space-y-3">
            <div>
              <label
                className="block text-[11px] font-semibold uppercase tracking-wider mb-1"
                style={{ color: 'var(--md-on-surface-muted)' }}
              >
                {isDe ? 'Anzeigename' : 'Display Name'}
              </label>
              <div className="flex gap-2">
                <input
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={user.username}
                  className="m3-input flex-1 px-3.5 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="m3-btn-filled px-4 py-2 text-xs shrink-0"
                >
                  {isDe ? 'Speichern' : 'Save'}
                </button>
              </div>
            </div>
          </form>

          <div className="border-t pt-4" style={{ borderColor: 'var(--md-outline-variant)' }}>
            <div className="flex items-center gap-1.5 text-xs font-semibold mb-3">
              <Lock className="w-3.5 h-3.5" style={{ color: 'var(--md-primary)' }} />
              <span>{isDe ? 'Passwort ändern' : 'Change Password'}</span>
            </div>
            <form onSubmit={changePassword} className="space-y-2.5">
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={isDe ? 'Aktuelles Passwort' : 'Current password'}
                className="m3-input w-full px-3.5 py-2 text-xs"
                required
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={isDe ? 'Neues Passwort (min. 8)' : 'New password (min. 8)'}
                  className="m3-input w-full px-3.5 py-2 text-xs"
                  required
                />
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={isDe ? 'Wiederholen' : 'Confirm password'}
                  className="m3-input w-full px-3.5 py-2 text-xs"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="m3-btn-tonal px-4 py-2 text-xs"
              >
                {isDe ? 'Passwort aktualisieren' : 'Update password'}
              </button>
            </form>
          </div>
        </div>

        {/* Language, Theme & Ambient Seed */}
        <div className="m3-card p-5 space-y-5">
          <div className="flex items-center gap-2">
            <Palette className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            <h2 className="text-sm font-bold">
              {isDe ? 'Darstellung & Sprache' : 'Appearance & Language'}
            </h2>
          </div>

          {/* Language */}
          <div>
            <div
              className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider mb-2"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{isDe ? 'Sprache' : 'Language'}</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'de', label: 'Deutsch', sub: 'DE' },
                  { id: 'en', label: 'English', sub: 'EN' },
                ] as const
              ).map((opt) => {
                const active = locale === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => setLocale(opt.id)}
                    className="px-4 py-2.5 rounded-[18px] border text-left flex items-center justify-between cursor-pointer transition-all duration-200"
                    style={
                      active
                        ? {
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                            borderColor: 'var(--md-primary)',
                          }
                        : {
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    <span className="text-xs font-semibold">{opt.label}</span>
                    <span className="text-[10px] font-mono font-bold opacity-75">{opt.sub}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Theme Mode */}
          <div>
            <div
              className="text-[11px] font-semibold uppercase tracking-wider mb-2"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              {isDe ? 'Farbschema' : 'Theme Mode'}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onChangeTheme('light')}
                className="px-4 py-2.5 rounded-[18px] border flex items-center gap-2 text-xs font-semibold cursor-pointer transition-all duration-200"
                style={
                  theme === 'light'
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                        borderColor: 'var(--md-primary)',
                      }
                    : {
                        background: 'var(--md-surface-container)',
                        color: 'var(--md-on-surface)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
              >
                <Sun className="w-4 h-4" />
                <span>{isDe ? 'Heller Modus' : 'Light Mode'}</span>
              </button>
              <button
                onClick={() => onChangeTheme('dark')}
                className="px-4 py-2.5 rounded-[18px] border flex items-center gap-2 text-xs font-semibold cursor-pointer transition-all duration-200"
                style={
                  theme === 'dark'
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                        borderColor: 'var(--md-primary)',
                      }
                    : {
                        background: 'var(--md-surface-container)',
                        color: 'var(--md-on-surface)',
                        borderColor: 'var(--md-outline-variant)',
                      }
                }
              >
                <Moon className="w-4 h-4" />
                <span>{isDe ? 'Dunkler Modus' : 'Dark Mode'}</span>
              </button>
            </div>
          </div>

          {/* Ambient Seed */}
          <div>
            <div
              className="text-[11px] font-semibold uppercase tracking-wider mb-2"
              style={{ color: 'var(--md-on-surface-muted)' }}
            >
              {isDe ? 'Ambient-Farbe (Material 3 Seed)' : 'Ambient Color (Material 3 Seed)'}
            </div>
            <div className="flex flex-wrap gap-2">
              {AMBIENT_OPTIONS.map((opt) => {
                const active = ambient === opt.id;
                return (
                  <button
                    key={opt.id}
                    onClick={() => onChangeAmbient(opt.id)}
                    className="px-3.5 py-2 rounded-full border inline-flex items-center gap-2 text-xs font-semibold cursor-pointer transition-all duration-200"
                    style={
                      active
                        ? {
                            background: 'var(--md-primary-container)',
                            color: 'var(--md-on-primary-container)',
                            borderColor: 'var(--md-primary)',
                          }
                        : {
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface)',
                            borderColor: 'var(--md-outline-variant)',
                          }
                    }
                  >
                    <span
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: opt.swatch }}
                    />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: 2FA (TOTP) */}
      <div className="m3-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <QrCode className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            <div>
              <h2 className="text-sm font-bold">
                {isDe ? 'Zwei-Faktor-Authentifizierung (TOTP)' : 'Two-Factor Authentication (TOTP)'}
              </h2>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                {isDe
                  ? 'Schütze dein Konto mit einer Authenticator-App (Bitwarden, 1Password, Aegis, Google Authenticator).'
                  : 'Protect your account with an authenticator app (Bitwarden, 1Password, Aegis, Google Authenticator).'}
              </p>
            </div>
          </div>
          <span
            className="text-xs font-semibold px-3 py-1 rounded-full"
            style={
              user.totp_enabled
                ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                : { background: 'var(--md-warn-container)', color: 'var(--md-warn)' }
            }
          >
            {user.totp_enabled
              ? isDe
                ? 'Aktiviert'
                : 'Enabled'
              : isDe
                ? 'Nicht aktiviert'
                : 'Not enabled'}
          </span>
        </div>

        {user.totp_enabled ? (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <input
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              placeholder={isDe ? '6-stelliger Code zum Deaktivieren' : '6-digit code to disable'}
              className="m3-input px-3.5 py-2 text-xs font-mono w-64"
            />
            <button
              onClick={async () => {
                try {
                  await api.totpDisable(totpCode.trim());
                  setTotpCode('');
                  onToast(isDe ? '2FA deaktiviert.' : '2FA disabled.');
                  onAuthRefresh();
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Fehler');
                }
              }}
              className="m3-btn-tonal px-4 py-2 text-xs"
            >
              {isDe ? '2FA deaktivieren' : 'Disable 2FA'}
            </button>
          </div>
        ) : totpData ? (
          <div className="flex flex-wrap items-start gap-5 pt-2">
            <img
              src={`data:image/png;base64,${totpData.qr_base64}`}
              alt="TOTP QR"
              className="w-40 h-40 rounded-2xl bg-white p-2 border"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            />
            <div className="space-y-3 flex-1 min-w-[240px]">
              <div className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                {isDe
                  ? '1. Scanne den QR-Code oder kopiere das Secret manuell:'
                  : '1. Scan the QR code or copy the secret manually:'}
              </div>
              <div className="flex items-center gap-2">
                <code
                  className="text-xs font-mono px-3 py-1.5 rounded-xl break-all"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  {totpData.secret}
                </code>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(totpData.secret);
                    onToast(isDe ? 'Secret kopiert.' : 'Secret copied.');
                  }}
                  className="m3-btn-tonal p-2"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="m3-input px-3.5 py-2 text-xs font-mono w-40"
                />
                <button
                  onClick={async () => {
                    try {
                      await api.totpVerify(totpCode.trim());
                      setTotpData(null);
                      setTotpCode('');
                      onToast(isDe ? '2FA erfolgreich aktiviert!' : '2FA enabled!');
                      onAuthRefresh();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Code ungültig');
                    }
                  }}
                  className="m3-btn-filled px-4 py-2 text-xs"
                >
                  {isDe ? 'Verifizieren & aktivieren' : 'Verify & Enable'}
                </button>
                <button
                  onClick={() => {
                    setTotpData(null);
                    setTotpCode('');
                  }}
                  className="m3-btn-outlined px-3 py-2 text-xs"
                >
                  {isDe ? 'Abbrechen' : 'Cancel'}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div>
            <button
              onClick={async () => {
                try {
                  const data = await api.totpSetup();
                  setTotpData(data);
                } catch (err) {
                  onToast(err instanceof Error ? err.message : 'Fehler');
                }
              }}
              className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-2"
            >
              <QrCode className="w-3.5 h-3.5" />
              <span>{isDe ? '2FA einrichten' : 'Set up 2FA'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Row 3: Personal CLI API Keys & Active Sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Personal CLI API Keys */}
        <div className="m3-card p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Key className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            <div>
              <h2 className="text-sm font-bold">
                {isDe ? 'Persönliche CLI API-Tokens' : 'Personal CLI API Tokens'}
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                {isDe
                  ? 'Für `parallax tunnel ...` und Skripte mit deiner aktuellen Rolle.'
                  : 'For `parallax tunnel ...` and automation with your current role.'}
              </p>
            </div>
          </div>

          <form onSubmit={createPersonalKey} className="flex gap-2">
            <input
              value={newKeyName}
              onChange={(e) => setNewKeyName(e.target.value)}
              placeholder={isDe ? 'z. B. Laptop CLI' : 'e.g. Laptop CLI'}
              className="m3-input flex-1 px-3.5 py-2 text-xs"
            />
            <button
              type="submit"
              className="m3-btn-filled px-3.5 py-2 text-xs inline-flex items-center gap-1.5 shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isDe ? 'Erstellen' : 'Create'}</span>
            </button>
          </form>

          {createdToken && (
            <div
              className="p-3 rounded-2xl border space-y-2"
              style={{
                background: 'var(--md-online-container)',
                borderColor: 'var(--md-online)',
              }}
            >
              <div className="text-[11px] font-bold" style={{ color: 'var(--md-online)' }}>
                {isDe
                  ? 'Token wird nur einmal angezeigt — jetzt kopieren:'
                  : 'Shown only once — copy now:'}
              </div>
              <div className="flex items-center gap-2">
                <code className="text-[11px] font-mono break-all flex-1">{createdToken}</code>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(createdToken);
                    onToast(isDe ? 'Token kopiert.' : 'Token copied.');
                  }}
                  className="m3-btn-tonal p-1.5 shrink-0"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="text-[10px] font-mono opacity-80 break-all">
                export PARALLAX_TOKEN=&quot;{createdToken}&quot; &amp;&amp; parallax --server {publicUrl} tunnel ...
              </div>
            </div>
          )}

          <div className="space-y-2">
            {apiKeys.length === 0 ? (
              <div className="text-xs py-3" style={{ color: 'var(--md-on-surface-muted)' }}>
                {isDe ? 'Noch keine persönlichen API-Tokens.' : 'No personal API tokens yet.'}
              </div>
            ) : (
              apiKeys.map((k) => (
                <div
                  key={k.id}
                  className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{k.name}</div>
                    <div
                      className="text-[11px] font-mono"
                      style={{ color: 'var(--md-on-surface-muted)' }}
                    >
                      {k.key_prefix}… · {k.role}
                    </div>
                  </div>
                  <button
                    onClick={() => deletePersonalKey(k.id)}
                    className="m3-btn-tonal p-2 text-xs"
                    title={isDe ? 'Widerrufen' : 'Revoke'}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Active Browser Sessions */}
        <div className="m3-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Laptop className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              <div>
                <h2 className="text-sm font-bold">
                  {isDe ? 'Aktive Browser-Sitzungen' : 'Active Browser Sessions'}
                </h2>
                <p className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {sessions.length} {isDe ? 'aktiv' : 'active'}
                </p>
              </div>
            </div>
            {sessions.length > 1 && (
              <button onClick={revokeOthers} className="m3-btn-tonal px-3 py-1.5 text-[11px]">
                {isDe ? 'Andere abmelden' : 'Sign out others'}
              </button>
            )}
          </div>

          <div className="space-y-2">
            {sessions.map((s) => (
              <div
                key={s.token_prefix}
                className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2"
                style={{ background: 'var(--md-surface-container)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-semibold">{s.token_prefix}…</span>
                    {s.ip_address && (
                      <span className="text-[11px] font-mono opacity-70">{s.ip_address}</span>
                    )}
                    {s.current && (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full"
                        style={{
                          background: 'var(--md-online-container)',
                          color: 'var(--md-online)',
                        }}
                      >
                        <CheckCircle2 className="w-3 h-3" />
                        {isDe ? 'Diese Sitzung' : 'Current'}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] font-mono mt-0.5"
                    style={{ color: 'var(--md-on-surface-muted)' }}
                  >
                    {isDe ? 'Erstellt:' : 'Created:'} {new Date(s.created_at).toLocaleString()}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
