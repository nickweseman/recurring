-- Recurring Auditor D1 Schema (0001_init.sql)

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  institution TEXT,
  type TEXT NOT NULL DEFAULT 'other', -- checking | savings | credit | loan | investment | other
  subtype TEXT,
  mask TEXT,
  current_balance REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  is_active INTEGER NOT NULL DEFAULT 1,
  last_synced_at TEXT,
  last_transaction_date TEXT,
  owner_hint TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  date TEXT NOT NULL, -- YYYY-MM-DD
  amount REAL NOT NULL, -- negative = outflow, positive = inflow/refund
  merchant_raw TEXT NOT NULL,
  merchant_normalized TEXT NOT NULL,
  category TEXT,
  is_pending INTEGER NOT NULL DEFAULT 0,
  is_transfer INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  raw_json TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id)
);
CREATE INDEX IF NOT EXISTS idx_tx_account_date ON transactions(account_id, date);
CREATE INDEX IF NOT EXISTS idx_tx_merchant_norm ON transactions(merchant_normalized);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);

CREATE TABLE IF NOT EXISTS merchant_aliases (
  raw_normalized TEXT PRIMARY KEY,
  canonical_name TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS series (
  id TEXT PRIMARY KEY,
  merchant_key TEXT NOT NULL,
  display_name TEXT NOT NULL,
  account_id TEXT NOT NULL,
  series_type TEXT NOT NULL DEFAULT 'expense', -- expense | income | transfer | cc_payment
  status TEXT NOT NULL DEFAULT 'active', -- active | review | predicted_from_email | cancelled | dismissed
  cadence TEXT NOT NULL, -- weekly | biweekly | twice_monthly | monthly | quarterly | semiannual | annual | custom
  cadence_days INTEGER,
  anchor_days_json TEXT NOT NULL DEFAULT '[]',
  amount_model TEXT NOT NULL DEFAULT 'fixed', -- fixed | variable
  expected_amount REAL NOT NULL,
  amount_min REAL NOT NULL,
  amount_max REAL NOT NULL,
  amount_median REAL NOT NULL,
  seasonal_note TEXT,
  confidence REAL NOT NULL,
  confidence_reason TEXT NOT NULL,
  evidence_tx_ids_json TEXT NOT NULL DEFAULT '[]',
  first_seen TEXT,
  last_seen TEXT,
  next_expected_date TEXT,
  next_window_days INTEGER NOT NULL DEFAULT 5,
  cancel_by_date TEXT,
  cancel_lead_days INTEGER,
  owner_tag TEXT, -- unassigned by default
  tax_relevant INTEGER NOT NULL DEFAULT 0,
  category_inferred TEXT,
  last_used_at TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'detected', -- detected | email | manual
  is_locked INTEGER NOT NULL DEFAULT 0, -- user edited
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_series_status ON series(status);
CREATE INDEX IF NOT EXISTS idx_series_next_date ON series(next_expected_date);

CREATE TABLE IF NOT EXISTS series_corrections (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  merchant_key TEXT NOT NULL,
  account_id TEXT NOT NULL,
  action TEXT NOT NULL, -- dismiss | cancel | rename | override_cadence | override_amount | merge | split | owner | tax | notes | confirm
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_corrections_series ON series_corrections(series_id);
CREATE INDEX IF NOT EXISTS idx_corrections_merchant ON series_corrections(merchant_key, account_id);

CREATE TABLE IF NOT EXISTS occurrences (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  expected_date TEXT NOT NULL,
  expected_amount REAL NOT NULL,
  state TEXT NOT NULL, -- expected | matched | matched_amount_changed | overdue | unknown_stale | missed_dismissed | pending_match
  matched_tx_id TEXT,
  actual_date TEXT,
  actual_amount REAL,
  note TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_occ_series ON occurrences(series_id, expected_date);

CREATE TABLE IF NOT EXISTS findings (
  id TEXT PRIMARY KEY,
  dedup_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL, -- new_series | price_increase | price_decrease | duplicate_suspected | trial_converted | overdue | cancel_by_soon | series_stopped | amount_out_of_range | account_stale_affecting_series | moved_card_suspected | overlap_suspected | cashflow_warning
  series_id TEXT,
  related_series_id TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  monthly_impact REAL NOT NULL DEFAULT 0,
  annual_impact REAL NOT NULL DEFAULT 0,
  suggested_action TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- open | dismissed | snoozed
  snoozed_until TEXT,
  emailed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_findings_status ON findings(status);

CREATE TABLE IF NOT EXISTS card_rules (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  card_name TEXT NOT NULL,
  base_rate_pct REAL NOT NULL DEFAULT 2.0,
  category_rates_json TEXT NOT NULL DEFAULT '{}',
  annual_fee REAL NOT NULL DEFAULT 0,
  annual_credits_json TEXT NOT NULL DEFAULT '[]', -- [{name, amount, used}]
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS decision_logs (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  decision TEXT NOT NULL, -- keep | cancel | review_later
  reason TEXT,
  next_review_date TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_decisions_series ON decision_logs(series_id);

CREATE TABLE IF NOT EXISTS email_evidence (
  id TEXT PRIMARY KEY,
  series_id TEXT,
  message_id TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  received_at TEXT NOT NULL,
  signal_type TEXT NOT NULL, -- trial | renewal | price_change | receipt
  extracted_merchant TEXT,
  extracted_amount REAL,
  extracted_cancel_by TEXT,
  snippet TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS descriptor_cache (
  descriptor TEXT PRIMARY KEY,
  decoded_name TEXT NOT NULL,
  category TEXT,
  confidence REAL NOT NULL,
  source TEXT NOT NULL, -- workers_ai | heuristic | user
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS action_packet_cache (
  series_id TEXT PRIMARY KEY,
  packet_json TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS overlap_dismissals (
  overlap_key TEXT PRIMARY KEY,
  dismissed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_state (
  source TEXT PRIMARY KEY, -- monarch | yahoo
  status TEXT NOT NULL DEFAULT 'idle', -- idle | running | ok | degraded | error
  cursor_json TEXT,
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT,
  accounts_synced INTEGER NOT NULL DEFAULT 0,
  transactions_synced INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS backtest_runs (
  id TEXT PRIMARY KEY,
  as_of_date TEXT NOT NULL,
  horizon_days INTEGER NOT NULL,
  precision_score REAL NOT NULL,
  recall_score REAL NOT NULL,
  f1_score REAL NOT NULL,
  true_positives INTEGER NOT NULL,
  false_positives INTEGER NOT NULL,
  false_negatives INTEGER NOT NULL,
  details_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- OAuth 2.1 tables for dual-auth MCP server
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_secret_hash TEXT,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  grant_types_json TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  token_type TEXT NOT NULL, -- access | refresh
  family_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  audience TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  rotated_to_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_tokens_family ON oauth_tokens(family_id);

CREATE TABLE IF NOT EXISTS oauth_dcr_rate_limit (
  ip_key TEXT PRIMARY KEY,
  window_start TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
);
