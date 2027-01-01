import { describe, it, expect } from 'vitest';
import { buildSyntheticDataset } from '../src/engine/fixtures';
import { detectSeries } from '../src/engine/detect';
import { evaluateMatchesAndFindings } from '../src/engine/match';
import {
  buildCardOptimization,
  buildCashFlowSafety,
  buildForecast,
  buildPersonalInflationIndex,
  buildQuarterlyReview,
} from '../src/engine/forecast';
import { runBacktest } from '../src/engine/backtest';
import { normalizeMerchant } from '../src/engine/normalize';

describe('Recurring Auditor Detection & Forecasting Engine', () => {
  const ds = buildSyntheticDataset('2027-01-01');
  const { series, refundedTxIds } = detectSeries(ds.accounts, ds.transactions, {
    asOfDate: ds.asOfDate,
  });
  const { occurrences, findings } = evaluateMatchesAndFindings(
    ds.accounts,
    ds.transactions,
    series,
    ds.asOfDate
  );

  it('normalizes payment-processor prefixes and store numbers', () => {
    expect(normalizeMerchant('SQ *GREEN LAWN CARE').key).toBe('green_lawn_care');
    expect(normalizeMerchant('FITCLUB GYM #441').key).toBe('fitclub_gym');
    expect(normalizeMerchant('NETFLIX.COM *8842').key).toBe('netflix');
    expect(normalizeMerchant('APPLE.COM/BILL').key).toBe('apple');
  });

  it('splits multiple Apple subscriptions on the same card into distinct series', () => {
    const appleSeries = series.filter((s) => s.merchant_key === 'apple' && s.account_id === 'acc_visa_primary');
    expect(appleSeries.length).toBe(3);
    const amounts = appleSeries.map((s) => s.expected_amount).sort((a, b) => a - b);
    expect(amounts).toEqual([2.99, 9.99, 10.99]);
  });

  it('detects price step-change on fixed series without splitting it', () => {
    const netflix = series.filter((s) => s.merchant_key === 'netflix');
    expect(netflix.length).toBe(1);
    expect(netflix[0].price_step).toBeTruthy();
    expect(netflix[0].price_step?.old_amount).toBe(15.99);
    expect(netflix[0].price_step?.new_amount).toBe(19.99);
    expect(findings.some((f) => f.type === 'price_increase' && f.series_id === netflix[0].id)).toBe(true);
  });

  it('detects variable bills with seasonal note', () => {
    const electric = series.find((s) => s.merchant_key === 'metro_electric');
    expect(electric).toBeTruthy();
    expect(electric?.amount_model).toBe('variable');
    expect(electric?.seasonal_note).toMatch(/summer/i);
  });

  it('detects twice-monthly odd anchor days (5th & 20th)', () => {
    const lawn = series.find((s) => s.merchant_key === 'green_lawn_care');
    expect(lawn).toBeTruthy();
    expect(lawn?.cadence).toBe('twice_monthly');
    expect(lawn?.anchor_days).toEqual([5, 20]);
  });

  it('predicts single-occurrence annual bills with cancel-by dates in review queue', () => {
    const insurance = series.find((s) => s.merchant_key === 'progressive');
    expect(insurance).toBeTruthy();
    expect(insurance?.cadence).toBe('annual');
    expect(insurance?.status).toBe('review');
    expect(insurance?.cancel_lead_days).toBe(14);
    expect(findings.some((f) => f.type === 'cancel_by_soon' && f.series_id === insurance?.id)).toBe(true);
  });

  it('detects trial-to-paid conversions', () => {
    const news = series.find((s) => s.merchant_key === 'news_plus_digital');
    expect(news).toBeTruthy();
    expect(news?.price_step?.is_trial_conversion).toBe(true);
    expect(findings.some((f) => f.type === 'trial_converted' && f.series_id === news?.id)).toBe(true);
  });

  it('flags duplicate subscriptions across accounts', () => {
    const dup = findings.find((f) => f.type === 'duplicate_suspected');
    expect(dup).toBeTruthy();
    expect(dup?.title).toMatch(/Spotify/i);
  });

  it('detects moved-card continuity instead of noisy stopped+new pair', () => {
    const moved = findings.find((f) => f.type === 'moved_card_suspected');
    expect(moved).toBeTruthy();
    expect(moved?.title).toMatch(/Fitclub/i);
  });

  it('excludes paired refunds from recurring detection', () => {
    expect(refundedTxIds.size).toBe(2);
    expect(series.find((s) => s.merchant_key === 'pro_design_suite_annual')).toBeUndefined();
  });

  it('never marks stale accounts as overdue (shows unknown_stale instead)', () => {
    const water = series.find((s) => s.merchant_key === 'regional_water_utility');
    expect(water).toBeTruthy();
    const occ = occurrences.find((o) => o.series_id === water?.id);
    expect(occ?.state).toBe('unknown_stale');
    expect(findings.some((f) => f.type === 'overdue' && f.series_id === water?.id)).toBe(false);
    expect(findings.some((f) => f.type === 'account_stale_affecting_series' && f.series_id === water?.id)).toBe(true);
  });

  it('marks overdue bills on freshly synced accounts', () => {
    const backup = series.find((s) => s.merchant_key === 'backblaze_cloud_backup');
    expect(backup).toBeTruthy();
    const occ = occurrences.find((o) => o.series_id === backup?.id);
    expect(occ?.state).toBe('overdue');
    expect(findings.some((f) => f.type === 'overdue' && f.series_id === backup?.id)).toBe(true);
  });

  it('separates Checking Cash-Flow Safety from Credit Card subscriptions (no double-counting)', () => {
    const cashflow = buildCashFlowSafety(ds.accounts, series, ds.asOfDate, { cashflow_min_threshold: 2500 }, 45);
    const main = cashflow.find((c) => c.account_id === 'acc_checking_main');
    expect(main).toBeTruthy();
    const allLabels = main!.timeline.flatMap((pt) => pt.events.map((e) => e.label));
    // Must include Mortgage, CC Autopay, Electric, Payroll
    expect(allLabels.some((l) => /Mortgage/i.test(l))).toBe(true);
    expect(allLabels.some((l) => /Autopay/i.test(l))).toBe(true);
    // Must NOT include credit-card-billed Netflix or Spotify!
    expect(allLabels.some((l) => /Netflix|Spotify/i.test(l))).toBe(false);
  });

  it('computes Card Optimization recommendations and annual-fee credit summaries', () => {
    const opt = buildCardOptimization(ds.accounts, series, ds.cardRules);
    expect(opt.recommendations.length).toBeGreaterThan(0);
    expect(opt.recommendations[0].best_card).toBe('Secondary Rewards Visa');
    expect(opt.card_summaries.length).toBe(2);
  });

  it('computes Forecast, Personal Inflation Index, and Quarterly Review', () => {
    const forecast = buildForecast(ds.accounts, series, ds.asOfDate, 90);
    expect(forecast.items.length).toBeGreaterThan(15);
    expect(forecast.weeks.length).toBe(13);

    const inflation = buildPersonalInflationIndex(series, ds.transactions, ds.asOfDate);
    expect(inflation.yoy_pct).toBeGreaterThan(0);

    const quarterly = buildQuarterlyReview(series, findings, ds.asOfDate);
    expect(quarterly.monthly_burn).toBeGreaterThan(0);
    expect(quarterly.annual_burn).toBeGreaterThan(quarterly.monthly_burn * 10);
  });

  it('achieves high precision and recall in Backtest mode on 18-month history', () => {
    const report = runBacktest(ds.accounts, ds.transactions, '2026-10-15', 60);
    expect(report.true_positives).toBeGreaterThanOrEqual(10);
    expect(report.precision).toBeGreaterThanOrEqual(80);
    expect(report.recall).toBeGreaterThanOrEqual(80);
  });

  it('persists user corrections across re-detection', () => {
    const netflix = series.find((s) => s.merchant_key === 'netflix')!;
    const rerun = detectSeries(ds.accounts, ds.transactions, {
      asOfDate: ds.asOfDate,
      corrections: [
        {
          id: 'c1',
          series_id: netflix.id,
          merchant_key: netflix.merchant_key,
          account_id: netflix.account_id,
          action: 'dismiss',
          payload: {},
          created_at: '2027-01-01T00:00:00Z',
        },
      ],
    });
    const updated = rerun.series.find((s) => s.id === netflix.id);
    expect(updated?.status).toBe('dismissed');
    expect(updated?.is_locked).toBe(true);
  });
});
