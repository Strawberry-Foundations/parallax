import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  History,
  Plus,
  ScrollText,
  Server,
  Sparkles,
  Terminal,
  Wrench,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import { useI18n } from '../i18n';
import type {
  AuditLogRecord,
  AuthUser,
  NodeSummary,
  TerminalSessionSummary,
} from '../types';
import { RingGauge } from './RingGauge';

interface DashboardViewProps {
  user: AuthUser;
  nodes: NodeSummary[];
  onOpenNode: (nodeId: string, tab?: 'overview' | 'terminal' | 'files') => void;
  onNavigateGlobal: (section: 'scripts' | 'replays' | 'users' | 'security') => void;
}

export function DashboardView({
  user,
  nodes,
  onOpenNode,
  onNavigateGlobal,
}: DashboardViewProps) {
  const { t } = useI18n();
  const [recordings, setRecordings] = useState<TerminalSessionSummary[]>([]);
  const [audit, setAudit] = useState<AuditLogRecord[]>([]);

  useEffect(() => {
    api.listRecordings().then(setRecordings).catch(() => {});
    api.listAuditLogs().then(setAudit).catch(() => {});
  }, []);

  const onlineNodes = nodes.filter((n) => n.status === 'online');
  const withTelemetry = onlineNodes.filter((n) => n.telemetry);
  const avgCpu =
    withTelemetry.length > 0
      ? withTelemetry.reduce((sum, n) => sum + (n.telemetry?.cpu_usage_percent ?? 0), 0) /
        withTelemetry.length
      : 0;

  const totalRamUsed = withTelemetry.reduce(
    (sum, n) => sum + (n.telemetry?.memory_used_bytes ?? 0),
    0
  );
  const totalRamMax = withTelemetry.reduce(
    (sum, n) => sum + (n.telemetry?.memory_total_bytes ?? 0),
    0
  );
  const ramPct = totalRamMax > 0 ? (totalRamUsed / totalRamMax) * 100 : 0;

  return (
    <div className="max-w-6xl space-y-6">
      {/* Expressive Landing Hero */}
      <div className="m3-expressive-hero p-7 flex flex-wrap items-center justify-between gap-5">
        <div className="space-y-2 max-w-xl">
          <span
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            {t('dash.badge')}
          </span>
          <h1 className="text-3xl sm:text-4xl m3-display">
            {t('dash.greeting')}, {user.display_name || user.username}
          </h1>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
            {t('dash.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {user.role === 'admin' && (
            <button
              onClick={() => onNavigateGlobal('security')}
              className="m3-btn-filled px-5 py-3 text-xs inline-flex items-center gap-2"
            >
              <Plus className="w-4 h-4" />
              {t('dash.addNode')}
            </button>
          )}
          <button
            onClick={() => onNavigateGlobal('scripts')}
            className="m3-btn-tonal px-4 py-3 text-xs inline-flex items-center gap-2"
          >
            <Wrench className="w-4 h-4" />
            {t('dash.runScript')}
          </button>
        </div>
      </div>

      {/* Fleet KPI Bento */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="m3-card p-5 flex items-center justify-between gap-3 m3-enter" style={{ animationDelay: '30ms' }}>
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.kpiOnline')}
            </div>
            <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
              {onlineNodes.length}
              <span className="text-base opacity-50">/{nodes.length}</span>
            </div>
          </div>
          <div
            className="w-12 h-12 rounded-[18px] flex items-center justify-center"
            style={{
              background: 'var(--md-online-container)',
              color: 'var(--md-online)',
            }}
          >
            <Server className="w-5 h-5" />
          </div>
        </div>

        <div className="m3-card p-5 flex items-center justify-between gap-3 m3-enter" style={{ animationDelay: '70ms' }}>
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.kpiAvgCpu')}
            </div>
            <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
              {withTelemetry.length > 0 ? `${avgCpu.toFixed(1)}%` : '—'}
            </div>
          </div>
          <RingGauge percent={avgCpu} size={56} />
        </div>

        <div className="m3-card p-5 flex items-center justify-between gap-3 m3-enter" style={{ animationDelay: '110ms' }}>
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.kpiTotalRam')}
            </div>
            <div className="text-2xl m3-display font-mono mt-1 tabular-nums">
              {totalRamMax > 0 ? formatBytes(totalRamUsed) : '—'}
            </div>
            {totalRamMax > 0 && (
              <div className="text-[11px] font-mono" style={{ color: 'var(--md-on-surface-muted)' }}>
                {t('node.of')} {formatBytes(totalRamMax)}
              </div>
            )}
          </div>
          <RingGauge percent={ramPct} size={56} />
        </div>

        <button
          onClick={() => onNavigateGlobal('replays')}
          className="m3-card m3-card-interactive p-5 flex items-center justify-between gap-3 text-left cursor-pointer m3-enter"
          style={{ animationDelay: '150ms' }}
        >
          <div>
            <div className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.kpiRecordings')}
            </div>
            <div className="text-3xl m3-display font-mono mt-1 tabular-nums">
              {recordings.length}
            </div>
          </div>
          <div
            className="w-12 h-12 rounded-[18px] flex items-center justify-center"
            style={{
              background: 'var(--md-tertiary-container)',
              color: 'var(--md-on-tertiary-container)',
            }}
          >
            <History className="w-5 h-5" />
          </div>
        </button>
      </div>

      {/* Connected Devices Grid */}
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
            <Activity className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
            {t('dash.fleetTitle')}
          </h2>
        </div>

        {nodes.length === 0 ? (
          <div className="m3-card p-10 text-center space-y-3">
            <div
              className="w-14 h-14 rounded-[20px] mx-auto flex items-center justify-center"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <Server className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold">{t('dash.fleetEmptyTitle')}</h3>
            <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--md-on-surface-variant)' }}>
              {t('dash.fleetEmptyDesc')}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {nodes.map((node, idx) => {
              const cpu = node.telemetry?.cpu_usage_percent ?? 0;
              const ram =
                node.telemetry && node.telemetry.memory_total_bytes > 0
                  ? (node.telemetry.memory_used_bytes / node.telemetry.memory_total_bytes) * 100
                  : 0;
              return (
                <div
                  key={node.id}
                  className="m3-card m3-card-interactive p-5 flex flex-col justify-between gap-4 m3-enter"
                  style={{ animationDelay: `${idx * 35}ms` }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                            node.status === 'online' ? 'animate-pulse' : ''
                          }`}
                          style={{
                            background:
                              node.status === 'online'
                                ? 'var(--md-online)'
                                : 'var(--md-on-surface-muted)',
                          }}
                        />
                        <h3 className="font-bold text-base truncate">{node.hostname}</h3>
                      </div>
                      <div
                        className="text-[11px] font-mono mt-1 truncate"
                        style={{ color: 'var(--md-on-surface-muted)' }}
                      >
                        {node.os_info} · {node.arch}
                      </div>
                    </div>

                    <span
                      className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full shrink-0"
                      style={
                        node.status === 'online'
                          ? { background: 'var(--md-online-container)', color: 'var(--md-online)' }
                          : { background: 'var(--md-offline-container)', color: 'var(--md-offline)' }
                      }
                    >
                      {node.status === 'online' ? t('common.online') : t('common.offline')}
                    </span>
                  </div>

                  {node.telemetry && (
                    <div
                      className="rounded-2xl p-3 space-y-2 text-[11px] font-mono"
                      style={{ background: 'var(--md-surface-low)' }}
                    >
                      <div className="flex items-center justify-between">
                        <span style={{ color: 'var(--md-on-surface-variant)' }}>CPU</span>
                        <span className="font-semibold tabular-nums">{cpu.toFixed(1)}%</span>
                      </div>
                      <div
                        className="w-full h-1.5 rounded-full overflow-hidden"
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${Math.min(100, cpu)}%`, background: 'var(--md-primary)' }}
                        />
                      </div>

                      <div className="flex items-center justify-between pt-1">
                        <span style={{ color: 'var(--md-on-surface-variant)' }}>RAM</span>
                        <span className="font-semibold tabular-nums">
                          {formatBytes(node.telemetry.memory_used_bytes)}
                        </span>
                      </div>
                      <div
                        className="w-full h-1.5 rounded-full overflow-hidden"
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-500"
                          style={{ width: `${Math.min(100, ram)}%`, background: 'var(--md-tertiary)' }}
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap gap-1 min-w-0">
                      {node.tags.slice(0, 3).map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] font-mono px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--md-surface-container)',
                            color: 'var(--md-on-surface-variant)',
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => onOpenNode(node.id, 'overview')}
                        className="m3-btn-tonal px-3 py-1.5 text-xs inline-flex items-center gap-1"
                      >
                        {t('dash.openNode')}
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </button>
                      {node.status === 'online' && user.role !== 'viewer' && (
                        <button
                          onClick={() => onOpenNode(node.id, 'terminal')}
                          className="m3-btn-filled p-2"
                          title={t('node.openTerminal')}
                        >
                          <Terminal className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom 2-Column Bento: Recent Activity + Recent Replays */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="m3-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <ScrollText className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {t('dash.recentActivity')}
            </h3>
            <button
              onClick={() => onNavigateGlobal('security')}
              className="m3-btn-tonal px-3 py-1 text-[11px]"
            >
              Audit Log
            </button>
          </div>
          {audit.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('dash.noActivity')}
            </p>
          ) : (
            <div className="space-y-2">
              {audit.slice(0, 5).map((log) => (
                <div
                  key={log.id}
                  className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-xs font-mono"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="min-w-0 truncate">
                    <span className="font-semibold">{log.actor_username}</span>{' '}
                    <span style={{ color: 'var(--md-primary)' }}>{log.action}</span>{' '}
                    <span style={{ color: 'var(--md-on-surface-muted)' }}>{log.target}</span>
                  </div>
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="m3-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <History className="w-4 h-4" style={{ color: 'var(--md-primary)' }} />
              {t('dash.recentReplays')}
            </h3>
            <button
              onClick={() => onNavigateGlobal('replays')}
              className="m3-btn-tonal px-3 py-1 text-[11px]"
            >
              {t('nav.replays')}
            </button>
          </div>
          {recordings.length === 0 ? (
            <p className="text-xs" style={{ color: 'var(--md-on-surface-muted)' }}>
              {t('dash.noReplays')}
            </p>
          ) : (
            <div className="space-y-2">
              {recordings.slice(0, 5).map((rec) => (
                <div
                  key={rec.id}
                  className="px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-2 text-xs font-mono"
                  style={{ background: 'var(--md-surface-low)' }}
                >
                  <div className="min-w-0 truncate">
                    <span className="font-semibold">{rec.hostname ?? rec.node_id.slice(0, 8)}</span>{' '}
                    <span style={{ color: 'var(--md-on-surface-muted)' }}>· {rec.user_id}</span>
                  </div>
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--md-on-surface-muted)' }}>
                    {new Date(rec.started_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
