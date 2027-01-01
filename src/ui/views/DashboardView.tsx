import React from 'react';
import { fmtMoney } from '../api';
import { IconFindings, IconForecast, IconInsights, IconSeries, IconShield, MerchantAvatar } from '../components/Icons';

export interface DashboardData {
  as_of_date: string;
  monthly_recurring_total: number;
  annualized_total: number;
  next_30_days_total: number;
  next_30_days_count: number;
  active_series_count: number;
  total_accounts_count?: number;
  open_findings_count: number;
  review_queue_count: number;
  overdue_count: number;
  stale_unknown_count: number;
  inflation_yoy_pct: number;
  upcoming_weeks?: Array<{
    week_start: string;
    total_expected: number;
    is_big_week: boolean;
    count: number;
  }>;
  upcoming_cancel_by?: Array<{
    id: string;
    display_name: string;
    cadence: string;
    expected_amount: number;
    cancel_by_date: string;
    next_expected_date: string;
  }>;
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

function daysUntil(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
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
  if (!data) {
    return (
      <div className="stack">
        <div className="page-header">
          <div>
            <h1 className="page-title">Financial Audit Overview</h1>
            <p className="page-subtitle">Loading recurring series and cash-flow telemetry…</p>
          </div>
        </div>
        <div className="kpi-grid">
          {[1, 2, 3, 4].map((n) => (
            <div className="kpi-card" key={n} style={{ minHeight: 112, opacity: 0.55 }} />
          ))}
        </div>
      </div>
    );
  }

  const isEmpty = data.active_series_count === 0 && data.review_queue_count === 0;
  const weeks = data.upcoming_weeks || [];
  const maxWeek = Math.max(1, ...weeks.map((w) => w.total_expected));

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Financial Audit Overview</h1>
          <p className="page-subtitle">
            As of <span className="num">{data.as_of_date}</span> · Tracking{' '}
            <strong style={{ color: 'var(--text)' }}>{data.active_series_count}</strong> active recurring series across{' '}
            <strong style={{ color: 'var(--text)' }}>{data.total_accounts_count ?? 0}</strong> accounts
          </p>
        </div>
        <div className="row">
          <button className="btn sm" onClick={() => onGoTab('forecast')}>
            <IconForecast size={14} /> 90-Day Forecast
          </button>
          <button className="btn sm primary" onClick={() => onGoTab('accounts')}>
            Sync &amp; Backtest
          </button>
        </div>
      </div>

      {isEmpty && (
        <div className="banner info">
          <div>
            <strong>No cached transactions yet.</strong> Run a Monarch sync from Accounts or load the 18-month synthetic fixture dataset to explore every view immediately.
          </div>
          <button className="btn primary sm" onClick={onSeedDemo}>Load Synthetic Demo</button>
        </div>
      )}

      {/* 4 Hero KPI Cards */}
      <div className="kpi-grid">
        <div className="kpi-card" style={{ '--kpi-accent': '#38bdf8' } as React.CSSProperties}>
          <div className="kpi-top">
            <span className="kpi-label">Monthly Recurring Burn</span>
            <span style={{ color: '#38bdf8' }}><IconSeries size={16} /></span>
          </div>
          <div className="kpi-value num">{fmtMoney(data.monthly_recurring_total)}</div>
          <div className="kpi-sub">
            <span>{data.active_series_count} active expense series</span>
          </div>
        </div>

        <div className="kpi-card" style={{ '--kpi-accent': '#a78bfa' } as React.CSSProperties}>
          <div className="kpi-top">
            <span className="kpi-label">Annualized Total</span>
            <span style={{ color: '#a78bfa' }}><IconInsights size={16} /></span>
          </div>
          <div className="kpi-value num">{fmtMoney(data.annualized_total)}</div>
          <div className="kpi-sub">
            <span>Personal YoY inflation</span>
            <span className={`badge ${data.inflation_yoy_pct > 2 ? 'warn' : data.inflation_yoy_pct < 0 ? 'ok' : 'info'}`}>
              {data.inflation_yoy_pct > 0 ? '+' : ''}
              {data.inflation_yoy_pct.toFixed(1)}%
            </span>
          </div>
        </div>

        <div className="kpi-card" style={{ '--kpi-accent': '#22c55e' } as React.CSSProperties}>
          <div className="kpi-top">
            <span className="kpi-label">Next 30 Days Outflows</span>
            <span style={{ color: '#22c55e' }}><IconForecast size={16} /></span>
          </div>
          <div className="kpi-value num">{fmtMoney(data.next_30_days_total)}</div>
          <div className="kpi-sub">
            <span>{data.next_30_days_count} expected charges</span>
          </div>
        </div>

        <div className="kpi-card" style={{ '--kpi-accent': data.overdue_count > 0 ? '#ef4444' : '#f59e0b' } as React.CSSProperties}>
          <div className="kpi-top">
            <span className="kpi-label">Actionable Findings</span>
            <span style={{ color: data.overdue_count > 0 ? '#ef4444' : '#f59e0b' }}><IconFindings size={16} /></span>
          </div>
          <div className="kpi-value num">{data.open_findings_count}</div>
          <div className="kpi-sub">
            {data.overdue_count > 0 && <span className="badge danger">{data.overdue_count} overdue</span>}
            {data.stale_unknown_count > 0 && <span className="badge purple">{data.stale_unknown_count} stale</span>}
            <span className="badge info">{data.review_queue_count} review</span>
          </div>
        </div>
      </div>

      {/* 8-Week Upcoming Cash Outflow Visual Chart */}
      {weeks.length > 0 && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2>8-Week Outflow Horizon</h2>
              <div className="muted" style={{ fontSize: 12 }}>
                Amber bars highlight Big Weeks (&gt;145% of weekly average)
              </div>
            </div>
            <button className="btn sm ghost" onClick={() => onGoTab('forecast')}>
              Full 90-Day Calendar &amp; Cash-Flow Safety →
            </button>
          </div>
          <svg viewBox="0 0 720 155" style={{ width: '100%', height: 155, display: 'block' }}>
            {weeks.map((wk, idx) => {
              const slotW = 700 / Math.max(1, weeks.length);
              const barW = Math.min(54, slotW - 18);
              const x = 14 + idx * slotW + (slotW - barW) / 2;
              const h = Math.max(6, (wk.total_expected / maxWeek) * 96);
              const y = 118 - h;
              const fill = wk.is_big_week ? '#f59e0b' : '#38bdf8';
              return (
                <g key={wk.week_start}>
                  <rect x={x} y={y} width={barW} height={h} rx="6" fill={fill} opacity={wk.is_big_week ? 0.92 : 0.8} />
                  <text
                    x={x + barW / 2}
                    y={y - 6}
                    textAnchor="middle"
                    fill="#cbd5e1"
                    fontSize="10.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    ${Math.round(wk.total_expected).toLocaleString()}
                  </text>
                  <text
                    x={x + barW / 2}
                    y={136}
                    textAnchor="middle"
                    fill="#64748b"
                    fontSize="10.5"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {wk.week_start.slice(5)}
                  </text>
                  <title>{`Week of ${wk.week_start}: ${fmtMoney(wk.total_expected)} (${wk.count} charges)`}</title>
                </g>
              );
            })}
            <line x1="12" y1="119" x2="708" y2="119" stroke="rgba(148,163,184,0.2)" />
          </svg>
        </div>
      )}

      {/* Two-Column Action Panels */}
      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h2>Priority Findings</h2>
            <button className="btn sm" onClick={() => onGoTab('findings')}>View all ({data.open_findings_count})</button>
          </div>
          {data.top_findings.length === 0 ? (
            <div className="muted" style={{ padding: '18px 0' }}>
              All clear — silent by default when nothing changes.
            </div>
          ) : (
            data.top_findings.map((f) => (
              <div className="list-item" key={f.id}>
                <div style={{ minWidth: 0 }}>
                  <div className="row" style={{ marginBottom: 4 }}>
                    <span
                      className={`badge ${
                        f.type === 'overdue' || f.type === 'price_increase'
                          ? 'danger'
                          : f.type === 'account_stale_affecting_series'
                            ? 'purple'
                            : 'warn'
                      }`}
                    >
                      {f.type.replace(/_/g, ' ')}
                    </span>
                    <strong style={{ fontSize: 13.5 }}>{f.title}</strong>
                  </div>
                  <div className="muted" style={{ fontSize: 12.5 }}>{f.summary}</div>
                </div>
                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  {f.annual_impact !== 0 && (
                    <div
                      className="num"
                      style={{
                        fontWeight: 600,
                        fontSize: 13,
                        color: f.annual_impact > 0 ? '#fca5a5' : '#4ade80',
                        marginBottom: 6,
                      }}
                    >
                      {f.annual_impact > 0 ? '+' : ''}
                      {fmtMoney(f.annual_impact)}/yr
                    </div>
                  )}
                  {f.series_id && (
                    <button className="btn sm" onClick={() => onOpenSeries(f.series_id!)}>
                      Inspect
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="stack">
          <div className="card">
            <div className="card-header">
              <h2>Upcoming Cancel-By Deadlines</h2>
              <button className="btn sm ghost" onClick={() => onGoTab('series')}>All Series →</button>
            </div>
            {!data.upcoming_cancel_by || data.upcoming_cancel_by.length === 0 ? (
              <div className="muted">No upcoming cancel-by deadlines yet.</div>
            ) : (
              data.upcoming_cancel_by.map((item) => {
                const dLeft = daysUntil(data.as_of_date, item.cancel_by_date);
                return (
                  <div className="list-item" key={item.id} style={{ cursor: 'pointer' }} onClick={() => onOpenSeries(item.id)}>
                    <div className="merchant-cell">
                      <MerchantAvatar name={item.display_name} />
                      <div>
                        <strong style={{ fontSize: 13.5 }}>{item.display_name}</strong>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {item.cadence.replace(/_/g, ' ')} · Renews <span className="num">{item.next_expected_date}</span>
                        </div>
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div className="num" style={{ fontWeight: 600 }}>{fmtMoney(item.expected_amount)}</div>
                      <span className={`badge ${dLeft <= 7 ? 'danger' : dLeft <= 14 ? 'warn' : 'info'}`} style={{ marginTop: 3 }}>
                        {dLeft <= 0 ? 'Today' : `in ${dLeft}d`} · {item.cancel_by_date.slice(5)}
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="card">
            <div className="card-header">
              <div className="row" style={{ gap: 8 }}>
                <span style={{ color: '#38bdf8' }}><IconShield size={16} /></span>
                <h2>Backtest Verification</h2>
              </div>
              <button className="btn sm" onClick={() => onGoTab('accounts')}>Re-run</button>
            </div>
            {data.latest_backtest ? (
              <div className="stack-sm">
                <div className="muted" style={{ fontSize: 12.5 }}>
                  Cutoff <span className="num">{data.latest_backtest.as_of_date}</span> ({data.latest_backtest.horizon_days}d horizon) · TP {data.latest_backtest.true_positives} · FP {data.latest_backtest.false_positives} · FN {data.latest_backtest.false_negatives}
                </div>
                <div style={{ marginTop: 4 }}>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                    <span>Precision</span>
                    <strong className="num">{data.latest_backtest.precision}%</strong>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill ok" style={{ width: `${Math.min(100, data.latest_backtest.precision)}%` }} />
                  </div>
                </div>
                <div>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                    <span>Recall</span>
                    <strong className="num">{data.latest_backtest.recall}%</strong>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${Math.min(100, data.latest_backtest.recall)}%` }} />
                  </div>
                </div>
              </div>
            ) : (
              <div className="muted">
                Click <strong>Run Backtest</strong> on Accounts to score detection precision &amp; recall against your historical data.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
