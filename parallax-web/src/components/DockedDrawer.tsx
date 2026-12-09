import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  ChevronDown,
  ChevronUp,
  Columns2,
  Maximize2,
  Minimize2,
  Plus,
  RefreshCw,
  ScrollText,
  Terminal as TerminalIcon,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import type { ThemeMode } from '../theme';
import type { NodeSummary } from '../types';

export interface DrawerSession {
  id: string;
  nodeId: string;
  hostname: string;
  kind: 'terminal' | 'logs';
  initialCommand?: string;
}

const QUICK_SNIPPETS: { label: string; cmd: string }[] = [
  { label: 'docker ps', cmd: 'docker ps\n' },
  { label: 'journalctl -xe', cmd: 'journalctl -xe -n 50 --no-pager\n' },
  { label: 'htop', cmd: 'htop\n' },
  { label: 'df -h', cmd: 'df -h\n' },
  { label: 'free -h', cmd: 'free -h\n' },
  { label: 'ss -tulpn', cmd: 'ss -tulpn\n' },
  { label: 'pacman -Syu', cmd: 'sudo pacman -Syu\n' },
  { label: 'apt update', cmd: 'sudo apt update && sudo apt list --upgradable\n' },
];

function getXtermTheme(theme: ThemeMode) {
  if (theme === 'light') {
    return {
      background: '#faf8ff',
      foreground: '#1b1b24',
      cursor: '#4f46e5',
      selectionBackground: 'rgba(79, 70, 229, 0.2)',
    };
  }
  return {
    background: '#12121a',
    foreground: '#eceaf7',
    cursor: '#a5b4fc',
    selectionBackground: 'rgba(165, 180, 252, 0.25)',
  };
}

interface DrawerTerminalInstanceProps {
  session: DrawerSession;
  theme: ThemeMode;
  visible: boolean;
  height: number;
  onRegisterSender: (id: string, fn: ((data: string) => void) | null) => void;
}

function DrawerTerminalInstance({
  session,
  theme,
  visible,
  height,
  onRegisterSender,
}: DrawerTerminalInstanceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const keepaliveRef = useRef<number | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 12.5,
      scrollback: 4000,
      theme: getXtermTheme(theme),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    fit.fit();

    term.onData((data) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(new TextEncoder().encode(data));
      }
    });

    const cols = term.cols || 100;
    const rows = term.rows || 18;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws/client/terminal/${session.nodeId}?cols=${cols}&rows=${rows}`;

    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      setStatus('connected');
      term.focus();
      if (session.initialCommand) {
        window.setTimeout(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(new TextEncoder().encode(`${session.initialCommand}\n`));
          }
        }, 350);
      }
      keepaliveRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        term.write(new Uint8Array(ev.data));
      } else {
        term.write(String(ev.data));
      }
    };
    ws.onclose = () => {
      if (keepaliveRef.current) window.clearInterval(keepaliveRef.current);
      setStatus('disconnected');
    };
    ws.onerror = () => setStatus('disconnected');

    wsRef.current = ws;
    termRef.current = term;
    fitRef.current = fit;

    onRegisterSender(session.id, (cmd: string) => {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(new TextEncoder().encode(cmd));
        termRef.current?.focus();
      }
    });

    const onResize = () => {
      fit.fit();
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      onRegisterSender(session.id, null);
      if (keepaliveRef.current) window.clearInterval(keepaliveRef.current);
      ws.close();
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = getXtermTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (visible && fitRef.current && termRef.current) {
      window.setTimeout(() => {
        fitRef.current?.fit();
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && termRef.current) {
          wsRef.current.send(
            JSON.stringify({
              type: 'resize',
              cols: termRef.current.cols,
              rows: termRef.current.rows,
            })
          );
        }
      }, 30);
    }
  }, [visible, height]);

  return (
    <div className={`flex-col flex-1 min-w-0 min-h-0 ${visible ? 'flex' : 'hidden'}`}>
      <div
        className="px-3 py-1 flex items-center justify-between text-[10px] font-mono border-b"
        style={{
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface-muted)',
        }}
      >
        <span className="font-bold">{session.hostname}</span>
        <span
          style={{
            color:
              status === 'connected'
                ? 'var(--md-online)'
                : status === 'connecting'
                  ? 'var(--md-warn)'
                  : 'var(--md-offline)',
          }}
        >
          ● {status}
        </span>
      </div>
      <div
        ref={containerRef}
        className="flex-1 min-h-0 p-2 overflow-hidden"
        style={{ background: theme === 'light' ? '#faf8ff' : '#12121a' }}
      />
    </div>
  );
}

function DrawerLogsInstance({ session, visible }: { session: DrawerSession; visible: boolean }) {
  const [lines, setLines] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await api.fetchNodeLogs(session.nodeId, 150);
      setLines(res.lines);
    } catch {
      setLines(['Fehler beim Laden der Agent-Logs.']);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const id = window.setInterval(load, 5000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.nodeId]);

  return (
    <div className={`flex-col flex-1 min-w-0 min-h-0 ${visible ? 'flex' : 'hidden'}`}>
      <div
        className="px-3 py-1 flex items-center justify-between text-[10px] font-mono border-b"
        style={{ borderColor: 'var(--md-outline-variant)' }}
      >
        <span className="font-bold">{session.hostname} · Live-Logs (5s)</span>
        <button onClick={load} disabled={loading} className="cursor-pointer opacity-75 hover:opacity-100">
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      <pre
        className="flex-1 overflow-y-auto p-3 text-[11px] font-mono whitespace-pre-wrap break-all"
        style={{ background: 'var(--md-surface-low)', color: 'var(--md-on-surface-variant)' }}
      >
        {lines.join('\n') || 'Keine Logs vorhanden.'}
      </pre>
    </div>
  );
}

interface DockedDrawerProps {
  sessions: DrawerSession[];
  activeId: string | null;
  secondaryId: string | null;
  collapsed: boolean;
  nodes: NodeSummary[];
  theme: ThemeMode;
  onSelectActive: (id: string) => void;
  onSelectSecondary: (id: string | null) => void;
  onAddSession: (node: NodeSummary, kind: 'terminal' | 'logs') => void;
  onCloseSession: (id: string) => void;
  onToggleCollapse: () => void;
  onCloseAll: () => void;
}

export function DockedDrawer({
  sessions,
  activeId,
  secondaryId,
  collapsed,
  nodes,
  theme,
  onSelectActive,
  onSelectSecondary,
  onAddSession,
  onCloseSession,
  onToggleCollapse,
  onCloseAll,
}: DockedDrawerProps) {
  const [height, setHeight] = useState(310);
  const [maximized, setMaximized] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const sendersRef = useRef<Map<string, (data: string) => void>>(new Map());

  if (sessions.length === 0) return null;

  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const effectiveHeight = maximized ? 540 : height;

  function registerSender(id: string, fn: ((data: string) => void) | null) {
    if (fn) sendersRef.current.set(id, fn);
    else sendersRef.current.delete(id);
  }

  function sendSnippet(cmd: string) {
    if (!activeId) return;
    const sender = sendersRef.current.get(activeId);
    if (sender) sender(cmd);
  }

  function toggleSplit() {
    if (secondaryId) {
      onSelectSecondary(null);
    } else {
      const other = sessions.find((s) => s.id !== activeId);
      if (other) onSelectSecondary(other.id);
    }
  }

  return (
    <div
      className="shrink-0 rounded-[24px] border overflow-hidden flex flex-col transition-all duration-200"
      style={{
        height: collapsed ? 42 : effectiveHeight,
        background: 'var(--md-surface-card)',
        borderColor: 'var(--md-outline-variant)',
        boxShadow: 'var(--md-elev-2)',
      }}
    >
      {/* Top Tab Bar */}
      <div
        className="px-3 py-1.5 flex items-center justify-between gap-2 border-b shrink-0"
        style={{
          background: 'var(--md-surface-low)',
          borderColor: 'var(--md-outline-variant)',
        }}
      >
        <div className="flex items-center gap-1.5 overflow-x-auto min-w-0">
          {sessions.map((s) => {
            const isPrimary = s.id === activeId;
            const isSecondary = s.id === secondaryId;
            return (
              <div
                key={s.id}
                className="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-full text-[11px] font-mono font-semibold shrink-0 transition-all"
                style={
                  isPrimary
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : isSecondary
                      ? {
                          background: 'var(--md-tertiary-container)',
                          color: 'var(--md-on-tertiary-container)',
                        }
                      : {
                          background: 'var(--md-surface-container)',
                          color: 'var(--md-on-surface-variant)',
                        }
                }
              >
                <button
                  onClick={() => {
                    onSelectActive(s.id);
                    if (collapsed) onToggleCollapse();
                  }}
                  className="inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {s.kind === 'terminal' ? (
                    <TerminalIcon className="w-3 h-3" />
                  ) : (
                    <ScrollText className="w-3 h-3" />
                  )}
                  <span>{s.hostname}</span>
                  {isSecondary && <span className="text-[9px] opacity-75">(Split)</span>}
                </button>
                <button
                  onClick={() => onCloseSession(s.id)}
                  className="p-0.5 rounded-full hover:bg-black/15 cursor-pointer"
                  title="Session schließen"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          {/* Add new session picker */}
          <div className="relative">
            <button
              onClick={() => setPickerOpen((o) => !o)}
              className="m3-btn-tonal p-1.5"
              title="Weiteres Terminal / Log im Drawer öffnen"
            >
              <Plus className="w-3 h-3" />
            </button>
            {pickerOpen && (
              <div
                className="absolute left-0 bottom-full mb-2 w-56 rounded-2xl border p-1.5 z-50 space-y-0.5 m3-pop"
                style={{
                  background: 'var(--md-surface-card)',
                  borderColor: 'var(--md-outline-variant)',
                  boxShadow: 'var(--md-elev-2)',
                }}
              >
                <div
                  className="px-2.5 py-1 text-[10px] font-bold uppercase"
                  style={{ color: 'var(--md-on-surface-muted)' }}
                >
                  Session hinzufügen
                </div>
                {onlineNodes.length === 0 ? (
                  <div className="px-2.5 py-2 text-xs opacity-60">Keine Online-Geräte</div>
                ) : (
                  onlineNodes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-center justify-between gap-1 px-2 py-1 rounded-xl hover:bg-[var(--md-surface-low)] text-xs font-mono"
                    >
                      <span className="truncate">{n.hostname}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() => {
                            onAddSession(n, 'terminal');
                            setPickerOpen(false);
                          }}
                          className="m3-btn-filled px-2 py-0.5 text-[10px]"
                        >
                          Shell
                        </button>
                        <button
                          onClick={() => {
                            onAddSession(n, 'logs');
                            setPickerOpen(false);
                          }}
                          className="m3-btn-tonal px-2 py-0.5 text-[10px]"
                        >
                          Logs
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* Drawer Controls */}
        <div className="flex items-center gap-1 shrink-0">
          {sessions.length >= 2 && !collapsed && (
            <button
              onClick={toggleSplit}
              className="px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              style={
                secondaryId
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : {
                      background: 'var(--md-surface-container)',
                      color: 'var(--md-on-surface-variant)',
                    }
              }
              title="Zwei Sessions nebeneinander anzeigen (Split-Screen)"
            >
              <Columns2 className="w-3 h-3" />
              Split
            </button>
          )}
          {!collapsed && (
            <button
              onClick={() => {
                setMaximized((m) => !m);
                setHeight((h) => (h === 310 ? 310 : 310));
              }}
              className="m3-btn-tonal p-1.5"
              title={maximized ? 'Normale Höhe' : 'Vergrößern'}
            >
              {maximized ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
            </button>
          )}
          <button
            onClick={onToggleCollapse}
            className="m3-btn-tonal p-1.5"
            title={collapsed ? 'Drawer ausklappen' : 'Drawer einklappen'}
          >
            {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
          <button onClick={onCloseAll} className="m3-btn-tonal p-1.5" title="Alle Sessions schließen">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Quick-Snippet Bar */}
      {!collapsed && (
        <div
          className="px-3 py-1 flex items-center gap-1.5 overflow-x-auto border-b shrink-0"
          style={{
            background: 'var(--md-surface)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          <span
            className="inline-flex items-center gap-1 text-[10px] font-bold uppercase shrink-0 mr-1"
            style={{ color: 'var(--md-primary)' }}
          >
            <Zap className="w-3 h-3" />
            Snippets:
          </span>
          {QUICK_SNIPPETS.map((snip) => (
            <button
              key={snip.label}
              onClick={() => sendSnippet(snip.cmd)}
              className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold shrink-0 cursor-pointer transition-colors hover:bg-[var(--md-primary-container)]"
              style={{
                background: 'var(--md-surface-container)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              {snip.label}
            </button>
          ))}
        </div>
      )}

      {/* Session Panes (Single or Side-by-Side Split) */}
      {!collapsed && (
        <div
          className={`flex-1 min-h-0 flex divide-x ${secondaryId ? 'flex-row' : ''}`}
          style={{ borderColor: 'var(--md-outline-variant)' }}
        >
          {sessions.map((s) => {
            const visible = s.id === activeId || (secondaryId !== null && s.id === secondaryId);
            return s.kind === 'terminal' ? (
              <DrawerTerminalInstance
                key={s.id}
                session={s}
                theme={theme}
                visible={visible}
                height={effectiveHeight}
                onRegisterSender={registerSender}
              />
            ) : (
              <DrawerLogsInstance key={s.id} session={s} visible={visible} />
            );
          })}
        </div>
      )}
    </div>
  );
}
