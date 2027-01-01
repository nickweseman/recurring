import React from 'react';
import { fmtMoney } from '../api';

export interface DashboardData {
  as_of_date: string;
  monthly_recurring_total: number;
  annualized_total: number;
  next_30_days_total: number;
  next_30_days_count: number;
  active_series_count: number;
  open_findings_count: number;
  review_queue_count: number;
  overdue_count: number;
  stale_unknown_count: number;
  inflation_yoy_pct: number;
  sync_state: Array<{ source: string; status: string; last_success_at?: string; last_error?: string }>;
  latest_backtest: {
    as_of_date: string;
    horizon_days: number;
    precision: number;
    recall: number;
    f1: number;
    true_positives: number;
    false_positives: number;
    false_negatives: number;
  } | null;
  top_findings: Array<{
    id: string;
    type: string;
    series_id?: string | null;
    title: string;
    summary: string;
    monthly_impact: number;
    annual_impact: number;
    suggested_action: string;
  }>;
}

export function DashboardView({
  data,
  onOpenSeries,
  onGoTab,
  onSeedDemo,
}: {
  data: DashboardData | null;
  onOpenSeries: (id: string) => void;
  onGoTab: (tab: string) => void;
  onSeedDemo: () => void;
}) {
  if (!data) return <div className="card muted">Loading dashboard...</div>;

  const isEmpty = data.active_series_count === 0 && data.review_queue_count === 0;

  return (
    <div className="stack">
      {isEmpty && (
        <div className="banner info">
          <div>
            <strong>No cached transactions yet.</strong> Run a Monarch sync from Accounts (once secrets are configured) or load the 18-month synthetic fixture dataset to explore every view immediately.
          </div>
          <button className="btn primary" onClick={onSeedDemo}>Load Synthetic Demo</button>
        </div>
      )}

      <div className="kpi-grid">
        <div className="card">
          <div className="kpi-label">Monthly Recurring Burn</div>
          <div className="kpi-value num">{fmtMoney(data.monthly_recurring_total)}</div>
          <div className="kpi-sub">{data.active_series_count} active expense series</div>
        </div>
        <div className="card">
          <div className="kpi-label">Annualized Total</div>
          <div className="kpi-value num">{fmtMoney(data.annualized_total)}</div>
          <div className="kpi-sub">
            Personal YoY inflation:{' '}
            <span className={data.inflation_yoy_pct > 0 ? 'badge warn' : 'badge ok'}>
              {data.inflation_yoy_pct > 0 ? '+' : ''}
              {data.inflation_yoy_pct.toFixed(1)}%
            </span>
          </div>
        </div>
        <div className="card">
          <div className="kpi-label">Next 30 Days Outflows</div>
          <div className="kpi-value num">{fmtMoney(data.next_30_days_total)}</div>
          <div className="kpi-sub">{data.next_30_days_count} expected charges</div>
        </div>
        <div className="card">
          <div className="kpi-label">Open Findings</div>
          <div className="kpi-value num">{data.open_findings_count}</div>
          <div className="kpi-sub">
            {data.overdue_count} overdue · {data.stale_unknown_count} stale-unknown · {data.review_queue_count} in review
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <h2 style={{ margin: 0 }}>Top Findings</h2>
            <button className="btn sm" onClick={() => onGoTab('findings')}>View all</button>
          </div>
          {data.top_findings.length === 0 ? (
            <div className="muted">All clear — silent by default when nothing changes.</div>
          ) : (
            data.top_findings.map((f) => (
              <div className="list-item" key={f.id}>
                <div>
                  <div className="row" style={{ marginBottom: 4 }}>
                    <span className={`badge ${f.type === 'overdue' || f.type === 'price_increase' ? 'danger' : f.type === 'account_stale_affecting_series' ? 'purple' : 'warn'}`}>
                      {f.type.replace(/_/g, ' ')}
                    </span>
                    <strong>{f.title}</strong>
                  </div>
                  <div className="muted">{f.summary}</div>
                </div>
                <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {f.annual_impact !== 0 && (
                    <div className="num" style={{ fontWeight: 600 }}>
                      {f.annual_impact > 0 ? '+' : ''}
                      {fmtMoney(f.annual_impact)}/yr
                    </div>
                  )}
                  {f.series_id && (
                    <button className="btn sm" style={{ marginTop: 6 }} onClick={() => onOpenSeries(f.series_id!)}>
                      Inspect
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="card">
          <h2>Quick Navigation & Verification</h2>
          <div className="stack">
            <div className="list-item">
              <div>
                <strong>Backtest Accuracy</strong>
                <div className="muted">
                  {data.latest_backtest
                    ? `As of ${data.latest_backtest.as_of_date} (${data.latest_backtest.horizon_days}d horizon): Precision ${data.latest_backtest.precision}% · Recall ${data.latest_backtest.recall}% · F1 ${data.latest_backtest.f1}% (TP ${data.latest_backtest.true_positives}, FP ${data.latest_backtest.false_positives}, FN ${data.latest_backtest.false_negatives})`
                    : 'Not run yet — seed demo or sync history.'}
                </div>
              </div>
            </div>
            <div className="list-item">
              <div>
                <strong>Review Queue (No Nagging)</strong>
                <div className="muted">
                  {data.review_queue_count} low-confidence annual or email-predicted item(s) waiting.
                </div>
              </div>
              <button className="btn sm" onClick={() => onGoTab('review')}>Open</button>
            </div>
            <div className="list-item">
              <div>
                <strong>Cash-Flow Safety & Forecast</strong>
                <div className="muted">90-day outflows + checking-account projected low points (no CC double-counting).</div>
              </div>
              <button className="btn sm" onClick={() => onGoTab('forecast')}>Open</button>
            </div>
            <div className="list-item">
              <div>
                <strong>Pass 2 Insights</strong>
                <div className="muted">Card optimization, semantic overlaps, quarterly review ritual, tax CSV export.</div>
              </div>
              <button className="btn sm" onClick={() => onGoTab('insights')}>Open</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
