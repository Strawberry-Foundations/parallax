import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import {
  Columns2,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatBytes, formatNetRate } from '../api';
import { useI18n } from '../i18n';
import type { ThemeMode } from '../theme';
import type { NodeSummary, TelemetryPayload } from '../types';
import { Sparkline } from './Sparkline';

interface TerminalViewProps {
  node: NodeSummary | null;
  theme: ThemeMode;
  history?: TelemetryPayload[];
}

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

interface TerminalPaneProps {
  node: NodeSummary | null;
  theme: ThemeMode;
  visible: boolean;
  splitOpen: boolean;
}

function TerminalPane({ node, theme, visible, splitOpen }: TerminalPaneProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const keepaliveRef = useRef<number | null>(null);
  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'connected'>('disconnected');

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      scrollback: 5000,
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

    const onResize = () => {
      fit.fit();
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows })
        );
      }
    };
    window.addEventListener('resize', onResize);

    termRef.current = term;
    fitRef.current = fit;

    return () => {
      window.removeEventListener('resize', onResize);
      if (keepaliveRef.current) window.clearInterval(keepaliveRef.current);
      wsRef.current?.close();
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = getXtermTheme(theme);
    }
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
        termRef.current?.focus();
      }, 40);
    }
  }, [visible, splitOpen]);

  function connect() {
    if (!node || !termRef.current || !fitRef.current) return;
    if (keepaliveRef.current) {
      window.clearInterval(keepaliveRef.current);
      keepaliveRef.current = null;
    }
    wsRef.current?.close();
    termRef.current.reset();
    fitRef.current.fit();

    const cols = termRef.current.cols || 120;
    const rows = termRef.current.rows || 36;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws/client/terminal/${node.id}?cols=${cols}&rows=${rows}`;

    setStatus('connecting');
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      setStatus('connected');
      termRef.current?.focus();
      keepaliveRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20000);
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        termRef.current?.write(new Uint8Array(ev.data));
      } else {
        termRef.current?.write(String(ev.data));
      }
    };
    ws.onclose = (ev) => {
      if (keepaliveRef.current) {
        window.clearInterval(keepaliveRef.current);
        keepaliveRef.current = null;
      }
      if (ev.code !== 1000 && ev.code !== 1005) {
        termRef.current?.write(
          `\r\n\x1b[33m[parallax] WebSocket closed (code ${ev.code}${ev.reason ? `: ${ev.reason}` : ''})\x1b[0m\r\n`
        );
      }
      setStatus('disconnected');
    };
    ws.onerror = () => setStatus('disconnected');
    wsRef.current = ws;
  }

  function disconnect() {
    if (keepaliveRef.current) {
      window.clearInterval(keepaliveRef.current);
      keepaliveRef.current = null;
    }
    wsRef.current?.close();
    setStatus('disconnected');
  }

  useEffect(() => {
    if (node && node.status === 'online') connect();
    else disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.status]);

  return (
    <div className={`flex-col h-full gap-2.5 ${visible ? 'flex' : 'hidden'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2.5">
          {status === 'connected' && (
            <span
              className="inline-flex items-center gap-1.5 text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full"
              style={{
                background: 'var(--md-offline-container)',
                color: 'var(--md-offline)',
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ background: 'var(--md-offline)' }}
              />
              REC
            </span>
          )}
          <span
            className="text-xs font-mono font-medium"
            style={{
              color:
                status === 'connected'
                  ? 'var(--md-online)'
                  : status === 'connecting'
                    ? 'var(--md-warn)'
                    : 'var(--md-on-surface-muted)',
            }}
          >
            {status === 'connected'
              ? t('term.connected')
              : status === 'connecting'
                ? t('term.connecting')
                : t('term.disconnected')}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={connect}
            disabled={!node || node.status !== 'online'}
            className="m3-btn-filled px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
          >
            {status === 'connected' ? (
              <RotateCcw className="w-3.5 h-3.5" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            {status === 'connected' ? t('term.reconnect') : t('term.connect')}
          </button>
          <button
            onClick={disconnect}
            disabled={status === 'disconnected'}
            className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
          >
            <Plug className="w-3.5 h-3.5" />
            {t('term.disconnect')}
          </button>
          <button
            onClick={() => termRef.current?.clear()}
            className="m3-btn-tonal p-1.5"
            title={t('term.clear')}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 min-h-[440px] rounded-[24px] border p-3 overflow-hidden"
        style={{
          borderColor: 'var(--md-outline-variant)',
          background: theme === 'light' ? '#faf8ff' : '#12121a',
          boxShadow: 'var(--md-elev-1)',
        }}
      />
    </div>
  );
}

export function TerminalView({ node, theme, history = [] }: TerminalViewProps) {
  const { t } = useI18n();
  const [tabs, setTabs] = useState<{ id: number; title: string }[]>([
    { id: 1, title: 'Shell 1' },
  ]);
  const [activeTabId, setActiveTabId] = useState(1);
  const [splitOpen, setSplitOpen] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Reset tabs when switching to a different node
  useEffect(() => {
    setTabs([{ id: 1, title: 'Shell 1' }]);
    setActiveTabId(1);
    setLogs([]);
  }, [node?.id]);

  async function refreshLogs() {
    if (!node || node.status !== 'online') return;
    setLoadingLogs(true);
    try {
      const res = await api.fetchNodeLogs(node.id, 80);
      setLogs(res.lines);
    } catch {
      // ignore
    } finally {
      setLoadingLogs(false);
    }
  }

  useEffect(() => {
    if (splitOpen) refreshLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [splitOpen, node?.id]);

  function addTab() {
    const nextId = Math.max(...tabs.map((x) => x.id), 0) + 1;
    setTabs((prev) => [...prev, { id: nextId, title: `Shell ${nextId}` }]);
    setActiveTabId(nextId);
  }

  function closeTab(id: number) {
    if (tabs.length <= 1) return;
    const remaining = tabs.filter((x) => x.id !== id);
    setTabs(remaining);
    if (activeTabId === id) {
      setActiveTabId(remaining[remaining.length - 1].id);
    }
  }

  const cpuSeries = history.map((h) => h.cpu_usage_percent);
  const ramSeries = history.map((h) =>
    h.memory_total_bytes > 0 ? (h.memory_used_bytes / h.memory_total_bytes) * 100 : 0
  );
  const tel = node?.telemetry;

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Multi-Tab & Split-Screen Workspace Header */}
      <div className="m3-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono text-xs font-bold mr-2">
            {node ? node.hostname : t('term.noNode')}
          </span>
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                className="inline-flex items-center rounded-full pl-3 pr-1.5 py-1 text-xs font-semibold gap-1.5 transition-all"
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
                <button
                  onClick={() => setActiveTabId(tab.id)}
                  className="cursor-pointer font-mono"
                >
                  {tab.title}
                </button>
                {tabs.length > 1 && (
                  <button
                    onClick={() => closeTab(tab.id)}
                    className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer"
                    title="Tab schließen"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
          <button
            onClick={addTab}
            disabled={!node || node.status !== 'online' || tabs.length >= 6}
            className="m3-btn-tonal p-1.5"
            title="Neuer Terminal-Tab"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          onClick={() => setSplitOpen((s) => !s)}
          className="px-3.5 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
          style={
            splitOpen
              ? {
                  background: 'var(--md-primary-container)',
                  color: 'var(--md-on-primary-container)',
                }
              : {
                  background: 'var(--md-secondary-container)',
                  color: 'var(--md-on-secondary-container)',
                }
          }
        >
          <Columns2 className="w-3.5 h-3.5" />
          Split-View (Metriken & Logs)
        </button>
      </div>

      {/* Main Workspace Area: Terminal(s) + Optional Live Split Sidepane */}
      <div className={`flex-1 min-h-0 grid gap-3 ${splitOpen ? 'grid-cols-1 lg:grid-cols-3' : 'grid-cols-1'}`}>
        <div className={`flex flex-col min-h-0 ${splitOpen ? 'lg:col-span-2' : ''}`}>
          {tabs.map((tab) => (
            <TerminalPane
              key={`${node?.id ?? 'none'}-${tab.id}`}
              node={node}
              theme={theme}
              visible={tab.id === activeTabId}
              splitOpen={splitOpen}
            />
          ))}
        </div>

        {splitOpen && (
          <div className="flex flex-col gap-3 min-h-[440px] m3-enter">
            {/* Live Telemetry Mini Panel */}
            <div className="m3-card p-4 space-y-3 text-xs font-mono">
              <div className="font-sans font-bold text-xs">Live-Telemetrie</div>
              {tel ? (
                <>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span style={{ color: 'var(--md-on-surface-variant)' }}>CPU</span>
                      <span className="font-bold">{tel.cpu_usage_percent.toFixed(1)}%</span>
                    </div>
                    <Sparkline values={cpuSeries} max={100} height={24} color="var(--md-primary)" compact />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span style={{ color: 'var(--md-on-surface-variant)' }}>RAM</span>
                      <span className="font-bold">
                        {formatBytes(tel.memory_used_bytes)} / {formatBytes(tel.memory_total_bytes)}
                      </span>
                    </div>
                    <Sparkline values={ramSeries} max={100} height={24} color="var(--md-tertiary)" compact />
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
                    <div>Load: <strong style={{ color: 'var(--md-on-surface)' }}>{tel.load_avg_1m.toFixed(2)}</strong></div>
                    <div>
                      Net: ↓{formatNetRate(tel.net_rx_bytes_per_sec ?? 0)} ↑{formatNetRate(tel.net_tx_bytes_per_sec ?? 0)}
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                  Keine Telemetrie
                </div>
              )}
            </div>

            {/* Live Agent Logs Mini Panel */}
            <div className="m3-card p-4 flex-1 flex flex-col min-h-0 gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold">Agent-Logs</span>
                <button
                  onClick={refreshLogs}
                  disabled={loadingLogs}
                  className="m3-btn-tonal p-1.5"
                  title="Logs aktualisieren"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingLogs ? 'animate-spin' : ''}`} />
                </button>
              </div>
              <pre
                className="flex-1 overflow-y-auto rounded-2xl p-3 text-[10px] font-mono whitespace-pre-wrap break-all"
                style={{
                  background: 'var(--md-surface-low)',
                  color: 'var(--md-on-surface-variant)',
                }}
              >
                {logs.length > 0 ? logs.join('\n') : 'Keine Log-Einträge geladen.'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
