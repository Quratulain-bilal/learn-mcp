import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { formatMoney, useWidget } from "../shared/useWidget";

/**
 * TRADING CALENDAR, shown with get_trade_calendar. A month grid where each day is
 * green (profit), red (loss), grey (no trades) or blank (future). The pattern a table
 * can't show — "which days was I green?" — is visible at a glance.
 */

interface DayCell {
  day: number;
  pnl: number | null;
  trades: number;
}
interface CalendarData {
  year: number;
  month: number; // 1-12
  days: DayCell[];
  month_pnl: number;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function CalendarWidget() {
  const { data, error } = useWidget<CalendarData>("Calendar");
  if (error) return <p className="widget error">{error}</p>;
  if (!data) return <p className="widget muted">Loading calendar…</p>;

  const first = new Date(Date.UTC(data.year, data.month - 1, 1)).getUTCDay();
  const cells: (DayCell | null)[] = [...Array(first).fill(null), ...data.days];
  while (cells.length % 7 !== 0) cells.push(null);

  return (
    <div className="widget">
      <h1>
        {MONTHS[data.month - 1]} {data.year}{" "}
        <span
          style={{
            color:
              data.month_pnl > 0
                ? "var(--w-success, #27ae60)"
                : data.month_pnl < 0
                  ? "var(--w-danger, #c0392b)"
                  : undefined,
          }}
        >
          {formatMoney(data.month_pnl)}
        </span>
      </h1>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 }}>
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <div key={i} className="muted" style={{ textAlign: "center", fontWeight: 600, fontSize: 12 }}>
            {d}
          </div>
        ))}
        {cells.map((cell, i) => {
          if (!cell) return <div key={i} style={{ minHeight: 44 }} />;
          const bg =
            cell.pnl === null
              ? "var(--w-bg-2)"
              : cell.pnl > 0
                ? "var(--w-success, #27ae60)"
                : cell.pnl < 0
                  ? "var(--w-danger, #c0392b)"
                  : "var(--w-bg-2)";
          return (
            <div
              key={i}
              title={cell.pnl !== null ? `${formatMoney(cell.pnl)} from ${cell.trades} trades` : "No trades"}
              style={{
                minHeight: 44,
                borderRadius: 6,
                background: bg,
                color: cell.pnl !== null && cell.pnl !== 0 ? "#fff" : "var(--w-text)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                fontSize: 12,
                border: "1px solid var(--w-border)",
                opacity: cell.pnl === null ? 0.5 : 1,
              }}
            >
              <strong>{cell.day}</strong>
              {cell.pnl !== null && <span style={{ fontSize: 10 }}>{formatMoney(cell.pnl)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <CalendarWidget />
  </StrictMode>,
);
