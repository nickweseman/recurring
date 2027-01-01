import { Account, AppSettings, BacktestReport, Transaction } from './types';
import { addDays, daysBetween, normalizeMerchant, round2 } from './normalize';
import { detectSeries } from './detect';
import { buildForecast } from './forecast';

/**
 * Run detection as of a past cutoff date, predict expected occurrences over `horizonDays`,
 * and score predictions against actual posted transactions in (asOfDate, asOfDate + horizonDays].
 */
export function runBacktest(
  accounts: Account[],
  transactions: Transaction[],
  asOfDate: string,
  horizonDays = 60,
  settings?: Partial<AppSettings>,
  aliases?: Record<string, string>
): BacktestReport {
  const endDate = addDays(asOfDate, horizonDays);

  // 1. Detect series using ONLY history <= asOfDate
  const historyTxs = transactions.filter((t) => !t.is_pending && t.date <= asOfDate);
  const { series } = detectSeries(accounts, historyTxs, {
    asOfDate,
    settings,
    aliases,
  });

  // 2. Predict future occurrences in (asOfDate, endDate] for active expense series
  const activeSeries = series.filter((s) => s.status === 'active' && s.series_type === 'expense');
  const forecast = buildForecast(accounts, activeSeries, addDays(asOfDate, 1), horizonDays - 1);

  // 3. Identify actual future posted recurring-eligible transactions in (asOfDate, endDate]
  // Ground truth: posted outflows belonging to merchants that recur at least twice in full history
  const fullDetected = detectSeries(accounts, transactions.filter((t) => !t.is_pending && t.date <= endDate), {
    asOfDate: endDate,
    settings,
    aliases,
  });
  const recurringTxIds = new Set(
    fullDetected.series
      .filter((s) => s.status === 'active' && s.series_type === 'expense')
      .flatMap((s) => s.evidence_tx_ids)
  );

  const actualFutureTxs = transactions.filter(
    (t) =>
      !t.is_pending &&
      t.amount < 0 &&
      t.date > asOfDate &&
      t.date <= endDate &&
      recurringTxIds.has(t.id)
  );

  const matchedActualIds = new Set<string>();
  const matchedExamples: BacktestReport['matched_examples'] = [];
  const falsePositiveExamples: BacktestReport['false_positive_examples'] = [];
  let tp = 0;
  let fp = 0;

  for (const pred of forecast.items) {
    const s = activeSeries.find((x) => x.id === pred.series_id);
    if (!s) continue;
    const win = Math.max(5, s.next_window_days);
    const match = actualFutureTxs.find((tx) => {
      if (matchedActualIds.has(tx.id)) return false;
      if (tx.account_id !== s.account_id) return false;
      if (normalizeMerchant(tx.merchant_raw, aliases).key !== s.merchant_key) return false;
      return Math.abs(daysBetween(pred.date, tx.date)) <= win;
    });

    if (match) {
      matchedActualIds.add(match.id);
      tp++;
      if (matchedExamples.length < 15) {
        matchedExamples.push({
          series_name: pred.display_name,
          expected_date: pred.date,
          actual_date: match.date,
          amount: round2(Math.abs(match.amount)),
        });
      }
    } else {
      fp++;
      if (falsePositiveExamples.length < 15) {
        falsePositiveExamples.push({
          series_name: pred.display_name,
          expected_date: pred.date,
          expected_amount: pred.amount_expected,
        });
      }
    }
  }

  const missedTxs = actualFutureTxs.filter((tx) => !matchedActualIds.has(tx.id));
  const fn = missedTxs.length;
  const missedExamples = missedTxs.slice(0, 15).map((tx) => ({
    merchant: tx.merchant_raw,
    date: tx.date,
    amount: round2(Math.abs(tx.amount)),
  }));

  const precision = tp + fp > 0 ? round2((tp / (tp + fp)) * 100) : 100;
  const recall = tp + fn > 0 ? round2((tp / (tp + fn)) * 100) : 100;
  const f1 = precision + recall > 0 ? round2((2 * precision * recall) / (precision + recall)) : 0;

  return {
    as_of_date: asOfDate,
    horizon_days: horizonDays,
    precision,
    recall,
    f1,
    true_positives: tp,
    false_positives: fp,
    false_negatives: fn,
    matched_examples: matchedExamples,
    missed_examples: missedExamples,
    false_positive_examples: falsePositiveExamples,
  };
}
