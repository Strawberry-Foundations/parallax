import { useState } from 'react';
import { Copy, Monitor, PlugZap } from 'lucide-react';
import { useI18n } from '../i18n';
import type { NodeSummary } from '../types';

interface VncViewProps {
  node: NodeSummary | null;
  onToast: (msg: string) => void;
}

export function VncView({ node, onToast }: VncViewProps) {
  const { locale, t } = useI18n();
  const isDe = locale === 'de';
  const [port, setPort] = useState('5900');
  const [status, setStatus] = useState<'idle' | 'testing' | 'ready' | 'error'>('idle');
  const [banner, setBanner] = useState<string | null>(null);

  if (!node) return null;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${location.host}/ws/client/vnc/${node.id}?port=${encodeURIComponent(port)}`;

  function testBridge() {
    setStatus('testing');
    setBanner(null);
    const ws = new WebSocket(wsUrl, ['binary']);
    ws.binaryType = 'arraybuffer';
    const timer = window.setTimeout(() => {
      ws.close();
      setStatus('error');
    }, 5000);

    ws.onmessage = (ev) => {
      window.clearTimeout(timer);
      const text =
        ev.data instanceof ArrayBuffer
          ? new TextDecoder().decode(new Uint8Array(ev.data)).trim()
          : String(ev.data);
      setBanner(text);
      setStatus('ready');
      ws.close();
      onToast(isDe ? `VNC-Bridge aktiv (${text})` : `VNC bridge active (${text})`);
    };
    ws.onerror = () => {
      window.clearTimeout(timer);
      setStatus('error');
    };
  }

  return (
    <div className="max-w-4xl space-y-4">
      <div className="m3-expressive-hero p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div
            className="flex items-center gap-2 text-xs font-semibold"
            style={{ color: 'var(--md-primary)' }}
          >
            <Monitor className="w-4 h-4" />
            {isDe
              ? 'Web-VNC / RFB-Bridge (noVNC-kompatibel)'
              : 'Web-VNC / RFB Bridge (noVNC compatible)'}
          </div>
          <h1 className="text-3xl m3-display">{node.hostname} · Remote Desktop</h1>
          <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
            {isDe
              ? `Multiplext RFB / VNC (Port ${port}) über den bestehenden Yamux-Agent-Stream mit binary WebSocket-Subprotokoll.`
              : `Multiplexes RFB / VNC (Port ${port}) over the existing Yamux agent stream with binary WebSocket subprotocol.`}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <input
            value={port}
            onChange={(e) => setPort(e.target.value)}
            className="m3-input w-24 px-3 py-2 text-xs font-mono"
            placeholder="5900"
          />
          <button
            onClick={testBridge}
            disabled={node.status !== 'online' || status === 'testing'}
            className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <PlugZap className="w-3.5 h-3.5" />
            {status === 'testing'
              ? isDe
                ? 'Prüfe RFB…'
                : 'Probing RFB…'
              : isDe
                ? 'VNC-Server prüfen'
                : 'Probe VNC Server'}
          </button>
        </div>
      </div>

      <div className="m3-card p-5 space-y-3">
        <div className="text-xs font-bold">
          {isDe
            ? 'WebSocket-to-TCP Endpoint (für noVNC / websockify Clients)'
            : 'WebSocket-to-TCP Endpoint (for noVNC / websockify clients)'}
        </div>
        <div className="flex items-center gap-2">
          <code
            className="flex-1 rounded-2xl px-4 py-2.5 text-xs font-mono truncate"
            style={{ background: 'var(--md-surface-low)' }}
          >
            {wsUrl}
          </code>
          <button
            onClick={() => {
              navigator.clipboard?.writeText(wsUrl);
              onToast(isDe ? 'VNC WebSocket-URL kopiert.' : 'Copied VNC WebSocket URL.');
            }}
            className="m3-btn-tonal px-3.5 py-2.5 text-xs inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            {t('common.copy')}
          </button>
        </div>

        {status === 'ready' && banner && (
          <div
            className="rounded-2xl px-4 py-3 text-xs font-mono"
            style={{ background: 'var(--md-online-container)', color: 'var(--md-online)' }}
          >
            {isDe ? 'RFB-Handshake erkannt:' : 'RFB Handshake detected:'} <strong>{banner}</strong>{' '}
            — {isDe ? 'bereit für noVNC-Client-Verbindung.' : 'ready for noVNC client connection.'}
          </div>
        )}
        {status === 'error' && (
          <div
            className="rounded-2xl px-4 py-3 text-xs"
            style={{ background: 'var(--md-offline-container)', color: 'var(--md-offline)' }}
          >
            {isDe
              ? `VNC-Server auf 127.0.0.1:${port} nicht erreichbar. Stelle sicher, dass ein VNC-Server (z. B. x11vnc, TigerVNC, wayvnc) auf dem Agent läuft.`
              : `Could not reach VNC server on 127.0.0.1:${port}. Ensure a VNC server (e.g. x11vnc, TigerVNC, wayvnc) is listening on the agent.`}
          </div>
        )}
      </div>
    </div>
  );
}
