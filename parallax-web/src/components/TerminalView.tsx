import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Plug, PlugZap, RotateCcw, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ThemeMode } from '../theme';
import type { NodeSummary } from '../types';

interface TerminalViewProps {
  node: NodeSummary | null;
  theme: ThemeMode;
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

export function TerminalView({ node, theme }: TerminalViewProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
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

  function connect() {
    if (!node || !termRef.current || !fitRef.current) return;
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
    };
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        termRef.current?.write(new Uint8Array(ev.data));
      } else {
        termRef.current?.write(String(ev.data));
      }
    };
    ws.onclose = () => setStatus('disconnected');
    ws.onerror = () => setStatus('disconnected');
    wsRef.current = ws;
  }

  function disconnect() {
    wsRef.current?.close();
    setStatus('disconnected');
  }

  useEffect(() => {
    if (node && node.status === 'online') connect();
    else disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

  return (
    <div className="flex flex-col h-full gap-3">
      <div className="m3-card px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="font-mono text-sm font-bold">
            {node ? node.hostname : t('term.noNode')}
          </span>
          {status === 'connected' && (
            <span
              className="inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-full"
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

        <div className="flex items-center gap-2">
          <button
            onClick={connect}
            disabled={!node || node.status !== 'online'}
            className="m3-btn-filled px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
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
            className="m3-btn-tonal px-3.5 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <Plug className="w-3.5 h-3.5" />
            {t('term.disconnect')}
          </button>
          <button
            onClick={() => termRef.current?.clear()}
            className="m3-btn-tonal p-2"
            title={t('term.clear')}
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 min-h-[460px] rounded-[24px] border p-3 overflow-hidden"
        style={{
          borderColor: 'var(--md-outline-variant)',
          background: theme === 'light' ? '#faf8ff' : '#12121a',
          boxShadow: 'var(--md-elev-1)',
        }}
      />
    </div>
  );
}
