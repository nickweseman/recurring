import {
  Account,
  AppSettings,
  CardRule,
  DEFAULT_SETTINGS,
  Finding,
  Series,
  Transaction,
} from './types';
import { addDays, annualizeAmount, daysBetween, monthlyAmount, round2 } from './normalize';
import { computeNextExpectedDate } from './detect';

export interface ForecastItem {
  date: string;
  series_id: string;
  display_name: string;
  account_id: string;
  account_name: string;
  series_type: Series['series_type'];
  amount_expected: number;
  amount_min: number;
  amount_max: number;
  amount_model: Series['amount_model'];
  cadence: Series['cadence'];
  owner_tag?: string | null;
}

export interface ForecastWeek {
  week_start: string;
  week_end: string;
  total_expected: number;
  total_min: number;
  total_max: number;
  is_big_week: boolean;
  items: ForecastItem[];
}

export interface ForecastResult {
  as_of_date: string;
  horizon_days: number;
  total_expected: number;
  total_min: number;
  total_max: number;
  items: ForecastItem[];
  weeks: ForecastWeek[];
  by_account: Array<{ account_id: string; account_name: string; total_expected: number; count: number }>;
}

export function buildForecast(
  accounts: Account[],
  seriesList: Series[],
  asOfDate: string,
  horizonDays = 90,
  options?: { excludeSeriesIds?: Set<string>; includeTransfersAndCc?: boolean }
): ForecastResult {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const excluded = options?.excludeSeriesIds || new Set<string>();
  const endDate = addDays(asOfDate, horizonDays);
  const items: ForecastItem[] = [];

  for (const s of seriesList) {
    if (s.status !== 'active' && s.status !== 'review' && s.status !== 'predicted_from_email') continue;
    if (excluded.has(s.id)) continue;
    if (s.series_type === 'income') continue;
    if (!options?.includeTransfersAndCc && (s.series_type === 'transfer' || s.series_type === 'cc_payment')) {
      continue;
    }

    let cur = s.next_expected_date;
    let guard = 0;
    while (cur <= endDate && guard < 120) {
      guard++;
      if (cur >= asOfDate) {
        items.push({
          date: cur,
          series_id: s.id,
          display_name: s.display_name,
          account_id: s.account_id,
          account_name: accountMap.get(s.account_id)?.name || s.account_id,
          series_type: s.series_type,
          amount_expected: s.expected_amount,
          amount_min: s.amount_model === 'variable' ? s.amount_min : s.expected_amount,
          amount_max: s.amount_model === 'variable' ? s.amount_max : s.expected_amount,
          amount_model: s.amount_model,
          cadence: s.cadence,
          owner_tag: s.owner_tag,
        });
      }
      const next = computeNextExpectedDate(cur, s.cadence, s.cadence_days, s.anchor_days, cur);
      if (next <= cur) break;
      cur = next;
    }
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || b.amount_expected - a.amount_expected);

  // Group into 7-day weeks starting from asOfDate
  const weeks: ForecastWeek[] = [];
  const weekCount = Math.ceil(horizonDays / 7);
  for (let w = 0; w < weekCount; w++) {
    const start = addDays(asOfDate, w * 7);
    const end = addDays(start, 6);
    const wItems = items.filter((i) => i.date >= start && i.date <= end);
    const tot = round2(wItems.reduce((a, b) => a + b.amount_expected, 0));
    const min = round2(wItems.reduce((a, b) => a + b.amount_min, 0));
    const max = round2(wItems.reduce((a, b) => a + b.amount_max, 0));
    weeks.push({
      week_start: start,
      week_end: end,
      total_expected: tot,
      total_min: min,
      total_max: max,
      is_big_week: false,
      items: wItems,
    });
  }

  const avgWeek = weeks.length > 0 ? weeks.reduce((a, b) => a + b.total_expected, 0) / weeks.length : 0;
  for (const wk of weeks) {
    wk.is_big_week = wk.total_expected > Math.max(200, avgWeek * 1.45);
  }

  const byAccMap = new Map<string, { account_id: string; account_name: string; total_expected: number; count: number }>();
  for (const item of items) {
    const cur = byAccMap.get(item.account_id) || {
      account_id: item.account_id,
      account_name: item.account_name,
      total_expected: 0,
      count: 0,
    };
    cur.total_expected = round2(cur.total_expected + item.amount_expected);
    cur.count += 1;
    byAccMap.set(item.account_id, cur);
  }

  return {
    as_of_date: asOfDate,
    horizon_days: horizonDays,
    total_expected: round2(items.reduce((a, b) => a + b.amount_expected, 0)),
    total_min: round2(items.reduce((a, b) => a + b.amount_min, 0)),
    total_max: round2(items.reduce((a, b) => a + b.amount_max, 0)),
    items,
    weeks,
    by_account: Array.from(byAccMap.values()).sort((a, b) => b.total_expected - a.total_expected),
  };
}

export interface CashFlowPoint {
  date: string;
  projected_balance: number;
  delta: number;
  events: Array<{ label: string; amount: number; kind: 'inflow' | 'outflow' }>;
}

export interface CheckingCashFlowSafety {
  account_id: string;
  account_name: string;
  starting_balance: number;
  threshold: number;
  projected_low_balance: number;
  projected_low_date: string;
  below_threshold: boolean;
  timeline: CashFlowPoint[];
}

/**
 * Pass 2 Cash-Flow Safety:
 * Strictly models CHECKING accounts only (direct debits, utilities, rent/mortgage, CC autopay)
 * vs checking balances + checking income. Never subtracts credit-card-billed subscriptions
 * from checking balance (prevents double-counting!).
 */
export function buildCashFlowSafety(
  accounts: Account[],
  seriesList: Series[],
  asOfDate: string,
  settingsInput?: Partial<AppSettings>,
  horizonDays = 45
): CheckingCashFlowSafety[] {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, ...(settingsInput || {}) };
  const checkingAccounts = accounts.filter((a) => a.type === 'checking' && a.is_active);
  const endDate = addDays(asOfDate, horizonDays);

  return checkingAccounts.map((acc) => {
    const startBal = acc.current_balance ?? 0;
    const accSeries = seriesList.filter(
      (s) =>
        s.account_id === acc.id &&
        (s.status === 'active' || s.status === 'review')
    );

    const eventsByDate = new Map<string, Array<{ label: string; amount: number; kind: 'inflow' | 'outflow' }>>();
    for (const s of accSeries) {
      let cur = s.next_expected_date;
      let guard = 0;
      while (cur <= endDate && guard < 60) {
        guard++;
        if (cur >= asOfDate) {
          const isInflow = s.series_type === 'income';
          const signed = isInflow ? s.expected_amount : -s.expected_amount;
          const list = eventsByDate.get(cur) || [];
          list.push({ label: s.display_name, amount: signed, kind: isInflow ? 'inflow' : 'outflow' });
          eventsByDate.set(cur, list);
        }
        const next = computeNextExpectedDate(cur, s.cadence, s.cadence_days, s.anchor_days, cur);
        if (next <= cur) break;
        cur = next;
      }
    }

    const timeline: CashFlowPoint[] = [];
    let running = startBal;
    let lowBal = startBal;
    let lowDate = asOfDate;

    const sortedDates = Array.from(eventsByDate.keys()).sort();
    for (const d of sortedDates) {
      const evs = eventsByDate.get(d) || [];
      const delta = round2(evs.reduce((a, b) => a + b.amount, 0));
      running = round2(running + delta);
      if (running < lowBal) {
        lowBal = running;
        lowDate = d;
      }
      timeline.push({ date: d, projected_balance: running, delta, events: evs });
    }

    return {
      account_id: acc.id,
      account_name: acc.name,
      starting_balance: round2(startBal),
      threshold: settings.cashflow_min_threshold,
      projected_low_balance: round2(lowBal),
      projected_low_date: lowDate,
      below_threshold: lowBal < settings.cashflow_min_threshold,
      timeline,
    };
  });
}

export interface CardOptimizationRecommendation {
  series_id: string;
  series_name: string;
  category: string;
  annual_spend: number;
  current_card: string;
  current_rate_pct: number;
  best_card: string;
  best_rate_pct: number;
  annual_savings: number;
}

export interface CardValueSummary {
  card_id: string;
  card_name: string;
  annual_fee: number;
  credits_total: number;
  credits_used: number;
  net_fee: number;
  recurring_spend_annual: number;
  estimated_rewards_annual: number;
}

export function buildCardOptimization(
  accounts: Account[],
  seriesList: Series[],
  cardRules: CardRule[]
): { recommendations: CardOptimizationRecommendation[]; card_summaries: CardValueSummary[] } {
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const ruleByAccount = new Map<string, CardRule>();
  for (const r of cardRules) {
    if (r.account_id) ruleByAccount.set(r.account_id, r);
  }

  const recommendations: CardOptimizationRecommendation[] = [];
  const spendByCard = new Map<string, { spend: number; rewards: number }>();

  const activeExpenses = seriesList.filter((s) => s.status === 'active' && s.series_type === 'expense');

  for (const s of activeExpenses) {
    const acc = accountMap.get(s.account_id);
    if (!acc || acc.type !== 'credit') continue;

    const currentRule = ruleByAccount.get(acc.id);
    const category = (s.category_inferred || 'general').toLowerCase();
    const annualSpend = annualizeAmount(s.expected_amount, s.cadence_days);
    const currentRate = currentRule
      ? (currentRule.category_rates[category] ?? currentRule.base_rate_pct)
      : 1.0;

    if (currentRule) {
      const cur = spendByCard.get(currentRule.id) || { spend: 0, rewards: 0 };
      cur.spend += annualSpend;
      cur.rewards += (annualSpend * currentRate) / 100;
      spendByCard.set(currentRule.id, cur);
    }

    let bestRule: CardRule | null = null;
    let bestRate = currentRate;
    for (const r of cardRules) {
      const rate = r.category_rates[category] ?? r.base_rate_pct;
      if (rate > bestRate + 0.05) {
        bestRate = rate;
        bestRule = r;
      }
    }

    if (bestRule && bestRule.account_id !== acc.id) {
      const savings = round2((annualSpend * (bestRate - currentRate)) / 100);
      if (savings >= 2) {
        recommendations.push({
          series_id: s.id,
          series_name: s.display_name,
          category,
          annual_spend: annualSpend,
          current_card: currentRule?.card_name || acc.name,
          current_rate_pct: currentRate,
          best_card: bestRule.card_name,
          best_rate_pct: bestRate,
          annual_savings: savings,
        });
      }
    }
  }

  recommendations.sort((a, b) => b.annual_savings - a.annual_savings);

  const card_summaries: CardValueSummary[] = cardRules.map((r) => {
    const creditsTotal = round2(r.annual_credits.reduce((a, c) => a + c.amount, 0));
    const creditsUsed = round2(r.annual_credits.reduce((a, c) => a + c.used, 0));
    const stats = spendByCard.get(r.id) || { spend: 0, rewards: 0 };
    return {
      card_id: r.id,
      card_name: r.card_name,
      annual_fee: r.annual_fee,
      credits_total: creditsTotal,
      credits_used: creditsUsed,
      net_fee: round2(r.annual_fee - creditsUsed),
      recurring_spend_annual: round2(stats.spend),
      estimated_rewards_annual: round2(stats.rewards),
    };
  });

  return { recommendations, card_summaries };
}

export interface InflationIndexResult {
  yoy_pct: number;
  prior_annual_basket: number;
  current_annual_basket: number;
  annual_delta: number;
  movers: Array<{
    series_id: string;
    display_name: string;
    prior_amount: number;
    current_amount: number;
    pct_change: number;
    annual_delta: number;
  }>;
}

export function buildPersonalInflationIndex(
  seriesList: Series[],
  transactions: Transaction[],
  asOfDate: string
): InflationIndexResult {
  const txMap = new Map(transactions.map((t) => [t.id, t]));
  const oneYearAgo = addDays(asOfDate, -365);
  let priorTotal = 0;
  let currentTotal = 0;
  const movers: InflationIndexResult['movers'] = [];

  for (const s of seriesList) {
    if (s.status !== 'active' || s.series_type !== 'expense') continue;
    const txs = s.evidence_tx_ids
      .map((id) => txMap.get(id))
      .filter((t): t is Transaction => Boolean(t))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (txs.length < 2) continue;

    // Compare earliest charge around ~1 year ago (or first charge) vs latest charge
    const oldTx = txs.find((t) => t.date >= addDays(oneYearAgo, -60)) || txs[0];
    const newTx = txs[txs.length - 1];
    if (oldTx.id === newTx.id) continue;

    const oldAmt = Math.abs(oldTx.amount);
    const newAmt = Math.abs(newTx.amount);
    const oldAnn = annualizeAmount(oldAmt, s.cadence_days);
    const newAnn = annualizeAmount(newAmt, s.cadence_days);
    priorTotal += oldAnn;
    currentTotal += newAnn;

    const pct = oldAmt > 0 ? round2(((newAmt - oldAmt) / oldAmt) * 100) : 0;
    if (Math.abs(pct) >= 2) {
      movers.push({
        series_id: s.id,
        display_name: s.display_name,
        prior_amount: round2(oldAmt),
        current_amount: round2(newAmt),
        pct_change: pct,
        annual_delta: round2(newAnn - oldAnn),
      });
    }
  }

  movers.sort((a, b) => Math.abs(b.annual_delta) - Math.abs(a.annual_delta));
  const yoyPct = priorTotal > 0 ? round2(((currentTotal - priorTotal) / priorTotal) * 100) : 0;

  return {
    yoy_pct: yoyPct,
    prior_annual_basket: round2(priorTotal),
    current_annual_basket: round2(currentTotal),
    annual_delta: round2(currentTotal - priorTotal),
    movers,
  };
}

export interface QuarterlyReviewReport {
  as_of_date: string;
  monthly_burn: number;
  annual_burn: number;
  price_changes: Finding[];
  unused_60d: Series[];
  upcoming_annuals_90d: Series[];
  decisions_due_30d: Series[];
  overlap_findings: Finding[];
  by_owner: Array<{ owner: string; monthly_burn: number; annual_burn: number; count: number }>;
}

export function buildQuarterlyReview(
  seriesList: Series[],
  findings: Finding[],
  asOfDate: string
): QuarterlyReviewReport {
  const activeExpenses = seriesList.filter((s) => s.status === 'active' && s.series_type === 'expense');
  const monthlyBurn = round2(activeExpenses.reduce((a, s) => a + monthlyAmount(s.expected_amount, s.cadence_days), 0));
  const annualBurn = round2(activeExpenses.reduce((a, s) => a + annualizeAmount(s.expected_amount, s.cadence_days), 0));

  const unused60d = activeExpenses.filter((s) => {
    if (!s.last_used_at) return false;
    return daysBetween(s.last_used_at.slice(0, 10), asOfDate) >= 60;
  });

  const upcomingAnnuals90d = activeExpenses.filter(
    (s) =>
      (s.cadence === 'annual' || s.cadence === 'semiannual') &&
      daysBetween(asOfDate, s.next_expected_date) >= 0 &&
      daysBetween(asOfDate, s.next_expected_date) <= 90
  );

  const decisionsDue30d = activeExpenses.filter(
    (s) =>
      (s.cadence === 'annual' || s.cadence === 'semiannual') &&
      daysBetween(asOfDate, s.next_expected_date) >= 0 &&
      daysBetween(asOfDate, s.next_expected_date) <= 30
  );

  const ownerMap = new Map<string, { owner: string; monthly_burn: number; annual_burn: number; count: number }>();
  for (const s of activeExpenses) {
    const owner = s.owner_tag || 'Unassigned';
    const cur = ownerMap.get(owner) || { owner, monthly_burn: 0, annual_burn: 0, count: 0 };
    cur.monthly_burn = round2(cur.monthly_burn + monthlyAmount(s.expected_amount, s.cadence_days));
    cur.annual_burn = round2(cur.annual_burn + annualizeAmount(s.expected_amount, s.cadence_days));
    cur.count += 1;
    ownerMap.set(owner, cur);
  }

  return {
    as_of_date: asOfDate,
    monthly_burn: monthlyBurn,
    annual_burn: annualBurn,
    price_changes: findings.filter((f) => f.status === 'open' && (f.type === 'price_increase' || f.type === 'trial_converted')),
    unused_60d: unused60d,
    upcoming_annuals_90d: upcomingAnnuals90d,
    decisions_due_30d: decisionsDue30d,
    overlap_findings: findings.filter((f) => f.status === 'open' && (f.type === 'overlap_suspected' || f.type === 'duplicate_suspected')),
    by_owner: Array.from(ownerMap.values()).sort((a, b) => b.annual_burn - a.annual_burn),
  };
}
