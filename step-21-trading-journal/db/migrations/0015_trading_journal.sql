-- 0015: TRADELENS trading-journal schema (capstone).
--
-- Only ADDS tables, so the step-20 tables (imports, import_rows, billing, …) keep working:
-- the reused bulk-import tables double as the CSV trade import from Extra 1.
--
-- 3NF design (the point of step 05, reused here):
--   accounts   a broker account is named once per company, trades only reference it.
--   setups     a trading setup (e.g. "breakout") is a lookup; trades reference setup_id,
--              never a repeated setup name.
--   rules      the trader's own playbook rules; the weekly-review skill reads them.
--   trades     the fact table: one row per closed trade, keyed by (org_id, trade_id),
--              referencing account and setup — no duplicated names anywhere.
--
-- Every table carries org_id and the same row-level security policy as every other
-- business table: USING and WITH CHECK on current_setting('app.tenant_id', true),
-- which fails closed when the setting is missing.

CREATE TABLE accounts (
  org_id    text        NOT NULL,
  account_id uuid       NOT NULL,
  name      text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  broker    text        CHECK (broker IS NULL OR length(broker) <= 40),
  currency  text        NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, account_id)
);

CREATE TABLE setups (
  org_id    text        NOT NULL,
  setup_id  uuid        NOT NULL,
  name      text        NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  PRIMARY KEY (org_id, setup_id)
);

-- Setup names are unique per company, case-insensitively ("Breakout" = "breakout").
-- A table constraint can't hold an expression, so this is a unique index instead.
CREATE UNIQUE INDEX setups_org_lower_name_key ON setups (org_id, lower(name));

CREATE TABLE rules (
  org_id   text        NOT NULL,
  rule_id  uuid        NOT NULL,
  title    text        NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body     text        NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  active   boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, rule_id)
);

CREATE TABLE trades (
  org_id      text        NOT NULL,
  trade_id    uuid        NOT NULL,
  account_id  uuid        NOT NULL,
  setup_id    uuid,
  symbol      text        NOT NULL CHECK (length(symbol) BETWEEN 1 AND 24),
  side        text        NOT NULL CHECK (side IN ('buy', 'sell', 'long', 'short')),
  quantity    numeric(18,6) NOT NULL CHECK (quantity > 0),
  entry_price numeric(18,6) NOT NULL CHECK (entry_price >= 0),
  exit_price  numeric(18,6) CHECK (exit_price IS NULL OR exit_price >= 0),
  closed_at   timestamptz NOT NULL,
  pnl         numeric(18,2),
  note        text        CHECK (note IS NULL OR length(note) <= 1000),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, trade_id),
  FOREIGN KEY (org_id, account_id) REFERENCES accounts (org_id, account_id),
  FOREIGN KEY (org_id, setup_id)   REFERENCES setups   (org_id, setup_id),
  CHECK (exit_price IS NULL OR pnl IS NOT NULL)
);

CREATE INDEX trades_closed_at_idx ON trades (org_id, closed_at DESC);
CREATE INDEX trades_account_idx    ON trades (org_id, account_id, closed_at DESC);

ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts FORCE  ROW LEVEL SECURITY;
ALTER TABLE setups   ENABLE ROW LEVEL SECURITY;
ALTER TABLE setups   FORCE  ROW LEVEL SECURITY;
ALTER TABLE rules    ENABLE ROW LEVEL SECURITY;
ALTER TABLE rules    FORCE  ROW LEVEL SECURITY;
ALTER TABLE trades   ENABLE ROW LEVEL SECURITY;
ALTER TABLE trades   FORCE  ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON accounts TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON setups TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON rules TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE POLICY tenant_isolation ON trades TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON accounts, setups, rules, trades TO mcp_connector;
