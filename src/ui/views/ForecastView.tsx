import React, { useEffect, useState } from 'react';
import { apiGet, fmtMoney } from '../api';
import { IconShield } from '../components/Icons';

interface ForecastResponse {
  forecast: {
    as_of_date: string;
    horizon_days: number;
    total_expected: number;
    total_min: number;
    total_max: number;
    items: Array<{
      date: string;
      series_id: string;
      display_name: string;
      account_name: string;
      amount_expected: number;
      amount_min: number;
      amount_max: number;
      amount_model: string;
      cadence: string;
    }>;
    weeks: Array<{
      week_start: string;
      week_end: string;
      total_expected: number;
      total_min: number;
      total_max: number;
      is_big_week: boolean;
      items: Array<{
        date: string;
        series_id?: string;
        display_name: string;
        amount_expected: number;
        amount_model: string;
        amount_min: number;
        amount_max: number;
      }>;
    }>;
    by_account: Array<{ account_id: string; account_name: string; total_expected: number; count: number }>;
  };
  cashflow: Array<{
    account_id: string;
    account_name: string;
    starting_balance: number;
    threshold: number;
    projected_low_balance: number;
    projected_low_date: string;
    below_threshold: boolean;
    timeline: Array<{
      date: string;
      projected_balance: number;
      delta: number;
      events: Array<{ label: string; amount: number; kind: 'inflow' | 'outflow' }>;
    }>;
  }>;
}

export function ForecastView({ onOpenSeries }: { onOpenSeries: (id: string) => void }) {
  const [data, setData] = useState<ForecastResponse | null>(null);
  const [mode, setMode] = useState<'weeks' | 'list' | 'cashflow'>('weeks');
  const [days, setDays] = useState(90);

  useEffect(() => {
    apiGet<ForecastResponse>(`/api/forecast?days=${days}`).then(setData);
  }, [days]);

  if (!data) return <div className="card muted">Loading forecast…</div>;

  const maxWeek = Math.max(1, ...data.forecast.weeks.map((w) => w.total_expected));
  const maxAcc = Math.max(1, ...data.forecast.by_account.map((a) => a.total_expected));

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Forecast &amp; Cash-Flow Safety</h1>
          <p className="page-subtitle">
            Expected recurring outflows over the next <strong className="num">{days}</strong> days · Total{' '}
            <strong className="num" style={{ color: '#fff' }}>{fmtMoney(data.forecast.total_expected)}</strong>
            {data.forecast.total_min !== data.forecast.total_max && (
              <span className="num"> ({fmtMoney(data.forecast.total_min)}–{fmtMoney(data.forecast.total_max)})</span>
            )}
          </p>
        </div>
        <div className="row">
          <div className="segmented">
            <button className={mode === 'weeks' ? 'active' : ''} onClick={() => setMode('weeks')}>
              Weekly Calendar
            </button>
            <button className={mode === 'list' ? 'active' : ''} onClick={() => setMode('list')}>
              Chronological List
            </button>
            <button className={mode === 'cashflow' ? 'active' : ''} onClick={() => setMode('cashflow')}>
              Checking Cash-Flow Safety
            </button>
          </div>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
            <option value={180}>180 days</option>
          </select>
        </div>
      </div>

      {mode !== 'cashflow' && data.forecast.weeks.length > 0 && (
        <div className="grid-2">
          <div className="card">
            <div className="card-header">
              <h3>Weekly Outflow Distribution</h3>
              <span className="badge warn">Amber = Big Week</span>
            </div>
            <svg viewBox="0 0 520 146" style={{ width: '100%', height: 146, display: 'block' }}>
              {data.forecast.weeks.slice(0, 14).map((wk, idx) => {
                const count = Math.min(14, data.forecast.weeks.length);
                const slot = 500 / Math.max(1, count);
                const barW = Math.max(10, Math.min(30, slot - 8));
                const x = 10 + idx * slot + (slot - barW) / 2;
                const h = Math.max(4, (wk.total_expected / maxWeek) * 98);
                const y = 116 - h;
                return (
                  <g key={wk.week_start}>
                    <rect x={x} y={y} width={barW} height={h} rx="4" fill={wk.is_big_week ? '#f59e0b' : '#38bdf8'} opacity="0.88" />
                    {idx % 2 === 0 && (
                      <text x={x + barW / 2} y={134} textAnchor="middle" fill="#64748b" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                        {wk.week_start.slice(5)}
                      </text>
                    )}
                    <title>{`${wk.week_start}: ${fmtMoney(wk.total_expected)}`}</title>
                  </g>
                );
              })}
              <line x1="8" y1="117" x2="512" y2="117" stroke="rgba(148,163,184,0.2)" />
            </svg>
          </div>

          <div className="card">
            <div className="card-header">
              <h3>Top Accounts by Upcoming Outflows</h3>
              <span className="muted" style={{ fontSize: 12 }}>{data.forecast.by_account.length} accounts</span>
            </div>
            <div className="stack-sm">
              {data.forecast.by_account.slice(0, 5).map((acc) => (
                <div key={acc.account_id}>
                  <div className="row" style={{ justifyContent: 'space-between', fontSize: 12.5, marginBottom: 4 }}>
                    <span style={{ fontWeight: 500 }}>{acc.account_name}</span>
                    <span className="num">
                      <strong>{fmtMoney(acc.total_expected)}</strong> <span className="muted">({acc.count})</span>
                    </span>
                  </div>
                  <div className="progress-track">
                    <div className="progress-fill" style={{ width: `${Math.max(4, (acc.total_expected / maxAcc) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {mode === 'weeks' && (
        <div className="week-grid">
          {data.forecast.weeks.map((wk) => (
            <div key={wk.week_start} className={`week-card ${wk.is_big_week ? 'big-week' : ''}`}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                <strong className="num" style={{ fontSize: 12.5, color: 'var(--text-soft)' }}>
                  {wk.week_start} → {wk.week_end.slice(5)}
                </strong>
                {wk.is_big_week && <span className="badge warn">Big Week</span>}
              </div>
              <div className="kpi-value num" style={{ fontSize: 20, margin: '2px 0 10px' }}>
                {fmtMoney(wk.total_expected)}
              </div>
              {wk.items.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>No expected charges</div>
              ) : (
                <div className="stack-sm" style={{ gap: 6 }}>
                  {wk.items.slice(0, 8).map((it, idx) => (
                    <div
                      key={idx}
                      className="row"
                      style={{ justifyContent: 'space-between', fontSize: 12, flexWrap: 'nowrap' }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        <span className="muted num">{it.date.slice(5)}</span> · {it.display_name}
                      </span>
                      <span className="num" style={{ flexShrink: 0, fontWeight: 500 }}>
                        {it.amount_model === 'variable'
                          ? `${fmtMoney(it.amount_min)}–${fmtMoney(it.amount_max)}`
                          : fmtMoney(it.amount_expected)}
                      </span>
                    </div>
                  ))}
                  {wk.items.length > 8 && (
                    <div className="muted" style={{ fontSize: 11 }}>+{wk.items.length - 8} more charges</div>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {mode === 'list' && (
        <div className="card">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Series</th>
                  <th>Account</th>
                  <th>Cadence</th>
                  <th style={{ textAlign: 'right' }}>Expected</th>
                </tr>
              </thead>
              <tbody>
                {data.forecast.items.map((it, idx) => (
                  <tr key={idx} className="clickable" onClick={() => onOpenSeries(it.series_id)}>
                    <td className="num">{it.date}</td>
                    <td><strong>{it.display_name}</strong></td>
                    <td className="muted">{it.account_name}</td>
                    <td><span className="badge">{it.cadence.replace(/_/g, ' ')}</span></td>
                    <td className="num" style={{ textAlign: 'right', fontWeight: 600 }}>
                      {it.amount_model === 'variable'
                        ? `${fmtMoney(it.amount_min)} – ${fmtMoney(it.amount_max)}`
                        : fmtMoney(it.amount_expected)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {mode === 'cashflow' && (
        <div className="stack">
          <div className="banner info">
            <div className="row" style={{ gap: 10 }}>
              <IconShield size={16} />
              <span>
                <strong>Checking Cash-Flow Safety:</strong> Models checking-account outflows only (direct debits, mortgage, utilities, and CC autopay payments) against checking balance + income — credit-card-billed subscriptions are strictly excluded so CC autopay is never double-counted.
              </span>
            </div>
          </div>

          {data.cashflow.map((cf) => {
            const pts = [{ date: data.forecast.as_of_date, balance: cf.starting_balance }, ...cf.timeline.slice(0, 18).map((p) => ({ date: p.date, balance: p.projected_balance }))];
            const minVal = Math.min(cf.threshold * 0.8, ...pts.map((p) => p.balance));
            const maxVal = Math.max(cf.threshold * 1.2, ...pts.map((p) => p.balance), minVal + 100);
            const span = Math.max(1, maxVal - minVal);
            const toY = (v: number) => 122 - ((v - minVal) / span) * 96;
            const polyline = pts
              .map((p, i) => {
                const x = 56 + (i / Math.max(1, pts.length - 1)) * 540;
                return `${x.toFixed(1)},${toY(p.balance).toFixed(1)}`;
              })
              .join(' ');
            const threshY = toY(cf.threshold);

            return (
              <div className="card" key={cf.account_id}>
                <div className="card-header">
                  <div>
                    <h3 style={{ fontSize: 16 }}>{cf.account_name}</h3>
                    <div className="muted" style={{ fontSize: 12.5 }}>
                      Starting <strong className="num">{fmtMoney(cf.starting_balance)}</strong> · Safety threshold{' '}
                      <strong className="num">{fmtMoney(cf.threshold)}</strong>
                    </div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <span className={`badge ${cf.below_threshold ? 'danger' : 'ok'}`}>
                      {cf.below_threshold ? 'Low-Balance Warning' : 'Safe'}
                    </span>
                    <div className="num" style={{ fontWeight: 700, marginTop: 4, fontSize: 14 }}>
                      Projected Low: {fmtMoney(cf.projected_low_balance)} on {cf.projected_low_date}
                    </div>
                  </div>
                </div>

                {pts.length >= 2 && (
                  <svg viewBox="0 0 620 145" style={{ width: '100%', height: 145, display: 'block', marginBottom: 12 }}>
                    <line x1="56" y1={threshY} x2="600" y2={threshY} stroke="#ef4444" strokeDasharray="5 4" opacity="0.75" />
                    <text x="50" y={threshY + 3} textAnchor="end" fill="#fca5a5" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                      ${Math.round(cf.threshold)}
                    </text>
                    <polyline fill="none" stroke={cf.below_threshold ? '#f59e0b' : '#22c55e'} strokeWidth="2.5" points={polyline} />
                    {pts.map((p, i) => {
                      const x = 56 + (i / Math.max(1, pts.length - 1)) * 540;
                      const y = toY(p.balance);
                      return (
                        <circle key={i} cx={x} cy={y} r="3.5" fill={p.balance < cf.threshold ? '#ef4444' : '#38bdf8'}>
                          <title>{`${p.date}: ${fmtMoney(p.balance)}`}</title>
                        </circle>
                      );
                    })}
                    <line x1="56" y1="124" x2="600" y2="124" stroke="rgba(148,163,184,0.2)" />
                  </svg>
                )}

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Events</th>
                        <th style={{ textAlign: 'right' }}>Delta</th>
                        <th style={{ textAlign: 'right' }}>Projected Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cf.timeline.slice(0, 15).map((pt) => (
                        <tr key={pt.date}>
                          <td className="num">{pt.date}</td>
                          <td>{pt.events.map((e) => e.label).join(', ')}</td>
                          <td className="num" style={{ textAlign: 'right', color: pt.delta >= 0 ? '#4ade80' : '#fca5a5' }}>
                            {pt.delta >= 0 ? '+' : ''}
                            {fmtMoney(pt.delta)}
                          </td>
                          <td className="num" style={{ textAlign: 'right', fontWeight: 600 }}>
                            {fmtMoney(pt.projected_balance)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
