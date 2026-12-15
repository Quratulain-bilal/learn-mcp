-- 0017: the Stripe webhook finds its company from a KV binding this server writes
-- (billing:session:<id>, billing:subscription:<id>), so these two SECURITY DEFINER
-- lookups are no longer needed - and must not exist: a SECURITY DEFINER function
-- callable by the Worker's role bypasses row-level security.

DROP FUNCTION IF EXISTS billing_checkout_session(text);
DROP FUNCTION IF EXISTS billing_subscription_plan(text);
