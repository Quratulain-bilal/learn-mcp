import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { formatMoney, useWidget } from "../shared/useWidget";

/**
 * PERFORMANCE DASHBOARD, shown with get_performance. The KPI cards a trader checks
 * first: total P&L, win rate, best and worst setup, average R, max drawdown. Numbers
 * only — no chart, so it stays small and works even in plain-text clients.
 */

interface Kpi {
  label: string;
  value: string;
  good: boolean | null;
}
interface PerformanceData {
  period: string;
  kpis: Kpi[];
  best_setup: { setup: string; pnl: number; trades: number } | null;
  worst_setup: { setup: string; pnl: number; trades: number } | null;
}

function PerformanceWidget() {
  const { data, error } = useWidget<PerformanceData>("Performance");
  if (error) return <p className="widget error">{error}</p>;
  if (!data) return <p className="widget muted">Loading performance…</p>;
  return (
    <div className="widget">
      <h1>
        Performance <span className="muted">({data.period})</span>
      </h1>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 8 }}>
        {data.kpis.map((k) => (
          <div key={k.label} className="block" style={{ border: "1px solid var(--w-border)", borderRadius: 8, padding: 10 }}>
            <div className="kpi-label">{k.label}</div>
            <div
              style={{
                fontSize: 20,
                fontWeight: 700,
                color:
                  k.good === true
                    ? "var(--w-success, #27ae60)"
                    : k.good === false
                      ? "var(--w-danger, #c0392b)"
                      : "var(--w-text)",
              }}
            >
              {k.value}
            </div>
          </div>
        ))}
      </div>
      {(data.best_setup || data.worst_setup) && (
        <div className="block" style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
          {data.best_setup && (
            <div>
              <div className="kpi-label">Best setup</div>
              <div>
                {data.best_setup.setup} · {formatMoney(data.best_setup.pnl)} ({data.best_setup.trades} trades)
              </div>
            </div>
          )}
          {data.worst_setup && (
            <div>
              <div className="kpi-label">Worst setup</div>
              <div>
                {data.worst_setup.setup} · {formatMoney(data.worst_setup.pnl)} ({data.worst_setup.trades} trades)
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PerformanceWidget />
  </StrictMode>,
);
