import {
  Account,
  AppSettings,
  Cadence,
  DEFAULT_SETTINGS,
  Series,
  SeriesCorrection,
  SeriesType,
  Transaction,
} from './types';
import {
  addDays,
  dayOfMonth,
  daysBetween,
  median,
  monthOfDate,
  normalizeMerchant,
  round2,
} from './normalize';

const TRANSFER_KEYWORDS = /\b(transfer|xfer|zelle|venmo\s+cashout|internal\s+transfer|savings\s+transfer|brokerage\s+transfer)\b/i;
const CC_PAYMENT_KEYWORDS = /\b(autopay|credit\s+card\s+payment|card\s+payment|chase\s+card\s+epay|amex\s+epayment|citi\s+autopay|bofa\s+card|capital\s+one\s+pmt|discover\s+e-?payment)\b/i;
const ANNUAL_HINT_KEYWORDS = /\b(annual|membership|insurance|domain|registrar|cloudflare|prime|costco|aaa|renewal|license|hoa|tax|fee|passport|tsa|club)\b/i;
const INCOME_KEYWORDS = /\b(payroll|direct\s+dep|salary|paycheck|employer|dividend|pension|social\s+security)\b/i;

export interface DetectOptions {
  asOfDate: string; // YYYY-MM-DD
  settings?: Partial<AppSettings>;
  aliases?: Record<string, string>;
  corrections?: SeriesCorrection[];
}

export interface DetectResult {
  series: Series[];
  refundedTxIds: Set<string>;
}

/**
 * Pair and exclude refunded/credited outflows so a refunded renewal never counts as a paid cycle.
 */
export function findRefundedTransactionIds(txs: Transaction[]): Set<string> {
  const refunded = new Set<string>();
  const outflowsByKey = new Map<string, Transaction[]>();
  const credits: Array<{ tx: Transaction; key: string }> = [];

  for (const t of txs) {
    if (t.is_pending) continue;
    const normKey = t.merchant_normalized || normalizeMerchant(t.merchant_raw).key;
    const mapKey = `${t.account_id}::${normKey}`;
    if (t.amount < 0) {
      const list = outflowsByKey.get(mapKey);
      if (list) list.push(t);
      else outflowsByKey.set(mapKey, [t]);
    } else if (t.amount > 0) {
      credits.push({ tx: t, key: mapKey });
    }
  }

  for (const { tx: credit, key } of credits) {
    const candidates = outflowsByKey.get(key);
    if (!candidates) continue;
    const match = candidates.find((out) => {
      if (refunded.has(out.id)) return false;
      if (Math.abs(Math.abs(out.amount) - credit.amount) > 0.05) return false;
      const deltaDays = daysBetween(out.date, credit.date);
      return deltaDays >= 0 && deltaDays <= 21;
    });
    if (match) {
      refunded.add(match.id);
      refunded.add(credit.id);
    }
  }
  return refunded;
}

function classifySeriesType(
  merchantRaw: string,
  category: string | null | undefined,
  isTransferFlag: boolean | undefined,
  isInflow: boolean,
  account?: Account
): SeriesType {
  const combined = `${merchantRaw} ${category || ''}`;
  if (CC_PAYMENT_KEYWORDS.test(combined)) {
    return 'cc_payment';
  }
  if (isTransferFlag || TRANSFER_KEYWORDS.test(combined) || /transfer/i.test(category || '')) {
    return 'transfer';
  }
  if (isInflow) {
    if (account?.type === 'credit' && CC_PAYMENT_KEYWORDS.test(combined)) {
      return 'cc_payment';
    }
    if (INCOME_KEYWORDS.test(combined) || /income|payroll|salary/i.test(category || '')) {
      return 'income';
    }
    return 'income';
  }
  return 'expense';
}

interface CadenceFit {
  cadence: Cadence;
  cadenceDays: number;
  anchorDays: number[];
  regularityScore: number; // 0..1
  windowDays: number;
}

function inferCadence(dates: string[]): CadenceFit | null {
  if (dates.length < 2) return null;
  const intervals: number[] = [];
  for (let i = 1; i < dates.length; i++) {
    intervals.push(daysBetween(dates[i - 1], dates[i]));
  }
  const med = median(intervals);
  const doms = dates.map(dayOfMonth);

  // Check twice-monthly (any two anchor days, e.g., 5th & 20th, 1st & 15th, 10th & 25th)
  if (dates.length >= 3 && med >= 11 && med <= 19) {
    const sortedDoms = [...doms].sort((a, b) => a - b);
    const lowCluster = sortedDoms.filter((d) => d <= 16);
    const highCluster = sortedDoms.filter((d) => d > 14);
    // Split into two distinct day-of-month groups around median DOM
    const midDom = median(sortedDoms);
    const g1 = doms.filter((d) => d <= midDom);
    const g2 = doms.filter((d) => d > midDom);
    if (g1.length >= 1 && g2.length >= 1) {
      const a1 = Math.round(median(g1));
      const a2 = Math.round(median(g2));
      const spread1 = Math.max(...g1.map((d) => Math.abs(d - a1)));
      const spread2 = Math.max(...g2.map((d) => Math.abs(d - a2)));
      // Distinguish twice-monthly (stable two DOM anchors, ~15-16d median) from biweekly (14d fixed, drifting DOM)
      const isStrictBiweekly = med <= 14.5 && intervals.every((iv) => Math.abs(iv - 14) <= 1);
      if (
        !isStrictBiweekly &&
        a2 - a1 >= 10 &&
        a2 - a1 <= 20 &&
        spread1 <= 2 &&
        spread2 <= 2 &&
        lowCluster.length > 0 &&
        highCluster.length > 0
      ) {
        const reg = Math.max(0.7, 1 - (spread1 + spread2) / 10);
        return {
          cadence: 'twice_monthly',
          cadenceDays: 15,
          anchorDays: [a1, a2].sort((a, b) => a - b),
          regularityScore: round2(reg),
          windowDays: 3,
        };
      }
    }
  }

  const candidates: Array<{ cadence: Cadence; target: number; tol: number; win: number }> = [
    { cadence: 'weekly', target: 7, tol: 2, win: 2 },
    { cadence: 'biweekly', target: 14, tol: 3, win: 3 },
    { cadence: 'monthly', target: 30.4, tol: 5, win: 5 },
    { cadence: 'quarterly', target: 91.25, tol: 10, win: 7 },
    { cadence: 'semiannual', target: 182.5, tol: 15, win: 10 },
    { cadence: 'annual', target: 365, tol: 20, win: 14 },
  ];

  for (const c of candidates) {
    const within = intervals.filter((iv) => Math.abs(iv - c.target) <= c.tol);
    const ratio = within.length / intervals.length;
    if (Math.abs(med - c.target) <= c.tol && ratio >= 0.65) {
      const avgDev = intervals.reduce((acc, iv) => acc + Math.abs(iv - c.target), 0) / intervals.length;
      const reg = Math.max(0.4, Math.min(1, 1 - avgDev / (c.tol * 2)));
      return {
        cadence: c.cadence,
        cadenceDays: Math.round(c.target),
        anchorDays: [Math.round(median(doms))],
        regularityScore: round2(reg),
        windowDays: c.win,
      };
    }
  }

  // Custom cadence fallback if intervals are tightly clustered (e.g., every 45 days)
  if (intervals.length >= 2 && med >= 10 && med <= 400) {
    const maxDev = Math.max(...intervals.map((iv) => Math.abs(iv - med)));
    if (maxDev <= Math.max(4, med * 0.15)) {
      return {
        cadence: 'custom',
        cadenceDays: Math.round(med),
        anchorDays: [Math.round(median(doms))],
        regularityScore: round2(Math.max(0.5, 1 - maxDev / Math.max(10, med))),
        windowDays: Math.min(10, Math.max(3, Math.round(med * 0.15))),
      };
    }
  }

  return null;
}

/**
 * Split a merchant+account transaction group into distinct sub-series when multiple
 * subscriptions share the same merchant and account (e.g. Apple/Amazon/Google).
 * Preserves chronological price step-changes and trial->paid conversions in ONE series.
 */
function splitIntoSubClusters(txs: Transaction[]): Transaction[][] {
  if (txs.length <= 1) return [txs];
  const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date));

  // If the entire group already fits a clean single cadence (e.g., 1 charge/month variable utility),
  // keep it together unless there are multiple charges in the same cycle.
  const directFit = inferCadence(sorted.map((t) => t.date));
  if (directFit && (directFit.cadence === 'monthly' || directFit.cadence === 'quarterly' || directFit.cadence === 'semiannual' || directFit.cadence === 'annual')) {
    return [sorted];
  }
  const amounts = sorted.map((t) => Math.abs(t.amount));

  // Check if distinct amount buckets overlap in time (interleaved = separate subscriptions!)
  const buckets: Array<{ rep: number; txs: Transaction[] }> = [];
  for (const tx of sorted) {
    const amt = Math.abs(tx.amount);
    const found = buckets.find((b) => Math.abs(b.rep - amt) <= Math.max(0.5, b.rep * 0.08));
    if (found) {
      found.txs.push(tx);
      found.rep = median(found.txs.map((t) => Math.abs(t.amount)));
    } else {
      buckets.push({ rep: amt, txs: [tx] });
    }
  }

  if (buckets.length >= 2) {
    // Check if buckets overlap in date range (interleaved)
    let hasInterleaving = false;
    for (let i = 0; i < buckets.length; i++) {
      for (let j = i + 1; j < buckets.length; j++) {
        const a = buckets[i].txs;
        const b = buckets[j].txs;
        if (a.length >= 2 && b.length >= 2) {
          const aStart = a[0].date;
          const aEnd = a[a.length - 1].date;
          const bStart = b[0].date;
          const bEnd = b[b.length - 1].date;
          if (aStart <= bEnd && bStart <= aEnd) {
            hasInterleaving = true;
          }
        }
      }
    }

    if (hasInterleaving) {
      // Only split by amount buckets if the split yields valid cadences (so variable utilities don't shatter!)
      const validSubclusters = buckets.filter((b) => b.txs.length >= 2 && inferCadence(b.txs.map((t) => t.date)) !== null);
      if (validSubclusters.length >= 2) {
        return buckets.flatMap((b) => splitByAnchorDayIfNeeded(b.txs));
      }
    }
  }

  // If direct fit failed (e.g., two $9.99 Apple subs on the 4th and 7th of every month), split by anchor day
  if (!directFit && sorted.length >= 4 && Math.max(...amounts) - Math.min(...amounts) <= Math.max(1, median(amounts) * 0.15)) {
    return splitByAnchorDayIfNeeded(sorted);
  }

  return [sorted];
}

function splitByAnchorDayIfNeeded(txs: Transaction[]): Transaction[][] {
  if (txs.length < 4) return [txs];
  if (inferCadence(txs.map((t) => t.date)) !== null) return [txs];

  const dayClusters: Array<{ anchor: number; txs: Transaction[] }> = [];
  for (const tx of txs) {
    const d = dayOfMonth(tx.date);
    const found = dayClusters.find((c) => Math.abs(c.anchor - d) <= 3 || Math.abs(c.anchor - d) >= 28);
    if (found) {
      found.txs.push(tx);
    } else {
      dayClusters.push({ anchor: d, txs: [tx] });
    }
  }

  if (dayClusters.length >= 2 && dayClusters.every((c) => c.txs.length >= 2 && inferCadence(c.txs.map((t) => t.date)) !== null)) {
    return dayClusters.map((c) => c.txs);
  }
  return [txs];
}

function detectPriceStep(txs: Transaction[]): Series['price_step'] {
  if (txs.length < 2) return null;
  const sorted = [...txs].sort((a, b) => a.date.localeCompare(b.date));
  const amts = sorted.map((t) => Math.abs(t.amount));

  // Trial -> paid conversion: first charge is $0 or <= $2 (or <= 25% of subsequent stable price)
  if (amts.length >= 2) {
    const first = amts[0];
    const rest = amts.slice(1);
    const restMed = median(rest);
    const restStable = rest.every((a) => Math.abs(a - restMed) <= Math.max(0.5, restMed * 0.05));
    if (restStable && restMed >= 4 && (first <= 2 || first <= restMed * 0.25)) {
      return {
        old_amount: round2(first),
        new_amount: round2(restMed),
        change_pct: first > 0 ? round2(((restMed - first) / first) * 100) : 100,
        changed_at: sorted[1].date,
        is_trial_conversion: true,
      };
    }
  }

  // Step-change on fixed series: stable prefix -> stable suffix
  for (let split = 1; split < amts.length; split++) {
    const before = amts.slice(0, split);
    const after = amts.slice(split);
    if (before.length >= 2 && after.length >= 1) {
      const medBefore = median(before);
      const medAfter = median(after);
      const beforeStable = before.every((a) => Math.abs(a - medBefore) <= Math.max(0.25, medBefore * 0.03));
      const afterStable = after.every((a) => Math.abs(a - medAfter) <= Math.max(0.25, medAfter * 0.03));
      const diffPct = medBefore > 0 ? ((medAfter - medBefore) / medBefore) * 100 : 0;
      if (beforeStable && afterStable && Math.abs(diffPct) >= 3 && Math.abs(medAfter - medBefore) >= 0.5) {
        return {
          old_amount: round2(medBefore),
          new_amount: round2(medAfter),
          change_pct: round2(diffPct),
          changed_at: sorted[split].date,
          is_trial_conversion: false,
        };
      }
    }
  }

  // Variable series median shift: compare trailing 3 cycles vs prior 3 cycles
  if (amts.length >= 6) {
    const prior = amts.slice(-6, -3);
    const recent = amts.slice(-3);
    const medPrior = median(prior);
    const medRecent = median(recent);
    const diffPct = medPrior > 0 ? ((medRecent - medPrior) / medPrior) * 100 : 0;
    if (Math.abs(diffPct) >= 15 && Math.abs(medRecent - medPrior) >= 5) {
      return {
        old_amount: round2(medPrior),
        new_amount: round2(medRecent),
        change_pct: round2(diffPct),
        changed_at: sorted[sorted.length - 3].date,
        is_trial_conversion: false,
      };
    }
  }

  return null;
}

function detectSeasonalNote(txs: Transaction[], med: number): string | null {
  if (txs.length < 6 || med <= 0) return null;
  const summer = txs.filter((t) => [6, 7, 8].includes(monthOfDate(t.date))).map((t) => Math.abs(t.amount));
  const winter = txs.filter((t) => [12, 1, 2].includes(monthOfDate(t.date))).map((t) => Math.abs(t.amount));
  if (summer.length >= 2 && median(summer) >= med * 1.2) {
    return `Higher in summer (~$${round2(median(summer))}/mo)`;
  }
  if (winter.length >= 2 && median(winter) >= med * 1.2) {
    return `Higher in winter (~$${round2(median(winter))}/mo)`;
  }
  return null;
}

export function computeNextExpectedDate(
  lastSeen: string,
  cadence: Cadence,
  cadenceDays: number,
  anchorDays: number[],
  asOfDate: string
): string {
  if (cadence === 'twice_monthly' && anchorDays.length === 2) {
    const [d1, d2] = [...anchorDays].sort((a, b) => a - b);
    let cur = lastSeen;
    for (let i = 0; i < 48; i++) {
      const y = Number(cur.slice(0, 4));
      const m = Number(cur.slice(5, 7));
      const dom = dayOfMonth(cur);
      let nextY = y;
      let nextM = m;
      let nextD = d1;
      if (dom < d1) {
        nextD = d1;
      } else if (dom < d2) {
        nextD = d2;
      } else {
        nextM = m === 12 ? 1 : m + 1;
        nextY = m === 12 ? y + 1 : y;
        nextD = d1;
      }
      const maxDom = new Date(Date.UTC(nextY, nextM, 0)).getUTCDate();
      const clamped = Math.min(nextD, maxDom);
      cur = `${nextY}-${String(nextM).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
      if (cur > lastSeen && cur >= addDays(asOfDate, -14)) {
        return cur;
      }
    }
  }

  // Standard cadence projection: advance from lastSeen by cadenceDays until >= asOfDate - window
  // (Keep overdue items visible if within 1-2 cycles; don't silently skip past missed cycles!)
  if (cadence === 'monthly' || cadence === 'quarterly' || cadence === 'semiannual' || cadence === 'annual') {
    const monthsStep = cadence === 'monthly' ? 1 : cadence === 'quarterly' ? 3 : cadence === 'semiannual' ? 6 : 12;
    const anchor = anchorDays[0] || dayOfMonth(lastSeen);
    const y = Number(lastSeen.slice(0, 4));
    const m = Number(lastSeen.slice(5, 7));
    const totalMonths = y * 12 + (m - 1) + monthsStep;
    const nextY = Math.floor(totalMonths / 12);
    const nextM = (totalMonths % 12) + 1;
    const maxDom = new Date(Date.UTC(nextY, nextM, 0)).getUTCDate();
    const clamped = Math.min(anchor, maxDom);
    return `${nextY}-${String(nextM).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
  }

  return addDays(lastSeen, cadenceDays);
}

function stableSeriesId(merchantKey: string, accountId: string, clusterIndex: number, isInflow = false): string {
  return `ser_${merchantKey}_${accountId.replace(/[^a-zA-Z0-9]/g, '')}_${isInflow ? 'in_' : ''}${clusterIndex}`;
}

export function detectSeries(
  accounts: Account[],
  transactions: Transaction[],
  options: DetectOptions
): DetectResult {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const asOf = options.asOfDate;

  // 1. Posted transactions only, up to asOfDate, excluding paired refunds
  const eligible = transactions.filter((t) => !t.is_pending && t.date <= asOf);
  const refundedTxIds = findRefundedTransactionIds(eligible);
  const cleanTxs = eligible.filter((t) => !refundedTxIds.has(t.id));

  // 2. Group by (merchant_key, account_id, sign)
  const groups = new Map<string, { merchantKey: string; displayName: string; accountId: string; isInflow: boolean; txs: Transaction[] }>();
  for (const tx of cleanTxs) {
    const norm = normalizeMerchant(tx.merchant_raw, options.aliases);
    const isInflow = tx.amount > 0;
    const gKey = `${norm.key}::${tx.account_id}::${isInflow ? 'in' : 'out'}`;
    const existing = groups.get(gKey);
    if (existing) {
      existing.txs.push(tx);
    } else {
      groups.set(gKey, {
        merchantKey: norm.key,
        displayName: norm.displayName,
        accountId: tx.account_id,
        isInflow,
        txs: [tx],
      });
    }
  }

  const detected: Series[] = [];

  for (const group of groups.values()) {
    const subClusters = splitIntoSubClusters(group.txs);
    subClusters.forEach((cluster, idx) => {
      const sorted = [...cluster].sort((a, b) => a.date.localeCompare(b.date));
      const amounts = sorted.map((t) => Math.abs(t.amount));
      const firstSeen = sorted[0].date;
      const lastSeen = sorted[sorted.length - 1].date;
      const account = accountMap.get(group.accountId);
      const seriesType = classifySeriesType(
        sorted[0].merchant_raw,
        sorted[0].category,
        sorted[0].is_transfer,
        group.isInflow,
        account
      );

      // Single-occurrence annual prediction heuristic (never silently dropped)
      if (sorted.length === 1) {
        const ageDays = daysBetween(firstSeen, asOf);
        const amt = amounts[0];
        const isAnnualHint = ANNUAL_HINT_KEYWORDS.test(`${sorted[0].merchant_raw} ${sorted[0].category || ''}`);
        const isAnnualAgeWindow = ageDays >= 270 && ageDays <= 395;
        if (seriesType === 'expense' && ((isAnnualHint && amt >= 15) || (isAnnualAgeWindow && amt >= 49))) {
          const nextDate = computeNextExpectedDate(lastSeen, 'annual', 365, [dayOfMonth(lastSeen)], asOf);
          const lead = settings.cancel_lead_annual_days;
          const monthsAgo = Math.round(ageDays / 30);
          detected.push({
            id: stableSeriesId(group.merchantKey, group.accountId, idx, group.isInflow),
            merchant_key: group.merchantKey,
            display_name: group.displayName,
            account_id: group.accountId,
            series_type: seriesType,
            status: 'review',
            cadence: 'annual',
            cadence_days: 365,
            anchor_days: [dayOfMonth(lastSeen)],
            amount_model: 'fixed',
            expected_amount: round2(amt),
            amount_min: round2(amt),
            amount_max: round2(amt),
            amount_median: round2(amt),
            seasonal_note: null,
            confidence: isAnnualHint ? 0.48 : 0.35,
            confidence_reason: `1 charge ${monthsAgo} months ago ($${round2(amt)}), annual prediction`,
            evidence_tx_ids: [sorted[0].id],
            first_seen: firstSeen,
            last_seen: lastSeen,
            next_expected_date: nextDate,
            next_window_days: 14,
            cancel_by_date: addDays(nextDate, -lead),
            cancel_lead_days: lead,
            owner_tag: null,
            tax_relevant: false,
            category_inferred: sorted[0].category || null,
            last_used_at: null,
            notes: null,
            source: 'detected',
            is_locked: false,
            price_step: null,
          });
        }
        return;
      }

      const fit = inferCadence(sorted.map((t) => t.date));
      if (!fit) return;

      const medAmt = round2(median(amounts));
      const minAmt = round2(Math.min(...amounts));
      const maxAmt = round2(Math.max(...amounts));
      const priceStep = detectPriceStep(sorted);
      const meanAmt = amounts.reduce((a, b) => a + b, 0) / amounts.length;
      const stdDev = Math.sqrt(amounts.reduce((a, b) => a + (b - meanAmt) ** 2, 0) / amounts.length);
      const cv = meanAmt > 0 ? stdDev / meanAmt : 0;

      // Determine whether this is a true fixed-to-fixed step/trial change vs a variable bill
      const isCleanFixedStep =
        Boolean(priceStep) &&
        (Boolean(priceStep?.is_trial_conversion) ||
          (() => {
            const distinctRounded = new Set(amounts.map((a) => Math.round(a * 100)));
            return distinctRounded.size <= 3;
          })());
      const amountModel = !isCleanFixedStep && cv > 0.08 ? 'variable' : 'fixed';
      const expectedAmount =
        amountModel === 'fixed'
          ? priceStep
            ? priceStep.new_amount
            : round2(amounts[amounts.length - 1])
          : medAmt;
      const seasonalNote = amountModel === 'variable' ? detectSeasonalNote(sorted, medAmt) : null;

      // Confidence calculation
      const countBonus = Math.min(0.4, sorted.length * 0.08);
      const amtBonus = amountModel === 'fixed' ? 0.2 : 0.12;
      const confidence = round2(Math.min(0.99, Math.max(0.25, 0.35 * fit.regularityScore + countBonus + amtBonus + 0.1)));

      const amtDesc =
        amountModel === 'fixed'
          ? `$${expectedAmount.toFixed(2)} exact`
          : `$${minAmt.toFixed(2)}–$${maxAmt.toFixed(2)} variable (median $${medAmt.toFixed(2)})`;
      const cadenceLabel =
        fit.cadence === 'twice_monthly'
          ? `twice-monthly (days ${fit.anchorDays.join(' & ')})`
          : `every ${fit.cadenceDays}±${fit.windowDays} days`;
      const confidenceReason = `${sorted.length} charges, ${cadenceLabel}, ${amtDesc}`;

      const nextDate = computeNextExpectedDate(lastSeen, fit.cadence, fit.cadenceDays, fit.anchorDays, asOf);
      const lead =
        fit.cadence === 'annual' || fit.cadence === 'semiannual'
          ? settings.cancel_lead_annual_days
          : settings.cancel_lead_monthly_days;

      detected.push({
        id: stableSeriesId(group.merchantKey, group.accountId, idx, group.isInflow),
        merchant_key: group.merchantKey,
        display_name: subClusters.length > 1 ? `${group.displayName} ($${expectedAmount.toFixed(2)})` : group.displayName,
        account_id: group.accountId,
        series_type: seriesType,
        status: confidence >= 0.6 ? 'active' : 'review',
        cadence: fit.cadence,
        cadence_days: fit.cadenceDays,
        anchor_days: fit.anchorDays,
        amount_model: amountModel,
        expected_amount: expectedAmount,
        amount_min: minAmt,
        amount_max: maxAmt,
        amount_median: medAmt,
        seasonal_note: seasonalNote,
        confidence,
        confidence_reason: confidenceReason,
        evidence_tx_ids: sorted.map((t) => t.id),
        first_seen: firstSeen,
        last_seen: lastSeen,
        next_expected_date: nextDate,
        next_window_days: Math.max(fit.windowDays, settings.match_window_days),
        cancel_by_date: addDays(nextDate, -lead),
        cancel_lead_days: lead,
        owner_tag: null,
        tax_relevant: false,
        category_inferred: sorted[sorted.length - 1].category || null,
        last_used_at: null,
        notes: null,
        source: 'detected',
        is_locked: false,
        price_step: priceStep,
      });
    });
  }

  // 3. Apply permanent user corrections
  const corrections = options.corrections || [];
  const bySeriesId = new Map<string, SeriesCorrection[]>();
  for (const c of corrections) {
    const list = bySeriesId.get(c.series_id) || [];
    list.push(c);
    bySeriesId.set(c.series_id, list);
  }

  const finalSeries = detected.map((s) => {
    const list = bySeriesId.get(s.id) || [];
    let cur = { ...s };
    for (const c of list) {
      switch (c.action) {
        case 'dismiss':
          cur.status = 'dismissed';
          cur.is_locked = true;
          break;
        case 'cancel':
          cur.status = 'cancelled';
          cur.is_locked = true;
          break;
        case 'confirm':
          cur.status = 'active';
          cur.confidence = Math.max(cur.confidence, 0.95);
          cur.is_locked = true;
          break;
        case 'rename':
          if (typeof c.payload.display_name === 'string') {
            cur.display_name = c.payload.display_name;
            cur.is_locked = true;
          }
          break;
        case 'override_cadence':
          if (typeof c.payload.cadence === 'string') {
            cur.cadence = c.payload.cadence as Cadence;
            if (typeof c.payload.cadence_days === 'number') cur.cadence_days = c.payload.cadence_days;
            cur.next_expected_date = computeNextExpectedDate(
              cur.last_seen,
              cur.cadence,
              cur.cadence_days,
              cur.anchor_days,
              asOf
            );
            cur.cancel_by_date = addDays(cur.next_expected_date, -cur.cancel_lead_days);
            cur.is_locked = true;
          }
          break;
        case 'override_amount':
          if (typeof c.payload.expected_amount === 'number') {
            cur.expected_amount = round2(c.payload.expected_amount);
            cur.is_locked = true;
          }
          break;
        case 'owner':
          cur.owner_tag = typeof c.payload.owner_tag === 'string' ? c.payload.owner_tag : null;
          break;
        case 'tax':
          cur.tax_relevant = Boolean(c.payload.tax_relevant);
          break;
        case 'notes':
          cur.notes = typeof c.payload.notes === 'string' ? c.payload.notes : null;
          break;
      }
    }
    return cur;
  });

  return { series: finalSeries, refundedTxIds };
}
