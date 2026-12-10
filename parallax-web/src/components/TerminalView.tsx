import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCopy,
  ClipboardPaste,
  Columns2,
  Grid2x2,
  Maximize2,
  Minus,
  Plug,
  PlugZap,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { api, formatBytes, formatNetRate } from '../api';
import { useI18n } from '../i18n';
import type { ThemeMode } from '../theme';
import type { NodeSummary, TelemetryPayload } from '../types';
import { Sparkline } from './Sparkline';

const PREFS_KEY = 'parallax_term_prefs_v1';

interface TermPrefs {
  fontSize: number;
  copyOnSelect: boolean;
  cursorStyle: 'block' | 'bar' | 'underline';
}

function loadPrefs(): TermPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return { fontSize: 13, copyOnSelect: false, cursorStyle: 'block' };
    const parsed = JSON.parse(raw);
    return {
      fontSize:
        typeof parsed.fontSize === 'number'
          ? Math.min(24, Math.max(10, parsed.fontSize))
          : 13,
      copyOnSelect: Boolean(parsed.copyOnSelect),
      cursorStyle:
        parsed.cursorStyle === 'bar' || parsed.cursorStyle === 'underline'
          ? parsed.cursorStyle
          : 'block',
    };
  } catch {
    return { fontSize: 13, copyOnSelect: false, cursorStyle: 'block' };
  }
}

function savePrefs(prefs: TermPrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

interface TerminalViewProps {
  node: NodeSummary | null;
  nodes?: NodeSummary[];
  theme: ThemeMode;
  history?: TelemetryPayload[];
}

function getXtermTheme(theme: ThemeMode) {
  if (theme === 'light') {
    return {
      background: '#faf8ff',
      foreground: '#1b1b24',
      cursor: '#4f46e5',
      selectionBackground: 'rgba(79, 70, 229, 0.22)',
    };
  }
  return {
    background: '#12121a',
    foreground: '#eceaf7',
    cursor: '#a5b4fc',
    selectionBackground: 'rgba(165, 180, 252, 0.28)',
  };
}

export interface TerminalPaneHandle {
  sendInput: (data: string) => void;
  focus: () => void;
  terminate: () => void;
  sendBroadcastAudit: (active: boolean, targets: number) => void;
}

interface TerminalPaneProps {
  paneId: number;
  node: NodeSummary | null;
  availableNodes: NodeSummary[];
  onChangeNode?: (nodeId: string) => void;
  showNodePicker: boolean;
  theme: ThemeMode;
  visible: boolean;
  layoutNonce: number;
  prefs: TermPrefs;
  onZoom: (delta: number | 'reset') => void;
  isFocused: boolean;
  onFocusPane: () => void;
  broadcastActive: boolean;
  broadcastIncluded: boolean;
  onToggleBroadcastInclude?: () => void;
  onUserInput: (paneId: number, data: string) => void;
  onToggleBroadcastShortcut: () => void;
}

const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(function TerminalPane(
  {
    paneId,
    node,
    availableNodes,
    onChangeNode,
    showNodePicker,
    theme,
    visible,
    layoutNonce,
    prefs,
    onZoom,
    isFocused,
    onFocusPane,
    broadcastActive,
    broadcastIncluded,
    onToggleBroadcastInclude,
    onUserInput,
    onToggleBroadcastShortcut,
  },
  ref
) {
  const { t, locale } = useI18n();
  const isDe = locale === 'de';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const keepaliveRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  const manualDisconnectRef = useRef<boolean>(false);
  const sessionIdRef = useRef<string | null>(null);

  const prefsRef = useRef<TermPrefs>(prefs);
  prefsRef.current = prefs;
  const onUserInputRef = useRef(onUserInput);
  onUserInputRef.current = onUserInput;
  const onZoomRef = useRef(onZoom);
  onZoomRef.current = onZoom;
  const onToggleBroadcastRef = useRef(onToggleBroadcastShortcut);
  onToggleBroadcastRef.current = onToggleBroadcastShortcut;

  const [status, setStatus] = useState<'disconnected' | 'connecting' | 'reconnecting' | 'connected'>(
    'disconnected'
  );
  const [resumedBanner, setResumedBanner] = useState(false);
  const [copiedFlash, setCopiedFlash] = useState(false);

  // Search UI state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCase, setSearchCase] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Multi-line paste guard modal state
  const [pendingPaste, setPendingPaste] = useState<string | null>(null);

  // Right-click context menu
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadingDrop, setUploadingDrop] = useState<string | null>(null);

  const handleFileDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      if (!node || node.status !== 'online') return;
      const file = e.dataTransfer.files?.[0];
      if (!file) return;
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const targetPath = `/tmp/${safeName}`;
      setUploadingDrop(safeName);
      try {
        await api.uploadFile(node.id, targetPath, await file.arrayBuffer());
        const quoted = `'${targetPath}' `;
        onUserInputRef.current(paneId, quoted);
        termRef.current?.focus();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upload failed';
        termRef.current?.write(`\r\n\x1b[31m[parallax] Upload fehlgeschlagen: ${msg}\x1b[0m\r\n`);
      } finally {
        setUploadingDrop(null);
      }
    },
    [node, paneId]
  );

  const sendRawBytes = useCallback((data: string) => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(new TextEncoder().encode(data));
    }
  }, []);

  const triggerPasteText = useCallback(
    (text: string) => {
      if (!text) return;
      if (/[\r\n]/.test(text)) {
        setPendingPaste(text);
        return;
      }
      onUserInputRef.current(paneId, text);
    },
    [paneId]
  );

  const confirmPendingPaste = useCallback(() => {
    if (!pendingPaste) return;
    const normalized = pendingPaste.replace(/\r?\n/g, '\r');
    onUserInputRef.current(paneId, normalized);
    setPendingPaste(null);
    termRef.current?.focus();
  }, [pendingPaste, paneId]);

  const handleCopySelection = useCallback(async () => {
    const sel = termRef.current?.getSelection();
    if (!sel) return;
    try {
      await navigator.clipboard.writeText(sel);
      setCopiedFlash(true);
      window.setTimeout(() => setCopiedFlash(false), 1200);
    } catch {
      // clipboard permission denied
    }
  }, []);

  const handlePasteFromClipboard = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      triggerPasteText(text);
    } catch {
      // clipboard permission denied
    }
  }, [triggerPasteText]);

  const clearTimers = useCallback(() => {
    if (keepaliveRef.current) {
      window.clearInterval(keepaliveRef.current);
      keepaliveRef.current = null;
    }
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const terminateSession = useCallback(() => {
    manualDisconnectRef.current = true;
    clearTimers();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'terminate' }));
      } catch {
        // ignore
      }
    }
    wsRef.current?.close();
    wsRef.current = null;
    sessionIdRef.current = null;
    setStatus('disconnected');
  }, [clearTimers]);

  useImperativeHandle(
    ref,
    () => ({
      sendInput: (data: string) => sendRawBytes(data),
      focus: () => termRef.current?.focus(),
      terminate: () => terminateSession(),
      sendBroadcastAudit: (active: boolean, targets: number) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'broadcast', active, targets }));
        }
      },
    }),
    [sendRawBytes, terminateSession]
  );

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: prefsRef.current.cursorStyle,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: prefsRef.current.fontSize,
      scrollback: 10000,
      theme: getXtermTheme(theme),
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    const webLinks = new WebLinksAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(webLinks);
    term.open(containerRef.current);
    fit.fit();

    term.attachCustomKeyEventHandler((ev) => {
      if (ev.type !== 'keydown') return true;
      const mod = ev.ctrlKey || ev.metaKey;
      // Ctrl+Shift+C: copy selection
      if (mod && ev.shiftKey && ev.code === 'KeyC') {
        void handleCopySelection();
        return false;
      }
      // Ctrl+Shift+V: paste (with multi-line guard)
      if (mod && ev.shiftKey && ev.code === 'KeyV') {
        void handlePasteFromClipboard();
        return false;
      }
      // Ctrl+Shift+F: open search bar
      if (mod && ev.shiftKey && ev.code === 'KeyF') {
        setSearchOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
        return false;
      }
      // Ctrl+Shift+B: toggle broadcast
      if (mod && ev.shiftKey && ev.code === 'KeyB') {
        onToggleBroadcastRef.current();
        return false;
      }
      // Zoom shortcuts: Ctrl+= / Ctrl+- / Ctrl+0
      if (mod && !ev.shiftKey && (ev.key === '+' || ev.key === '=')) {
        ev.preventDefault();
        onZoomRef.current(1);
        return false;
      }
      if (mod && !ev.shiftKey && ev.key === '-') {
        ev.preventDefault();
        onZoomRef.current(-1);
        return false;
      }
      if (mod && !ev.shiftKey && ev.key === '0') {
        ev.preventDefault();
        onZoomRef.current('reset');
        return false;
      }
      return true;
    });

    term.onSelectionChange(() => {
      if (prefsRef.current.copyOnSelect && term.hasSelection()) {
        const sel = term.getSelection();
        if (sel) {
          navigator.clipboard
            .writeText(sel)
            .then(() => {
              setCopiedFlash(true);
              window.setTimeout(() => setCopiedFlash(false), 900);
            })
            .catch(() => {});
        }
      }
    });

    term.onData((data) => {
      onUserInputRef.current(paneId, data);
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
    const ro = new ResizeObserver(() => onResize());
    ro.observe(containerRef.current);

    termRef.current = term;
    fitRef.current = fit;
    searchRef.current = search;

    return () => {
      ro.disconnect();
      window.removeEventListener('resize', onResize);
      manualDisconnectRef.current = true;
      clearTimers();
      wsRef.current?.close();
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!termRef.current) return;
    termRef.current.options.theme = getXtermTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!termRef.current || !fitRef.current) return;
    termRef.current.options.fontSize = prefs.fontSize;
    termRef.current.options.cursorStyle = prefs.cursorStyle;
    fitRef.current.fit();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'resize',
          cols: termRef.current.cols,
          rows: termRef.current.rows,
        })
      );
    }
  }, [prefs.fontSize, prefs.cursorStyle]);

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
      }, 40);
    }
  }, [visible, layoutNonce]);

  const connect = useCallback(
    (opts?: { fresh?: boolean; isAutoReconnect?: boolean }) => {
      if (!node || !termRef.current || !fitRef.current) return;
      clearTimers();
      manualDisconnectRef.current = false;

      if (opts?.fresh) {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          try {
            wsRef.current.send(JSON.stringify({ type: 'terminate' }));
          } catch {
            // ignore
          }
        }
        sessionIdRef.current = null;
        reconnectAttemptRef.current = 0;
      }

      wsRef.current?.close();
      if (!opts?.isAutoReconnect) {
        termRef.current.reset();
      }
      fitRef.current.fit();

      const cols = termRef.current.cols || 120;
      const rows = termRef.current.rows || 36;
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const resumeParam = sessionIdRef.current
        ? `&resume=${encodeURIComponent(sessionIdRef.current)}`
        : '';
      const url = `${proto}//${location.host}/ws/client/terminal/${node.id}?cols=${cols}&rows=${rows}${resumeParam}`;

      setStatus(opts?.isAutoReconnect ? 'reconnecting' : 'connecting');
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        setStatus('connected');
        keepaliveRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          termRef.current?.write(new Uint8Array(ev.data));
          return;
        }
        const text = String(ev.data);
        if (text.startsWith('{')) {
          try {
            const msg = JSON.parse(text);
            if (msg && msg.type === 'session' && typeof msg.session_id === 'string') {
              sessionIdRef.current = msg.session_id;
              if (msg.resumed) {
                setResumedBanner(true);
                window.setTimeout(() => setResumedBanner(false), 3000);
              }
              return;
            }
          } catch {
            // Not JSON control frame; print raw text
          }
        }
        termRef.current?.write(text);
      };

      ws.onclose = (ev) => {
        if (keepaliveRef.current) {
          window.clearInterval(keepaliveRef.current);
          keepaliveRef.current = null;
        }
        if (manualDisconnectRef.current) {
          setStatus('disconnected');
          return;
        }
        // Unexpected drop with an active session: auto-reconnect with exponential backoff
        if (sessionIdRef.current && node.status === 'online' && reconnectAttemptRef.current < 6) {
          const attempt = reconnectAttemptRef.current;
          reconnectAttemptRef.current += 1;
          const delayMs = Math.min(15000, 1000 * Math.pow(2, attempt));
          setStatus('reconnecting');
          termRef.current?.write(
            `\r\n\x1b[33m[parallax] ${
              isDe
                ? `Verbindung getrennt — Session-Resume in ${Math.round(delayMs / 1000)}s…`
                : `Connection lost — resuming session in ${Math.round(delayMs / 1000)}s…`
            }\x1b[0m\r\n`
          );
          reconnectTimerRef.current = window.setTimeout(() => {
            connect({ isAutoReconnect: true });
          }, delayMs);
          return;
        }

        if (ev.code !== 1000 && ev.code !== 1005) {
          termRef.current?.write(
            `\r\n\x1b[33m[parallax] WebSocket closed (code ${ev.code}${
              ev.reason ? `: ${ev.reason}` : ''
            })\x1b[0m\r\n`
          );
        }
        setStatus('disconnected');
      };

      ws.onerror = () => {
        // onclose handles reconnect/state transition
      };

      wsRef.current = ws;
    },
    [clearTimers, isDe, node]
  );

  useEffect(() => {
    sessionIdRef.current = null;
    reconnectAttemptRef.current = 0;
    if (node && node.status === 'online') {
      connect({ fresh: true });
    } else {
      terminateSession();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id, node?.status]);

  // Run search when query/flags change
  useEffect(() => {
    if (!searchOpen || !searchRef.current) return;
    if (!searchQuery) {
      searchRef.current.clearDecorations();
      return;
    }
    searchRef.current.findNext(searchQuery, {
      caseSensitive: searchCase,
      regex: searchRegex,
      incremental: true,
    });
  }, [searchOpen, searchQuery, searchCase, searchRegex]);

  // Close context menu on outside click
  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [ctxMenu]);

  return (
    <div
      onMouseDown={onFocusPane}
      className={`flex-col h-full gap-2 min-h-0 ${visible ? 'flex' : 'hidden'}`}
    >
      {/* Pane Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 flex-wrap">
          {showNodePicker && onChangeNode && (
            <select
              value={node?.id ?? ''}
              onChange={(e) => onChangeNode(e.target.value)}
              className="m3-input px-2.5 py-1 text-xs font-mono font-semibold"
            >
              {availableNodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.hostname} {n.status === 'online' ? '●' : '○'}
                </option>
              ))}
            </select>
          )}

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
                  : status === 'connecting' || status === 'reconnecting'
                    ? 'var(--md-warn)'
                    : 'var(--md-on-surface-muted)',
            }}
          >
            {status === 'connected'
              ? t('term.connected')
              : status === 'reconnecting'
                ? isDe
                  ? 'Verbinde erneut…'
                  : 'Reconnecting…'
                : status === 'connecting'
                  ? t('term.connecting')
                  : t('term.disconnected')}
          </span>

          {resumedBanner && (
            <span
              className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full"
              style={{
                background: 'var(--md-online-container)',
                color: 'var(--md-online)',
              }}
            >
              {isDe ? 'Session wiederhergestellt' : 'Session resumed'}
            </span>
          )}

          {copiedFlash && (
            <span
              className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full inline-flex items-center gap-1"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Check className="w-3 h-3" />
              {isDe ? 'Kopiert' : 'Copied'}
            </span>
          )}

          {onToggleBroadcastInclude && (
            <label
              className="inline-flex items-center gap-1.5 text-[11px] px-2 py-0.5 rounded-full cursor-pointer select-none border"
              style={
                broadcastActive && broadcastIncluded
                  ? {
                      background: 'var(--md-offline-container)',
                      color: 'var(--md-offline)',
                      borderColor: 'var(--md-offline)',
                    }
                  : {
                      background: 'var(--md-surface-container)',
                      color: 'var(--md-on-surface-variant)',
                      borderColor: 'var(--md-outline-variant)',
                    }
              }
            >
              <input
                type="checkbox"
                checked={broadcastIncluded}
                onChange={onToggleBroadcastInclude}
                className="accent-current"
              />
              Broadcast
            </label>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              setSearchOpen((o) => !o);
              window.setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
            className="m3-btn-tonal p-1.5"
            title={isDe ? 'Suchen (Ctrl+Shift+F)' : 'Search (Ctrl+Shift+F)'}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void handleCopySelection()}
            className="m3-btn-tonal p-1.5"
            title={isDe ? 'Auswahl kopieren (Ctrl+Shift+C)' : 'Copy selection (Ctrl+Shift+C)'}
          >
            <ClipboardCopy className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void handlePasteFromClipboard()}
            className="m3-btn-tonal p-1.5"
            title={isDe ? 'Einfügen (Ctrl+Shift+V)' : 'Paste (Ctrl+Shift+V)'}
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => connect({ fresh: true })}
            disabled={!node || node.status !== 'online'}
            className="m3-btn-filled px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
            title={isDe ? 'Neue Session starten' : 'Start fresh session'}
          >
            {status === 'connected' ? (
              <RotateCcw className="w-3.5 h-3.5" />
            ) : (
              <PlugZap className="w-3.5 h-3.5" />
            )}
            <span className="hidden sm:inline">
              {status === 'connected' ? t('term.reconnect') : t('term.connect')}
            </span>
          </button>
          <button
            onClick={terminateSession}
            disabled={status === 'disconnected'}
            className="m3-btn-tonal px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
            title={isDe ? 'Session beenden' : 'Terminate session'}
          >
            <Plug className="w-3.5 h-3.5" />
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

      {/* Terminal Container + Floating Search + Multi-Line Paste Guard */}
      <div
        className="relative flex-1 min-h-[360px] rounded-[24px] border overflow-hidden transition-all"
        style={{
          borderColor:
            broadcastActive && broadcastIncluded
              ? 'var(--md-offline)'
              : isFocused
                ? 'var(--md-primary)'
                : 'var(--md-outline-variant)',
          borderWidth: isFocused || (broadcastActive && broadcastIncluded) ? '2px' : '1px',
          background: theme === 'light' ? '#faf8ff' : '#12121a',
          boxShadow: 'var(--md-elev-1)',
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ x: e.clientX, y: e.clientY });
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => void handleFileDrop(e)}
      >
        <div ref={containerRef} className="w-full h-full p-3" />

        {/* Drag-and-Drop File Upload Overlay */}
        {(dragOver || uploadingDrop) && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 pointer-events-none"
            style={{
              background: 'rgba(18, 18, 26, 0.78)',
              border: '2px dashed var(--md-primary)',
              borderRadius: '24px',
            }}
          >
            <Upload className="w-7 h-7" style={{ color: 'var(--md-primary)' }} />
            <div className="text-xs font-mono font-semibold text-white">
              {uploadingDrop
                ? isDe
                  ? `Lade ${uploadingDrop} nach /tmp/ hoch…`
                  : `Uploading ${uploadingDrop} to /tmp/…`
                : isDe
                  ? 'Datei ablegen → Upload nach /tmp/ & Pfad einfügen'
                  : 'Drop file → upload to /tmp/ & insert path'}
            </div>
          </div>
        )}

        {/* Floating Search Bar */}
        {searchOpen && (
          <div
            className="absolute top-3 right-3 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl border shadow-lg"
            style={{
              background: 'var(--md-surface-container-high)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <Search className="w-3.5 h-3.5 opacity-70" />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchOpen(false);
                  searchRef.current?.clearDecorations();
                  termRef.current?.focus();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.shiftKey) {
                    searchRef.current?.findPrevious(searchQuery, {
                      caseSensitive: searchCase,
                      regex: searchRegex,
                    });
                  } else {
                    searchRef.current?.findNext(searchQuery, {
                      caseSensitive: searchCase,
                      regex: searchRegex,
                    });
                  }
                }
              }}
              placeholder={isDe ? 'Im Terminal suchen…' : 'Search terminal…'}
              className="bg-transparent outline-none text-xs font-mono w-40"
            />
            <button
              type="button"
              onClick={() => setSearchCase((c) => !c)}
              className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold cursor-pointer"
              style={
                searchCase
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { opacity: 0.65 }
              }
              title={isDe ? 'Groß-/Kleinschreibung' : 'Case sensitive'}
            >
              Aa
            </button>
            <button
              type="button"
              onClick={() => setSearchRegex((r) => !r)}
              className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold cursor-pointer"
              style={
                searchRegex
                  ? {
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }
                  : { opacity: 0.65 }
              }
              title="Regex"
            >
              .*
            </button>
            <button
              type="button"
              onClick={() =>
                searchRef.current?.findPrevious(searchQuery, {
                  caseSensitive: searchCase,
                  regex: searchRegex,
                })
              }
              className="p-1 rounded hover:bg-black/10 cursor-pointer"
              title={isDe ? 'Vorheriger Treffer' : 'Previous match'}
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                searchRef.current?.findNext(searchQuery, {
                  caseSensitive: searchCase,
                  regex: searchRegex,
                })
              }
              className="p-1 rounded hover:bg-black/10 cursor-pointer"
              title={isDe ? 'Nächster Treffer' : 'Next match'}
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchOpen(false);
                searchRef.current?.clearDecorations();
                termRef.current?.focus();
              }}
              className="p-1 rounded hover:bg-black/10 cursor-pointer"
              title={isDe ? 'Schließen (Esc)' : 'Close (Esc)'}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Multi-Line Paste Guard Overlay */}
        {pendingPaste !== null && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/55 p-4">
            <div
              className="m3-card max-w-lg w-full p-4 space-y-3 border"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="flex items-center gap-2 text-sm font-bold">
                <AlertTriangle className="w-4 h-4" style={{ color: 'var(--md-warn)' }} />
                {isDe
                  ? `Mehrzeiliges Einfügen (${pendingPaste.split(/\r?\n/).length} Zeilen)`
                  : `Multi-line paste (${pendingPaste.split(/\r?\n/).length} lines)`}
              </div>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
                {isDe
                  ? 'Der Text enthält Zeilenumbrüche und könnte Befehle sofort ausführen. Wirklich einfügen?'
                  : 'This text contains newlines and may execute commands immediately. Paste anyway?'}
              </p>
              <pre
                className="max-h-40 overflow-auto rounded-xl p-2.5 text-[11px] font-mono whitespace-pre-wrap break-all"
                style={{
                  background: 'var(--md-surface-low)',
                  color: 'var(--md-on-surface)',
                }}
              >
                {pendingPaste.slice(0, 1500)}
                {pendingPaste.length > 1500 ? '\n…' : ''}
              </pre>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPendingPaste(null);
                    termRef.current?.focus();
                  }}
                  className="m3-btn-tonal px-3 py-1.5 text-xs"
                >
                  {isDe ? 'Abbrechen' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={confirmPendingPaste}
                  className="m3-btn-filled px-3.5 py-1.5 text-xs"
                >
                  {isDe ? 'Einfügen' : 'Paste'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Right-Click Context Menu */}
        {ctxMenu && (
          <div
            className="fixed z-50 min-w-[160px] rounded-2xl border p-1.5 shadow-xl text-xs"
            style={{
              left: ctxMenu.x,
              top: ctxMenu.y,
              background: 'var(--md-surface-container-high)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                void handleCopySelection();
              }}
              className="w-full text-left px-3 py-1.5 rounded-xl hover:bg-black/10 flex items-center gap-2 cursor-pointer"
            >
              <ClipboardCopy className="w-3.5 h-3.5" />
              {isDe ? 'Kopieren' : 'Copy'}
            </button>
            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                void handlePasteFromClipboard();
              }}
              className="w-full text-left px-3 py-1.5 rounded-xl hover:bg-black/10 flex items-center gap-2 cursor-pointer"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              {isDe ? 'Einfügen' : 'Paste'}
            </button>
            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                setSearchOpen(true);
                window.setTimeout(() => searchInputRef.current?.focus(), 20);
              }}
              className="w-full text-left px-3 py-1.5 rounded-xl hover:bg-black/10 flex items-center gap-2 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              {isDe ? 'Suchen…' : 'Search…'}
            </button>
            <button
              type="button"
              onClick={() => {
                setCtxMenu(null);
                termRef.current?.clear();
              }}
              className="w-full text-left px-3 py-1.5 rounded-xl hover:bg-black/10 flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t('term.clear')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

type LayoutMode = 'single' | 'split2' | 'grid4';

interface PaneSlot {
  id: number;
  title: string;
  nodeId: string | null;
  broadcastIncluded: boolean;
}

export function TerminalView({ node, nodes = [], theme, history = [] }: TerminalViewProps) {
  const { t, locale } = useI18n();
  const isDe = locale === 'de';

  const allNodes = useMemo(() => {
    if (nodes.length > 0) return nodes;
    return node ? [node] : [];
  }, [nodes, node]);

  const nodeMap = useMemo(() => {
    const m = new Map<string, NodeSummary>();
    for (const n of allNodes) m.set(n.id, n);
    if (node) m.set(node.id, node);
    return m;
  }, [allNodes, node]);

  const [prefs, setPrefs] = useState<TermPrefs>(() => loadPrefs());
  const [layout, setLayout] = useState<LayoutMode>('single');
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const draggingRef = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const [panes, setPanes] = useState<PaneSlot[]>([
    { id: 1, title: 'Shell 1', nodeId: node?.id ?? null, broadcastIncluded: true },
  ]);
  const [activePaneId, setActivePaneId] = useState<number>(1);
  const [broadcastActive, setBroadcastActive] = useState<boolean>(false);
  const [metricsOpen, setMetricsOpen] = useState<boolean>(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [layoutNonce, setLayoutNonce] = useState<number>(0);

  const paneRefs = useRef<Map<number, TerminalPaneHandle | null>>(new Map());

  // Sync primary pane when active sidebar node changes in single mode
  useEffect(() => {
    setPanes((prev) => {
      if (layout === 'single') {
        return [{ id: 1, title: 'Shell 1', nodeId: node?.id ?? null, broadcastIncluded: true }];
      }
      if (prev.length === 0) {
        return [{ id: 1, title: 'Shell 1', nodeId: node?.id ?? null, broadcastIncluded: true }];
      }
      return prev;
    });
    if (layout === 'single') {
      setActivePaneId(1);
    }
    setLogs([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

  // Persist prefs
  useEffect(() => {
    savePrefs(prefs);
  }, [prefs]);

  const handleZoom = useCallback((delta: number | 'reset') => {
    setPrefs((prev) => ({
      ...prev,
      fontSize: delta === 'reset' ? 13 : Math.min(24, Math.max(10, prev.fontSize + delta)),
    }));
  }, []);

  const switchLayout = useCallback(
    (next: LayoutMode) => {
      setLayout(next);
      setPanes((prev) => {
        const needed = next === 'single' ? 1 : next === 'split2' ? 2 : 4;
        if (prev.length >= needed) return prev;
        const copy = [...prev];
        const onlineOthers = allNodes.filter((n) => n.status === 'online');
        while (copy.length < needed) {
          const nextId = Math.max(...copy.map((p) => p.id), 0) + 1;
          const suggested =
            onlineOthers[copy.length % Math.max(1, onlineOthers.length)]?.id ??
            node?.id ??
            null;
          copy.push({
            id: nextId,
            title: `Shell ${nextId}`,
            nodeId: suggested,
            broadcastIncluded: true,
          });
        }
        return copy;
      });
      setLayoutNonce((n) => n + 1);
    },
    [allNodes, node?.id]
  );

  const visiblePanes = useMemo(() => {
    if (layout === 'single') return panes;
    if (layout === 'split2') return panes.slice(0, 2);
    return panes.slice(0, 4);
  }, [layout, panes]);

  const broadcastTargets = useMemo(
    () => visiblePanes.filter((p) => p.broadcastIncluded),
    [visiblePanes]
  );

  const toggleBroadcast = useCallback(() => {
    setBroadcastActive((prev) => {
      const next = !prev;
      const targets = broadcastTargets.length;
      for (const p of broadcastTargets) {
        paneRefs.current.get(p.id)?.sendBroadcastAudit(next, targets);
      }
      return next;
    });
  }, [broadcastTargets]);

  const handleUserInput = useCallback(
    (sourcePaneId: number, data: string) => {
      const sourceSlot = panes.find((p) => p.id === sourcePaneId);
      if (broadcastActive && sourceSlot?.broadcastIncluded && layout !== 'single') {
        for (const p of broadcastTargets) {
          paneRefs.current.get(p.id)?.sendInput(data);
        }
      } else {
        paneRefs.current.get(sourcePaneId)?.sendInput(data);
      }
    },
    [broadcastActive, broadcastTargets, layout, panes]
  );

  // Drag resize for 2-pane split
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!draggingRef.current || !splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.min(75, Math.max(25, pct)));
      setLayoutNonce((n) => n + 1);
    };
    const onUp = () => {
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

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
    if (metricsOpen) refreshLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [metricsOpen, node?.id]);

  function addTab() {
    const nextId = Math.max(...panes.map((x) => x.id), 0) + 1;
    setPanes((prev) => [
      ...prev,
      { id: nextId, title: `Shell ${nextId}`, nodeId: node?.id ?? null, broadcastIncluded: true },
    ]);
    setActivePaneId(nextId);
  }

  function closeTab(id: number) {
    if (panes.length <= 1) return;
    paneRefs.current.get(id)?.terminate();
    const remaining = panes.filter((x) => x.id !== id);
    setPanes(remaining);
    if (activePaneId === id) {
      setActivePaneId(remaining[remaining.length - 1].id);
    }
  }

  const cpuSeries = history.map((h) => h.cpu_usage_percent);
  const ramSeries = history.map((h) =>
    h.memory_total_bytes > 0 ? (h.memory_used_bytes / h.memory_total_bytes) * 100 : 0
  );
  const tel = node?.telemetry;

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Workspace Header: Tabs, Layout Switcher, Zoom, Copy-on-Select, Broadcast */}
      <div className="m3-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="font-mono text-xs font-bold mr-2">
            {node ? node.hostname : t('term.noNode')}
          </span>

          {layout === 'single' && (
            <>
              {panes.map((tab) => {
                const active = tab.id === activePaneId;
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
                      onClick={() => setActivePaneId(tab.id)}
                      className="cursor-pointer font-mono"
                    >
                      {tab.title}
                    </button>
                    {panes.length > 1 && (
                      <button
                        onClick={() => closeTab(tab.id)}
                        className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer"
                        title={isDe ? 'Tab schließen' : 'Close tab'}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                );
              })}
              <button
                onClick={addTab}
                disabled={!node || node.status !== 'online' || panes.length >= 6}
                className="m3-btn-tonal p-1.5"
                title={isDe ? 'Neuer Terminal-Tab' : 'New terminal tab'}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>

        {/* Right Controls: Layout, Broadcast, Zoom, Copy-on-Select, Metrics */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Layout Switcher */}
          <div
            className="inline-flex items-center rounded-full p-0.5 border"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            {(
              [
                { id: 'single', icon: Square, label: '1×1' },
                { id: 'split2', icon: Columns2, label: '2×1' },
                { id: 'grid4', icon: Grid2x2, label: '2×2' },
              ] as const
            ).map((opt) => {
              const Icon = opt.icon;
              const active = layout === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => switchLayout(opt.id)}
                  className="px-2 py-1 rounded-full text-[11px] font-mono font-semibold inline-flex items-center gap-1 cursor-pointer transition-all"
                  style={
                    active
                      ? {
                          background: 'var(--md-primary-container)',
                          color: 'var(--md-on-primary-container)',
                        }
                      : { color: 'var(--md-on-surface-variant)' }
                  }
                  title={`Layout ${opt.label}`}
                >
                  <Icon className="w-3 h-3" />
                  <span className="hidden md:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          {/* Multi-Node Broadcast Toggle */}
          {layout !== 'single' && (
            <button
              type="button"
              onClick={toggleBroadcast}
              className="px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
              style={
                broadcastActive
                  ? {
                      background: 'var(--md-offline)',
                      color: '#fff',
                    }
                  : {
                      background: 'var(--md-surface-container)',
                      color: 'var(--md-on-surface-variant)',
                    }
              }
              title={isDe ? 'Eingaben an mehrere Terminals senden (Ctrl+Shift+B)' : 'Broadcast input to selected panes (Ctrl+Shift+B)'}
            >
              <Radio className={`w-3.5 h-3.5 ${broadcastActive ? 'animate-pulse' : ''}`} />
              Broadcast ({broadcastTargets.length})
            </button>
          )}

          {/* Font Size Zoom */}
          <div
            className="inline-flex items-center rounded-full border px-1 py-0.5 gap-0.5"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <button
              type="button"
              onClick={() => handleZoom(-1)}
              className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
              title={isDe ? 'Schrift kleiner (Ctrl+-)' : 'Decrease font size (Ctrl+-)'}
            >
              <Minus className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => handleZoom('reset')}
              className="px-1.5 text-[11px] font-mono font-semibold cursor-pointer"
              title={isDe ? 'Schriftgröße zurücksetzen (Ctrl+0)' : 'Reset font size (Ctrl+0)'}
            >
              {prefs.fontSize}px
            </button>
            <button
              type="button"
              onClick={() => handleZoom(1)}
              className="p-1 rounded-full hover:bg-black/10 cursor-pointer"
              title={isDe ? 'Schrift größer (Ctrl+=)' : 'Increase font size (Ctrl+=)'}
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>

          {/* Copy-on-Select Toggle */}
          <button
            type="button"
            onClick={() => setPrefs((p) => ({ ...p, copyOnSelect: !p.copyOnSelect }))}
            className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-all"
            style={
              prefs.copyOnSelect
                ? {
                    background: 'var(--md-primary-container)',
                    color: 'var(--md-on-primary-container)',
                  }
                : {
                    background: 'var(--md-surface-container)',
                    color: 'var(--md-on-surface-variant)',
                  }
            }
            title={
              isDe
                ? 'Markierten Text automatisch in die Zwischenablage kopieren'
                : 'Automatically copy selected text to clipboard'
            }
          >
            <ClipboardCopy className="w-3 h-3" />
            <span className="hidden xl:inline">Auto-Copy</span>
          </button>

          {/* Metrics & Logs Sidepane Toggle */}
          <button
            type="button"
            onClick={() => {
              setMetricsOpen((s) => !s);
              setLayoutNonce((n) => n + 1);
            }}
            className="px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-all"
            style={
              metricsOpen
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
            <Maximize2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">
              {isDe ? 'Metriken & Logs' : 'Metrics & Logs'}
            </span>
          </button>
        </div>
      </div>

      {/* Prominent Warning Banner when Multi-Node Broadcast is active */}
      {broadcastActive && layout !== 'single' && (
        <div
          className="px-4 py-2 rounded-2xl flex flex-wrap items-center justify-between gap-2 text-xs font-semibold"
          style={{
            background: 'var(--md-offline-container)',
            color: 'var(--md-offline)',
            border: '1px solid var(--md-offline)',
          }}
        >
          <div className="flex items-center gap-2">
            <Radio className="w-4 h-4 animate-pulse shrink-0" />
            <span>
              {isDe
                ? `BROADCAST AKTIV — Tastatureingaben werden synchron an ${broadcastTargets.length} Terminal(s) gesendet (${broadcastTargets
                    .map((p) => nodeMap.get(p.nodeId ?? '')?.hostname ?? p.title)
                    .join(', ')})`
                : `BROADCAST ACTIVE — Keystrokes are sent simultaneously to ${broadcastTargets.length} terminal(s) (${broadcastTargets
                    .map((p) => nodeMap.get(p.nodeId ?? '')?.hostname ?? p.title)
                    .join(', ')})`}
            </span>
          </div>
          <button
            type="button"
            onClick={toggleBroadcast}
            className="px-3 py-1 rounded-full text-[11px] font-bold cursor-pointer"
            style={{ background: 'var(--md-offline)', color: '#fff' }}
          >
            {isDe ? 'Broadcast stoppen (Ctrl+Shift+B)' : 'Stop Broadcast (Ctrl+Shift+B)'}
          </button>
        </div>
      )}

      {/* Main Workspace Area: Terminal Panes + Optional Metrics/Logs Sidepane */}
      <div
        className={`flex-1 min-h-0 grid gap-3 ${
          metricsOpen ? 'grid-cols-1 lg:grid-cols-3' : 'grid-cols-1'
        }`}
      >
        <div className={`flex flex-col min-h-0 ${metricsOpen ? 'lg:col-span-2' : ''}`}>
          {layout === 'single' &&
            panes.map((pane) => (
              <TerminalPane
                key={`single-${pane.id}`}
                ref={(el) => {
                  paneRefs.current.set(pane.id, el);
                }}
                paneId={pane.id}
                node={nodeMap.get(pane.nodeId ?? '') ?? node}
                availableNodes={allNodes}
                showNodePicker={false}
                theme={theme}
                visible={pane.id === activePaneId}
                layoutNonce={layoutNonce}
                prefs={prefs}
                onZoom={handleZoom}
                isFocused={pane.id === activePaneId}
                onFocusPane={() => setActivePaneId(pane.id)}
                broadcastActive={false}
                broadcastIncluded={false}
                onUserInput={handleUserInput}
                onToggleBroadcastShortcut={toggleBroadcast}
              />
            ))}

          {layout === 'split2' && (
            <div ref={splitContainerRef} className="flex-1 min-h-0 flex gap-0">
              <div style={{ width: `${splitRatio}%` }} className="min-w-0 h-full pr-1.5 flex flex-col">
                {visiblePanes[0] && (
                  <TerminalPane
                    key={`split-${visiblePanes[0].id}`}
                    ref={(el) => {
                      paneRefs.current.set(visiblePanes[0].id, el);
                    }}
                    paneId={visiblePanes[0].id}
                    node={nodeMap.get(visiblePanes[0].nodeId ?? '') ?? node}
                    availableNodes={allNodes}
                    showNodePicker={allNodes.length > 1}
                    onChangeNode={(nid) =>
                      setPanes((prev) =>
                        prev.map((p) => (p.id === visiblePanes[0].id ? { ...p, nodeId: nid } : p))
                      )
                    }
                    theme={theme}
                    visible
                    layoutNonce={layoutNonce}
                    prefs={prefs}
                    onZoom={handleZoom}
                    isFocused={visiblePanes[0].id === activePaneId}
                    onFocusPane={() => setActivePaneId(visiblePanes[0].id)}
                    broadcastActive={broadcastActive}
                    broadcastIncluded={visiblePanes[0].broadcastIncluded}
                    onToggleBroadcastInclude={() =>
                      setPanes((prev) =>
                        prev.map((p) =>
                          p.id === visiblePanes[0].id
                            ? { ...p, broadcastIncluded: !p.broadcastIncluded }
                            : p
                        )
                      )
                    }
                    onUserInput={handleUserInput}
                    onToggleBroadcastShortcut={toggleBroadcast}
                  />
                )}
              </div>

              {/* Draggable Divider */}
              <div
                onMouseDown={() => {
                  draggingRef.current = true;
                }}
                className="w-2 cursor-col-resize flex items-center justify-center group select-none"
                title={isDe ? 'Ziehen zum Ändern der Breite' : 'Drag to resize split'}
              >
                <div
                  className="w-1 h-16 rounded-full transition-colors"
                  style={{ background: 'var(--md-outline-variant)' }}
                />
              </div>

              <div
                style={{ width: `${100 - splitRatio}%` }}
                className="min-w-0 h-full pl-1.5 flex flex-col"
              >
                {visiblePanes[1] && (
                  <TerminalPane
                    key={`split-${visiblePanes[1].id}`}
                    ref={(el) => {
                      paneRefs.current.set(visiblePanes[1].id, el);
                    }}
                    paneId={visiblePanes[1].id}
                    node={nodeMap.get(visiblePanes[1].nodeId ?? '') ?? node}
                    availableNodes={allNodes}
                    showNodePicker={allNodes.length > 1}
                    onChangeNode={(nid) =>
                      setPanes((prev) =>
                        prev.map((p) => (p.id === visiblePanes[1].id ? { ...p, nodeId: nid } : p))
                      )
                    }
                    theme={theme}
                    visible
                    layoutNonce={layoutNonce}
                    prefs={prefs}
                    onZoom={handleZoom}
                    isFocused={visiblePanes[1].id === activePaneId}
                    onFocusPane={() => setActivePaneId(visiblePanes[1].id)}
                    broadcastActive={broadcastActive}
                    broadcastIncluded={visiblePanes[1].broadcastIncluded}
                    onToggleBroadcastInclude={() =>
                      setPanes((prev) =>
                        prev.map((p) =>
                          p.id === visiblePanes[1].id
                            ? { ...p, broadcastIncluded: !p.broadcastIncluded }
                            : p
                        )
                      )
                    }
                    onUserInput={handleUserInput}
                    onToggleBroadcastShortcut={toggleBroadcast}
                  />
                )}
              </div>
            </div>
          )}

          {layout === 'grid4' && (
            <div className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-2 grid-rows-2 gap-3">
              {visiblePanes.map((pane) => (
                <TerminalPane
                  key={`grid-${pane.id}`}
                  ref={(el) => {
                    paneRefs.current.set(pane.id, el);
                  }}
                  paneId={pane.id}
                  node={nodeMap.get(pane.nodeId ?? '') ?? node}
                  availableNodes={allNodes}
                  showNodePicker={allNodes.length > 1}
                  onChangeNode={(nid) =>
                    setPanes((prev) =>
                      prev.map((p) => (p.id === pane.id ? { ...p, nodeId: nid } : p))
                    )
                  }
                  theme={theme}
                  visible
                  layoutNonce={layoutNonce}
                  prefs={prefs}
                  onZoom={handleZoom}
                  isFocused={pane.id === activePaneId}
                  onFocusPane={() => setActivePaneId(pane.id)}
                  broadcastActive={broadcastActive}
                  broadcastIncluded={pane.broadcastIncluded}
                  onToggleBroadcastInclude={() =>
                    setPanes((prev) =>
                      prev.map((p) =>
                        p.id === pane.id ? { ...p, broadcastIncluded: !p.broadcastIncluded } : p
                      )
                    )
                  }
                  onUserInput={handleUserInput}
                  onToggleBroadcastShortcut={toggleBroadcast}
                />
              ))}
            </div>
          )}
        </div>

        {/* Optional Live Telemetry & Agent Logs Sidepane */}
        {metricsOpen && (
          <div className="flex flex-col gap-3 min-h-[440px] m3-enter">
            <div className="m3-card p-4 space-y-3 text-xs font-mono">
              <div className="font-sans font-bold text-xs">
                {isDe ? 'Live-Telemetrie' : 'Live Telemetry'}
              </div>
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
                  <div
                    className="grid grid-cols-2 gap-2 pt-1 text-[11px]"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    <div>
                      Load: <strong style={{ color: 'var(--md-on-surface)' }}>{tel.load_avg_1m.toFixed(2)}</strong>
                    </div>
                    <div>
                      Net: ↓{formatNetRate(tel.net_rx_bytes_per_sec ?? 0)} ↑
                      {formatNetRate(tel.net_tx_bytes_per_sec ?? 0)}
                    </div>
                  </div>
                </>
              ) : (
                <div className="text-[11px]" style={{ color: 'var(--md-on-surface-muted)' }}>
                  {isDe ? 'Keine Telemetrie' : 'No telemetry'}
                </div>
              )}
            </div>

            <div className="m3-card p-4 flex-1 flex flex-col min-h-0 gap-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold">Agent-Logs</span>
                <button
                  onClick={refreshLogs}
                  disabled={loadingLogs}
                  className="m3-btn-tonal p-1.5"
                  title={isDe ? 'Logs aktualisieren' : 'Refresh logs'}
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
                {logs.length > 0
                  ? logs.join('\n')
                  : isDe
                    ? 'Keine Log-Einträge geladen.'
                    : 'No log entries loaded.'}
              </pre>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
