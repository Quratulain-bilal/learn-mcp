import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { formatMoney, useWidget } from "../shared/useWidget";

/**
 * EQUITY CURVE, shown with get_equity_curve. A cumulative P&L line over time, so the
 * trader can see whether the account is growing or shrinking. Pure SVG: no chart library,
 * keeps the bundle small and the payload tiny.
 */

interface Point {
  date: string;
  cumulative: number;
}
interface EquityData {
  points: Point[];
  total_pnl: number;
  start_balance: number;
}

function EquityWidget() {
  const { data, error } = useWidget<EquityData>("Equity");
  if (error) return <p className="widget error">{error}</p>;
  if (!data || data.points.length === 0) return <p className="widget muted">Not enough trades for an equity curve yet.</p>;

  const w = 480;
  const h = 180;
  const pad = 8;
  const values = data.points.map((p) => p.cumulative);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const range = max - min || 1;
  const x = (i: number) => pad + (i / Math.max(1, data.points.length - 1)) * (w - 2 * pad);
  const y = (v: number) => h - pad - ((v - min) / range) * (h - 2 * pad);
  const path = data.points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.cumulative).toFixed(1)}`).join(" ");
  const zeroY = y(0).toFixed(1);
  const up = data.total_pnl >= 0;

  return (
    <div className="widget">
      <h1>
        Equity curve{" "}
        <span style={{ color: up ? "var(--w-success, #27ae60)" : "var(--w-danger, #c0392b)" }}>
          {formatMoney(data.total_pnl)}
        </span>
      </h1>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%", height: "auto" }} role="img" aria-label="Cumulative P and L over time">
        <line x1={pad} y1={zeroY} x2={w - pad} y2={zeroY} stroke="var(--w-border)" strokeDasharray="4 4" />
        <path d={path} fill="none" stroke={up ? "var(--w-success, #27ae60)" : "var(--w-danger, #c0392b)"} strokeWidth={2} />
      </svg>
      <p className="muted">
        {data.points.length} trading days · start balance {formatMoney(data.start_balance)}
      </p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <EquityWidget />
  </StrictMode>,
);
