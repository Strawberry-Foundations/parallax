import { useCallback, useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import {
  Camera,
  ClipboardPaste,
  Eye,
  KeyRound,
  Maximize2,
  Minimize2,
  Monitor,
  Plug,
  PlugZap,
  Scaling,
  ShieldAlert,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { NodeSummary } from '../types';

interface VncViewProps {
  node: NodeSummary | null;
  onToast: (msg: string) => void;
}

type ConnState = 'disconnected' | 'connecting' | 'connected' | 'error';
type DesktopMode = 'native' | 'vnc';

export function VncView({ node, onToast }: VncViewProps) {
  const { locale } = useI18n();
  const isDe = locale === 'de';

  const [mode, setMode] = useState<DesktopMode>('native');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5900');
  const [quality, setQuality] = useState(65);
  const [fps, setFps] = useState(8);
  const [backendInfo, setBackendInfo] = useState<{ backend: string; input: string } | null>(null);

  const [status, setStatus] = useState<ConnState>('disconnected');
  const [statusDetail, setStatusDetail] = useState<string>('');
  const [desktopName, setDesktopName] = useState<string>('');
  const [scaleViewport, setScaleViewport] = useState(true);
  const [viewOnly, setViewOnly] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // VNC credentials prompt
  const [credsRequired, setCredsRequired] = useState<string[] | null>(null);
  const [vncUser, setVncUser] = useState('');
  const [vncPass, setVncPass] = useState('');

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const screenRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rfbRef = useRef<RFB | null>(null);
  const nativeWsRef = useRef<WebSocket | null>(null);
  const lastMoveTsRef = useRef<number>(0);

  const disconnect = useCallback(() => {
    if (rfbRef.current) {
      try {
        rfbRef.current.disconnect();
      } catch {
        // ignore
      }
      rfbRef.current = null;
    }
    if (nativeWsRef.current) {
      try {
        nativeWsRef.current.close();
      } catch {
        // ignore
      }
      nativeWsRef.current = null;
    }
    setStatus('disconnected');
    setDesktopName('');
    setBackendInfo(null);
    setCredsRequired(null);
  }, []);

  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [node?.id, disconnect]);

  useEffect(() => {
    if (!rfbRef.current) return;
    rfbRef.current.scaleViewport = scaleViewport;
    rfbRef.current.viewOnly = viewOnly;
  }, [scaleViewport, viewOnly]);

  // Live quality/fps update for native desktop stream
  useEffect(() => {
    if (nativeWsRef.current && nativeWsRef.current.readyState === WebSocket.OPEN) {
      nativeWsRef.current.send(JSON.stringify({ type: 'settings', quality, fps }));
    }
  }, [quality, fps]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const connectNative = useCallback(() => {
    if (!node) return;
    disconnect();

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws/client/desktop/${node.id}?quality=${quality}&fps=${fps}`;
    setStatus('connecting');
    setStatusDetail('');

    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'blob';

    ws.onopen = () => {
      setStatus('connected');
      canvasRef.current?.focus();
    };

    ws.onmessage = async (ev) => {
      if (ev.data instanceof Blob) {
        try {
          const bmp = await createImageBitmap(ev.data);
          const canvas = canvasRef.current;
          if (canvas) {
            if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
              canvas.width = bmp.width;
              canvas.height = bmp.height;
            }
            const ctx = canvas.getContext('2d');
            ctx?.drawImage(bmp, 0, 0);
          }
          bmp.close();
        } catch {
          // ignore malformed frame
        }
        return;
      }
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'info') {
          setBackendInfo({ backend: msg.backend, input: msg.input_backend });
        } else if (msg.type === 'error' && msg.message) {
          setStatus('error');
          setStatusDetail(msg.message);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      nativeWsRef.current = null;
      setStatus((prev) => (prev === 'error' ? 'error' : 'disconnected'));
    };

    ws.onerror = () => {
      setStatus('error');
      setStatusDetail(isDe ? 'Verbindung fehlgeschlagen' : 'Connection failed');
    };

    nativeWsRef.current = ws;
  }, [disconnect, fps, isDe, node, quality]);

  const connectVnc = useCallback(() => {
    if (!node || !screenRef.current) return;
    disconnect();

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${location.host}/ws/client/vnc/${node.id}?host=${encodeURIComponent(
      host.trim() || '127.0.0.1'
    )}&port=${encodeURIComponent(port.trim() || '5900')}`;

    setStatus('connecting');
    setStatusDetail('');
    setCredsRequired(null);

    try {
      const rfb = new RFB(screenRef.current, wsUrl, {
        wsProtocols: ['binary'],
        shared: true,
      });
      rfb.scaleViewport = scaleViewport;
      rfb.viewOnly = viewOnly;
      rfb.resizeSession = true;
      rfb.background = '#0d0d14';

      rfb.addEventListener('connect', () => {
        setStatus('connected');
        setStatusDetail('');
        rfb.focus();
      });

      rfb.addEventListener('disconnect', (ev: Event) => {
        const detail = (ev as CustomEvent<{ clean?: boolean }>).detail;
        rfbRef.current = null;
        setDesktopName('');
        setCredsRequired(null);
        if (detail?.clean) {
          setStatus('disconnected');
          setStatusDetail('');
        } else {
          setStatus('error');
          setStatusDetail(
            isDe
              ? `Keine VNC-Verbindung auf ${host}:${port}`
              : `Could not connect to VNC on ${host}:${port}`
          );
        }
      });

      rfb.addEventListener('credentialsrequired', (ev: Event) => {
        const detail = (ev as CustomEvent<{ types?: string[] }>).detail;
        setCredsRequired(detail?.types ?? ['password']);
      });

      rfb.addEventListener('securityfailure', (ev: Event) => {
        const detail = (ev as CustomEvent<{ reason?: string }>).detail;
        setStatus('error');
        setStatusDetail(detail?.reason || (isDe ? 'Authentifizierung fehlgeschlagen' : 'Auth failed'));
      });

      rfb.addEventListener('desktopname', (ev: Event) => {
        const detail = (ev as CustomEvent<{ name?: string }>).detail;
        if (detail?.name) setDesktopName(detail.name);
      });

      rfb.addEventListener('clipboard', (ev: Event) => {
        const detail = (ev as CustomEvent<{ text?: string }>).detail;
        if (detail?.text) {
          navigator.clipboard
            ?.writeText(detail.text)
            .then(() => onToast(isDe ? 'Remote-Zwischenablage kopiert' : 'Remote clipboard copied'))
            .catch(() => {});
        }
      });

      rfbRef.current = rfb;
    } catch (err) {
      setStatus('error');
      setStatusDetail(err instanceof Error ? err.message : 'Connection failed');
    }
  }, [disconnect, host, isDe, node, onToast, port, scaleViewport, viewOnly]);

  const connect = useCallback(() => {
    if (mode === 'native') connectNative();
    else connectVnc();
  }, [mode, connectNative, connectVnc]);

  function sendNativeInput(payload: Record<string, unknown>) {
    if (viewOnly) return;
    if (nativeWsRef.current && nativeWsRef.current.readyState === WebSocket.OPEN) {
      nativeWsRef.current.send(JSON.stringify(payload));
    }
  }

  function normCoords(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return { x, y };
  }

  function submitCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (!rfbRef.current) return;
    rfbRef.current.sendCredentials({
      username: vncUser || undefined,
      password: vncPass,
    });
    setCredsRequired(null);
    setVncPass('');
  }

  async function sendLocalClipboard() {
    if (!rfbRef.current) return;
    try {
      const text = await navigator.clipboard.readText();
      if (!text) return;
      rfbRef.current.clipboardPasteFrom(text);
      onToast(isDe ? 'Zwischenablage gesendet' : 'Clipboard sent');
    } catch {
      onToast(isDe ? 'Kein Zugriff auf Zwischenablage' : 'Clipboard access denied');
    }
  }

  async function captureScreenshot() {
    const canvas =
      mode === 'native' ? canvasRef.current : screenRef.current?.querySelector('canvas');
    if (!canvas || canvas.width === 0) {
      onToast(isDe ? 'Kein aktives Bild' : 'No active frame');
      return;
    }
    canvas.toBlob(async (blob) => {
      if (!blob) return;
      try {
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          onToast(isDe ? 'Screenshot in Zwischenablage kopiert' : 'Screenshot copied to clipboard');
          return;
        }
      } catch {
        // fallback to download
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${node?.hostname ?? 'remote'}-screenshot.png`;
      a.click();
      URL.revokeObjectURL(url);
      onToast(isDe ? 'Screenshot heruntergeladen' : 'Screenshot downloaded');
    }, 'image/png');
  }

  function toggleFullscreen() {
    if (!wrapperRef.current) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void wrapperRef.current.requestFullscreen();
    }
  }

  if (!node) return null;

  return (
    <div ref={wrapperRef} className="flex flex-col h-full gap-3 min-h-[600px]">
      {/* Toolbar */}
      <div className="m3-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap">
          <Monitor className="w-4 h-4 shrink-0" style={{ color: 'var(--md-primary)' }} />
          <span className="font-mono text-xs font-bold">{desktopName || node.hostname}</span>

          {/* Mode Switcher: Native Agent vs VNC */}
          <div
            className="inline-flex items-center rounded-full p-0.5 border"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            {(
              [
                { id: 'native', label: isDe ? 'Nativ (Agent)' : 'Native (Agent)' },
                { id: 'vnc', label: 'VNC (noVNC)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  if (mode !== opt.id) {
                    disconnect();
                    setMode(opt.id);
                  }
                }}
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer transition-all"
                style={
                  mode === opt.id
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : { color: 'var(--md-on-surface-variant)' }
                }
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span
            className="inline-flex items-center gap-1.5 text-[11px] font-mono px-2.5 py-0.5 rounded-full border"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface-variant)',
            }}
          >
            <span
              className={`w-2 h-2 rounded-full ${status === 'connected' ? 'animate-pulse' : ''}`}
              style={{
                background:
                  status === 'connected'
                    ? 'var(--md-online)'
                    : status === 'connecting'
                      ? 'var(--md-warn)'
                      : status === 'error'
                        ? 'var(--md-offline)'
                        : 'var(--md-on-surface-muted)',
              }}
            />
            {status === 'connected'
              ? backendInfo
                ? `${backendInfo.backend}`
                : isDe
                  ? 'Verbunden'
                  : 'Connected'
              : status === 'connecting'
                ? isDe
                  ? 'Verbinde…'
                  : 'Connecting…'
                : status === 'error'
                  ? isDe
                    ? 'Fehler'
                    : 'Error'
                  : isDe
                    ? 'Getrennt'
                    : 'Disconnected'}
          </span>

          {mode === 'vnc' && status !== 'connected' && (
            <div className="flex items-center gap-1.5">
              <input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className="m3-input w-28 px-2.5 py-1 text-xs font-mono"
                placeholder="127.0.0.1"
              />
              <span className="text-xs font-mono opacity-60">:</span>
              <input
                value={port}
                onChange={(e) => setPort(e.target.value)}
                className="m3-input w-16 px-2.5 py-1 text-xs font-mono"
                placeholder="5900"
              />
            </div>
          )}

          {mode === 'native' && (
            <div className="flex items-center gap-1.5 text-[11px] font-mono">
              <select
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="m3-input px-2 py-1 text-[11px] font-mono"
                title={isDe ? 'JPEG-Qualität' : 'JPEG quality'}
              >
                <option value={45}>Q 45%</option>
                <option value={65}>Q 65%</option>
                <option value={85}>Q 85%</option>
              </select>
              <select
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="m3-input px-2 py-1 text-[11px] font-mono"
                title="FPS"
              >
                <option value={4}>4 FPS</option>
                <option value={8}>8 FPS</option>
                <option value={15}>15 FPS</option>
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {status === 'connected' && (
            <>
              {mode === 'vnc' && (
                <>
                  <button
                    type="button"
                    onClick={() => rfbRef.current?.sendCtrlAltDel()}
                    disabled={viewOnly}
                    className="m3-btn-tonal px-2.5 py-1.5 text-[11px] font-mono inline-flex items-center gap-1 disabled:opacity-40"
                    title="Ctrl+Alt+Del"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    Ctrl+Alt+Del
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendLocalClipboard()}
                    disabled={viewOnly}
                    className="m3-btn-tonal p-1.5 disabled:opacity-40"
                    title={isDe ? 'Lokale Zwischenablage senden' : 'Send local clipboard'}
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => void captureScreenshot()}
                className="m3-btn-tonal p-1.5"
                title={isDe ? 'Screenshot kopieren (PNG)' : 'Copy screenshot (PNG)'}
              >
                <Camera className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setScaleViewport((v) => !v)}
                className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                style={
                  scaleViewport
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : {
                        background: 'var(--md-surface-container)',
                        color: 'var(--md-on-surface-variant)',
                      }
                }
                title={isDe ? 'An Fenster anpassen' : 'Scale to fit'}
              >
                <Scaling className="w-3.5 h-3.5" />
                Fit
              </button>
              <button
                type="button"
                onClick={() => setViewOnly((v) => !v)}
                className="px-2.5 py-1.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                style={
                  viewOnly
                    ? {
                        background: 'var(--md-primary-container)',
                        color: 'var(--md-on-primary-container)',
                      }
                    : {
                        background: 'var(--md-surface-container)',
                        color: 'var(--md-on-surface-variant)',
                      }
                }
                title={isDe ? 'Nur ansehen (keine Eingaben)' : 'View only'}
              >
                <Eye className="w-3.5 h-3.5" />
                <span className="hidden md:inline">View-Only</span>
              </button>
              <button
                type="button"
                onClick={toggleFullscreen}
                className="m3-btn-tonal p-1.5"
                title={isDe ? 'Vollbild' : 'Fullscreen'}
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
            </>
          )}

          {status === 'connected' || status === 'connecting' ? (
            <button
              type="button"
              onClick={disconnect}
              className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1.5"
            >
              <Plug className="w-3.5 h-3.5" />
              {isDe ? 'Trennen' : 'Disconnect'}
            </button>
          ) : (
            <button
              type="button"
              onClick={connect}
              disabled={node.status !== 'online'}
              className="m3-btn-filled px-4 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <PlugZap className="w-3.5 h-3.5" />
              {isDe ? 'Verbinden' : 'Connect'}
            </button>
          )}
        </div>
      </div>

      {/* Viewport */}
      <div
        className="relative flex-1 min-h-[520px] rounded-[24px] border overflow-hidden flex items-center justify-center"
        style={{
          background: '#0d0d14',
          borderColor: 'var(--md-outline-variant)',
          boxShadow: 'var(--md-elev-1)',
        }}
      >
        {/* Native JPEG Canvas */}
        <canvas
          ref={canvasRef}
          tabIndex={0}
          className={`${mode === 'native' && status === 'connected' ? 'block' : 'hidden'} outline-none ${
            scaleViewport ? 'max-w-full max-h-full object-contain' : ''
          }`}
          onContextMenu={(e) => e.preventDefault()}
          onMouseMove={(e) => {
            const now = performance.now();
            if (now - lastMoveTsRef.current < 35) return;
            lastMoveTsRef.current = now;
            const { x, y } = normCoords(e);
            sendNativeInput({ type: 'mouse_move', x, y });
          }}
          onMouseDown={(e) => {
            e.currentTarget.focus();
            const { x, y } = normCoords(e);
            sendNativeInput({ type: 'mouse_button', button: e.button, down: true, x, y });
          }}
          onMouseUp={(e) => {
            const { x, y } = normCoords(e);
            sendNativeInput({ type: 'mouse_button', button: e.button, down: false, x, y });
          }}
          onWheel={(e) => {
            sendNativeInput({
              type: 'mouse_wheel',
              dx: Math.round(e.deltaX),
              dy: Math.round(e.deltaY),
            });
          }}
          onKeyDown={(e) => {
            e.preventDefault();
            sendNativeInput({ type: 'key', key: e.key, code: e.code, down: true });
          }}
          onKeyUp={(e) => {
            e.preventDefault();
            sendNativeInput({ type: 'key', key: e.key, code: e.code, down: false });
          }}
        />

        {/* noVNC Container */}
        <div
          ref={screenRef}
          className={`w-full h-full ${mode === 'vnc' ? 'block' : 'hidden'}`}
        />

        {status !== 'connected' && !credsRequired && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center pointer-events-none">
            {status === 'error' ? (
              <ShieldAlert className="w-9 h-9" style={{ color: 'var(--md-offline)' }} />
            ) : (
              <Monitor className="w-9 h-9 opacity-40 text-white" />
            )}
            <div className="text-sm font-semibold text-white/90 max-w-md">
              {status === 'connecting'
                ? isDe
                  ? `Verbinde mit ${node.hostname}…`
                  : `Connecting to ${node.hostname}…`
                : status === 'error'
                  ? statusDetail || (isDe ? 'Verbindung fehlgeschlagen' : 'Connection failed')
                  : mode === 'native'
                    ? `${node.hostname} · Native Desktop`
                    : `${node.hostname} · ${host}:${port}`}
            </div>
            {status !== 'connecting' && (
              <button
                type="button"
                onClick={connect}
                disabled={node.status !== 'online'}
                className="pointer-events-auto m3-btn-filled px-5 py-2 text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <PlugZap className="w-4 h-4" />
                {isDe ? 'Remote-Desktop starten' : 'Start Remote Desktop'}
              </button>
            )}
          </div>
        )}

        {/* VNC Password / Credentials Modal */}
        {credsRequired && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/65 p-4">
            <form
              onSubmit={submitCredentials}
              className="m3-card w-full max-w-sm p-5 space-y-3.5 border"
              style={{ borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="text-sm font-bold flex items-center gap-2">
                <KeyRound className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
                {isDe ? 'VNC-Anmeldung' : 'VNC Authentication'}
              </div>
              {credsRequired.includes('username') && (
                <input
                  value={vncUser}
                  onChange={(e) => setVncUser(e.target.value)}
                  placeholder={isDe ? 'Benutzername' : 'Username'}
                  autoFocus
                  className="m3-input w-full px-3.5 py-2 text-xs font-mono"
                />
              )}
              <input
                type="password"
                value={vncPass}
                onChange={(e) => setVncPass(e.target.value)}
                placeholder={isDe ? 'VNC-Passwort' : 'VNC password'}
                autoFocus={!credsRequired.includes('username')}
                className="m3-input w-full px-3.5 py-2 text-xs font-mono"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={disconnect}
                  className="m3-btn-tonal px-3 py-1.5 text-xs"
                >
                  {isDe ? 'Abbrechen' : 'Cancel'}
                </button>
                <button type="submit" className="m3-btn-filled px-4 py-1.5 text-xs">
                  {isDe ? 'Anmelden' : 'Sign in'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
