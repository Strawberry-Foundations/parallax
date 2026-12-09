interface SparklineProps {
  values: number[];
  max?: number;
  height?: number;
  color?: string;
  compact?: boolean;
}

export function Sparkline({
  values,
  max = 100,
  height = 42,
  color = 'var(--md-primary)',
  compact = false,
}: SparklineProps) {
  const width = 220;
  if (values.length < 2) {
    if (compact) {
      return (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full overflow-visible opacity-40"
          style={{ height, color }}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line
            x1="0"
            y1={height - 3}
            x2={width}
            y2={height - 3}
            stroke="currentColor"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
        </svg>
      );
    }
    return (
      <div
        className="w-full flex items-center text-[11px] font-mono"
        style={{ height, color: 'var(--md-on-surface-muted)' }}
      >
        collecting samples…
      </div>
    );
  }

  const ceiling = Math.max(max, ...values, 1);
  const stepX = width / (values.length - 1);
  const pad = compact ? 2 : 3;
  const points = values.map((v, i) => {
    const x = i * stepX;
    const clamped = Math.max(0, Math.min(ceiling, v));
    const y = height - (clamped / ceiling) * (height - pad * 2) - pad;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPoints = `0,${height} ${points.join(' ')} ${width},${height}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible"
      style={{ height, color }}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polygon points={areaPoints} fill="currentColor" fillOpacity={compact ? '0.16' : '0.14'} />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth={compact ? '2' : '2.2'}
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points.join(' ')}
      />
    </svg>
  );
}
