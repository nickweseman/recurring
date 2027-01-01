import {
  Account,
  AppSettings,
  BacktestReport,
  CardRule,
  DEFAULT_SETTINGS,
  Finding,
  Occurrence,
  Series,
  SeriesCorrection,
  Transaction,
} from '../engine/types';
import { detectSeries } from '../engine/detect';
import { evaluateMatchesAndFindings } from '../engine/match';
import { buildSyntheticDataset } from '../engine/fixtures';
import { runBacktest } from '../engine/backtest';
import { addDays, normalizeMerchant } from '../engine/normalize';
import { Env, todayIso } from './env';

export async function getSettings(db: D1Database): Promise<AppSettings> {
  const row = await db
    .prepare("SELECT value_json FROM app_settings WHERE key = 'settings'")
    .first<{ value_json: string }>();
  if (!row) return { ...DEFAULT_SETTINGS };
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(row.value_json) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(db: D1Database, partial: Partial<AppSettings>): Promise<AppSettings> {
  const merged = { ...(await getSettings(db)), ...partial };
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO app_settings (key, value_json, updated_at) VALUES ('settings', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    )
    .bind(JSON.stringify(merged), now)
    .run();
  return merged;
}

export async function getAliases(db: D1Database): Promise<Record<string, string>> {
  const res = await db.prepare('SELECT raw_normalized, canonical_name FROM merchant_aliases').all<{
    raw_normalized: string;
    canonical_name: string;
  }>();
  const out: Record<string, string> = {};
  for (const r of res.results || []) {
    out[r.raw_normalized] = r.canonical_name;
  }
  return out;
}

export async function listAccounts(db: D1Database): Promise<Account[]> {
  const res = await db.prepare('SELECT * FROM accounts ORDER BY name ASC').all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    name: String(r.name),
    institution: (r.institution as string) || null,
    type: (r.type as Account['type']) || 'other',
    subtype: (r.subtype as string) || null,
    mask: (r.mask as string) || null,
    current_balance: typeof r.current_balance === 'number' ? r.current_balance : null,
    currency: String(r.currency || 'USD'),
    is_active: Boolean(r.is_active),
    last_synced_at: (r.last_synced_at as string) || null,
    last_transaction_date: (r.last_transaction_date as string) || null,
    owner_hint: (r.owner_hint as string) || null,
  }));
}

export async function listTransactions(db: D1Database, limit = 20000): Promise<Transaction[]> {
  const res = await db
    .prepare('SELECT * FROM transactions ORDER BY date ASC LIMIT ?')
    .bind(limit)
    .all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    account_id: String(r.account_id),
    date: String(r.date),
    amount: Number(r.amount),
    merchant_raw: String(r.merchant_raw),
    merchant_normalized: String(r.merchant_normalized || ''),
    category: (r.category as string) || null,
    is_pending: Boolean(r.is_pending),
    is_transfer: Boolean(r.is_transfer),
    notes: (r.notes as string) || null,
  }));
}

export async function listCorrections(db: D1Database): Promise<SeriesCorrection[]> {
  const res = await db
    .prepare('SELECT * FROM series_corrections ORDER BY created_at ASC')
    .all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    series_id: String(r.series_id),
    merchant_key: String(r.merchant_key),
    account_id: String(r.account_id),
    action: r.action as SeriesCorrection['action'],
    payload: JSON.parse(String(r.payload_json || '{}')),
    created_at: String(r.created_at),
  }));
}

export async function listSeries(db: D1Database): Promise<Series[]> {
  const res = await db
    .prepare('SELECT * FROM series ORDER BY expected_amount DESC')
    .all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    merchant_key: String(r.merchant_key),
    display_name: String(r.display_name),
    account_id: String(r.account_id),
    series_type: r.series_type as Series['series_type'],
    status: r.status as Series['status'],
    cadence: r.cadence as Series['cadence'],
    cadence_days: Number(r.cadence_days || 30),
    anchor_days: JSON.parse(String(r.anchor_days_json || '[]')),
    amount_model: (r.amount_model as Series['amount_model']) || 'fixed',
    expected_amount: Number(r.expected_amount),
    amount_min: Number(r.amount_min),
    amount_max: Number(r.amount_max),
    amount_median: Number(r.amount_median),
    seasonal_note: (r.seasonal_note as string) || null,
    confidence: Number(r.confidence),
    confidence_reason: String(r.confidence_reason || ''),
    evidence_tx_ids: JSON.parse(String(r.evidence_tx_ids_json || '[]')),
    first_seen: String(r.first_seen || ''),
    last_seen: String(r.last_seen || ''),
    next_expected_date: String(r.next_expected_date || ''),
    next_window_days: Number(r.next_window_days || 5),
    cancel_by_date: String(r.cancel_by_date || ''),
    cancel_lead_days: Number(r.cancel_lead_days || 3),
    owner_tag: (r.owner_tag as string) || null,
    tax_relevant: Boolean(r.tax_relevant),
    category_inferred: (r.category_inferred as string) || null,
    last_used_at: (r.last_used_at as string) || null,
    notes: (r.notes as string) || null,
    source: (r.source as Series['source']) || 'detected',
    is_locked: Boolean(r.is_locked),
  }));
}

export async function listOccurrences(db: D1Database): Promise<Occurrence[]> {
  const res = await db.prepare('SELECT * FROM occurrences ORDER BY expected_date ASC').all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    series_id: String(r.series_id),
    expected_date: String(r.expected_date),
    expected_amount: Number(r.expected_amount),
    state: r.state as Occurrence['state'],
    matched_tx_id: (r.matched_tx_id as string) || null,
    actual_date: (r.actual_date as string) || null,
    actual_amount: typeof r.actual_amount === 'number' ? r.actual_amount : null,
    note: (r.note as string) || null,
  }));
}

export async function listFindings(db: D1Database, status?: string): Promise<Finding[]> {
  const stmt = status
    ? db.prepare('SELECT * FROM findings WHERE status = ? ORDER BY ABS(annual_impact) DESC, created_at DESC').bind(status)
    : db.prepare('SELECT * FROM findings ORDER BY ABS(annual_impact) DESC, created_at DESC');
  const res = await stmt.all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    dedup_key: String(r.dedup_key),
    type: r.type as Finding['type'],
    series_id: (r.series_id as string) || null,
    related_series_id: (r.related_series_id as string) || null,
    title: String(r.title),
    summary: String(r.summary),
    evidence: JSON.parse(String(r.evidence_json || '{}')),
    monthly_impact: Number(r.monthly_impact || 0),
    annual_impact: Number(r.annual_impact || 0),
    suggested_action: String(r.suggested_action || ''),
    status: (r.status as Finding['status']) || 'open',
    snoozed_until: (r.snoozed_until as string) || null,
    emailed_at: (r.emailed_at as string) || null,
    created_at: String(r.created_at),
  }));
}

export async function listCardRules(db: D1Database): Promise<CardRule[]> {
  const res = await db.prepare('SELECT * FROM card_rules ORDER BY card_name ASC').all<Record<string, unknown>>();
  return (res.results || []).map((r) => ({
    id: String(r.id),
    account_id: (r.account_id as string) || null,
    card_name: String(r.card_name),
    base_rate_pct: Number(r.base_rate_pct || 2.0),
    category_rates: JSON.parse(String(r.category_rates_json || '{}')),
    annual_fee: Number(r.annual_fee || 0),
    annual_credits: JSON.parse(String(r.annual_credits_json || '[]')),
  }));
}

export async function upsertAccounts(db: D1Database, accounts: Account[]): Promise<void> {
  const now = new Date().toISOString();
  const stmts = accounts.map((a) =>
    db
      .prepare(
        `INSERT INTO accounts (id, name, institution, type, subtype, mask, current_balance, currency, is_active, last_synced_at, last_transaction_date, owner_hint, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, institution=excluded.institution, type=excluded.type,
           subtype=excluded.subtype, mask=excluded.mask, current_balance=excluded.current_balance,
           is_active=excluded.is_active, last_synced_at=excluded.last_synced_at,
           last_transaction_date=COALESCE(excluded.last_transaction_date, accounts.last_transaction_date),
           updated_at=excluded.updated_at`
      )
      .bind(
        a.id,
        a.name,
        a.institution || null,
        a.type,
        a.subtype || null,
        a.mask || null,
        a.current_balance ?? null,
        a.currency || 'USD',
        a.is_active ? 1 : 0,
        a.last_synced_at || null,
        a.last_transaction_date || null,
        a.owner_hint || null,
        now
      )
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50));
  }
}

export async function upsertTransactions(db: D1Database, txs: Transaction[]): Promise<void> {
  const now = new Date().toISOString();
  const stmts = txs.map((t) =>
    db
      .prepare(
        `INSERT INTO transactions (id, account_id, date, amount, merchant_raw, merchant_normalized, category, is_pending, is_transfer, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           date=excluded.date, amount=excluded.amount, merchant_raw=excluded.merchant_raw,
           merchant_normalized=excluded.merchant_normalized, category=excluded.category,
           is_pending=excluded.is_pending, is_transfer=excluded.is_transfer, notes=excluded.notes`
      )
      .bind(
        t.id,
        t.account_id,
        t.date,
        t.amount,
        t.merchant_raw,
        t.merchant_normalized || normalizeMerchant(t.merchant_raw).key,
        t.category || null,
        t.is_pending ? 1 : 0,
        t.is_transfer ? 1 : 0,
        t.notes || null,
        now
      )
  );
  for (let i = 0; i < stmts.length; i += 50) {
    await db.batch(stmts.slice(i, i + 50));
  }
}

/**
 * Re-run detection + expected-vs-actual matching + findings on cached D1 data,
 * preserving permanent user corrections, usage marks, email-predicted series, and dismissed/snoozed findings.
 */
export async function recomputeAll(
  db: D1Database,
  asOfDate = todayIso(),
  options?: { runBacktest?: boolean }
): Promise<{
  seriesCount: number;
  findingsCount: number;
  backtest: BacktestReport | null;
}> {
  const [accounts, transactions, settings, aliases, corrections, existingSeries, existingFindings] = await Promise.all([
    listAccounts(db),
    listTransactions(db),
    getSettings(db),
    getAliases(db),
    listCorrections(db),
    listSeries(db),
    listFindings(db),
  ]);

  const usageMap = new Map(existingSeries.map((s) => [s.id, s.last_used_at]));
  const emailSeries = existingSeries.filter((s) => s.source === 'email' && s.status !== 'dismissed');

  const { series: detected } = detectSeries(accounts, transactions, {
    asOfDate,
    settings,
    aliases,
    corrections,
  });

  // Preserve last_used_at and merge email-predicted series not yet matched
  const mergedSeries: Series[] = detected.map((s) => ({
    ...s,
    last_used_at: usageMap.get(s.id) || s.last_used_at || null,
  }));
  for (const es of emailSeries) {
    if (!mergedSeries.some((s) => s.id === es.id || s.merchant_key === es.merchant_key)) {
      mergedSeries.push(es);
    }
  }

  const dismissedKeys = new Set(
    existingFindings
      .filter((f) => f.status === 'dismissed' || (f.status === 'snoozed' && f.snoozed_until && f.snoozed_until >= asOfDate))
      .map((f) => f.dedup_key)
  );

  const { occurrences, findings } = evaluateMatchesAndFindings(
    accounts,
    transactions,
    mergedSeries,
    asOfDate,
    settings,
    dismissedKeys
  );

  const now = new Date().toISOString();

  // Persist detected series
  const seriesStmts = mergedSeries.map((s) =>
    db
      .prepare(
        `INSERT INTO series (
           id, merchant_key, display_name, account_id, series_type, status, cadence, cadence_days,
           anchor_days_json, amount_model, expected_amount, amount_min, amount_max, amount_median,
           seasonal_note, confidence, confidence_reason, evidence_tx_ids_json, first_seen, last_seen,
           next_expected_date, next_window_days, cancel_by_date, cancel_lead_days, owner_tag,
           tax_relevant, category_inferred, last_used_at, notes, source, is_locked, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name=excluded.display_name, series_type=excluded.series_type, status=excluded.status,
           cadence=excluded.cadence, cadence_days=excluded.cadence_days, anchor_days_json=excluded.anchor_days_json,
           amount_model=excluded.amount_model, expected_amount=excluded.expected_amount,
           amount_min=excluded.amount_min, amount_max=excluded.amount_max, amount_median=excluded.amount_median,
           seasonal_note=excluded.seasonal_note, confidence=excluded.confidence,
           confidence_reason=excluded.confidence_reason, evidence_tx_ids_json=excluded.evidence_tx_ids_json,
           first_seen=excluded.first_seen, last_seen=excluded.last_seen,
           next_expected_date=excluded.next_expected_date, next_window_days=excluded.next_window_days,
           cancel_by_date=excluded.cancel_by_date, cancel_lead_days=excluded.cancel_lead_days,
           owner_tag=excluded.owner_tag, tax_relevant=excluded.tax_relevant,
           category_inferred=excluded.category_inferred, last_used_at=COALESCE(series.last_used_at, excluded.last_used_at),
           notes=excluded.notes, is_locked=excluded.is_locked, updated_at=excluded.updated_at`
      )
      .bind(
        s.id,
        s.merchant_key,
        s.display_name,
        s.account_id,
        s.series_type,
        s.status,
        s.cadence,
        s.cadence_days,
        JSON.stringify(s.anchor_days),
        s.amount_model,
        s.expected_amount,
        s.amount_min,
        s.amount_max,
        s.amount_median,
        s.seasonal_note || null,
        s.confidence,
        s.confidence_reason,
        JSON.stringify(s.evidence_tx_ids),
        s.first_seen,
        s.last_seen,
        s.next_expected_date,
        s.next_window_days,
        s.cancel_by_date,
        s.cancel_lead_days,
        s.owner_tag || null,
        s.tax_relevant ? 1 : 0,
        s.category_inferred || null,
        s.last_used_at || null,
        s.notes || null,
        s.source,
        s.is_locked ? 1 : 0,
        now
      )
  );
  for (let i = 0; i < seriesStmts.length; i += 40) {
    await db.batch(seriesStmts.slice(i, i + 40));
  }

  // Replace current occurrences snapshot
  await db.prepare('DELETE FROM occurrences').run();
  const occStmts = occurrences.map((o) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO occurrences (id, series_id, expected_date, expected_amount, state, matched_tx_id, actual_date, actual_amount, note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        o.id,
        o.series_id,
        o.expected_date,
        o.expected_amount,
        o.state,
        o.matched_tx_id || null,
        o.actual_date || null,
        o.actual_amount ?? null,
        o.note || null,
        now
      )
  );
  for (let i = 0; i < occStmts.length; i += 50) {
    await db.batch(occStmts.slice(i, i + 50));
  }

  // Upsert findings (never overwrite dismissed/snoozed status or emailed_at!)
  const fndStmts = findings.map((f) =>
    db
      .prepare(
        `INSERT INTO findings (
           id, dedup_key, type, series_id, related_series_id, title, summary,
           evidence_json, monthly_impact, annual_impact, suggested_action, status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
         ON CONFLICT(dedup_key) DO UPDATE SET
           title=excluded.title, summary=excluded.summary, evidence_json=excluded.evidence_json,
           monthly_impact=excluded.monthly_impact, annual_impact=excluded.annual_impact,
           suggested_action=excluded.suggested_action, updated_at=excluded.updated_at`
      )
      .bind(
        f.id,
        f.dedup_key,
        f.type,
        f.series_id || null,
        f.related_series_id || null,
        f.title,
        f.summary,
        JSON.stringify(f.evidence),
        f.monthly_impact,
        f.annual_impact,
        f.suggested_action,
        f.created_at,
        now
      )
  );
  for (let i = 0; i < fndStmts.length; i += 50) {
    await db.batch(fndStmts.slice(i, i + 50));
  }

  // Compute and store a backtest snapshot only when requested (keeps chunked syncs fast under Worker CPU limits)
  let backtest: BacktestReport | null = null;
  if (options?.runBacktest && transactions.length >= 10) {
    const btAsOf = addDays(asOfDate, -75);
    backtest = runBacktest(accounts, transactions, btAsOf, 60, settings, aliases);
    await db
      .prepare(
        `INSERT INTO backtest_runs (id, as_of_date, horizon_days, precision_score, recall_score, f1_score, true_positives, false_positives, false_negatives, details_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        `bt_${Date.now()}`,
        backtest.as_of_date,
        backtest.horizon_days,
        backtest.precision,
        backtest.recall,
        backtest.f1,
        backtest.true_positives,
        backtest.false_positives,
        backtest.false_negatives,
        JSON.stringify({
          matched_examples: backtest.matched_examples,
          missed_examples: backtest.missed_examples,
          false_positive_examples: backtest.false_positive_examples,
        }),
        now
      )
      .run();
  }

  return { seriesCount: mergedSeries.length, findingsCount: findings.length, backtest };
}

export async function seedSyntheticDemo(env: Env): Promise<{
  accounts: number;
  transactions: number;
  seriesCount: number;
  findingsCount: number;
  backtest: BacktestReport | null;
}> {
  const ds = buildSyntheticDataset('2027-01-01');
  const now = new Date().toISOString();

  await upsertAccounts(env.DB, ds.accounts);
  await upsertTransactions(env.DB, ds.transactions);

  for (const r of ds.cardRules) {
    await env.DB.prepare(
      `INSERT INTO card_rules (id, account_id, card_name, base_rate_pct, category_rates_json, annual_fee, annual_credits_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         card_name=excluded.card_name, base_rate_pct=excluded.base_rate_pct,
         category_rates_json=excluded.category_rates_json, annual_fee=excluded.annual_fee,
         annual_credits_json=excluded.annual_credits_json, updated_at=excluded.updated_at`
    )
      .bind(
        r.id,
        r.account_id || null,
        r.card_name,
        r.base_rate_pct,
        JSON.stringify(r.category_rates),
        r.annual_fee,
        JSON.stringify(r.annual_credits),
        now
      )
      .run();
  }

  // Record synthetic sync status
  await env.DB.prepare(
    `INSERT INTO sync_state (source, status, last_attempt_at, last_success_at, accounts_synced, transactions_synced, updated_at)
     VALUES ('monarch', 'ok', ?, ?, ?, ?, ?)
     ON CONFLICT(source) DO UPDATE SET
       status='ok', last_attempt_at=excluded.last_attempt_at, last_success_at=excluded.last_success_at,
       accounts_synced=excluded.accounts_synced, transactions_synced=excluded.transactions_synced, updated_at=excluded.updated_at`
  )
    .bind(now, now, ds.accounts.length, ds.transactions.length, now)
    .run();

  const res = await recomputeAll(env.DB, ds.asOfDate, { runBacktest: true });
  return {
    accounts: ds.accounts.length,
    transactions: ds.transactions.length,
    ...res,
  };
}
