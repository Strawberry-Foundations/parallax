interface RingGaugeProps {
  percent: number;
  size?: number;
  strokeWidth?: number;
  label?: string;
}

export function RingGauge({
  percent,
  size = 64,
  strokeWidth = 7,
  label,
}: RingGaugeProps) {
  const clamped = Math.max(0, Math.min(100, percent));
  const r = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * r;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--md-surface-container)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--md-primary)"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{
            transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1.28, 0.36, 1)',
          }}
        />
      </svg>
      <span className="absolute text-[11px] font-mono font-bold tabular-nums">
        {label ?? `${clamped.toFixed(0)}%`}
      </span>
    </div>
  );
}
