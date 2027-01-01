import { Env, jsonResponse, todayIso } from './env';
import {
  getAliases,
  getSettings,
  listAccounts,
  listCardRules,
  listFindings,
  listOccurrences,
  listSeries,
  listTransactions,
  recomputeAll,
  saveSettings,
  seedSyntheticDemo,
} from './db';
import {
  buildCardOptimization,
  buildCashFlowSafety,
  buildForecast,
  buildPersonalInflationIndex,
  buildQuarterlyReview,
} from '../engine/forecast';
import { annualizeAmount, monthlyAmount, round2 } from '../engine/normalize';
import { decodeDescriptor, detectSemanticOverlaps, getOrGenerateActionPacket } from './ai';
import { inspectMonarchSchema, syncMonarchChunk, syncYahooEmailReceipts } from './mcp-client';
import { runDigest } from './digest';
import { runBacktest } from '../engine/backtest';

export async function handleApiRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/health') {
    return jsonResponse({ ok: true, service: 'recurring-auditor', timestamp: new Date().toISOString() });
  }

  // Dashboard aggregate
  if (path === '/api/dashboard' && method === 'GET') {
    const [accounts, series, findings, occurrences, syncRows, latestBt, settings] = await Promise.all([
      listAccounts(env.DB),
      listSeries(env.DB),
      listFindings(env.DB),
      listOccurrences(env.DB),
      env.DB.prepare('SELECT * FROM sync_state').all<Record<string, unknown>>(),
      env.DB.prepare('SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT 1').first<Record<string, unknown>>(),
      getSettings(env.DB),
    ]);

    const asOf = latestBt?.as_of_date ? todayIso() : todayIso();
    const effectiveAsOf = accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : asOf;

    const activeExpenses = series.filter((s) => s.status === 'active' && s.series_type === 'expense');
    const monthlyTotal = round2(activeExpenses.reduce((a, s) => a + monthlyAmount(s.expected_amount, s.cadence_days), 0));
    const annualTotal = round2(activeExpenses.reduce((a, s) => a + annualizeAmount(s.expected_amount, s.cadence_days), 0));
    const forecast30 = buildForecast(accounts, series, effectiveAsOf, 30);
    const forecast60 = buildForecast(accounts, series, effectiveAsOf, 56);
    const openFindings = findings.filter((f) => f.status === 'open');
    const reviewQueueCount = series.filter((s) => s.status === 'review' || s.status === 'predicted_from_email').length;
    const txs = await listTransactions(env.DB, 5000);
    const inflation = buildPersonalInflationIndex(series, txs, effectiveAsOf);

    const upcomingCancelBy = series
      .filter((s) => (s.status === 'active' || s.status === 'review' || s.status === 'predicted_from_email') && s.series_type === 'expense')
      .filter((s) => s.cancel_by_date >= effectiveAsOf)
      .sort((a, b) => a.cancel_by_date.localeCompare(b.cancel_by_date))
      .slice(0, 6)
      .map((s) => ({
        id: s.id,
        display_name: s.display_name,
        cadence: s.cadence,
        expected_amount: s.expected_amount,
        cancel_by_date: s.cancel_by_date,
        next_expected_date: s.next_expected_date,
      }));

    return jsonResponse({
      as_of_date: effectiveAsOf,
      monthly_recurring_total: monthlyTotal,
      annualized_total: annualTotal,
      next_30_days_total: forecast30.total_expected,
      next_30_days_count: forecast30.items.length,
      active_series_count: activeExpenses.length,
      total_accounts_count: accounts.length,
      open_findings_count: openFindings.length,
      review_queue_count: reviewQueueCount,
      overdue_count: occurrences.filter((o) => o.state === 'overdue').length,
      stale_unknown_count: occurrences.filter((o) => o.state === 'unknown_stale').length,
      inflation_yoy_pct: inflation.yoy_pct,
      upcoming_weeks: forecast60.weeks.map((w) => ({
        week_start: w.week_start,
        total_expected: w.total_expected,
        is_big_week: w.is_big_week,
        count: w.items.length,
      })),
      upcoming_cancel_by: upcomingCancelBy,
      sync_state: syncRows.results || [],
      latest_backtest: latestBt
        ? {
            as_of_date: latestBt.as_of_date,
            horizon_days: latestBt.horizon_days,
            precision: latestBt.precision_score,
            recall: latestBt.recall_score,
            f1: latestBt.f1_score,
            true_positives: latestBt.true_positives,
            false_positives: latestBt.false_positives,
            false_negatives: latestBt.false_negatives,
          }
        : null,
      top_findings: openFindings.slice(0, 6),
      settings,
    });
  }

  // Series list
  if (path === '/api/series' && method === 'GET') {
    const [series, accounts, occurrences] = await Promise.all([
      listSeries(env.DB),
      listAccounts(env.DB),
      listOccurrences(env.DB),
    ]);
    const accMap = new Map(accounts.map((a) => [a.id, a]));
    const occMap = new Map(occurrences.map((o) => [o.series_id, o]));
    return jsonResponse({
      series: series.map((s) => ({
        ...s,
        account_name: accMap.get(s.account_id)?.name || s.account_id,
        latest_occurrence: occMap.get(s.id) || null,
      })),
    });
  }

  // Series detail
  const seriesMatch = path.match(/^\/api\/series\/([^/]+)$/);
  if (seriesMatch && method === 'GET') {
    const id = decodeURIComponent(seriesMatch[1]);
    const [allSeries, accounts, occurrences, findings, decisions, emailEv] = await Promise.all([
      listSeries(env.DB),
      listAccounts(env.DB),
      listOccurrences(env.DB),
      listFindings(env.DB),
      env.DB.prepare('SELECT * FROM decision_logs WHERE series_id = ? ORDER BY created_at DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM email_evidence WHERE series_id = ? ORDER BY received_at DESC').bind(id).all(),
    ]);
    const item = allSeries.find((s) => s.id === id);
    if (!item) return jsonResponse({ error: 'not_found' }, 404);

    const txs = await listTransactions(env.DB, 10000);
    const evidenceTxs = txs
      .filter((t) => item.evidence_tx_ids.includes(t.id))
      .sort((a, b) => b.date.localeCompare(a.date));

    return jsonResponse({
      series: item,
      account: accounts.find((a) => a.id === item.account_id) || null,
      occurrences: occurrences.filter((o) => o.series_id === id),
      findings: findings.filter((f) => f.series_id === id || f.related_series_id === id),
      evidence_transactions: evidenceTxs,
      decisions: decisions.results || [],
      email_evidence: emailEv.results || [],
    });
  }

  // Series correction (permanent)
  const corrMatch = path.match(/^\/api\/series\/([^/]+)\/correction$/);
  if (corrMatch && method === 'POST') {
    const id = decodeURIComponent(corrMatch[1]);
    const body = (await request.json()) as { action: string; payload?: Record<string, unknown> };
    const allSeries = await listSeries(env.DB);
    const item = allSeries.find((s) => s.id === id);
    if (!item) return jsonResponse({ error: 'not_found' }, 404);

    await env.DB.prepare(
      `INSERT INTO series_corrections (id, series_id, merchant_key, account_id, action, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        `cor_${crypto.randomUUID().slice(0, 12)}`,
        item.id,
        item.merchant_key,
        item.account_id,
        body.action,
        JSON.stringify(body.payload || {}),
        new Date().toISOString()
      )
      .run();

    // Direct quick update for email-sourced series too
    if (body.action === 'dismiss' || body.action === 'cancel' || body.action === 'confirm') {
      const nextStatus = body.action === 'dismiss' ? 'dismissed' : body.action === 'cancel' ? 'cancelled' : 'active';
      await env.DB.prepare('UPDATE series SET status = ?, is_locked = 1, updated_at = ? WHERE id = ?')
        .bind(nextStatus, new Date().toISOString(), id)
        .run();
    }

    const accounts = await listAccounts(env.DB);
    const effectiveAsOf = accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : todayIso();
    await recomputeAll(env.DB, effectiveAsOf);
    return jsonResponse({ ok: true });
  }

  // Merge two series (adds merchant alias + dismisses source)
  if (path === '/api/series/merge' && method === 'POST') {
    const body = (await request.json()) as { keep_series_id: string; merge_series_id: string };
    const allSeries = await listSeries(env.DB);
    const keep = allSeries.find((s) => s.id === body.keep_series_id);
    const merge = allSeries.find((s) => s.id === body.merge_series_id);
    if (!keep || !merge) return jsonResponse({ error: 'not_found' }, 404);

    const now = new Date().toISOString();
    if (merge.merchant_key !== keep.merchant_key) {
      await env.DB.prepare(
        `INSERT INTO merchant_aliases (raw_normalized, canonical_name, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(raw_normalized) DO UPDATE SET canonical_name=excluded.canonical_name, updated_at=excluded.updated_at`
      )
        .bind(merge.merchant_key, keep.display_name, now)
        .run();
    }

    await env.DB.prepare(
      `INSERT INTO series_corrections (id, series_id, merchant_key, account_id, action, payload_json, created_at)
       VALUES (?, ?, ?, ?, 'dismiss', ?, ?)`
    )
      .bind(
        `cor_${crypto.randomUUID().slice(0, 12)}`,
        merge.id,
        merge.merchant_key,
        merge.account_id,
        JSON.stringify({ merged_into: keep.id }),
        now
      )
      .run();

    const accounts = await listAccounts(env.DB);
    await recomputeAll(env.DB, accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : todayIso());
    return jsonResponse({ ok: true });
  }

  // Usage mark (Pass 2: one-tap "last used")
  const usageMatch = path.match(/^\/api\/series\/([^/]+)\/usage$/);
  if (usageMatch && method === 'POST') {
    const id = decodeURIComponent(usageMatch[1]);
    const body = (await request.json().catch(() => ({}))) as { last_used_at?: string };
    const ts = body.last_used_at || new Date().toISOString();
    await env.DB.prepare('UPDATE series SET last_used_at = ?, updated_at = ? WHERE id = ?')
      .bind(ts, new Date().toISOString(), id)
      .run();
    return jsonResponse({ ok: true, last_used_at: ts });
  }

  // Renewal decision card (Pass 2)
  const decisionMatch = path.match(/^\/api\/series\/([^/]+)\/decision$/);
  if (decisionMatch && method === 'POST') {
    const id = decodeURIComponent(decisionMatch[1]);
    const body = (await request.json()) as { decision: 'keep' | 'cancel' | 'review_later'; reason?: string; next_review_date?: string };
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO decision_logs (id, series_id, decision, reason, next_review_date, created_at) VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(`dec_${crypto.randomUUID().slice(0, 12)}`, id, body.decision, body.reason || null, body.next_review_date || null, now)
      .run();
    return jsonResponse({ ok: true });
  }

  // On-demand Action Packet (Pass 2)
  const packetMatch = path.match(/^\/api\/series\/([^/]+)\/action-packet$/);
  if (packetMatch && method === 'POST') {
    const id = decodeURIComponent(packetMatch[1]);
    const [allSeries, findings] = await Promise.all([listSeries(env.DB), listFindings(env.DB)]);
    const item = allSeries.find((s) => s.id === id);
    if (!item) return jsonResponse({ error: 'not_found' }, 404);
    const packet = await getOrGenerateActionPacket(
      env,
      item,
      findings.filter((f) => f.series_id === id)
    );
    return jsonResponse({ packet });
  }

  // Descriptor decoder (Pass 2)
  if (path === '/api/decode-descriptor' && method === 'POST') {
    const body = (await request.json()) as { descriptor: string };
    const decoded = await decodeDescriptor(env, body.descriptor || '');
    return jsonResponse({ decoded });
  }

  // Forecast & Cash-flow safety
  if (path === '/api/forecast' && method === 'GET') {
    const days = Number(url.searchParams.get('days') || 90);
    const excludeParam = url.searchParams.get('exclude') || '';
    const excludeSet = new Set(excludeParam.split(',').filter(Boolean));
    const includeTransfers = url.searchParams.get('include_transfers') === '1';
    const [accounts, series, settings] = await Promise.all([
      listAccounts(env.DB),
      listSeries(env.DB),
      getSettings(env.DB),
    ]);
    const effectiveAsOf = accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : todayIso();
    const forecast = buildForecast(accounts, series, effectiveAsOf, days, {
      excludeSeriesIds: excludeSet,
      includeTransfersAndCc: includeTransfers,
    });
    const cashflow = buildCashFlowSafety(accounts, series, effectiveAsOf, settings, Math.min(days, 60));
    return jsonResponse({ forecast, cashflow });
  }

  // Findings inbox
  if (path === '/api/findings' && method === 'GET') {
    const status = url.searchParams.get('status') || undefined;
    const findings = await listFindings(env.DB, status);
    return jsonResponse({ findings });
  }

  const findingMatch = path.match(/^\/api\/findings\/([^/]+)$/);
  if (findingMatch && method === 'PATCH') {
    const id = decodeURIComponent(findingMatch[1]);
    const body = (await request.json()) as { status: 'dismissed' | 'snoozed' | 'open'; snoozed_until?: string };
    await env.DB.prepare('UPDATE findings SET status = ?, snoozed_until = ?, updated_at = ? WHERE id = ?')
      .bind(body.status, body.snoozed_until || null, new Date().toISOString(), id)
      .run();
    return jsonResponse({ ok: true });
  }

  // Insights (Card optimization, Overlaps, Inflation, Quarterly Review)
  if (path === '/api/insights' && method === 'GET') {
    const [accounts, series, findings, cardRules, txs, dismRows] = await Promise.all([
      listAccounts(env.DB),
      listSeries(env.DB),
      listFindings(env.DB),
      listCardRules(env.DB),
      listTransactions(env.DB, 10000),
      env.DB.prepare('SELECT overlap_key FROM overlap_dismissals').all<{ overlap_key: string }>(),
    ]);
    const effectiveAsOf = accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : todayIso();
    const dismissedOverlaps = new Set((dismRows.results || []).map((r) => r.overlap_key));
    return jsonResponse({
      card_optimization: buildCardOptimization(accounts, series, cardRules),
      overlaps: detectSemanticOverlaps(series, dismissedOverlaps),
      inflation: buildPersonalInflationIndex(series, txs, effectiveAsOf),
      quarterly_review: buildQuarterlyReview(series, findings, effectiveAsOf),
      card_rules: cardRules,
    });
  }

  if (path === '/api/overlaps/dismiss' && method === 'POST') {
    const body = (await request.json()) as { overlap_key: string };
    await env.DB.prepare('INSERT OR IGNORE INTO overlap_dismissals (overlap_key, dismissed_at) VALUES (?, ?)')
      .bind(body.overlap_key, new Date().toISOString())
      .run();
    return jsonResponse({ ok: true });
  }

  // Card rules CRUD (Pass 2)
  if (path === '/api/cards' && method === 'POST') {
    const body = (await request.json()) as {
      id?: string;
      account_id?: string | null;
      card_name: string;
      base_rate_pct: number;
      category_rates?: Record<string, number>;
      annual_fee?: number;
      annual_credits?: Array<{ name: string; amount: number; used: number }>;
    };
    const id = body.id || `card_${crypto.randomUUID().slice(0, 10)}`;
    await env.DB.prepare(
      `INSERT INTO card_rules (id, account_id, card_name, base_rate_pct, category_rates_json, annual_fee, annual_credits_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         account_id=excluded.account_id, card_name=excluded.card_name, base_rate_pct=excluded.base_rate_pct,
         category_rates_json=excluded.category_rates_json, annual_fee=excluded.annual_fee,
         annual_credits_json=excluded.annual_credits_json, updated_at=excluded.updated_at`
    )
      .bind(
        id,
        body.account_id || null,
        body.card_name,
        Number(body.base_rate_pct || 2),
        JSON.stringify(body.category_rates || {}),
        Number(body.annual_fee || 0),
        JSON.stringify(body.annual_credits || []),
        new Date().toISOString()
      )
      .run();
    return jsonResponse({ ok: true, id });
  }

  // Tax-relevant CSV export (Pass 2)
  if (path === '/api/export/tax.csv' && method === 'GET') {
    const [series, accounts] = await Promise.all([listSeries(env.DB), listAccounts(env.DB)]);
    const accMap = new Map(accounts.map((a) => [a.id, a.name]));
    const taxSeries = series.filter((s) => s.tax_relevant && s.status !== 'dismissed');
    const rows = [
      ['Display Name', 'Account', 'Cadence', 'Expected Amount', 'Annualized Estimate', 'Owner', 'First Seen', 'Last Seen', 'Notes'].join(','),
      ...taxSeries.map((s) =>
        [
          csvCell(s.display_name),
          csvCell(accMap.get(s.account_id) || s.account_id),
          csvCell(s.cadence),
          s.expected_amount.toFixed(2),
          annualizeAmount(s.expected_amount, s.cadence_days).toFixed(2),
          csvCell(s.owner_tag || 'Unassigned'),
          s.first_seen,
          s.last_seen,
          csvCell(s.notes || ''),
        ].join(',')
      ),
    ];
    return new Response(rows.join('\n'), {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="recurring-tax-export.csv"',
      },
    });
  }

  // Accounts & sync state
  if (path === '/api/accounts' && method === 'GET') {
    const [accounts, syncRows] = await Promise.all([
      listAccounts(env.DB),
      env.DB.prepare('SELECT * FROM sync_state').all(),
    ]);
    return jsonResponse({ accounts, sync_state: syncRows.results || [] });
  }

  // Sync triggers
  if (path === '/api/sync/monarch' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { full_reset?: boolean };
    const result = await syncMonarchChunk(env, { fullReset: Boolean(body.full_reset) });
    return jsonResponse(result);
  }

  if (path === '/api/sync/monarch/schema' && method === 'GET') {
    return jsonResponse(await inspectMonarchSchema(env));
  }

  if (path === '/api/sync/email' && method === 'POST') {
    return jsonResponse(await syncYahooEmailReceipts(env));
  }

  if (path === '/api/digest/run' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { force?: boolean; quarterly?: boolean };
    return jsonResponse(await runDigest(env, body));
  }

  // Backtest on demand (persists latest snapshot to backtest_runs for Dashboard/Footer)
  if (path === '/api/backtest' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { as_of_date?: string; horizon_days?: number };
    const [accounts, transactions, settings, aliases] = await Promise.all([
      listAccounts(env.DB),
      listTransactions(env.DB),
      getSettings(env.DB),
      getAliases(env.DB),
    ]);
    const defaultAsOf = new Date(Date.now() - 75 * 86_400_000).toISOString().slice(0, 10);
    const report = runBacktest(
      accounts,
      transactions,
      body.as_of_date || defaultAsOf,
      Number(body.horizon_days || 60),
      settings,
      aliases
    );
    await env.DB.prepare(
      `INSERT INTO backtest_runs (id, as_of_date, horizon_days, precision_score, recall_score, f1_score, true_positives, false_positives, false_negatives, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        `bt_${Date.now()}`,
        report.as_of_date,
        report.horizon_days,
        report.precision,
        report.recall,
        report.f1,
        report.true_positives,
        report.false_positives,
        report.false_negatives,
        JSON.stringify({
          matched_examples: report.matched_examples,
          missed_examples: report.missed_examples,
          false_positive_examples: report.false_positive_examples,
        }),
        new Date().toISOString()
      )
      .run();
    return jsonResponse({ report });
  }

  // Synthetic demo seeder
  if (path === '/api/demo/seed' && method === 'POST') {
    const result = await seedSyntheticDemo(env);
    return jsonResponse({ ok: true, ...result });
  }

  // Settings & aliases
  if (path === '/api/settings' && method === 'GET') {
    const [settings, aliases] = await Promise.all([getSettings(env.DB), getAliases(env.DB)]);
    return jsonResponse({ settings, aliases });
  }

  if (path === '/api/settings' && method === 'PUT') {
    const body = (await request.json()) as Record<string, unknown>;
    const updated = await saveSettings(env.DB, body);
    return jsonResponse({ settings: updated });
  }

  if (path === '/api/aliases' && method === 'POST') {
    const body = (await request.json()) as { raw_normalized: string; canonical_name: string };
    await env.DB.prepare(
      `INSERT INTO merchant_aliases (raw_normalized, canonical_name, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(raw_normalized) DO UPDATE SET canonical_name=excluded.canonical_name, updated_at=excluded.updated_at`
    )
      .bind(body.raw_normalized.toLowerCase().trim(), body.canonical_name.trim(), new Date().toISOString())
      .run();
    const accounts = await listAccounts(env.DB);
    await recomputeAll(env.DB, accounts.some((a) => a.id === 'acc_checking_main') ? '2027-01-01' : todayIso());
    return jsonResponse({ ok: true });
  }

  return jsonResponse({ error: 'not_found' }, 404);
}

function csvCell(v: string): string {
  if (/[",\n]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}
