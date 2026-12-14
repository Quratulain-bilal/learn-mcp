-- 0016: sample trading data for the demo company (the capstone's seed source).
--
-- The tests and the first-time experience need a company WITH trades: isolation tests
-- check that the demo company's rows are visible to itself and to nobody else, and
-- npm run db:seed -- --org <your company id> copies these rows into any other company
-- (parents first: accounts and setups, then rules and trades, all under the new org_id
-- with the SAME ids, so every (org_id, uuid) foreign key still matches).

INSERT INTO accounts (org_id, account_id, name, broker, currency) VALUES
  ('demo', '11111111-1111-4111-8111-111111111111', 'Main account', 'Demo Broker', 'USD');

INSERT INTO setups (org_id, setup_id, name) VALUES
  ('demo', '22222222-2222-4222-8222-222222222222', 'breakout'),
  ('demo', '33333333-3333-4333-8333-333333333333', 'pullback');

INSERT INTO rules (org_id, rule_id, title, body, active) VALUES
  ('demo', '44444444-4444-4444-8444-444444444444', 'Risk per trade',
   'Never risk more than 1% of account equity on a single trade.', true),
  ('demo', '55555555-5555-4555-8555-555555555555', 'No revenge trading',
   'After two consecutive losses, stop trading for the day.', true);

-- Five winners, three losers: enough for win rate, PnL, equity curve, calendar and
-- per-setup stats to all show something real. One trade has no setup on purpose, so
-- the NULL-able FK is exercised too.
INSERT INTO trades (org_id, trade_id, account_id, setup_id, symbol, side, quantity,
                    entry_price, exit_price, closed_at, pnl, note) VALUES
  ('demo', '66666666-6666-4666-8666-666666666601', '11111111-1111-4111-8111-111111111111',
   '22222222-2222-4222-8222-222222222222', 'AAPL', 'long', 100, 231.50, 234.80,
   '2026-10-06T14:30:00Z', 330.00, 'Clean breakout above the range high.'),
  ('demo', '66666666-6666-4666-8666-666666666602', '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333', 'EURUSD', 'sell', 10000, 1.0912, 1.0875,
   '2026-10-08T09:15:00Z', 37.00, 'Fade of the London open high.'),
  ('demo', '66666666-6666-4666-8666-666666666603', '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333', 'TSLA', 'long', 50, 262.40, 258.10,
   '2026-10-13T15:45:00Z', -215.00, 'Stopped out under the pullback low.'),
  ('demo', '66666666-6666-4666-8666-666666666604', '11111111-1111-4111-8111-111111111111',
   '22222222-2222-4222-8222-222222222222', 'NVDA', 'long', 40, 184.20, 191.60,
   '2026-10-20T16:05:00Z', 296.00, 'Gap-and-go after earnings.'),
  ('demo', '66666666-6666-4666-8666-666666666605', '11111111-1111-4111-8111-111111111111',
   '22222222-2222-4222-8222-222222222222', 'BTCUSD', 'long', 0.5, 118400.00, 121250.00,
   '2026-10-27T22:40:00Z', 1425.00, 'Range breakout with volume.'),
  ('demo', '66666666-6666-4666-8666-666666666606', '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333', 'MSFT', 'short', 60, 512.30, 516.90,
   '2026-11-03T14:55:00Z', -276.00, 'Short into resistance, squeezed out.'),
  ('demo', '66666666-6666-4666-8666-666666666607', '11111111-1111-4111-8111-111111111111',
   '33333333-3333-4333-8333-333333333333', 'AMZN', 'long', 80, 232.10, 235.40,
   '2026-11-10T15:20:00Z', 264.00, 'Pullback to the 20-day line, held.'),
  ('demo', '66666666-6666-4666-8666-666666666608', '11111111-1111-4111-8111-111111111111',
   NULL, 'SPY', 'long', 30, 684.20, 682.00,
   '2026-11-17T19:45:00Z', -66.00, 'Oversized position: broke the risk rule.');
