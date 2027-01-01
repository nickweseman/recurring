import React, { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPost, fmtMoney } from '../api';
import { annualizeAmount, monthlyAmount } from '../../engine/normalize';

export interface SeriesRow {
  id: string;
  merchant_key: string;
  display_name: string;
  account_id: string;
  account_name: string;
  series_type: string;
  status: string;
  cadence: string;
  cadence_days: number;
  amount_model: string;
  expected_amount: number;
  amount_min: number;
  amount_max: number;
  amount_median: number;
  seasonal_note?: string | null;
  confidence: number;
  confidence_reason: string;
  first_seen: string;
  last_seen: string;
  next_expected_date: string;
  cancel_by_date: string;
  owner_tag?: string | null;
  tax_relevant: boolean;
  last_used_at?: string | null;
  notes?: string | null;
  source: string;
  latest_occurrence?: { state: string; note?: string | null } | null;
}

export function SeriesView({
  selectedId,
  onSelect,
  onRefreshDashboard,
}: {
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onRefreshDashboard: () => void;
}) {
  const [rows, setRows] = useState<SeriesRow[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [typeFilter, setTypeFilter] = useState('expense');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'amount' | 'next_date' | 'confidence' | 'name'>('amount');
  const [selectedBulk, setSelectedBulk] = useState<Set<string>>(new Set());
  const [whatIfOff, setWhatIfOff] = useState<Set<string>>(new Set());

  const load = async () => {
    const res = await apiGet<{ series: SeriesRow[] }>('/api/series');
    setRows(res.series);
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    return rows
      .filter((r) => (statusFilter === 'all' ? true : r.status === statusFilter))
      .filter((r) => (typeFilter === 'all' ? true : r.series_type === typeFilter))
      .filter((r) => (ownerFilter === 'all' ? true : (r.owner_tag || 'Unassigned') === ownerFilter))
      .filter((r) =>
        `${r.display_name} ${r.account_name} ${r.cadence} ${r.notes || ''}`
          .toLowerCase()
          .includes(search.toLowerCase())
      )
      .sort((a, b) => {
        if (sortBy === 'amount') return b.expected_amount - a.expected_amount;
        if (sortBy === 'next_date') return a.next_expected_date.localeCompare(b.next_expected_date);
        if (sortBy === 'confidence') return b.confidence - a.confidence;
        return a.display_name.localeCompare(b.display_name);
      });
  }, [rows, statusFilter, typeFilter, ownerFilter, search, sortBy]);

  const whatIfSavings = useMemo(() => {
    let monthly = 0;
    let annual = 0;
    for (const r of rows) {
      if (whatIfOff.has(r.id)) {
        monthly += monthlyAmount(r.expected_amount, r.cadence_days);
        annual += annualizeAmount(r.expected_amount, r.cadence_days);
      }
    }
    return { monthly, annual };
  }, [rows, whatIfOff]);

  const bulkDismiss = async () => {
    for (const id of selectedBulk) {
      await apiPost(`/api/series/${encodeURIComponent(id)}/correction`, { action: 'dismiss' });
    }
    setSelectedBulk(new Set());
    await load();
    onRefreshDashboard();
  };

  const bulkMerge = async () => {
    const ids = Array.from(selectedBulk);
    if (ids.length !== 2) return;
    await apiPost('/api/series/merge', { keep_series_id: ids[0], merge_series_id: ids[1] });
    setSelectedBulk(new Set());
    await load();
    onRefreshDashboard();
  };

  if (selectedId) {
    return (
      <SeriesDetailPanel
        id={selectedId}
        onBack={() => {
          onSelect(null);
          load();
          onRefreshDashboard();
        }}
      />
    );
  }

  return (
    <div className="stack">
      {whatIfOff.size > 0 && (
        <div className="banner info">
          <div>
            <strong>What-If Simulator ({whatIfOff.size} toggled off):</strong> Saves{' '}
            <strong className="num">{fmtMoney(whatIfSavings.monthly)}/mo</strong> (
            <strong className="num">{fmtMoney(whatIfSavings.annual)}/yr</strong>)
          </div>
          <button className="btn sm" onClick={() => setWhatIfOff(new Set())}>Reset Simulator</button>
        </div>
      )}

      <div className="card">
        <div className="toolbar">
          <input
            placeholder="Search merchant, account, notes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ flex: '1 1 200px' }}
          />
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="active">Active</option>
            <option value="review">Review Queue</option>
            <option value="predicted_from_email">Email Predicted</option>
            <option value="cancelled">Cancelled</option>
            <option value="dismissed">Dismissed</option>
            <option value="all">All Statuses</option>
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="expense">Expenses</option>
            <option value="income">Income</option>
            <option value="cc_payment">CC Payments</option>
            <option value="transfer">Transfers</option>
            <option value="all">All Types</option>
          </select>
          <select value={ownerFilter} onChange={(e) => setOwnerFilter(e.target.value)}>
            <option value="all">All Owners</option>
            <option value="Unassigned">Unassigned</option>
            <option value="Primary">Primary</option>
            <option value="Partner">Partner</option>
            <option value="Shared">Shared</option>
            <option value="Household">Household</option>
          </select>
          <select value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
            <option value="amount">Sort: Amount</option>
            <option value="next_date">Sort: Next Date</option>
            <option value="confidence">Sort: Confidence</option>
            <option value="name">Sort: Name</option>
          </select>
        </div>

        {selectedBulk.size > 0 && (
          <div className="toolbar">
            <span className="muted">{selectedBulk.size} selected</span>
            <button className="btn sm danger" onClick={bulkDismiss}>Bulk Dismiss</button>
            {selectedBulk.size === 2 && (
              <button className="btn sm primary" onClick={bulkMerge}>Merge Selected (2)</button>
            )}
          </div>
        )}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th></th>
                <th>Series</th>
                <th>Account</th>
                <th>Cadence</th>
                <th>Expected</th>
                <th>Next Date</th>
                <th>Cancel-By</th>
                <th>Status / Conf</th>
                <th>What-If</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const isOff = whatIfOff.has(r.id);
                return (
                  <tr
                    key={r.id}
                    className="clickable"
                    style={isOff ? { opacity: 0.45 } : undefined}
                    onClick={() => onSelect(r.id)}
                  >
                    <td onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedBulk.has(r.id)}
                        onChange={(e) => {
                          const next = new Set(selectedBulk);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          setSelectedBulk(next);
                        }}
                      />
                    </td>
                    <td>
                      <strong>{r.display_name}</strong>
                      <div className="row" style={{ marginTop: 2 }}>
                        {r.owner_tag && <span className="badge info">{r.owner_tag}</span>}
                        {r.tax_relevant && <span className="badge purple">Tax</span>}
                        {r.seasonal_note && <span className="badge warn">{r.seasonal_note}</span>}
                      </div>
                    </td>
                    <td className="muted">{r.account_name}</td>
                    <td>{r.cadence.replace(/_/g, ' ')}</td>
                    <td className="num">
                      <strong>{fmtMoney(r.expected_amount)}</strong>
                      {r.amount_model === 'variable' && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          {fmtMoney(r.amount_min)}–{fmtMoney(r.amount_max)}
                        </div>
                      )}
                    </td>
                    <td className="num">{r.next_expected_date}</td>
                    <td className="num">{r.cancel_by_date}</td>
                    <td>
                      <span
                        className={`badge ${
                          r.latest_occurrence?.state === 'overdue'
                            ? 'danger'
                            : r.latest_occurrence?.state === 'unknown_stale'
                              ? 'purple'
                              : 'ok'
                        }`}
                      >
                        {r.latest_occurrence?.state?.replace(/_/g, ' ') || r.status}
                      </span>
                      <div className="muted" style={{ fontSize: 11 }}>{Math.round(r.confidence * 100)}%</div>
                    </td>
                    <td onClick={(e) => e.stopPropagation()}>
                      <button
                        className="btn sm"
                        onClick={() => {
                          const next = new Set(whatIfOff);
                          if (next.has(r.id)) next.delete(r.id);
                          else next.add(r.id);
                          setWhatIfOff(next);
                        }}
                      >
                        {isOff ? 'Restore' : 'Cut'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

interface SeriesDetailPayload {
  series: SeriesRow;
  account: { id: string; name: string; last_synced_at?: string | null } | null;
  occurrences: Array<{ id: string; expected_date: string; expected_amount: number; state: string; note?: string | null }>;
  findings: Array<{ id: string; type: string; title: string; summary: string }>;
  evidence_transactions: Array<{ id: string; date: string; amount: number; merchant_raw: string; category?: string | null }>;
  decisions: Array<{ id: string; decision: string; reason?: string | null; next_review_date?: string | null; created_at: string }>;
  email_evidence: Array<{ id: string; sender: string; subject: string; signal_type: string; received_at: string }>;
}

function SeriesDetailPanel({ id, onBack }: { id: string; onBack: () => void }) {
  const [detail, setDetail] = useState<SeriesDetailPayload | null>(null);
  const [rename, setRename] = useState('');
  const [notes, setNotes] = useState('');
  const [owner, setOwner] = useState('');
  const [packet, setPacket] = useState<{
    cancel_url?: string | null;
    cancel_steps: string[];
    retention_script: string;
    expected_save_offer: string;
    disclaimer: string;
    source: string;
  } | null>(null);
  const [decoded, setDecoded] = useState<{ decoded_name: string; category: string; confidence: number; source: string } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');

  const load = async () => {
    const d = await apiGet<SeriesDetailPayload>(`/api/series/${encodeURIComponent(id)}`);
    setDetail(d);
    setRename(d.series.display_name);
    setNotes(d.series.notes || '');
    setOwner(d.series.owner_tag || '');
  };

  useEffect(() => {
    load();
  }, [id]);

  if (!detail) return <div className="card muted">Loading series detail...</div>;

  const s = detail.series;
  const chartTxs = [...detail.evidence_transactions].reverse();
  const maxAmt = Math.max(1, ...chartTxs.map((t) => Math.abs(t.amount)));

  const apply = async (action: string, payload: Record<string, unknown> = {}) => {
    await apiPost(`/api/series/${encodeURIComponent(id)}/correction`, { action, payload });
    await load();
  };

  const markUsed = async () => {
    await apiPost(`/api/series/${encodeURIComponent(id)}/usage`, {});
    await load();
  };

  const recordDecision = async (decision: 'keep' | 'cancel' | 'review_later') => {
    await apiPost(`/api/series/${encodeURIComponent(id)}/decision`, {
      decision,
      reason: decisionReason,
      next_review_date: s.next_expected_date,
    });
    setDecisionReason('');
    await load();
  };

  const fetchActionPacket = async () => {
    const res = await apiPost<{ packet: typeof packet }>(`/api/series/${encodeURIComponent(id)}/action-packet`);
    setPacket(res.packet);
  };

  const runDecode = async () => {
    const raw = detail.evidence_transactions[0]?.merchant_raw || s.display_name;
    const res = await apiPost<{ decoded: typeof decoded }>('/api/decode-descriptor', { descriptor: raw });
    setDecoded(res.decoded);
  };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="btn" onClick={onBack}>← Back to Series</button>
        <div className="row">
          <button className="btn sm" onClick={markUsed}>Mark Used Today</button>
          <button className="btn sm" onClick={runDecode}>Decode Descriptor</button>
          <button className="btn sm primary" onClick={fetchActionPacket}>Action Packet</button>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <h2 style={{ fontSize: 20, marginBottom: 4 }}>{s.display_name}</h2>
            <div className="muted">
              {detail.account?.name || s.account_id} · {s.cadence.replace(/_/g, ' ')} · {s.confidence_reason}
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="kpi-value num" style={{ margin: 0 }}>{fmtMoney(s.expected_amount)}</div>
            <div className="muted">Next: {s.next_expected_date} · Cancel-by: {s.cancel_by_date}</div>
          </div>
        </div>
        {decoded && (
          <div className="banner info" style={{ marginTop: 12, marginBottom: 0 }}>
            <span>
              <strong>Descriptor Decoder ({decoded.source}):</strong> {decoded.decoded_name} ({decoded.category},{' '}
              {Math.round(decoded.confidence * 100)}% confidence)
            </span>
          </div>
        )}
      </div>

      {packet && (
        <div className="card" style={{ borderColor: 'var(--accent)' }}>
          <h3>On-Demand Action Packet ({packet.source})</h3>
          {packet.cancel_url && (
            <p>
              Subscription portal:{' '}
              <a href={packet.cancel_url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
                {packet.cancel_url}
              </a>
            </p>
          )}
          <ol style={{ paddingLeft: 18 }}>
            {packet.cancel_steps.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
          <p><strong>Retention Script:</strong> {packet.retention_script}</p>
          <p><strong>Expected Save Offer:</strong> {packet.expected_save_offer}</p>
          <div className="muted" style={{ fontSize: 12 }}>{packet.disclaimer}</div>
        </div>
      )}

      <div className="grid-2">
        <div className="card">
          <h3>Amount History Chart</h3>
          {chartTxs.length === 0 ? (
            <div className="muted">No posted evidence transactions yet.</div>
          ) : (
            <svg viewBox="0 0 420 140" style={{ width: '100%', height: 140 }}>
              {chartTxs.map((t, idx) => {
                const barW = Math.max(8, Math.floor(380 / Math.max(1, chartTxs.length)) - 4);
                const x = 20 + idx * (380 / Math.max(1, chartTxs.length));
                const h = Math.max(6, (Math.abs(t.amount) / maxAmt) * 95);
                const y = 115 - h;
                return (
                  <g key={t.id}>
                    <rect x={x} y={y} width={barW} height={h} rx="3" fill="#38bdf8" />
                    <title>{`${t.date}: $${Math.abs(t.amount).toFixed(2)}`}</title>
                  </g>
                );
              })}
              <line x1="16" y1="116" x2="404" y2="116" stroke="#334155" />
            </svg>
          )}
          <div className="muted">
            Range: {fmtMoney(s.amount_min)} – {fmtMoney(s.amount_max)} (median {fmtMoney(s.amount_median)})
            {s.last_used_at ? ` · Last used: ${s.last_used_at.slice(0, 10)}` : ''}
          </div>
        </div>

        <div className="card">
          <h3>Permanent Corrections & Renewal Decision</h3>
          <div className="stack">
            <div className="row">
              <input value={rename} onChange={(e) => setRename(e.target.value)} style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => apply('rename', { display_name: rename })}>Rename</button>
            </div>
            <div className="row">
              <select value={owner} onChange={(e) => setOwner(e.target.value)}>
                <option value="">Owner: Unassigned</option>
                <option value="Primary">Primary</option>
                <option value="Partner">Partner</option>
                <option value="Shared">Shared</option>
                <option value="Household">Household</option>
              </select>
              <button className="btn sm" onClick={() => apply('owner', { owner_tag: owner || null })}>Save Owner</button>
              <button
                className="btn sm"
                onClick={() => apply('tax', { tax_relevant: !s.tax_relevant })}
              >
                {s.tax_relevant ? 'Tax: Yes ✓' : 'Mark Tax-Relevant'}
              </button>
            </div>
            <div className="row">
              <input
                placeholder="Notes..."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                style={{ flex: 1 }}
              />
              <button className="btn sm" onClick={() => apply('notes', { notes })}>Save Note</button>
            </div>
            <div className="row">
              <button className="btn sm primary" onClick={() => apply('confirm')}>Confirm Active</button>
              <button className="btn sm" onClick={() => apply('cancel')}>Mark Cancelled</button>
              <button className="btn sm danger" onClick={() => apply('dismiss')}>Dismiss Forever</button>
            </div>
            <hr style={{ borderColor: 'var(--border)', width: '100%' }} />
            <div className="row">
              <input
                placeholder="Renewal decision reason..."
                value={decisionReason}
                onChange={(e) => setDecisionReason(e.target.value)}
                style={{ flex: 1 }}
              />
              <button className="btn sm" onClick={() => recordDecision('keep')}>Decide: Keep</button>
              <button className="btn sm danger" onClick={() => recordDecision('cancel')}>Decide: Cancel</button>
            </div>
            {detail.decisions.length > 0 && (
              <div className="muted" style={{ fontSize: 12 }}>
                Latest decision: <strong>{detail.decisions[0].decision}</strong> ({detail.decisions[0].created_at.slice(0, 10)})
                {detail.decisions[0].reason ? ` — ${detail.decisions[0].reason}` : ''}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="card">
        <h3>Evidence Transactions ({detail.evidence_transactions.length})</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Raw Merchant</th>
                <th>Category</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {detail.evidence_transactions.map((t) => (
                <tr key={t.id}>
                  <td className="num">{t.date}</td>
                  <td>{t.merchant_raw}</td>
                  <td className="muted">{t.category || '—'}</td>
                  <td className="num">{fmtMoney(Math.abs(t.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
