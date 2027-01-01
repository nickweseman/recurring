import {
  Account,
  AppSettings,
  DEFAULT_SETTINGS,
  Finding,
  Occurrence,
  Series,
  Transaction,
} from './types';
import { addDays, annualizeAmount, daysBetween, monthlyAmount, normalizeMerchant, round2 } from './normalize';

export interface MatchAndFindingsResult {
  occurrences: Occurrence[];
  findings: Finding[];
}

export function isAccountStale(account: Account | undefined, asOfDate: string, staleDays: number): boolean {
  if (!account) return true;
  const syncDate = account.last_synced_at ? account.last_synced_at.slice(0, 10) : null;
  if (!syncDate) return true;
  return daysBetween(syncDate, asOfDate) > staleDays;
}

/**
 * Evaluate expected-vs-actual matching for all active/review series, and generate
 * deduped findings with dollar impact. Stale accounts NEVER trigger false overdue.
 */
export function evaluateMatchesAndFindings(
  accounts: Account[],
  transactions: Transaction[],
  seriesList: Series[],
  asOfDate: string,
  settingsInput?: Partial<AppSettings>,
  existingDismissedDedupKeys?: Set<string>
): MatchAndFindingsResult {
  const settings: AppSettings = { ...DEFAULT_SETTINGS, ...(settingsInput || {}) };
  const accountMap = new Map(accounts.map((a) => [a.id, a]));
  const dismissed = existingDismissedDedupKeys || new Set<string>();
  const occurrences: Occurrence[] = [];
  const findings: Finding[] = [];

  const activeOrReview = seriesList.filter((s) => s.status === 'active' || s.status === 'review' || s.status === 'predicted_from_email');

  const addFinding = (f: Omit<Finding, 'id' | 'status' | 'created_at'>) => {
    if (dismissed.has(f.dedup_key)) return;
    if (findings.some((x) => x.dedup_key === f.dedup_key)) return;
    findings.push({
      ...f,
      id: `fnd_${f.dedup_key.replace(/[^a-zA-Z0-9_]/g, '_')}`,
      status: 'open',
      created_at: `${asOfDate}T00:00:00Z`,
    });
  };

  // Track stopped vs newly started series for card-change continuity
  const stoppedSeries: Series[] = [];
  const newSeries: Series[] = [];

  // Pre-index transactions by (account_id, merchant_key) for O(1) matching
  const postedByKey = new Map<string, Transaction[]>();
  const pendingByKey = new Map<string, Transaction[]>();
  for (const t of transactions) {
    const normKey = t.merchant_normalized || normalizeMerchant(t.merchant_raw).key;
    const mapKey = `${t.account_id}::${normKey}`;
    const target = t.is_pending ? pendingByKey : postedByKey;
    const list = target.get(mapKey);
    if (list) list.push(t);
    else target.set(mapKey, [t]);
  }

  for (const s of activeOrReview) {
    const account = accountMap.get(s.account_id);
    const stale = isAccountStale(account, asOfDate, settings.stale_account_days);

    // Check latest expected occurrence
    const expDate = s.next_expected_date;
    const win = s.next_window_days || settings.match_window_days;
    const lookupKey = `${s.account_id}::${s.merchant_key}`;
    const evidenceSet = new Set(s.evidence_tx_ids);

    // Look for posted or pending transaction matching this expected occurrence
    const matchingPosted = (postedByKey.get(lookupKey) || []).find(
      (t) => !evidenceSet.has(t.id) && Math.abs(daysBetween(expDate, t.date)) <= win
    );

    const matchingPending = !matchingPosted
      ? (pendingByKey.get(lookupKey) || []).find((t) => Math.abs(daysBetween(expDate, t.date)) <= win)
      : undefined;

    const daysPastExpected = daysBetween(expDate, asOfDate);

    let state: Occurrence['state'] = 'expected';
    let note: string | null = null;
    let matchedTxId: string | null = null;
    let actualDate: string | null = null;
    let actualAmount: number | null = null;

    if (matchingPosted) {
      matchedTxId = matchingPosted.id;
      actualDate = matchingPosted.date;
      actualAmount = round2(Math.abs(matchingPosted.amount));
      const amtDiff = Math.abs(actualAmount - s.expected_amount);
      const outOfRange =
        s.amount_model === 'fixed'
          ? amtDiff > Math.max(0.5, s.expected_amount * 0.05)
          : actualAmount < s.amount_min * 0.85 || actualAmount > s.amount_max * 1.15;
      state = outOfRange ? 'matched_amount_changed' : 'matched';
      if (outOfRange) {
        note = `Posted $${actualAmount.toFixed(2)} vs expected $${s.expected_amount.toFixed(2)}`;
        addFinding({
          dedup_key: `amount_out_of_range:${s.id}:${actualDate}:${actualAmount}`,
          type: 'amount_out_of_range',
          series_id: s.id,
          title: `${s.display_name} charged $${actualAmount.toFixed(2)} (expected $${s.expected_amount.toFixed(2)})`,
          summary: `Observed amount is outside the ${s.amount_model === 'fixed' ? 'fixed' : 'historical'} range ($${s.amount_min.toFixed(2)}–$${s.amount_max.toFixed(2)}).`,
          evidence: { tx_id: matchingPosted.id, expected: s.expected_amount, actual: actualAmount, date: actualDate },
          monthly_impact: monthlyAmount(actualAmount - s.expected_amount, s.cadence_days),
          annual_impact: annualizeAmount(actualAmount - s.expected_amount, s.cadence_days),
          suggested_action: 'Verify the bill for unexpected fees or plan changes.',
        });
      }
    } else if (matchingPending) {
      state = 'pending_match';
      matchedTxId = matchingPending.id;
      actualDate = matchingPending.date;
      actualAmount = round2(Math.abs(matchingPending.amount));
      note = 'Pending transaction observed; awaiting posted settlement';
    } else if (daysPastExpected > win) {
      if (stale) {
        state = 'unknown_stale';
        note = `Unknown — account stale (last synced ${account?.last_synced_at?.slice(0, 10) || 'never'})`;
        addFinding({
          dedup_key: `account_stale:${s.id}:${expDate}`,
          type: 'account_stale_affecting_series',
          series_id: s.id,
          title: `${s.display_name} status unknown (account stale)`,
          summary: `Expected ${expDate} on ${account?.name || s.account_id}, but account has not synced since ${account?.last_synced_at?.slice(0, 10) || 'unknown'}.`,
          evidence: { account_id: s.account_id, last_synced_at: account?.last_synced_at, expected_date: expDate },
          monthly_impact: 0,
          annual_impact: 0,
          suggested_action: 'Refresh the account connection before treating this bill as overdue.',
        });
      } else if (daysPastExpected >= s.cadence_days * 2) {
        state = 'overdue';
        note = `Absent for 2+ cycles since ${s.last_seen}`;
        stoppedSeries.push(s);
      } else {
        state = 'overdue';
        note = `Overdue by ${daysPastExpected} days (expected ${expDate})`;
        if (s.status === 'active' && s.series_type === 'expense') {
          addFinding({
            dedup_key: `overdue:${s.id}:${expDate}`,
            type: 'overdue',
            series_id: s.id,
            title: `${s.display_name} is overdue`,
            summary: `Expected $${s.expected_amount.toFixed(2)} around ${expDate} (±${win}d) on ${account?.name || s.account_id}, and account is freshly synced.`,
            evidence: { expected_date: expDate, last_synced_at: account?.last_synced_at, expected_amount: s.expected_amount },
            monthly_impact: monthlyAmount(s.expected_amount, s.cadence_days),
            annual_impact: annualizeAmount(s.expected_amount, s.cadence_days),
            suggested_action: 'Check whether autopay failed, card expired, or the service was cancelled.',
          });
        }
      }
    }

    occurrences.push({
      id: `occ_${s.id}_${expDate}`,
      series_id: s.id,
      expected_date: expDate,
      expected_amount: s.expected_amount,
      state,
      matched_tx_id: matchedTxId,
      actual_date: actualDate,
      actual_amount: actualAmount,
      note,
    });

    // Price-creep & trial->paid findings
    if (s.price_step && s.series_type === 'expense') {
      const { old_amount, new_amount, change_pct, changed_at, is_trial_conversion } = s.price_step;
      const diff = round2(new_amount - old_amount);
      if (is_trial_conversion) {
        addFinding({
          dedup_key: `trial_converted:${s.id}:${new_amount}`,
          type: 'trial_converted',
          series_id: s.id,
          title: `${s.display_name} converted from trial ($${old_amount.toFixed(2)} → $${new_amount.toFixed(2)})`,
          summary: `Intro/trial charge converted to full recurring price on ${changed_at}.`,
          evidence: { old_amount, new_amount, changed_at, evidence_tx_ids: s.evidence_tx_ids },
          monthly_impact: monthlyAmount(diff, s.cadence_days),
          annual_impact: annualizeAmount(diff, s.cadence_days),
          suggested_action: 'Confirm you intend to keep this paid subscription or cancel before next cycle.',
        });
      } else if (diff > 0) {
        addFinding({
          dedup_key: `price_increase:${s.id}:${new_amount}`,
          type: 'price_increase',
          series_id: s.id,
          title: `${s.display_name} increased $${old_amount.toFixed(2)} → $${new_amount.toFixed(2)} (+${change_pct.toFixed(1)}%)`,
          summary: `Recurring amount stepped up on ${changed_at} (+$${annualizeAmount(diff, s.cadence_days).toFixed(2)}/yr).`,
          evidence: { old_amount, new_amount, change_pct, changed_at, evidence_tx_ids: s.evidence_tx_ids },
          monthly_impact: monthlyAmount(diff, s.cadence_days),
          annual_impact: annualizeAmount(diff, s.cadence_days),
          suggested_action: 'Review value, check retention options, or open an Action Packet.',
        });
      } else if (diff < 0) {
        addFinding({
          dedup_key: `price_decrease:${s.id}:${new_amount}`,
          type: 'price_decrease',
          series_id: s.id,
          title: `${s.display_name} decreased $${old_amount.toFixed(2)} → $${new_amount.toFixed(2)} (${change_pct.toFixed(1)}%)`,
          summary: `Recurring amount dropped on ${changed_at} (saves $${Math.abs(annualizeAmount(diff, s.cadence_days)).toFixed(2)}/yr).`,
          evidence: { old_amount, new_amount, change_pct, changed_at },
          monthly_impact: monthlyAmount(diff, s.cadence_days),
          annual_impact: annualizeAmount(diff, s.cadence_days),
          suggested_action: 'No action needed — savings recorded.',
        });
      }
    }

    // Cancel-by approaching
    if (s.series_type === 'expense' && (s.status === 'active' || s.status === 'review' || s.status === 'predicted_from_email')) {
      const daysUntilCancelBy = daysBetween(asOfDate, s.cancel_by_date);
      if (daysUntilCancelBy >= 0 && daysUntilCancelBy <= Math.max(7, s.cancel_lead_days)) {
        addFinding({
          dedup_key: `cancel_by:${s.id}:${s.cancel_by_date}`,
          type: 'cancel_by_soon',
          series_id: s.id,
          title: `Cancel-by approaching for ${s.display_name} (${s.cancel_by_date})`,
          summary: `Next $${s.expected_amount.toFixed(2)} ${s.cadence} charge expected ${s.next_expected_date}. Cancel by ${s.cancel_by_date} to avoid renewal.`,
          evidence: { cancel_by_date: s.cancel_by_date, next_expected_date: s.next_expected_date, expected_amount: s.expected_amount },
          monthly_impact: monthlyAmount(s.expected_amount, s.cadence_days),
          annual_impact: annualizeAmount(s.expected_amount, s.cadence_days),
          suggested_action: 'Decide Keep or Cancel before the cancel-by deadline.',
        });
      }
    }

    // Track recently started series (first_seen within last 60 days)
    if (s.series_type === 'expense' && s.status === 'active' && daysBetween(s.first_seen, asOfDate) <= 60) {
      newSeries.push(s);
    }
  }

  // Card-change / cross-account continuity check (suppress noisy stopped + new pair)
  const matchedMovedStoppedIds = new Set<string>();
  const matchedMovedNewIds = new Set<string>();

  for (const oldS of stoppedSeries) {
    const replacement = newSeries.find(
      (n) =>
        n.merchant_key === oldS.merchant_key &&
        n.account_id !== oldS.account_id &&
        Math.abs(n.expected_amount - oldS.expected_amount) <= Math.max(1, oldS.expected_amount * 0.15) &&
        daysBetween(oldS.last_seen, n.first_seen) >= -15 &&
        daysBetween(oldS.last_seen, n.first_seen) <= Math.max(75, oldS.cadence_days * 2 + 15)
    );
    if (replacement) {
      matchedMovedStoppedIds.add(oldS.id);
      matchedMovedNewIds.add(replacement.id);
      const oldAcc = accountMap.get(oldS.account_id)?.name || oldS.account_id;
      const newAcc = accountMap.get(replacement.account_id)?.name || replacement.account_id;
      addFinding({
        dedup_key: `moved_card:${oldS.id}:${replacement.id}`,
        type: 'moved_card_suspected',
        series_id: replacement.id,
        related_series_id: oldS.id,
        title: `Moved card? ${replacement.display_name} (${oldAcc} → ${newAcc})`,
        summary: `Stopped on ${oldAcc} after ${oldS.last_seen} and started on ${newAcc} on ${replacement.first_seen} for ~$${replacement.expected_amount.toFixed(2)}.`,
        evidence: { old_series_id: oldS.id, new_series_id: replacement.id, old_account: oldAcc, new_account: newAcc },
        monthly_impact: 0,
        annual_impact: 0,
        suggested_action: 'Merge these two series to preserve price history and stop overdue alerts on the old card.',
      });
    }
  }

  // Emit series_stopped for unmatched stopped series
  for (const s of stoppedSeries) {
    if (matchedMovedStoppedIds.has(s.id)) continue;
    addFinding({
      dedup_key: `series_stopped:${s.id}:${s.last_seen}`,
      type: 'series_stopped',
      series_id: s.id,
      title: `${s.display_name} appears to have stopped`,
      summary: `Last seen ${s.last_seen}; absent for 2+ ${s.cadence.replace(/_/g, ' ')} cycles. Possible silent cancel or card change.`,
      evidence: { last_seen: s.last_seen, cadence: s.cadence },
      monthly_impact: -monthlyAmount(s.expected_amount, s.cadence_days),
      annual_impact: -annualizeAmount(s.expected_amount, s.cadence_days),
      suggested_action: 'Mark as Cancelled if you ended it, or check if it moved to another payment method.',
    });
  }

  // Emit new_series for unmatched newly detected series
  for (const s of newSeries) {
    if (matchedMovedNewIds.has(s.id)) continue;
    addFinding({
      dedup_key: `new_series:${s.id}:${s.first_seen}`,
      type: 'new_series',
      series_id: s.id,
      title: `New recurring series: ${s.display_name} ($${s.expected_amount.toFixed(2)}/${s.cadence.replace(/_/g, ' ')})`,
      summary: `First observed ${s.first_seen} (${s.confidence_reason}).`,
      evidence: { first_seen: s.first_seen, expected_amount: s.expected_amount, cadence: s.cadence },
      monthly_impact: monthlyAmount(s.expected_amount, s.cadence_days),
      annual_impact: annualizeAmount(s.expected_amount, s.cadence_days),
      suggested_action: 'Confirm this recurring charge or dismiss if one-off.',
    });
  }

  // Duplicate across accounts (active expense series with same merchant_key on different accounts)
  const activeExpenses = activeOrReview.filter(
    (s) =>
      s.series_type === 'expense' &&
      s.status === 'active' &&
      !stoppedSeries.some((st) => st.id === s.id)
  );
  for (let i = 0; i < activeExpenses.length; i++) {
    for (let j = i + 1; j < activeExpenses.length; j++) {
      const a = activeExpenses[i];
      const b = activeExpenses[j];
      if (a.merchant_key === b.merchant_key && a.account_id !== b.account_id) {
        const accA = accountMap.get(a.account_id)?.name || a.account_id;
        const accB = accountMap.get(b.account_id)?.name || b.account_id;
        const dupAmt = Math.min(a.expected_amount, b.expected_amount);
        const dupCadence = Math.max(a.cadence_days, b.cadence_days);
        const [firstId, secondId] = [a.id, b.id].sort();
        addFinding({
          dedup_key: `duplicate:${firstId}:${secondId}`,
          type: 'duplicate_suspected',
          series_id: a.id,
          related_series_id: b.id,
          title: `Possible duplicate: ${a.display_name} on ${accA} & ${accB}`,
          summary: `Active charges detected on two accounts ($${a.expected_amount.toFixed(2)} and $${b.expected_amount.toFixed(2)}).`,
          evidence: {
            series_a: { id: a.id, account: accA, amount: a.expected_amount },
            series_b: { id: b.id, account: accB, amount: b.expected_amount },
          },
          monthly_impact: monthlyAmount(dupAmt, dupCadence),
          annual_impact: annualizeAmount(dupAmt, dupCadence),
          suggested_action: 'Verify whether two household accounts are paying separately for the same service.',
        });
      }
    }
  }

  return { occurrences, findings };
}
