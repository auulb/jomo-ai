import type { KpiCardItem } from './workbench-helpers';

export interface KpiGridProps {
  kpis: readonly KpiCardItem[];
}

export function KpiGrid({ kpis }: KpiGridProps) {
  return (
    <div class="kpi-grid">
      {kpis.map((kpi) => (
        <div key={kpi.label} class="kpi-card">
          <div class="kpi-label">{kpi.label}</div>
          <div class={`kpi-value kpi-value--${kpi.tone}`}>{kpi.value}</div>
          <div class="kpi-sub" title={kpi.sub}>
            {kpi.healthDot ? (
              <span class="health-dot-item">
                <span class={`dot ${kpi.healthWarn ? 'dot--warn' : ''}`} />
                <span>{kpi.sub}</span>
              </span>
            ) : (
              kpi.sub
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
