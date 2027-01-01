export type AccountType = 'checking' | 'savings' | 'credit' | 'loan' | 'investment' | 'other';

export interface Account {
  id: string;
  name: string;
  institution?: string | null;
  type: AccountType;
  subtype?: string | null;
  mask?: string | null;
  current_balance?: number | null;
  currency: string;
  is_active: boolean;
  last_synced_at?: string | null;
  last_transaction_date?: string | null;
  owner_hint?: string | null;
}

export interface Transaction {
  id: string;
  account_id: string;
  date: string; // YYYY-MM-DD
  amount: number; // negative = outflow, positive = inflow/refund
  merchant_raw: string;
  merchant_normalized?: string;
  category?: string | null;
  is_pending?: boolean;
  is_transfer?: boolean;
  notes?: string | null;
}

export type Cadence =
  | 'weekly'
  | 'biweekly'
  | 'twice_monthly'
  | 'monthly'
  | 'quarterly'
  | 'semiannual'
  | 'annual'
  | 'custom';

export type SeriesType = 'expense' | 'income' | 'transfer' | 'cc_payment';

export type SeriesStatus =
  | 'active'
  | 'review'
  | 'predicted_from_email'
  | 'cancelled'
  | 'dismissed';

export type AmountModel = 'fixed' | 'variable';

export interface Series {
  id: string;
  merchant_key: string;
  display_name: string;
  account_id: string;
  series_type: SeriesType;
  status: SeriesStatus;
  cadence: Cadence;
  cadence_days: number;
  anchor_days: number[];
  amount_model: AmountModel;
  expected_amount: number; // positive magnitude
  amount_min: number;
  amount_max: number;
  amount_median: number;
  seasonal_note?: string | null;
  confidence: number; // 0..1
  confidence_reason: string;
  evidence_tx_ids: string[];
  first_seen: string;
  last_seen: string;
  next_expected_date: string;
  next_window_days: number;
  cancel_by_date: string;
  cancel_lead_days: number;
  owner_tag?: string | null;
  tax_relevant: boolean;
  category_inferred?: string | null;
  last_used_at?: string | null;
  notes?: string | null;
  source: 'detected' | 'email' | 'manual';
  is_locked: boolean;
  price_step?: {
    old_amount: number;
    new_amount: number;
    change_pct: number;
    changed_at: string;
    is_trial_conversion: boolean;
  } | null;
}

export type OccurrenceState =
  | 'expected'
  | 'matched'
  | 'matched_amount_changed'
  | 'overdue'
  | 'unknown_stale'
  | 'missed_dismissed'
  | 'pending_match';

export interface Occurrence {
  id: string;
  series_id: string;
  expected_date: string;
  expected_amount: number;
  state: OccurrenceState;
  matched_tx_id?: string | null;
  actual_date?: string | null;
  actual_amount?: number | null;
  note?: string | null;
}

export type FindingType =
  | 'new_series'
  | 'price_increase'
  | 'price_decrease'
  | 'duplicate_suspected'
  | 'trial_converted'
  | 'overdue'
  | 'cancel_by_soon'
  | 'series_stopped'
  | 'amount_out_of_range'
  | 'account_stale_affecting_series'
  | 'moved_card_suspected'
  | 'overlap_suspected'
  | 'cashflow_warning';

export interface Finding {
  id: string;
  dedup_key: string;
  type: FindingType;
  series_id?: string | null;
  related_series_id?: string | null;
  title: string;
  summary: string;
  evidence: Record<string, unknown>;
  monthly_impact: number;
  annual_impact: number;
  suggested_action: string;
  status: 'open' | 'dismissed' | 'snoozed';
  snoozed_until?: string | null;
  emailed_at?: string | null;
  created_at: string;
}

export interface SeriesCorrection {
  id: string;
  series_id: string;
  merchant_key: string;
  account_id: string;
  action:
    | 'dismiss'
    | 'cancel'
    | 'rename'
    | 'override_cadence'
    | 'override_amount'
    | 'merge'
    | 'split'
    | 'owner'
    | 'tax'
    | 'notes'
    | 'confirm';
  payload: Record<string, unknown>;
  created_at: string;
}

export interface AppSettings {
  digest_channel: 'email' | 'in_app' | 'both';
  digest_cadence: 'daily' | 'weekly' | 'on_change';
  cancel_lead_annual_days: number;
  cancel_lead_monthly_days: number;
  match_window_days: number;
  stale_account_days: number;
  forecast_horizon_days: number;
  cashflow_min_threshold: number;
  include_secondary_accounts_in_duplicates: boolean;
  owner_labels: string[];
}

export const DEFAULT_SETTINGS: AppSettings = {
  digest_channel: 'both',
  digest_cadence: 'on_change',
  cancel_lead_annual_days: 14,
  cancel_lead_monthly_days: 3,
  match_window_days: 5,
  stale_account_days: 4,
  forecast_horizon_days: 90,
  cashflow_min_threshold: 1500,
  include_secondary_accounts_in_duplicates: true,
  owner_labels: ['Primary', 'Partner', 'Shared', 'Household'],
};

export interface CardCredit {
  name: string;
  amount: number;
  used: number;
}

export interface CardRule {
  id: string;
  account_id?: string | null;
  card_name: string;
  base_rate_pct: number;
  category_rates: Record<string, number>;
  annual_fee: number;
  annual_credits: CardCredit[];
}

export interface BacktestReport {
  as_of_date: string;
  horizon_days: number;
  precision: number;
  recall: number;
  f1: number;
  true_positives: number;
  false_positives: number;
  false_negatives: number;
  matched_examples: Array<{ series_name: string; expected_date: string; actual_date: string; amount: number }>;
  missed_examples: Array<{ merchant: string; date: string; amount: number }>;
  false_positive_examples: Array<{ series_name: string; expected_date: string; expected_amount: number }>;
}
