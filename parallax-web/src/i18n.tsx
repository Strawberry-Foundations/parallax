import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

export type Locale = 'de' | 'en';

const LOCALE_STORAGE_KEY = 'parallax.locale';

const translations = {
  de: {
    // Common
    'common.loading': 'Parallax wird geladen…',
    'common.refresh': 'Aktualisieren',
    'common.cancel': 'Abbrechen',
    'common.save': 'Speichern',
    'common.close': 'Schließen',
    'common.delete': 'Löschen',
    'common.edit': 'Bearbeiten',
    'common.copy': 'Kopieren',
    'common.copied': 'Kopiert',
    'common.online': 'Online',
    'common.offline': 'Offline',
    'common.all': 'Alle',
    'common.active': 'Aktiv',
    'common.disabled': 'Gesperrt',
    'common.never': 'nie',
    'common.you': 'Du',
    'common.search': 'Suchen',
    'common.quickJump': 'Schnellsuche',
    'common.signOut': 'Abmelden',
    'common.lightMode': 'Heller Modus',
    'common.darkMode': 'Dunkler Modus',
    'common.ambientSeed': 'Ambient-Farbe',

    // Navigation
    'nav.workspace': 'Steuerung',
    'nav.fleet': 'Geräte',
    'nav.dashboard': 'Übersicht',
    'nav.netdev': 'Netzwerkgeräte',
    'nav.alerts': 'Alerts & Webhooks',
    'nav.tunnels': 'Tunnel & Ports',
    'nav.updates': 'Agent-Updates',
    'nav.scripts': 'Bulk-Skripte',
    'nav.replays': 'Aufzeichnungen',
    'nav.users': 'Benutzer & Rollen',
    'nav.security': 'Sicherheit & Zugang',
    'nav.nodeOverview': 'Übersicht',
    'nav.nodeTerminal': 'Terminal',
    'nav.nodeProcesses': 'Prozesse & Services',
    'nav.nodeFiles': 'Dateien',
    'nav.allSites': 'Alle Standorte',
    'nav.ungrouped': 'Ohne Gruppe',
    'nav.manageGroups': 'Gruppen verwalten',
    'nav.searchFleet': 'Geräte filtern…',
    'nav.noNodes': 'Keine passenden Geräte.',
    'nav.onlineCount': 'online',

    // Auth
    'auth.controlPlane': 'Control Plane',
    'auth.firstRun': 'Ersteinrichtung',
    'auth.welcomeBack': 'Willkommen zurück',
    'auth.setupTitle': 'Parallax einrichten',
    'auth.loginSubtitle': 'Melde dich an, um Geräte, Terminals und Tunnel zu verwalten.',
    'auth.setupSubtitle': 'Erstelle das erste Administrator-Konto für diese Instanz.',
    'auth.argonNotice': 'Passwörter werden lokal mit Argon2id gehasht. Sitzungen nutzen HttpOnly-Cookies.',
    'auth.username': 'Benutzername',
    'auth.password': 'Passwort',
    'auth.passwordHint': 'Mindestens 8 Zeichen',
    'auth.confirmPassword': 'Passwort bestätigen',
    'auth.repeatPassword': 'Passwort wiederholen',
    'auth.mismatch': 'Die Passwörter stimmen nicht überein.',
    'auth.signingIn': 'Anmeldung läuft…',
    'auth.signIn': 'Anmelden',
    'auth.createAdmin': 'Administrator anlegen',
    'auth.footer': 'Parallax · Remote Monitoring, Terminals & Tunnel',

    // Dashboard / Landing Page
    'dash.badge': 'Fleet Control Plane',
    'dash.greeting': 'Hallo',
    'dash.subtitle': 'Zentrale Übersicht über verbundene Hosts, Live-Telemetrie und letzte Aktivitäten.',
    'dash.addNode': 'Gerät hinzufügen',
    'dash.runScript': 'Bulk-Skript',
    'dash.kpiOnline': 'Aktive Geräte',
    'dash.kpiAvgCpu': 'Ø CPU-Auslastung',
    'dash.kpiTotalRam': 'Flotten-RAM',
    'dash.kpiRecordings': 'Aufzeichnungen',
    'dash.fleetTitle': 'Verbundene Geräte',
    'dash.fleetEmptyTitle': 'Noch keine Geräte registriert',
    'dash.fleetEmptyDesc': 'Erstelle unter Sicherheit & Zugang ein Enrollment-Token, um deinen ersten Host per One-Liner zu verbinden.',
    'dash.openNode': 'Öffnen',
    'dash.recentActivity': 'Letzte Aktivitäten',
    'dash.recentReplays': 'Letzte Terminal-Sessions',
    'dash.noActivity': 'Noch keine Aktivitäten protokolliert.',
    'dash.noReplays': 'Noch keine Terminal-Aufzeichnungen vorhanden.',

    // Node Overview
    'node.openTerminal': 'Terminal öffnen',
    'node.files': 'Dateien',
    'node.cpuLoad': 'CPU-Auslastung',
    'node.memory': 'Arbeitsspeicher',
    'node.storage': 'Speicherplatz',
    'node.loadUptime': 'Load & Uptime',
    'node.of': 'von',
    'node.tunnelsTitle': 'Ephemere Port-Tunnel',
    'node.copyCliCmd': 'CLI-Befehl kopieren',
    'node.tagsTitle': 'Geräte-Tags',
    'node.saveTags': 'Tags speichern',
    'node.tagsUpdated': 'Geräte-Tags aktualisiert.',
    'node.deleteConfirm': 'Gerät wirklich aus Parallax entfernen?',

    // Terminal
    'term.noNode': 'Kein Gerät ausgewählt',
    'term.connect': 'Verbinden',
    'term.reconnect': 'Neu verbinden',
    'term.disconnect': 'Trennen',
    'term.clear': 'Terminal leeren',
    'term.connected': 'verbunden',
    'term.connecting': 'verbinde…',
    'term.disconnected': 'getrennt',

    // Recordings
    'rec.title': 'Session-Aufzeichnungen',
    'rec.subtitle': 'Time-Travel-Wiedergabe aller Zstandard-komprimierten Asciicast-v2-Sessions.',
    'rec.closePlayer': 'Player schließen',
    'rec.colSession': 'Session',
    'rec.colNode': 'Gerät',
    'rec.colOperator': 'Benutzer',
    'rec.colStarted': 'Gestartet',
    'rec.colEnded': 'Beendet',
    'rec.colReplay': 'Wiedergabe',
    'rec.play': 'Abspielen',
    'rec.empty': 'Noch keine Aufzeichnungen vorhanden. Starte eine Terminal-Session zur automatischen Aufnahme.',

    // Scripts
    'scripts.title': 'Bulk-Skripte',
    'scripts.subtitle': 'Befehle parallel auf mehreren Online-Geräten ausführen und Ergebnisse speichern.',
    'scripts.targetFleet': 'Ziel-Geräte',
    'scripts.selected': 'ausgewählt',
    'scripts.noOnline': 'Keine Online-Geräte verfügbar.',
    'scripts.placeholder': 'Shell-Befehl eingeben…',
    'scripts.snippetName': 'Snippet-Name',
    'scripts.snippetDesc': 'Beschreibung',
    'scripts.saveSnippet': 'Speichern',
    'scripts.run': 'Ausführen',
    'scripts.running': 'Wird ausgeführt…',
    'scripts.savedSnippets': 'Gespeicherte Snippets',
    'scripts.noSnippets': 'Noch keine Snippets gespeichert.',
    'scripts.history': 'Ausführungsverlauf',
    'scripts.colNode': 'Gerät',
    'scripts.colCommand': 'Befehl',
    'scripts.colExit': 'Exit',
    'scripts.colOutput': 'Ausgabe',

    // Files
    'files.title': 'Dateimanager',
    'files.subtitle': 'Dateien direkt über einen dedizierten Yamux-Stream durchsuchen, hoch- und herunterladen.',
    'files.list': 'Auflisten',
    'files.upload': 'Hochladen',
    'files.download': 'Laden',
    'files.colName': 'Name',
    'files.colSize': 'Größe',
    'files.colModified': 'Geändert',
    'files.colAction': 'Aktion',
    'files.empty': 'Verzeichnis ist leer.',
    'files.selectNode': 'Wähle ein Online-Gerät aus, um Dateien zu verwalten.',

    // Users & Roles
    'users.badge': 'Identität & Zugriffskontrolle',
    'users.title': 'Benutzer & Rollen',
    'users.subtitle': 'Feingranulare Rollenverteilung, Tag-basierte Geräte-Scopes und Live-Sitzungsverwaltung.',
    'users.newUser': 'Neuer Benutzer',
    'users.closeForm': 'Formular schließen',
    'users.createTitle': 'Neues Konto anlegen',
    'users.displayName': 'Anzeigename',
    'users.role': 'Rolle',
    'users.tagScope': 'Tag-Scope (leer = alle)',
    'users.createBtn': 'Konto erstellen',
    'users.directory': 'Benutzerverzeichnis',
    'users.accounts': 'Konten',
    'users.allNodes': 'Alle Geräte',
    'users.sessions': 'Sitzungen',
    'users.session': 'Sitzung',
    'users.lastLogin': 'Letzter Login',
    'users.matrixTitle': 'Rollen- & Berechtigungsmatrix',
    'users.matrixSubtitle': 'Kombiniere Rollen mit Tag-Scopes, um Teams sauber voneinander zu trennen.',
    'users.editTitle': 'Bearbeiten',
    'users.editSubtitle': 'Rolle, Tag-Scope, Kontostatus oder Passwort aktualisieren.',
    'users.resetPassword': 'Passwort zurücksetzen (optional)',
    'users.resetPasswordHint': 'Leer lassen, um aktuelles Passwort zu behalten',
    'users.disableAccount': 'Konto sperren',
    'users.disableDesc': 'Blockiert neue Logins und beendet alle aktiven Sitzungen sofort.',
    'users.saveChanges': 'Änderungen speichern',
    'users.revokeSessions': 'Alle aktiven Sitzungen beenden',

    // Security & Admin
    'sec.title': 'Sicherheit & Zugang',
    'sec.subtitle': 'Enrollment-Tokens, CLI-API-Keys und unveränderliches Sicherheits-Audit-Log.',
    'sec.tabTokens': 'Enrollment-Tokens',
    'sec.tabApiKeys': 'CLI-API-Keys',
    'sec.tabAudit': 'Audit-Log',
    'sec.defaultTags': 'Standard-Tags',
    'sec.maxUses': 'Max. Nutzungen',
    'sec.generateToken': 'Token erzeugen',
    'sec.installScript': 'Install-Befehl',
    'sec.keyName': 'Key-Name',
    'sec.roleScope': 'Rollen-Scope',
    'sec.createKey': 'API-Key erstellen',
    'sec.newKeyNotice': 'Neuer API-Key erstellt (wird nur einmal angezeigt):',
    'sec.colTime': 'Zeit',
    'sec.colActor': 'Akteur',
    'sec.colAction': 'Aktion',
    'sec.colTarget': 'Ziel',
    'sec.colDetails': 'Details',

    // Command Palette
    'cmdk.placeholder': 'Zu Gerät oder Bereich springen…',
    'cmdk.noMatches': 'Keine passenden Treffer.',
    'cmdk.catView': 'Bereich',
    'cmdk.catNode': 'Gerät',
    'cmdk.catAction': 'Aktion',
    'cmdk.catGroup': 'Gruppe / Site',
  },
  en: {
    // Common
    'common.loading': 'Loading Parallax…',
    'common.refresh': 'Refresh',
    'common.cancel': 'Cancel',
    'common.save': 'Save',
    'common.close': 'Close',
    'common.delete': 'Delete',
    'common.edit': 'Edit',
    'common.copy': 'Copy',
    'common.copied': 'Copied',
    'common.online': 'Online',
    'common.offline': 'Offline',
    'common.all': 'All',
    'common.active': 'Active',
    'common.disabled': 'Disabled',
    'common.never': 'never',
    'common.you': 'You',
    'common.search': 'Search',
    'common.quickJump': 'Quick jump',
    'common.signOut': 'Sign out',
    'common.lightMode': 'Light mode',
    'common.darkMode': 'Dark mode',
    'common.ambientSeed': 'Ambient color',

    // Navigation
    'nav.workspace': 'Control Plane',
    'nav.fleet': 'Devices',
    'nav.dashboard': 'Dashboard',
    'nav.netdev': 'Network Devices',
    'nav.alerts': 'Alerts & Webhooks',
    'nav.tunnels': 'Tunnels & Ports',
    'nav.updates': 'Agent Updates',
    'nav.scripts': 'Bulk Scripts',
    'nav.replays': 'Replays',
    'nav.users': 'Users & Roles',
    'nav.security': 'Security & Access',
    'nav.nodeOverview': 'Overview',
    'nav.nodeTerminal': 'Terminal',
    'nav.nodeProcesses': 'Processes & Services',
    'nav.nodeFiles': 'Files',
    'nav.allSites': 'All Sites',
    'nav.ungrouped': 'Ungrouped',
    'nav.manageGroups': 'Manage groups',
    'nav.searchFleet': 'Filter devices…',
    'nav.noNodes': 'No matching devices.',
    'nav.onlineCount': 'online',

    // Auth
    'auth.controlPlane': 'Control Plane',
    'auth.firstRun': 'First-Run Setup',
    'auth.welcomeBack': 'Welcome back',
    'auth.setupTitle': 'Set up Parallax',
    'auth.loginSubtitle': 'Sign in to manage your devices, terminals, and tunnels.',
    'auth.setupSubtitle': 'Create the initial administrator account for this instance.',
    'auth.argonNotice': 'Passwords are hashed locally with Argon2id. Sessions use HttpOnly cookies.',
    'auth.username': 'Username',
    'auth.password': 'Password',
    'auth.passwordHint': 'At least 8 characters',
    'auth.confirmPassword': 'Confirm password',
    'auth.repeatPassword': 'Repeat password',
    'auth.mismatch': 'Passwords do not match.',
    'auth.signingIn': 'Signing in…',
    'auth.signIn': 'Sign in',
    'auth.createAdmin': 'Create administrator',
    'auth.footer': 'Parallax · Remote Monitoring, Terminals & Tunnels',

    // Dashboard / Landing Page
    'dash.badge': 'Fleet Control Plane',
    'dash.greeting': 'Welcome back',
    'dash.subtitle': 'Central overview of connected hosts, live telemetry, and recent activity.',
    'dash.addNode': 'Enroll device',
    'dash.runScript': 'Bulk script',
    'dash.kpiOnline': 'Online Devices',
    'dash.kpiAvgCpu': 'Avg CPU Load',
    'dash.kpiTotalRam': 'Fleet Memory',
    'dash.kpiRecordings': 'Recordings',
    'dash.fleetTitle': 'Connected Devices',
    'dash.fleetEmptyTitle': 'No devices enrolled yet',
    'dash.fleetEmptyDesc': 'Create an enrollment token in Security & Access to connect your first host with a single command.',
    'dash.openNode': 'Inspect',
    'dash.recentActivity': 'Recent Activity',
    'dash.recentReplays': 'Recent Terminal Sessions',
    'dash.noActivity': 'No activity logged yet.',
    'dash.noReplays': 'No terminal recordings yet.',

    // Node Overview
    'node.openTerminal': 'Open Terminal',
    'node.files': 'Files',
    'node.cpuLoad': 'CPU Load',
    'node.memory': 'Memory',
    'node.storage': 'Storage',
    'node.loadUptime': 'Load & Uptime',
    'node.of': 'of',
    'node.tunnelsTitle': 'Ephemeral Port Tunnels',
    'node.copyCliCmd': 'Copy CLI Command',
    'node.tagsTitle': 'Device Tags',
    'node.saveTags': 'Save tags',
    'node.tagsUpdated': 'Device tags updated.',
    'node.deleteConfirm': 'Remove this device from Parallax?',

    // Terminal
    'term.noNode': 'No device selected',
    'term.connect': 'Connect',
    'term.reconnect': 'Reconnect',
    'term.disconnect': 'Disconnect',
    'term.clear': 'Clear terminal',
    'term.connected': 'connected',
    'term.connecting': 'connecting…',
    'term.disconnected': 'disconnected',

    // Recordings
    'rec.title': 'Session Replays',
    'rec.subtitle': 'Time-travel playback for Zstandard-compressed Asciicast v2 recordings.',
    'rec.closePlayer': 'Close player',
    'rec.colSession': 'Session',
    'rec.colNode': 'Device',
    'rec.colOperator': 'Operator',
    'rec.colStarted': 'Started',
    'rec.colEnded': 'Ended',
    'rec.colReplay': 'Replay',
    'rec.play': 'Play',
    'rec.empty': 'No recordings yet. Start a live terminal session to record automatically.',

    // Scripts
    'scripts.title': 'Bulk Scripts',
    'scripts.subtitle': 'Execute shell commands across multiple online hosts in parallel.',
    'scripts.targetFleet': 'Target Devices',
    'scripts.selected': 'selected',
    'scripts.noOnline': 'No online devices available.',
    'scripts.placeholder': 'Enter shell command…',
    'scripts.snippetName': 'Snippet name',
    'scripts.snippetDesc': 'Description',
    'scripts.saveSnippet': 'Save',
    'scripts.run': 'Run command',
    'scripts.running': 'Executing…',
    'scripts.savedSnippets': 'Saved Snippets',
    'scripts.noSnippets': 'No snippets saved yet.',
    'scripts.history': 'Execution History',
    'scripts.colNode': 'Device',
    'scripts.colCommand': 'Command',
    'scripts.colExit': 'Exit',
    'scripts.colOutput': 'Output',

    // Files
    'files.title': 'File Manager',
    'files.subtitle': 'Browse, download, and upload files over a dedicated multiplexed Yamux stream.',
    'files.list': 'List',
    'files.upload': 'Upload',
    'files.download': 'Download',
    'files.colName': 'Name',
    'files.colSize': 'Size',
    'files.colModified': 'Modified',
    'files.colAction': 'Action',
    'files.empty': 'Empty directory.',
    'files.selectNode': 'Select an online device to browse files.',

    // Users & Roles
    'users.badge': 'Identity & Access Control',
    'users.title': 'Users & Roles',
    'users.subtitle': 'Granular role-based access control, tag-scoped device visibility, and live session management.',
    'users.newUser': 'New User',
    'users.closeForm': 'Close Form',
    'users.createTitle': 'Create New Account',
    'users.displayName': 'Display Name',
    'users.role': 'Role',
    'users.tagScope': 'Tag Scope (empty = all)',
    'users.createBtn': 'Create Account',
    'users.directory': 'Directory',
    'users.accounts': 'accounts',
    'users.allNodes': 'All devices',
    'users.sessions': 'sessions',
    'users.session': 'session',
    'users.lastLogin': 'Last login',
    'users.matrixTitle': 'Role Permissions Matrix',
    'users.matrixSubtitle': 'Combine roles with tag scopes to cleanly isolate teams.',
    'users.editTitle': 'Edit',
    'users.editSubtitle': 'Update role, tag scope, account status, or reset password.',
    'users.resetPassword': 'Reset Password (optional)',
    'users.resetPasswordHint': 'Leave blank to keep current password',
    'users.disableAccount': 'Disable account',
    'users.disableDesc': 'Blocks new logins and immediately revokes all active sessions.',
    'users.saveChanges': 'Save Changes',
    'users.revokeSessions': 'Revoke all active sessions',

    // Security & Admin
    'sec.title': 'Security & Access',
    'sec.subtitle': 'Enrollment tokens, CLI API keys, and immutable security audit log.',
    'sec.tabTokens': 'Enrollment Tokens',
    'sec.tabApiKeys': 'CLI API Keys',
    'sec.tabAudit': 'Audit Log',
    'sec.defaultTags': 'Default tags',
    'sec.maxUses': 'Max uses',
    'sec.generateToken': 'Generate token',
    'sec.installScript': 'Install script',
    'sec.keyName': 'Key name',
    'sec.roleScope': 'Role scope',
    'sec.createKey': 'Create API key',
    'sec.newKeyNotice': 'New API key created (shown only once):',
    'sec.colTime': 'Time',
    'sec.colActor': 'Actor',
    'sec.colAction': 'Action',
    'sec.colTarget': 'Target',
    'sec.colDetails': 'Details',

    // Command Palette
    'cmdk.placeholder': 'Jump to any device or section…',
    'cmdk.noMatches': 'No matching commands or devices.',
    'cmdk.catView': 'Section',
    'cmdk.catNode': 'Device',
    'cmdk.catAction': 'Action',
    'cmdk.catGroup': 'Group / Site',
  },
} as const;

export type TranslationKey = keyof typeof translations.de;

function detectInitialLocale(): Locale {
  const saved = localStorage.getItem(LOCALE_STORAGE_KEY);
  if (saved === 'de' || saved === 'en') return saved;
  return navigator.language.toLowerCase().startsWith('de') ? 'de' : 'en';
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TranslationKey) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  }, [locale]);

  const setLocale = (next: Locale) => setLocaleState(next);
  const t = (key: TranslationKey): string => translations[locale][key] ?? key;

  return (
    <I18nContext.Provider value={{ locale, setLocale, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}
