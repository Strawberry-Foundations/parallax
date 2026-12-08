import { useEffect, useState } from 'react';
import { Copy, RefreshCw, ScrollText, Search } from 'lucide-react';
import { api } from '../api';
import type { NodeSummary } from '../types';

interface AgentLogsViewProps {
  node: NodeSummary | null;
  onToast: (msg: string) => void;
}

export function AgentLogsView({ node, onToast }: AgentLogsViewProps) {
  const [lines, setLines] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);

  async function refresh() {
    if (!node || node.status !== 'online') return;
    setLoading(true);
    try {
      const res = await api.fetchNodeLogs(node.id, 200);
      setLines(res.lines);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to fetch agent logs');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node?.id]);

  if (!node) return null;

  const filtered = filter.trim()
    ? lines.filter((l) => l.toLowerCase().includes(filter.toLowerCase()))
    : lines;

  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div>
          <h1 className="text-3xl m3-display flex items-center gap-2.5">
            <ScrollText className="w-6 h-6" style={{ color: 'var(--md-primary)' }} />
            Agent Logs · {node.hostname}
          </h1>
          <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
            Last 200 in-memory tracing log lines streamed from the agent over the Control Stream.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-3 top-2.5"
              style={{ color: 'var(--md-on-surface-muted)' }}
            />
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter logs…"
              className="m3-input pl-8 pr-3 py-1.5 text-xs font-mono rounded-full!"
            />
          </div>
          <button
            onClick={() => {
              navigator.clipboard?.writeText(filtered.join('\n'));
              onToast('Copied logs to clipboard');
            }}
            className="m3-btn-tonal px-3 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            Copy
          </button>
          <button
            onClick={refresh}
            disabled={loading || node.status !== 'online'}
            className="m3-btn-filled px-4 py-2 text-xs inline-flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="m3-card p-4 overflow-hidden">
        <pre
          className="rounded-2xl p-4 text-xs font-mono leading-relaxed max-h-[560px] overflow-auto whitespace-pre-wrap"
          style={{
            background: 'var(--md-surface-low)',
            color: 'var(--md-on-surface)',
          }}
        >
          {filtered.length === 0
            ? node.status === 'online'
              ? 'No matching log lines.'
              : 'Node is offline.'
            : filtered.join('\n')}
        </pre>
      </div>
    </div>
  );
}
