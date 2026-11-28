-- 0013: PLANS and BILLING (step 20).
--
-- Only ADDS tables, so earlier steps that share this database keep working. Billing is
-- company-level control data, like the tenants table: it is read and written in the
-- SHARED database whatever tier the company's business data is on.

-- The plans on sale. Reference data, the same for everyone, so no row-level security.
CREATE TABLE plans (
  plan_id            text    PRIMARY KEY CHECK (plan_id IN ('free', 'team', 'business')),
  name               text    NOT NULL,
  price_usd_cents    integer NOT NULL CHECK (price_usd_cents >= 0),  -- per company per month
  monthly_tool_calls integer NOT NULL CHECK (monthly_tool_calls > 0),
  monthly_ai_calls   integer NOT NULL CHECK (monthly_ai_calls > 0),  -- searches that run Workers AI
  sort               integer NOT NULL
);

INSERT INTO plans VALUES
  ('free',     'Free',        0,    300,    50, 1),
  ('team',     'Team',     4900,   3000,   500, 2),
  ('business', 'Business', 19900,  15000,  2500, 3);

-- Which plan each company is on. No row = the Free plan. Written only by the verified
-- Stripe webhook (never by a tool), read on every tool call (cached in KV for 60 s).
CREATE TABLE company_plans (
  org_id                 text        PRIMARY KEY,
  plan_id                text        NOT NULL REFERENCES plans (plan_id),
  status                 text        NOT NULL CHECK (status IN ('active', 'past_due', 'canceled')),
  stripe_customer_id     text,
  stripe_subscription_id text,
  current_period_end     timestamptz,
  updated_at             timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_plans TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Stripe events already handled. Stripe delivers webhooks at least once; a repeat is
-- recognised by its event id and ignored. Holds no company data, so no RLS.
CREATE TABLE stripe_events (
  event_id    text        PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]+$'),
  type        text        NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON plans TO mcp_connector;
GRANT SELECT, INSERT, UPDATE ON company_plans TO mcp_connector;
GRANT SELECT, INSERT ON stripe_events TO mcp_connector;
