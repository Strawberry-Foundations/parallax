import { useState, type FormEvent } from 'react';
import { ArrowRight, Moon, ShieldCheck, Sparkles, Sun } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { AMBIENT_OPTIONS, type AmbientColor, type ThemeMode } from '../theme';

interface AuthScreenProps {
  initialized: boolean;
  theme: ThemeMode;
  ambient: AmbientColor;
  onToggleTheme: () => void;
  onChangeAmbient: (a: AmbientColor) => void;
  onSuccess: () => void;
}

export function AuthScreen({
  initialized,
  theme,
  ambient,
  onToggleTheme,
  onChangeAmbient,
  onSuccess,
}: AuthScreenProps) {
  const { locale, setLocale, t } = useI18n();
  const [username, setUsername] = useState(initialized ? '' : 'admin');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [totpRequired, setTotpRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!initialized && password !== confirm) {
      setError(t('auth.mismatch'));
      return;
    }

    setLoading(true);
    try {
      if (initialized) {
        await api.login(username.trim(), password, totpRequired ? totpCode.trim() : undefined);
      } else {
        await api.setupAdmin(username.trim(), password);
      }
      onSuccess();
    } catch (err) {
      const e2 = err as Error & { totpRequired?: boolean };
      if (e2?.totpRequired) {
        setTotpRequired(true);
      }
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen m3-canvas flex flex-col justify-between p-6">
      <div className="flex items-center justify-between max-w-5xl w-full mx-auto gap-3">
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-2xl flex items-center justify-center font-bold text-sm shadow-sm"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <Sparkles className="w-4 h-4" />
          </div>
          <span className="text-base font-bold tracking-tight">Parallax</span>
        </div>

        <div className="flex items-center gap-2">
          <div
            className="inline-flex p-0.5 rounded-full"
            style={{ background: 'var(--md-surface-container)' }}
          >
            {(['de', 'en'] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setLocale(lang)}
                className="px-2.5 py-1 rounded-full text-[11px] font-mono font-bold uppercase cursor-pointer transition-all"
                style={
                  locale === lang
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-on-surface-variant)' }
                }
              >
                {lang}
              </button>
            ))}
          </div>

          <div
            className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-full border"
            style={{
              background: 'var(--md-surface-card)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            {AMBIENT_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeAmbient(opt.id)}
                title={opt.label}
                className="w-4 h-4 rounded-full cursor-pointer transition-transform duration-200"
                style={{
                  backgroundColor: opt.swatch,
                  transform: ambient === opt.id ? 'scale(1.22)' : 'scale(1)',
                  outline: ambient === opt.id ? '2px solid var(--md-on-surface)' : 'none',
                  outlineOffset: '2px',
                }}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            className="m3-btn-tonal p-2.5"
            title={theme === 'dark' ? t('common.lightMode') : t('common.darkMode')}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      <div className="w-full max-w-md mx-auto my-auto py-8 m3-enter">
        <div className="m3-card p-8" style={{ borderRadius: '30px' }}>
          <div className="mb-6">
            <span
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold mb-3"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              {initialized ? t('auth.controlPlane') : t('auth.firstRun')}
            </span>
            <h1 className="text-3xl m3-display">
              {initialized ? t('auth.welcomeBack') : t('auth.setupTitle')}
            </h1>
            <p className="text-sm mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
              {initialized ? t('auth.loginSubtitle') : t('auth.setupSubtitle')}
            </p>
          </div>

          {!initialized && (
            <div
              className="mb-5 rounded-2xl px-4 py-3 text-xs flex items-start gap-2.5"
              style={{
                background: 'var(--md-secondary-container)',
                color: 'var(--md-on-secondary-container)',
              }}
            >
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{t('auth.argonNotice')}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                className="block text-xs font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('auth.username')}
              </label>
              <input
                type="text"
                required
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="m3-input w-full px-4 py-2.5 text-sm font-mono"
              />
            </div>

            <div>
              <label
                className="block text-xs font-semibold mb-1.5 pl-1"
                style={{ color: 'var(--md-on-surface-variant)' }}
              >
                {t('auth.password')}
              </label>
              <input
                type="password"
                required
                minLength={initialized ? 1 : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={initialized ? '••••••••' : t('auth.passwordHint')}
                className="m3-input w-full px-4 py-2.5 text-sm font-mono"
              />
            </div>

            {!initialized && (
              <div>
                <label
                  className="block text-xs font-semibold mb-1.5 pl-1"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  {t('auth.confirmPassword')}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder={t('auth.repeatPassword')}
                  className="m3-input w-full px-4 py-2.5 text-sm font-mono"
                />
              </div>
            )}

            {initialized && totpRequired && (
              <div className="m3-pop">
                <label
                  className="block text-xs font-semibold mb-1.5 pl-1"
                  style={{ color: 'var(--md-on-surface-variant)' }}
                >
                  2FA Authenticator Code (6 digits)
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  autoFocus
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                  className="m3-input w-full px-4 py-2.5 text-center text-lg tracking-[0.35em] font-mono"
                />
              </div>
            )}

            {error && (
              <div
                className="rounded-2xl px-4 py-2.5 text-xs font-medium"
                style={{
                  background: 'var(--md-offline-container)',
                  color: 'var(--md-offline)',
                }}
              >
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="m3-btn-filled w-full py-3 text-sm inline-flex items-center justify-center gap-2 mt-2"
            >
              <span>
                {loading
                  ? t('auth.signingIn')
                  : initialized
                    ? t('auth.signIn')
                    : t('auth.createAdmin')}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>
        </div>
      </div>

      <div className="text-center text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
        {t('auth.footer')}
      </div>
    </div>
  );
}
