import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { formatMoney, useWidget } from "../shared/useWidget";

/**
 * PLAN AND USAGE, shown with get_my_plan. Payment never happens in this widget: the
 * upgrade buttons open a short-lived signed link in the browser with the STANDARD
 * app.openLink call, and Stripe Checkout takes over from there, outside the chat.
 */

interface PlanData {
  plan: { id: string; name: string; price_usd_cents: number; status: string };
  usage: { month: string; calls: { used: number; limit: number }; ai: { used: number; limit: number } };
  upgrades: { plan: string; name: string; price_usd_cents: number; url: string }[];
  is_admin: boolean;
}

function Meter({ label, used, limit }: { label: string; used: number; limit: number }) {
  const pct = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));
  return (
    <div className="block">
      <div className="kpi-label">
        {label}: {used.toLocaleString()} of {limit.toLocaleString()} ({pct}%)
      </div>
      <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={label}
        style={{ height: 8, borderRadius: 4, background: "var(--w-bg-2)", border: "1px solid var(--w-border)", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: pct >= 90 ? "var(--w-danger, #c0392b)" : "var(--w-accent)" }} />
      </div>
    </div>
  );
}

function PlanWidget() {
  const { app, data, error } = useWidget<PlanData>("Plan");
  if (error) return <p className="widget error">{error}</p>;
  if (!data) return <p className="widget muted">Loading your plan…</p>;
  const price = data.plan.price_usd_cents ? `${formatMoney(data.plan.price_usd_cents / 100, "USD")}/month` : "free";
  return (
    <div className="widget">
      <h1>
        {data.plan.name} plan <span className="muted">({price}, {data.plan.status})</span>
      </h1>
      <Meter label={`Tool calls in ${data.usage.month}`} used={data.usage.calls.used} limit={data.usage.calls.limit} />
      <Meter label="AI searches" used={data.usage.ai.used} limit={data.usage.ai.limit} />
      {data.upgrades.length > 0 && (
        <div className="block">
          <h2>Upgrade (opens Stripe in your browser, test mode)</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {data.upgrades.map((u) => (
              <button key={u.plan} type="button" style={{ minHeight: 44 }} onClick={() => app?.openLink({ url: u.url })}>
                {u.name}: {formatMoney(u.price_usd_cents / 100, "USD")}/month
              </button>
            ))}
          </div>
        </div>
      )}
      {!data.is_admin && <p className="muted block">Only admins of your company can change the plan.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlanWidget />
  </StrictMode>,
);
