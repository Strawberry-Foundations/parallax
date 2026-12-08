interface SparklineProps {
  values: number[];
  max?: number;
  height?: number;
}

export function Sparkline({ values, max = 100, height = 42 }: SparklineProps) {
  const width = 220;
  if (values.length < 2) {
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
  const points = values.map((v, i) => {
    const x = i * stepX;
    const clamped = Math.max(0, Math.min(ceiling, v));
    const y = height - (clamped / ceiling) * (height - 6) - 3;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const areaPoints = `0,${height} ${points.join(' ')} ${width},${height}`;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full overflow-visible"
      style={{ height, color: 'var(--md-primary)' }}
      preserveAspectRatio="none"
    >
      <polygon points={areaPoints} fill="currentColor" fillOpacity="0.14" />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinejoin="round"
        strokeLinecap="round"
        points={points.join(' ')}
      />
    </svg>
  );
}
