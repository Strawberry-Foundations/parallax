import { useMemo, useState } from 'react';
import type {
  ActiveTunnelInfo,
  DiscoveredHost,
  NetworkDeviceWithStatus,
  NodeSummary,
} from '../types';

interface TopologyMapProps {
  nodes: NodeSummary[];
  networkDevices: NetworkDeviceWithStatus[];
  activeTunnels: ActiveTunnelInfo[];
  discoveredHosts: DiscoveredHost[];
  scannerNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
}

export function TopologyMap({
  nodes,
  networkDevices,
  activeTunnels,
  discoveredHosts,
  scannerNodeId,
  onSelectNode,
}: TopologyMapProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(() => {
    const W = 900;
    const H = 420;
    const cx = W / 2;
    const cy = H / 2;

    const agentNodes = nodes.map((n, idx) => {
      const count = Math.max(nodes.length, 1);
      const angle = -Math.PI * 0.78 + (idx / Math.max(count - 1, 1)) * Math.PI * 0.56;
      const x = nodes.length === 1 ? cx - 260 : cx + Math.cos(angle) * 260;
      const y = nodes.length === 1 ? cy : cy + Math.sin(angle) * 145;
      return { node: n, x, y };
    });

    const rightItems: {
      id: string;
      label: string;
      sub: string;
      online: boolean;
      latency?: number | null;
      kind: 'netdev' | 'discovered';
    }[] = [
      ...networkDevices.map((d) => ({
        id: `nd-${d.id}`,
        label: d.name,
        sub: d.host,
        online: Boolean(d.snapshot?.online),
        latency: null,
        kind: 'netdev' as const,
      })),
      ...discoveredHosts
        .filter((h) => !networkDevices.some((d) => d.host === h.ip))
        .slice(0, 8)
        .map((h) => ({
          id: `disc-${h.ip}`,
          label: h.vendor ? `${h.vendor}` : h.ip,
          sub: h.vendor ? h.ip : `${h.open_ports.join(',') || 'ARP'}`,
          online: true,
          latency: h.latency_ms,
          kind: 'discovered' as const,
        })),
    ];

    const rightPlaced = rightItems.map((item, idx) => {
      const count = Math.max(rightItems.length, 1);
      const step = Math.min(54, (H - 70) / count);
      const startY = cy - ((count - 1) * step) / 2;
      return {
        ...item,
        x: cx + 275,
        y: startY + idx * step,
      };
    });

    const scannerPos =
      agentNodes.find((a) => a.node.id === scannerNodeId) ??
      agentNodes.find((a) => a.node.status === 'online') ??
      null;

    return { W, H, cx, cy, agentNodes, rightPlaced, scannerPos };
  }, [nodes, networkDevices, discoveredHosts, scannerNodeId]);

  return (
    <div className="m3-card p-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold tracking-tight">Interaktive Netzwerktopologie</h2>
          <p className="text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
            Live-Verbindungen zwischen Parallax Server, Agents, aktiven Tunneln ({activeTunnels.length}) und LAN-Netzwerkgeräten.
          </p>
        </div>
        <div className="flex items-center gap-3 text-[10px] font-mono">
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full" style={{ background: 'var(--md-online)' }} />
            Online / Yamux
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full" style={{ background: 'var(--md-primary)' }} />
            Server / Tunnel
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2 h-2 rounded-full" style={{ background: 'var(--md-tertiary)' }} />
            SNMP / LAN-Scan
          </span>
        </div>
      </div>

      <div
        className="w-full rounded-2xl border overflow-hidden"
        style={{
          background: 'var(--md-surface-low)',
          borderColor: 'var(--md-outline-variant)',
        }}
      >
        <svg viewBox={`0 0 ${layout.W} ${layout.H}`} className="w-full h-[360px]">
          {/* Edges: Agents <-> Server */}
          {layout.agentNodes.map(({ node, x, y }) => {
            const online = node.status === 'online';
            const tunnelCount = activeTunnels.filter((t) => t.node_id === node.id).length;
            const mx = (x + layout.cx) / 2;
            const my = (y + layout.cy) / 2;
            return (
              <g key={`edge-${node.id}`}>
                <line
                  x1={x}
                  y1={y}
                  x2={layout.cx}
                  y2={layout.cy}
                  stroke={online ? 'var(--md-online)' : 'var(--md-outline)'}
                  strokeWidth={tunnelCount > 0 ? 3 : 2}
                  strokeDasharray={online ? undefined : '5 5'}
                  opacity={hoveredId === node.id ? 1 : 0.75}
                />
                {tunnelCount > 0 && (
                  <g transform={`translate(${mx}, ${my - 8})`}>
                    <rect
                      x="-26"
                      y="-9"
                      width="52"
                      height="18"
                      rx="9"
                      fill="var(--md-primary-container)"
                    />
                    <text
                      textAnchor="middle"
                      y="3.5"
                      fontSize="9"
                      fontFamily="monospace"
                      fontWeight="700"
                      fill="var(--md-on-primary-container)"
                    >
                      {tunnelCount} Tun
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Edges: Server/Scanner <-> Network Devices & Discovered Hosts */}
          {layout.rightPlaced.map((item) => {
            const originX =
              item.kind === 'discovered' && layout.scannerPos ? layout.scannerPos.x : layout.cx;
            const originY =
              item.kind === 'discovered' && layout.scannerPos ? layout.scannerPos.y : layout.cy;
            const mx = (originX + item.x) / 2;
            const my = (originY + item.y) / 2;
            return (
              <g key={`redge-${item.id}`}>
                <line
                  x1={originX}
                  y1={originY}
                  x2={item.x}
                  y2={item.y}
                  stroke={item.online ? 'var(--md-tertiary)' : 'var(--md-offline)'}
                  strokeWidth="1.8"
                  strokeDasharray={item.kind === 'discovered' ? '4 4' : undefined}
                  opacity="0.7"
                />
                {item.latency != null && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <rect
                      x="-22"
                      y="-8"
                      width="44"
                      height="16"
                      rx="8"
                      fill="var(--md-surface-card)"
                    />
                    <text
                      textAnchor="middle"
                      y="3"
                      fontSize="9"
                      fontFamily="monospace"
                      fill="var(--md-on-surface-variant)"
                    >
                      {item.latency}ms
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Center Hub: Parallax Server */}
          <g transform={`translate(${layout.cx}, ${layout.cy})`}>
            <circle r="44" fill="var(--md-primary-container)" stroke="var(--md-primary)" strokeWidth="2.5" />
            <text
              textAnchor="middle"
              y="-3"
              fontSize="12"
              fontWeight="800"
              fill="var(--md-on-primary-container)"
            >
              Parallax
            </text>
            <text
              textAnchor="middle"
              y="13"
              fontSize="9"
              fontFamily="monospace"
              fill="var(--md-on-primary-container)"
              opacity="0.8"
            >
              Control Plane
            </text>
          </g>

          {/* Left Nodes: Agents */}
          {layout.agentNodes.map(({ node, x, y }) => {
            const online = node.status === 'online';
            return (
              <g
                key={node.id}
                transform={`translate(${x}, ${y})`}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredId(node.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => onSelectNode(node.id)}
              >
                <rect
                  x="-76"
                  y="-24"
                  width="152"
                  height="48"
                  rx="16"
                  fill="var(--md-surface-card)"
                  stroke={online ? 'var(--md-online)' : 'var(--md-outline)'}
                  strokeWidth={hoveredId === node.id ? 2.5 : 1.5}
                />
                <circle
                  cx="-60"
                  cy="-5"
                  r="4"
                  fill={online ? 'var(--md-online)' : 'var(--md-on-surface-muted)'}
                />
                <text
                  x="-50"
                  y="-1"
                  fontSize="11"
                  fontWeight="700"
                  fill="var(--md-on-surface)"
                >
                  {node.hostname.slice(0, 16)}
                </text>
                <text
                  x="-60"
                  y="14"
                  fontSize="9.5"
                  fontFamily="monospace"
                  fill="var(--md-on-surface-muted)"
                >
                  {node.ip_address ?? node.arch}
                  {node.telemetry ? ` · ${node.telemetry.cpu_usage_percent.toFixed(0)}%` : ''}
                </text>
              </g>
            );
          })}

          {/* Right Nodes: Network Devices + Discovered LAN Hosts */}
          {layout.rightPlaced.map((item) => (
            <g key={item.id} transform={`translate(${item.x}, ${item.y})`}>
              <rect
                x="-76"
                y="-20"
                width="152"
                height="40"
                rx="14"
                fill="var(--md-surface-card)"
                stroke={
                  item.kind === 'netdev'
                    ? item.online
                      ? 'var(--md-tertiary)'
                      : 'var(--md-offline)'
                    : 'var(--md-outline)'
                }
                strokeWidth="1.5"
              />
              <circle
                cx="-62"
                cy="-3"
                r="3.5"
                fill={item.online ? 'var(--md-online)' : 'var(--md-offline)'}
              />
              <text
                x="-52"
                y="0"
                fontSize="10.5"
                fontWeight="700"
                fill="var(--md-on-surface)"
              >
                {item.label.slice(0, 17)}
              </text>
              <text
                x="-62"
                y="13"
                fontSize="9"
                fontFamily="monospace"
                fill="var(--md-on-surface-muted)"
              >
                {item.sub.slice(0, 22)}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}
