export type ThemeMode = 'light' | 'dark';
export type AmbientColor = 'indigo' | 'teal' | 'amber' | 'rose' | 'emerald';

export interface AmbientOption {
  id: AmbientColor;
  label: string;
  swatch: string;
}

export const AMBIENT_OPTIONS: AmbientOption[] = [
  { id: 'indigo', label: 'Iris', swatch: '#5b5bd6' },
  { id: 'teal', label: 'Lagoon', swatch: '#0d9488' },
  { id: 'amber', label: 'Terracotta', swatch: '#d97706' },
  { id: 'rose', label: 'Berry', swatch: '#e11d48' },
  { id: 'emerald', label: 'Sage', swatch: '#16a34a' },
];

const THEME_STORAGE_KEY = 'parallax.theme';
const AMBIENT_STORAGE_KEY = 'parallax.ambient';

export function loadInitialTheme(): ThemeMode {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function loadInitialAmbient(): AmbientColor {
  const saved = localStorage.getItem(AMBIENT_STORAGE_KEY);
  if (saved && AMBIENT_OPTIONS.some((o) => o.id === saved)) {
    return saved as AmbientColor;
  }
  return 'indigo';
}

export function applyTheme(mode: ThemeMode, ambient: AmbientColor) {
  document.documentElement.dataset.theme = mode;
  document.documentElement.dataset.ambient = ambient;
  localStorage.setItem(THEME_STORAGE_KEY, mode);
  localStorage.setItem(AMBIENT_STORAGE_KEY, ambient);
}
