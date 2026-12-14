-- 0014: SERVER-SIDE BILLING MAPPING (step 20 hardening).

ALTER TABLE stripe_events ADD COLUMN IF NOT EXISTS event_created bigint NOT NULL DEFAULT 0;
ALTER TABLE company_plans ADD COLUMN IF NOT EXISTS last_event_created bigint NOT NULL DEFAULT 0;

CREATE TABLE stripe_checkout_sessions (
  session_id             text        PRIMARY KEY CHECK (session_id ~ '^cs_[A-Za-z0-9_]+$'),
  org_id                 text        NOT NULL,
  plan_id                text        NOT NULL REFERENCES plans (plan_id),
  requested_by           text        NOT NULL,
  status                 text        NOT NULL CHECK (status IN ('pending', 'completed', 'expired')),
  created_at             timestamptz NOT NULL DEFAULT now(),
  completed_at           timestamptz,
  stripe_customer_id     text,
  stripe_subscription_id text
);

ALTER TABLE stripe_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_checkout_sessions FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_checkout_sessions TO mcp_connector
  USING      (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON stripe_checkout_sessions TO mcp_connector;

CREATE OR REPLACE FUNCTION billing_checkout_session(p_session_id text)
RETURNS TABLE (session_id text, org_id text, plan_id text, requested_by text, status text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT s.session_id, s.org_id, s.plan_id, s.requested_by, s.status
  FROM stripe_checkout_sessions s
  WHERE s.session_id = p_session_id
$$;

CREATE OR REPLACE FUNCTION billing_subscription_plan(p_subscription_id text)
RETURNS TABLE (org_id text, plan_id text, status text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT cp.org_id, cp.plan_id, cp.status
  FROM company_plans cp
  WHERE cp.stripe_subscription_id = p_subscription_id
$$;

REVOKE ALL ON FUNCTION billing_checkout_session(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION billing_subscription_plan(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_checkout_session(text) TO mcp_connector;
GRANT EXECUTE ON FUNCTION billing_subscription_plan(text) TO mcp_connector;
