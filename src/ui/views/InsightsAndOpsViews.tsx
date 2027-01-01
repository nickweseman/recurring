import React, { useEffect, useState } from 'react';
import { apiGet, apiPost, apiPut, fmtMoney } from '../api';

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
      movers: Array<{ series_id: string; display_name: string; prior_amount: number; current_amount: number; pct_change: number; annual_delta: number }>;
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

  const load = async () => {
    setData(await apiGet('/api/insights'));
  };

  useEffect(() => {
    load();
  }, []);

  if (!data) return <div className="card muted">Loading Pass 2 insights...</div>;

  const dismissOverlap = async (overlap_key: string) => {
    await apiPost('/api/overlaps/dismiss', { overlap_key });
    await load();
  };

  const sendQuarterly = async () => {
    const res = await apiPost<{ reason: string }>('/api/digest/run', { quarterly: true });
    setMsg(res.reason);
  };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>Pass 2 Insights & Quarterly Review</h2>
        <div className="row">
          <a className="btn sm" href="/api/export/tax.csv" download>Export Tax-Relevant CSV</a>
          <button className="btn sm primary" onClick={sendQuarterly}>Run Quarterly Digest</button>
        </div>
      </div>
      {msg && <div className="banner info">{msg}</div>}

      <div className="grid-2">
        <div className="card">
          <h3>Card Optimization Recommendations</h3>
          {data.card_optimization.recommendations.length === 0 ? (
            <div className="muted">No card-switch savings detected with current card rules.</div>
          ) : (
            data.card_optimization.recommendations.map((r) => (
              <div className="list-item" key={r.series_id}>
                <div>
                  <strong>{r.series_name}</strong> ({r.category})
                  <div className="muted">
                    Move from {r.current_card} ({r.current_rate_pct}%) → <strong>{r.best_card}</strong> ({r.best_rate_pct}%)
                  </div>
                </div>
                <div className="num" style={{ color: '#4ade80', fontWeight: 700 }}>+{fmtMoney(r.annual_savings)}/yr</div>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <h3>Semantic Overlaps (Inference)</h3>
          {data.overlaps.length === 0 ? (
            <div className="muted">No overlapping categories detected.</div>
          ) : (
            data.overlaps.map((ov) => (
              <div className="list-item" key={ov.overlap_key}>
                <div>
                  <span className="badge purple">{ov.category}</span>{' '}
                  <strong>{ov.series.map((s) => s.display_name).join(' + ')}</strong>
                  <div className="muted">{ov.inference_note}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="num" style={{ fontWeight: 700 }}>{fmtMoney(ov.combined_annual_cost)}/yr</div>
                  <button className="btn sm" style={{ marginTop: 4 }} onClick={() => dismissOverlap(ov.overlap_key)}>
                    Dismiss Forever
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>Annual-Fee & Credits Tracker</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Card</th>
                  <th>Fee</th>
                  <th>Credits Used</th>
                  <th>Net Fee</th>
                  <th>Est. Rewards</th>
                </tr>
              </thead>
              <tbody>
                {data.card_optimization.card_summaries.map((c) => (
                  <tr key={c.card_id}>
                    <td><strong>{c.card_name}</strong></td>
                    <td className="num">{fmtMoney(c.annual_fee)}</td>
                    <td className="num">{fmtMoney(c.credits_used)} / {fmtMoney(c.credits_total)}</td>
                    <td className="num">{fmtMoney(c.net_fee)}</td>
                    <td className="num" style={{ color: '#4ade80' }}>{fmtMoney(c.estimated_rewards_annual)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="card">
          <h3>Personal Inflation Index (YoY)</h3>
          <div className="kpi-value num">
            {data.inflation.yoy_pct > 0 ? '+' : ''}
            {data.inflation.yoy_pct.toFixed(1)}%
          </div>
          <div className="muted" style={{ marginBottom: 10 }}>
            Basket: {fmtMoney(data.inflation.prior_annual_basket)} → {fmtMoney(data.inflation.current_annual_basket)} (
            {data.inflation.annual_delta >= 0 ? '+' : ''}
            {fmtMoney(data.inflation.annual_delta)}/yr)
          </div>
          {data.inflation.movers.slice(0, 5).map((m) => (
            <div className="list-item" key={m.series_id} style={{ padding: '8px 0' }}>
              <button className="btn sm" onClick={() => onOpenSeries(m.series_id)}>{m.display_name}</button>
              <span className="num">
                {fmtMoney(m.prior_amount)} → {fmtMoney(m.current_amount)} ({m.pct_change > 0 ? '+' : ''}
                {m.pct_change}%)
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h3>Household Owner Breakdown & Upcoming Annuals</h3>
        <div className="grid-2">
          <div>
            {data.quarterly_review.by_owner.map((o) => (
              <div className="list-item" key={o.owner}>
                <strong>{o.owner} ({o.count})</strong>
                <span className="num">{fmtMoney(o.monthly_burn)}/mo · {fmtMoney(o.annual_burn)}/yr</span>
              </div>
            ))}
          </div>
          <div>
            <strong>Upcoming Annual Renewals (90d)</strong>
            {data.quarterly_review.upcoming_annuals_90d.length === 0 ? (
              <div className="muted" style={{ marginTop: 6 }}>None in next 90 days.</div>
            ) : (
              data.quarterly_review.upcoming_annuals_90d.map((s) => (
                <div className="list-item" key={s.id}>
                  <span>{s.display_name} ({s.next_expected_date})</span>
                  <span className="num">{fmtMoney(s.expected_amount)}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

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
  const [syncState, setSyncState] = useState<Array<{ source: string; status: string; last_success_at?: string; last_error?: string }>>([]);
  const [statusMsg, setStatusMsg] = useState('');

  const load = async () => {
    const res = await apiGet<{ accounts: typeof accounts; sync_state: typeof syncState }>('/api/accounts');
    setAccounts(res.accounts);
    setSyncState(res.sync_state);
  };

  useEffect(() => {
    load();
  }, []);

  const runAction = async (path: string, body?: unknown) => {
    setStatusMsg('Running...');
    try {
      const res = await apiPost<{ message?: string; accounts?: number; report?: { precision: number; recall: number } }>(path, body);
      setStatusMsg(
        res.message ||
          (res.report ? `Backtest complete: Precision ${res.report.precision}%, Recall ${res.report.recall}%` : 'Done.')
      );
      await load();
      onSynced();
    } catch (err) {
      setStatusMsg(String(err));
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>Accounts & Staleness</h2>
          <div className="row">
            <button className="btn sm primary" onClick={() => runAction('/api/sync/monarch')}>Sync Monarch Chunk</button>
            <button className="btn sm" onClick={() => runAction('/api/sync/email')}>Sync Email Receipts</button>
            <button className="btn sm" onClick={() => runAction('/api/backtest', {})}>Run Backtest</button>
            <button className="btn sm" onClick={() => runAction('/api/demo/seed')}>Seed Synthetic Demo</button>
          </div>
        </div>
        {statusMsg && <div className="banner info">{statusMsg}</div>}
        {syncState.map((s) => (
          <div key={s.source} className="muted" style={{ marginBottom: 6 }}>
            <strong>{s.source}:</strong> {s.status} · Last success: {s.last_success_at || 'never'}
            {s.last_error ? ` · Error: ${s.last_error}` : ''}
          </div>
        ))}
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr>
                <th>Account</th>
                <th>Institution</th>
                <th>Type</th>
                <th>Balance</th>
                <th>Last Synced</th>
                <th>Last Tx</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td><strong>{a.name}</strong></td>
                  <td className="muted">{a.institution || '—'}</td>
                  <td>{a.type}</td>
                  <td className="num">{fmtMoney(a.current_balance)}</td>
                  <td className="num">{a.last_synced_at?.slice(0, 10) || 'Never'}</td>
                  <td className="num">{a.last_transaction_date || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function SettingsView() {
  const [settings, setSettings] = useState<Record<string, unknown> | null>(null);
  const [saved, setSaved] = useState('');

  useEffect(() => {
    apiGet<{ settings: Record<string, unknown> }>('/api/settings').then((r) => setSettings(r.settings));
  }, []);

  if (!settings) return <div className="card muted">Loading settings...</div>;

  const save = async () => {
    await apiPut('/api/settings', settings);
    setSaved('Settings saved.');
  };

  return (
    <div className="card stack">
      <h2>Settings</h2>
      {saved && <div className="banner info">{saved}</div>}
      <div className="grid-2">
        <label className="stack">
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
        <label className="stack">
          <span className="muted">Annual Cancel-By Lead (days)</span>
          <input
            type="number"
            value={Number(settings.cancel_lead_annual_days)}
            onChange={(e) => setSettings({ ...settings, cancel_lead_annual_days: Number(e.target.value) })}
          />
        </label>
        <label className="stack">
          <span className="muted">Monthly Cancel-By Lead (days)</span>
          <input
            type="number"
            value={Number(settings.cancel_lead_monthly_days)}
            onChange={(e) => setSettings({ ...settings, cancel_lead_monthly_days: Number(e.target.value) })}
          />
        </label>
        <label className="stack">
          <span className="muted">Match Date Window (± days)</span>
          <input
            type="number"
            value={Number(settings.match_window_days)}
            onChange={(e) => setSettings({ ...settings, match_window_days: Number(e.target.value) })}
          />
        </label>
        <label className="stack">
          <span className="muted">Stale Account Threshold (days)</span>
          <input
            type="number"
            value={Number(settings.stale_account_days)}
            onChange={(e) => setSettings({ ...settings, stale_account_days: Number(e.target.value) })}
          />
        </label>
        <label className="stack">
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
  );
}
