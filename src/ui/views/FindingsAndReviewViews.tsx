import React, { useEffect, useState } from 'react';
import { apiGet, apiPatch, apiPost, fmtMoney } from '../api';
import { SeriesRow } from './SeriesView';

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
  const [filter, setFilter] = useState<'open' | 'dismissed' | 'snoozed'>('open');

  const load = async () => {
    const res = await apiGet<{ findings: FindingRow[] }>(`/api/findings?status=${filter}`);
    setFindings(res.findings);
  };

  useEffect(() => {
    load();
  }, [filter]);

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
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <h2 style={{ margin: 0 }}>Findings Inbox</h2>
          <div className="row">
            <button className={`btn sm ${filter === 'open' ? 'primary' : ''}`} onClick={() => setFilter('open')}>Open</button>
            <button className={`btn sm ${filter === 'snoozed' ? 'primary' : ''}`} onClick={() => setFilter('snoozed')}>Snoozed</button>
            <button className={`btn sm ${filter === 'dismissed' ? 'primary' : ''}`} onClick={() => setFilter('dismissed')}>Dismissed</button>
          </div>
        </div>
        {findings.length === 0 ? (
          <div className="muted">No {filter} findings.</div>
        ) : (
          findings.map((f) => (
            <div className="list-item" key={f.id}>
              <div>
                <div className="row" style={{ marginBottom: 4 }}>
                  <span className={`badge ${f.type === 'overdue' || f.type === 'price_increase' ? 'danger' : 'warn'}`}>
                    {f.type.replace(/_/g, ' ')}
                  </span>
                  <strong>{f.title}</strong>
                </div>
                <div className="muted">{f.summary}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                  Suggested: {f.suggested_action}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                {f.annual_impact !== 0 && (
                  <div className="num" style={{ fontWeight: 700, marginBottom: 6 }}>
                    {f.annual_impact > 0 ? '+' : ''}
                    {fmtMoney(f.annual_impact)}/yr
                  </div>
                )}
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  {f.type === 'moved_card_suspected' && f.series_id && f.related_series_id && (
                    <button className="btn sm primary" onClick={() => mergeMoved(f)}>Merge Card</button>
                  )}
                  {f.series_id && (
                    <button className="btn sm" onClick={() => onOpenSeries(f.series_id!)}>Inspect</button>
                  )}
                  {filter === 'open' && (
                    <>
                      <button className="btn sm" onClick={() => updateStatus(f.id, 'snoozed')}>Snooze 30d</button>
                      <button className="btn sm danger" onClick={() => updateStatus(f.id, 'dismissed')}>Dismiss</button>
                    </>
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
    <div className="card">
      <h2>Review Queue (Low-Confidence & Email-Predicted)</h2>
      <p className="muted">
        Annual single-occurrence predictions and email-parsed trial/renewal signals live here silently—no per-item nagging.
      </p>
      {items.length === 0 ? (
        <div className="muted">Review queue is empty.</div>
      ) : (
        items.map((s) => (
          <div className="list-item" key={s.id}>
            <div>
              <div className="row" style={{ marginBottom: 4 }}>
                <span className={`badge ${s.status === 'predicted_from_email' ? 'purple' : 'info'}`}>
                  {s.status === 'predicted_from_email' ? 'Email Predicted' : 'Annual / Low-Conf'}
                </span>
                <strong>{s.display_name}</strong>
                <span className="num">{fmtMoney(s.expected_amount)} ({s.cadence})</span>
              </div>
              <div className="muted">{s.confidence_reason} · Next: {s.next_expected_date} · Cancel-by: {s.cancel_by_date}</div>
            </div>
            <div className="row">
              <button className="btn sm" onClick={() => onOpenSeries(s.id)}>Inspect</button>
              <button className="btn sm primary" onClick={() => act(s.id, 'confirm')}>Confirm</button>
              <button className="btn sm danger" onClick={() => act(s.id, 'dismiss')}>Dismiss Forever</button>
            </div>
          </div>
        ))
      )}
    </div>
  );
}
