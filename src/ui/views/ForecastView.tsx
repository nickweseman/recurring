import React, { useEffect, useState } from 'react';
import { apiGet, fmtMoney } from '../api';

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
      items: Array<{ date: string; display_name: string; amount_expected: number; amount_model: string; amount_min: number; amount_max: number }>;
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

  if (!data) return <div className="card muted">Loading forecast...</div>;

  return (
    <div className="stack">
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row">
            <button className={`btn sm ${mode === 'weeks' ? 'primary' : ''}`} onClick={() => setMode('weeks')}>
              Weekly Calendar
            </button>
            <button className={`btn sm ${mode === 'list' ? 'primary' : ''}`} onClick={() => setMode('list')}>
              Chronological List
            </button>
            <button className={`btn sm ${mode === 'cashflow' ? 'primary' : ''}`} onClick={() => setMode('cashflow')}>
              Checking Cash-Flow Safety
            </button>
          </div>
          <div className="row">
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={30}>Next 30 days</option>
              <option value={60}>Next 60 days</option>
              <option value={90}>Next 90 days</option>
              <option value={180}>Next 180 days</option>
            </select>
            <span className="num" style={{ fontWeight: 700 }}>
              Total: {fmtMoney(data.forecast.total_expected)}
              {data.forecast.total_min !== data.forecast.total_max && (
                <span className="muted"> ({fmtMoney(data.forecast.total_min)}–{fmtMoney(data.forecast.total_max)})</span>
              )}
            </span>
          </div>
        </div>
      </div>

      {mode === 'weeks' && (
        <div className="week-grid">
          {data.forecast.weeks.map((wk) => (
            <div key={wk.week_start} className={`week-card ${wk.is_big_week ? 'big-week' : ''}`}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <strong className="num" style={{ fontSize: 13 }}>{wk.week_start} → {wk.week_end.slice(5)}</strong>
                {wk.is_big_week && <span className="badge warn">Big Week</span>}
              </div>
              <div className="kpi-value num" style={{ fontSize: 19, margin: '2px 0 8px' }}>
                {fmtMoney(wk.total_expected)}
              </div>
              {wk.items.length === 0 ? (
                <div className="muted" style={{ fontSize: 12 }}>No expected charges</div>
              ) : (
                <div className="stack" style={{ gap: 6 }}>
                  {wk.items.map((it, idx) => (
                    <div key={idx} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                      <span>{it.date.slice(5)} · {it.display_name}</span>
                      <span className="num">
                        {it.amount_model === 'variable'
                          ? `${fmtMoney(it.amount_min)}–${fmtMoney(it.amount_max)}`
                          : fmtMoney(it.amount_expected)}
                      </span>
                    </div>
                  ))}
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
                  <th>Expected</th>
                </tr>
              </thead>
              <tbody>
                {data.forecast.items.map((it, idx) => (
                  <tr key={idx} className="clickable" onClick={() => onOpenSeries(it.series_id)}>
                    <td className="num">{it.date}</td>
                    <td><strong>{it.display_name}</strong></td>
                    <td className="muted">{it.account_name}</td>
                    <td>{it.cadence.replace(/_/g, ' ')}</td>
                    <td className="num">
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
            <strong>Checking Cash-Flow Safety:</strong> Models checking-account outflows only (direct debits, mortgage, utilities, and credit card autopay payments) against checking balance + income — credit-card-billed subscriptions are excluded here to prevent double-counting.
          </div>
          {data.cashflow.map((cf) => (
            <div className="card" key={cf.account_id}>
              <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <div>
                  <h3 style={{ margin: 0 }}>{cf.account_name}</h3>
                  <div className="muted">
                    Starting balance: <strong className="num">{fmtMoney(cf.starting_balance)}</strong> · Safety threshold:{' '}
                    <strong className="num">{fmtMoney(cf.threshold)}</strong>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span className={`badge ${cf.below_threshold ? 'danger' : 'ok'}`}>
                    {cf.below_threshold ? 'Low-Balance Warning' : 'Safe'}
                  </span>
                  <div className="num" style={{ fontWeight: 700, marginTop: 4 }}>
                    Projected Low: {fmtMoney(cf.projected_low_balance)} on {cf.projected_low_date}
                  </div>
                </div>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Events</th>
                      <th>Delta</th>
                      <th>Projected Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cf.timeline.slice(0, 15).map((pt) => (
                      <tr key={pt.date}>
                        <td className="num">{pt.date}</td>
                        <td>{pt.events.map((e) => e.label).join(', ')}</td>
                        <td className="num" style={{ color: pt.delta >= 0 ? '#4ade80' : '#f87171' }}>
                          {pt.delta >= 0 ? '+' : ''}
                          {fmtMoney(pt.delta)}
                        </td>
                        <td className="num" style={{ fontWeight: 600 }}>{fmtMoney(pt.projected_balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
