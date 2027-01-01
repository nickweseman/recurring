import React, { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPatch, apiPost, fmtMoney } from '../api';
import { SeriesRow } from './SeriesView';
import { MerchantAvatar } from '../components/Icons';

interface FindingRow {
  id: string;
  type: string;
  series_id?: string | null;
  related_series_id?: string | null;
  title: string;
  summary: string;
  monthly_impact: number;
  annual_impact: number;
  suggested_action: string;
  status: string;
  created_at: string;
}

export function FindingsView({
  onOpenSeries,
  onChanged,
}: {
  onOpenSeries: (id: string) => void;
  onChanged: () => void;
}) {
  const [findings, setFindings] = useState<FindingRow[]>([]);
  const [filter, setFilter] = useState<'open' | 'snoozed' | 'dismissed'>('open');
  const [typeFilter, setTypeFilter] = useState<string>('all');

  const load = async () => {
    const res = await apiGet<{ findings: FindingRow[] }>(`/api/findings?status=${filter}`);
    setFindings(res.findings);
  };

  useEffect(() => {
    load();
  }, [filter]);

  const types = useMemo(() => Array.from(new Set(findings.map((f) => f.type))).sort(), [findings]);
  const visible = useMemo(
    () => (typeFilter === 'all' ? findings : findings.filter((f) => f.type === typeFilter)),
    [findings, typeFilter]
  );
  const totalImpact = useMemo(
    () => visible.reduce((acc, f) => acc + (f.annual_impact > 0 ? f.annual_impact : 0), 0),
    [visible]
  );

  const updateStatus = async (id: string, status: 'dismissed' | 'snoozed' | 'open') => {
    const snoozed_until =
      status === 'snoozed' ? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) : undefined;
    await apiPatch(`/api/findings/${encodeURIComponent(id)}`, { status, snoozed_until });
    await load();
    onChanged();
  };

  const mergeMoved = async (f: FindingRow) => {
    if (!f.series_id || !f.related_series_id) return;
    await apiPost('/api/series/merge', { keep_series_id: f.series_id, merge_series_id: f.related_series_id });
    await updateStatus(f.id, 'dismissed');
  };

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Findings Inbox</h1>
          <p className="page-subtitle">
            Evidence-backed alerts only — dismissed or snoozed items never re-fire for the same series &amp; amount
          </p>
        </div>
        <div className="segmented">
          <button className={filter === 'open' ? 'active' : ''} onClick={() => setFilter('open')}>Open</button>
          <button className={filter === 'snoozed' ? 'active' : ''} onClick={() => setFilter('snoozed')}>Snoozed</button>
          <button className={filter === 'dismissed' ? 'active' : ''} onClick={() => setFilter('dismissed')}>Dismissed</button>
        </div>
      </div>

      <div className="card">
        <div className="summary-strip">
          <div className="row">
            <span>
              <strong className="num">{visible.length}</strong> {filter} finding{visible.length === 1 ? '' : 's'}
            </span>
            {totalImpact > 0 && (
              <span className="badge warn">
                Annualized upward impact: +{fmtMoney(totalImpact)}/yr
              </span>
            )}
          </div>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="all">All Finding Types</option>
            {types.map((t) => (
              <option key={t} value={t}>{t.replace(/_/g, ' ')}</option>
            ))}
          </select>
        </div>

        {visible.length === 0 ? (
          <div className="muted" style={{ padding: '20px 0' }}>No {filter} findings in this filter.</div>
        ) : (
          visible.map((f) => (
            <div className="list-item" key={f.id}>
              <div style={{ minWidth: 0, flex: 1 }}>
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
                  <strong style={{ fontSize: 14 }}>{f.title}</strong>
                </div>
                <div className="muted" style={{ fontSize: 13 }}>{f.summary}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4, color: '#94a3b8' }}>
                  Suggested: {f.suggested_action}
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                {f.annual_impact !== 0 && (
                  <div
                    className="num"
                    style={{
                      fontWeight: 700,
                      marginBottom: 8,
                      color: f.annual_impact > 0 ? '#fca5a5' : '#4ade80',
                    }}
                  >
                    {f.annual_impact > 0 ? '+' : ''}
                    {fmtMoney(f.annual_impact)}/yr
                  </div>
                )}
                <div className="row-nowrap" style={{ justifyContent: 'flex-end' }}>
                  {f.type === 'moved_card_suspected' && f.series_id && f.related_series_id && (
                    <button className="btn sm primary" onClick={() => mergeMoved(f)}>Merge</button>
                  )}
                  {f.series_id && (
                    <button className="btn sm" onClick={() => onOpenSeries(f.series_id!)}>Inspect</button>
                  )}
                  {filter === 'open' && (
                    <>
                      <button className="btn sm" onClick={() => updateStatus(f.id, 'snoozed')}>Snooze</button>
                      <button className="btn sm danger" onClick={() => updateStatus(f.id, 'dismissed')}>Dismiss</button>
                    </>
                  )}
                  {filter !== 'open' && (
                    <button className="btn sm" onClick={() => updateStatus(f.id, 'open')}>Reopen</button>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function ReviewQueueView({
  onOpenSeries,
  onChanged,
}: {
  onOpenSeries: (id: string) => void;
  onChanged: () => void;
}) {
  const [items, setItems] = useState<SeriesRow[]>([]);

  const load = async () => {
    const res = await apiGet<{ series: SeriesRow[] }>('/api/series');
    setItems(res.series.filter((s) => s.status === 'review' || s.status === 'predicted_from_email'));
  };

  useEffect(() => {
    load();
  }, []);

  const act = async (id: string, action: 'confirm' | 'dismiss') => {
    await apiPost(`/api/series/${encodeURIComponent(id)}/correction`, { action });
    await load();
    onChanged();
  };

  return (
    <div className="stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Review Queue</h1>
          <p className="page-subtitle">
            Low-confidence annual predictions and email-parsed trial/renewal signals — badge count only, never nagging
          </p>
        </div>
        <span className="badge info">{items.length} waiting</span>
      </div>

      <div className="card">
        {items.length === 0 ? (
          <div className="muted" style={{ padding: '20px 0' }}>Review queue is clear.</div>
        ) : (
          items.map((s) => (
            <div className="list-item" key={s.id}>
              <div className="merchant-cell" style={{ gap: 12 }}>
                <MerchantAvatar name={s.display_name} />
                <div>
                  <div className="row" style={{ marginBottom: 4 }}>
                    <span className={`badge ${s.status === 'predicted_from_email' ? 'purple' : 'info'}`}>
                      {s.status === 'predicted_from_email' ? 'Email Predicted' : 'Annual / Low-Conf'}
                    </span>
                    <strong>{s.display_name}</strong>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {fmtMoney(s.expected_amount)} ({s.cadence.replace(/_/g, ' ')})
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {s.confidence_reason} · Next <span className="num">{s.next_expected_date}</span> · Cancel-by{' '}
                    <span className="num">{s.cancel_by_date}</span>
                  </div>
                </div>
              </div>
              <div className="row-nowrap">
                <button className="btn sm" onClick={() => onOpenSeries(s.id)}>Inspect</button>
                <button className="btn sm primary" onClick={() => act(s.id, 'confirm')}>Confirm</button>
                <button className="btn sm danger" onClick={() => act(s.id, 'dismiss')}>Dismiss</button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
