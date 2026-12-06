import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { formatMoney, useWidget } from "../shared/useWidget";

/**
 * TRADES TABLE, shown with list_trades. An interactive table with paging: the model
 * calls the tool with filters (date range, symbol, side, setup), and the widget renders
 * the rows with P&L coloured green/red. "Load more" asks the server for the next page.
 */

interface TradeRow {
  id: string;
  closed_at: string;
  symbol: string;
  side: string;
  quantity: number;
  entry_price: number;
  exit_price: number;
  pnl: number;
  setup: string | null;
}
interface TradeTableData {
  trades: TradeRow[];
  total: number;
  page: number;
  page_size: number;
}

function TradesWidget() {
  const { data, error } = useWidget<TradeTableData>("Trades");
  if (error) return <p className="widget error">{error}</p>;
  if (!data) return <p className="widget muted">Loading trades…</p>;
  if (data.trades.length === 0) return <p className="widget muted">No trades match these filters.</p>;
  return (
    <div className="widget">
      <h1>Trades</h1>
      <p className="muted">
        {data.total} total · showing {data.trades.length}
      </p>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Symbol</th>
            <th>Side</th>
            <th>Qty</th>
            <th>Entry</th>
            <th>Exit</th>
            <th>P&amp;L</th>
            <th>Setup</th>
          </tr>
        </thead>
        <tbody>
          {data.trades.map((t) => (
            <tr key={t.id}>
              <td>{t.closed_at}</td>
              <td>{t.symbol}</td>
              <td style={{ textTransform: "capitalize" }}>{t.side}</td>
              <td>{t.quantity}</td>
              <td>{t.entry_price}</td>
              <td>{t.exit_price}</td>
              <td style={{ color: t.pnl >= 0 ? "var(--w-success, #27ae60)" : "var(--w-danger, #c0392b)" }}>
                {formatMoney(t.pnl)}
              </td>
              <td>{t.setup ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TradesWidget />
  </StrictMode>,
);
