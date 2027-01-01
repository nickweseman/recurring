import React, { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPost, apiPut, fmtMoney } from '../api';
import { IconDownload, IconRefresh, IconShield } from '../components/Icons';

export function InsightsView({ onOpenSeries }: { onOpenSeries: (id: string) => void }) {
  const [data, setData] = useState<{
    card_optimization: {
      recommendations: Array<{
        series_id: string;
        series_name: string;
        category: string;
        current_card: string;
        current_rate_pct: number;
        best_card: string;
        best_rate_pct: number;
        annual_savings: number;
      }>;
      card_summaries: Array<{
        card_id: string;
        card_name: string;
        annual_fee: number;
        credits_total: number;
        credits_used: number;
        net_fee: number;
        recurring_spend_annual: number;
        estimated_rewards_annual: number;
      }>;
    };
    overlaps: Array<{
      overlap_key: string;
      category: string;
      combined_annual_cost: number;
      inference_note: string;
      series: Array<{ id: string; display_name: string; annual_cost: number }>;
    }>;
    inflation: {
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
    };
    quarterly_review: {
      monthly_burn: number;
      annual_burn: number;
      unused_60d: Array<{ id: string; display_name: string; last_used_at?: string | null }>;
      upcoming_annuals_90d: Array<{ id: string; display_name: string; next_expected_date: string; expected_amount: number }>;
      by_owner: Array<{ owner: string; monthly_burn: number; annual_burn: number; count: number }>;
    };
  } | null>(null);
  const [msg, setMsg] = useState('');
  const [newCardName, setNewCardName] = useState('');
  const [newCardBase, setNewCardBase] = useState('2.0');
  const [newCardFee, setNewCardFee] = useState('0');

  const load = async () => {
    setData(await apiGet('/api/insights'));
  };

  useEffect(() => {
    load();
  }, []);

  if (!data) return <div className="card muted">Loading insights…</div>;

  const totalCardSavings = data.card_optimization.recommendations.reduce((a, r) => a + r.annual_savings, 0);
  const totalOverlapAnnual = data.overlaps.reduce((a, o) => a + o.combined_annual_cost, 0);

  const dismissOverlap = async (overlap_key: string) => {
    await apiPost('/api/overlaps/dismiss', { overlap_key });
    await load();
  };

  const sendQuarterly = async () => {
    const res = await apiPost<{ reason: string }>('/api/digest/run', { quarterly: true });
    setMsg(res.reason);
  };

  const addCardRule = async () => {
    if (!newCardName.trim()) return;
    await apiPost('/api/cards', {
      card_name: newCardName.trim(),
      base_rate_pct: Number(newCardBase || 2),
      annual_fee: Number(newCardFee || 0),
    });
    setNewCardName('');
    setMsg('Card rule saved.');
    await load();
  };

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Insights &amp; Quarterly Review</h1>
          <p className="page-subtitle">
            Card optimization, semantic overlaps, personal inflation index, and household breakdown
          </p>
        </div>
        <div className="row">
          <a className="btn sm" href="/api/export/tax.csv" download>
            <IconDownload size={14} /> Tax-Relevant CSV
          </a>
          <button className="btn sm primary" onClick={sendQuarterly}>Run Quarterly Digest</button>
        </div>
      </div>

      {msg && <div className="banner info">{msg}</div>}

      <div className="kpi-grid">
        <div className="kpi-card" style={{ '--kpi-accent': '#22c55e' } as React.CSSProperties}>
          <div className="kpi-label">Card Switch Savings</div>
          <div className="kpi-value num">+{fmtMoney(totalCardSavings)}/yr</div>
          <div className="kpi-sub">{data.card_optimization.recommendations.length} recommendation(s)</div>
        </div>
        <div className="kpi-card" style={{ '--kpi-accent': '#a78bfa' } as React.CSSProperties}>
          <div className="kpi-label">Category Overlaps</div>
          <div className="kpi-value num">{fmtMoney(totalOverlapAnnual)}/yr</div>
          <div className="kpi-sub">{data.overlaps.length} overlapping group(s)</div>
        </div>
        <div className="kpi-card" style={{ '--kpi-accent': '#f59e0b' } as React.CSSProperties}>
          <div className="kpi-label">Personal Inflation (YoY)</div>
          <div className="kpi-value num">
            {data.inflation.yoy_pct > 0 ? '+' : ''}
            {data.inflation.yoy_pct.toFixed(1)}%
          </div>
          <div className="kpi-sub">
            {data.inflation.annual_delta >= 0 ? '+' : ''}
            {fmtMoney(data.inflation.annual_delta)}/yr basket delta
          </div>
        </div>
        <div className="kpi-card" style={{ '--kpi-accent': '#38bdf8' } as React.CSSProperties}>
          <div className="kpi-label">Upcoming Annuals (90d)</div>
          <div className="kpi-value num">{data.quarterly_review.upcoming_annuals_90d.length}</div>
          <div className="kpi-sub">{data.quarterly_review.unused_60d.length} unused 60+ days</div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Card Optimization Recommendations</h3>
          </div>
          {data.card_optimization.recommendations.length === 0 ? (
            <div className="muted">Configure your card rules below to see cashback optimization opportunities.</div>
          ) : (
            data.card_optimization.recommendations.map((r) => (
              <div className="list-item" key={r.series_id}>
                <div>
                  <strong>{r.series_name}</strong> <span className="badge">{r.category}</span>
                  <div className="muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                    Move from {r.current_card} ({r.current_rate_pct}%) → <strong style={{ color: 'var(--text)' }}>{r.best_card}</strong> ({r.best_rate_pct}%)
                  </div>
                </div>
                <div className="num" style={{ color: '#4ade80', fontWeight: 700 }}>+{fmtMoney(r.annual_savings)}/yr</div>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Semantic Overlaps (Inference)</h3>
          </div>
          {data.overlaps.length === 0 ? (
            <div className="muted">No overlapping service categories detected.</div>
          ) : (
            data.overlaps.map((ov) => (
              <div className="list-item" key={ov.overlap_key}>
                <div>
                  <span className="badge purple">{ov.category}</span>{' '}
                  <strong>{ov.series.map((s) => s.display_name).join(' + ')}</strong>
                  <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>{ov.inference_note}</div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="num" style={{ fontWeight: 700 }}>{fmtMoney(ov.combined_annual_cost)}/yr</div>
                  <button className="btn sm" style={{ marginTop: 6 }} onClick={() => dismissOverlap(ov.overlap_key)}>
                    Dismiss
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>Annual-Fee &amp; Credits Tracker</h3>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Card</th>
                  <th>Fee</th>
                  <th>Credits Used</th>
                  <th>Net Fee</th>
                  <th style={{ textAlign: 'right' }}>Est. Rewards</th>
                </tr>
              </thead>
              <tbody>
                {data.card_optimization.card_summaries.map((c) => {
                  const pct = c.credits_total > 0 ? Math.min(100, (c.credits_used / c.credits_total) * 100) : 0;
                  return (
                    <tr key={c.card_id}>
                      <td><strong>{c.card_name}</strong></td>
                      <td className="num">{fmtMoney(c.annual_fee)}</td>
                      <td>
                        <div className="num" style={{ fontSize: 12 }}>
                          {fmtMoney(c.credits_used)} / {fmtMoney(c.credits_total)}
                        </div>
                        {c.credits_total > 0 && (
                          <div className="progress-track" style={{ width: 90, marginTop: 4 }}>
                            <div className="progress-fill ok" style={{ width: `${pct}%` }} />
                          </div>
                        )}
                      </td>
                      <td className="num">{fmtMoney(c.net_fee)}</td>
                      <td className="num" style={{ textAlign: 'right', color: '#4ade80', fontWeight: 600 }}>
                        {fmtMoney(c.estimated_rewards_annual)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="toolbar" style={{ marginTop: 14, marginBottom: 0 }}>
            <input placeholder="Add card name…" value={newCardName} onChange={(e) => setNewCardName(e.target.value)} style={{ flex: 1 }} />
            <input type="number" step="0.125" placeholder="Base %" value={newCardBase} onChange={(e) => setNewCardBase(e.target.value)} style={{ width: 84 }} />
            <input type="number" placeholder="Fee $" value={newCardFee} onChange={(e) => setNewCardFee(e.target.value)} style={{ width: 84 }} />
            <button className="btn sm primary" onClick={addCardRule}>Add Card</button>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>Personal Inflation Top Movers</h3>
          </div>
          <div className="muted" style={{ marginBottom: 10 }}>
            Basket: <span className="num">{fmtMoney(data.inflation.prior_annual_basket)}</span> →{' '}
            <strong className="num" style={{ color: '#fff' }}>{fmtMoney(data.inflation.current_annual_basket)}</strong>
          </div>
          {data.inflation.movers.length === 0 ? (
            <div className="muted">No significant YoY price movers yet.</div>
          ) : (
            data.inflation.movers.slice(0, 6).map((m) => (
              <div className="list-item" key={m.series_id} style={{ padding: '9px 0' }}>
                <button className="btn sm ghost" style={{ paddingLeft: 0 }} onClick={() => onOpenSeries(m.series_id)}>
                  {m.display_name}
                </button>
                <span className="num" style={{ fontSize: 12.5 }}>
                  {fmtMoney(m.prior_amount)} → <strong>{fmtMoney(m.current_amount)}</strong>{' '}
                  <span className={`badge ${m.pct_change > 0 ? 'danger' : 'ok'}`}>
                    {m.pct_change > 0 ? '+' : ''}
                    {m.pct_change}%
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3>Household Owner Breakdown &amp; Upcoming Annuals (90d)</h3>
        </div>
        <div className="grid-2">
          <div>
            {data.quarterly_review.by_owner.map((o) => (
              <div className="list-item" key={o.owner}>
                <strong>{o.owner} <span className="badge">{o.count}</span></strong>
                <span className="num">{fmtMoney(o.monthly_burn)}/mo · <strong>{fmtMoney(o.annual_burn)}/yr</strong></span>
              </div>
            ))}
          </div>
          <div>
            {data.quarterly_review.upcoming_annuals_90d.length === 0 ? (
              <div className="muted">No annual renewals in the next 90 days.</div>
            ) : (
              data.quarterly_review.upcoming_annuals_90d.map((s) => (
                <div className="list-item" key={s.id} style={{ cursor: 'pointer' }} onClick={() => onOpenSeries(s.id)}>
                  <span><strong>{s.display_name}</strong> · <span className="muted num">{s.next_expected_date}</span></span>
                  <span className="num" style={{ fontWeight: 600 }}>{fmtMoney(s.expected_amount)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const ACC_PAGE_SIZE = 50;

export function AccountsView({ onSynced }: { onSynced: () => void }) {
  const [accounts, setAccounts] = useState<Array<{
    id: string;
    name: string;
    institution?: string | null;
    type: string;
    current_balance?: number | null;
    last_synced_at?: string | null;
    last_transaction_date?: string | null;
  }>>([]);
  const [syncState, setSyncState] = useState<Array<{
    source: string;
    status: string;
    cursor_json?: string | null;
    last_success_at?: string;
    last_error?: string;
    accounts_synced?: number;
    transactions_synced?: number;
  }>>([]);
  const [statusMsg, setStatusMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [page, setPage] = useState(1);

  const load = async () => {
    const res = await apiGet<{ accounts: typeof accounts; sync_state: typeof syncState }>('/api/accounts');
    setAccounts(res.accounts);
    setSyncState(res.sync_state);
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    setPage(1);
  }, [search, typeFilter]);

  const filtered = useMemo(() => {
    return accounts
      .filter((a) => (typeFilter === 'all' ? true : a.type === typeFilter))
      .filter((a) => `${a.name} ${a.institution || ''} ${a.type}`.toLowerCase().includes(search.toLowerCase()));
  }, [accounts, search, typeFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / ACC_PAGE_SIZE));
  const paged = filtered.slice((page - 1) * ACC_PAGE_SIZE, page * ACC_PAGE_SIZE);

  const runAction = async (path: string, body?: unknown) => {
    setBusy(true);
    setStatusMsg('Running…');
    try {
      const res = await apiPost<{ message?: string; accounts?: number; report?: { precision: number; recall: number; f1: number } }>(path, body);
      setStatusMsg(
        res.message ||
          (res.report
            ? `Backtest complete: Precision ${res.report.precision}% · Recall ${res.report.recall}% · F1 ${res.report.f1}%`
            : 'Done.')
      );
      await load();
      onSynced();
    } catch (err) {
      setStatusMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const monarch = syncState.find((s) => s.source === 'monarch');
  const backfillComplete = monarch?.cursor_json ? monarch.cursor_json.includes('"backfillComplete":true') : false;

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Accounts &amp; Sync Health</h1>
          <p className="page-subtitle">
            Account staleness is first-class data — stale accounts never trigger false overdue alerts
          </p>
        </div>
        <div className="row">
          <button className="btn sm primary" disabled={busy} onClick={() => runAction('/api/sync/monarch')}>
            <IconRefresh size={14} /> {backfillComplete ? 'Incremental Sync' : 'Sync Monarch Chunk'}
          </button>
          <button className="btn sm" disabled={busy} onClick={() => runAction('/api/sync/email')}>
            Sync Email Receipts
          </button>
          <button className="btn sm" disabled={busy} onClick={() => runAction('/api/backtest', {})}>
            <IconShield size={14} /> Run Backtest
          </button>
        </div>
      </div>

      {statusMsg && <div className="banner info">{statusMsg}</div>}

      <div className="grid-2">
        {syncState.map((s) => (
          <div className="card" key={s.source}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <strong style={{ textTransform: 'capitalize' }}>{s.source} Upstream MCP</strong>
              <span className={`badge ${s.status === 'ok' ? 'ok' : s.status === 'degraded' ? 'danger' : 'info'}`}>
                {s.status}
              </span>
            </div>
            <div className="muted" style={{ fontSize: 12.5 }}>
              Last success: <span className="num">{s.last_success_at ? s.last_success_at.slice(0, 19).replace('T', ' ') : 'never'}</span>
              {s.source === 'monarch' && backfillComplete && (
                <span className="badge ok" style={{ marginLeft: 8 }}>18-mo Backfill Complete</span>
              )}
            </div>
            {s.last_error && <div className="muted" style={{ color: '#fca5a5', marginTop: 6 }}>{s.last_error}</div>}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="toolbar">
          <input
            placeholder="Search accounts or institutions…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ flex: '1 1 240px' }}
          />
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="all">All Types ({accounts.length})</option>
            <option value="checking">Checking</option>
            <option value="credit">Credit</option>
            <option value="savings">Savings</option>
            <option value="loan">Loan</option>
            <option value="investment">Investment</option>
            <option value="other">Other</option>
          </select>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Institution</th>
                <th>Type</th>
                <th style={{ textAlign: 'right' }}>Balance</th>
                <th>Last Synced</th>
                <th>Last Tx</th>
              </tr>
            </thead>
            <tbody>
              {paged.map((a) => (
                <tr key={a.id}>
                  <td><strong>{a.name}</strong></td>
                  <td className="muted">{a.institution || '—'}</td>
                  <td><span className="badge">{a.type}</span></td>
                  <td className="num" style={{ textAlign: 'right', fontWeight: 500 }}>{fmtMoney(a.current_balance)}</td>
                  <td className="num muted">{a.last_synced_at?.slice(0, 10) || 'Never'}</td>
                  <td className="num muted">{a.last_transaction_date || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="pagination">
            <span>
              Page <strong className="num">{page}</strong> of <strong className="num">{totalPages}</strong> ({filtered.length} accounts)
            </span>
            <div className="row">
              <button className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button className="btn sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>Next</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [aliases, setAliases] = useState<Record<string, string>>({});
  const [rawAlias, setRawAlias] = useState('');
  const [canonAlias, setCanonAlias] = useState('');
  const [saved, setSaved] = useState('');

  const load = async () => {
    const r = await apiGet<{ settings: Record<string, unknown>; aliases: Record<string, string> }>('/api/settings');
    setSettings(r.settings);
    setAliases(r.aliases || {});
  };

  useEffect(() => {
    load();
  }, []);

  if (!settings) return <div className="card muted">Loading settings…</div>;

  const save = async () => {
    await apiPut('/api/settings', settings);
    setSaved('Settings saved.');
  };

  const addAlias = async () => {
    if (!rawAlias.trim() || !canonAlias.trim()) return;
    await apiPost('/api/aliases', { raw_normalized: rawAlias.trim(), canonical_name: canonAlias.trim() });
    setRawAlias('');
    setCanonAlias('');
    setSaved('Merchant alias added and detection refreshed.');
    await load();
  };

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">Configure anti-nag digests, cancel-by lead times, matching windows, and merchant aliases</p>
        </div>
      </div>

      {saved && <div className="banner info">{saved}</div>}

      <div className="card stack">
        <h3>Audit &amp; Digest Preferences</h3>
        <div className="grid-2">
          <label className="stack-sm">
            <span className="muted">Digest Channel</span>
            <select
              value={String(settings.digest_channel)}
              onChange={(e) => setSettings({ ...settings, digest_channel: e.target.value })}
            >
              <option value="both">Email + In-App</option>
              <option value="email">Email Only</option>
              <option value="in_app">In-App Only</option>
            </select>
          </label>
          <label className="stack-sm">
            <span className="muted">Annual Cancel-By Lead (days)</span>
            <input
              type="number"
              value={Number(settings.cancel_lead_annual_days)}
              onChange={(e) => setSettings({ ...settings, cancel_lead_annual_days: Number(e.target.value) })}
            />
          </label>
          <label className="stack-sm">
            <span className="muted">Monthly Cancel-By Lead (days)</span>
            <input
              type="number"
              value={Number(settings.cancel_lead_monthly_days)}
              onChange={(e) => setSettings({ ...settings, cancel_lead_monthly_days: Number(e.target.value) })}
            />
          </label>
          <label className="stack-sm">
            <span className="muted">Match Date Window (± days)</span>
            <input
              type="number"
              value={Number(settings.match_window_days)}
              onChange={(e) => setSettings({ ...settings, match_window_days: Number(e.target.value) })}
            />
          </label>
          <label className="stack-sm">
            <span className="muted">Stale Account Threshold (days)</span>
            <input
              type="number"
              value={Number(settings.stale_account_days)}
              onChange={(e) => setSettings({ ...settings, stale_account_days: Number(e.target.value) })}
            />
          </label>
          <label className="stack-sm">
            <span className="muted">Checking Cash-Flow Safety Threshold ($)</span>
            <input
              type="number"
              value={Number(settings.cashflow_min_threshold)}
              onChange={(e) => setSettings({ ...settings, cashflow_min_threshold: Number(e.target.value) })}
            />
          </label>
        </div>
        <div>
          <button className="btn primary" onClick={save}>Save Settings</button>
        </div>
      </div>

      <div className="card stack">
        <h3>Merchant Aliases (Persist Across Re-Detection)</h3>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="Normalized raw key (e.g. amzn_digital)"
            value={rawAlias}
            onChange={(e) => setRawAlias(e.target.value)}
            style={{ flex: 1 }}
          />
          <input
            placeholder="Canonical display name (e.g. Amazon Prime)"
            value={canonAlias}
            onChange={(e) => setCanonAlias(e.target.value)}
            style={{ flex: 1 }}
          />
          <button className="btn primary" onClick={addAlias}>Add Alias</button>
        </div>
        {Object.keys(aliases).length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Raw Key</th>
                  <th>Canonical Name</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(aliases).map(([k, v]) => (
                  <tr key={k}>
                    <td className="num muted">{k}</td>
                    <td><strong>{v}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
