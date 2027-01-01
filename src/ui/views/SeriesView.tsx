import React, { useEffect, useMemo, useState } from 'react';
import { apiGet, apiPost, fmtMoney } from '../api';
import { annualizeAmount, monthlyAmount } from '../../engine/normalize';
import { IconArrowLeft, IconSparkles, MerchantAvatar } from '../components/Icons';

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

const PAGE_SIZE = 50;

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
  const [cadenceFilter, setCadenceFilter] = useState('all');
  const [modelFilter, setModelFilter] = useState('all');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const [taxOnly, setTaxOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'annual' | 'amount' | 'next_date' | 'confidence' | 'name'>('annual');
  const [page, setPage] = useState(1);
  const [selectedBulk, setSelectedBulk] = useState<Set<string>>(new Set());
  const [whatIfOff, setWhatIfOff] = useState<Set<string>>(new Set());

  const load = async () => {
    const res = await apiGet<{ series: SeriesRow[] }>('/api/series');
    setRows(res.series);
  };

  useEffect(() => {
    load();
  }, []);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, typeFilter, cadenceFilter, modelFilter, ownerFilter, taxOnly, sortBy]);

  const filtered = useMemo(() => {
    return rows
      .filter((r) => (statusFilter === 'all' ? true : r.status === statusFilter))
      .filter((r) => (typeFilter === 'all' ? true : r.series_type === typeFilter))
      .filter((r) => (cadenceFilter === 'all' ? true : r.cadence === cadenceFilter))
      .filter((r) => (modelFilter === 'all' ? true : r.amount_model === modelFilter))
      .filter((r) => (ownerFilter === 'all' ? true : (r.owner_tag || 'Unassigned') === ownerFilter))
      .filter((r) => (taxOnly ? r.tax_relevant : true))
      .filter((r) =>
        `${r.display_name} ${r.account_name} ${r.cadence} ${r.notes || ''}`
          .toLowerCase()
          .includes(search.toLowerCase())
      )
      .sort((a, b) => {
        if (sortBy === 'annual') {
          return annualizeAmount(b.expected_amount, b.cadence_days) - annualizeAmount(a.expected_amount, a.cadence_days);
        }
        if (sortBy === 'amount') return b.expected_amount - a.expected_amount;
        if (sortBy === 'next_date') return a.next_expected_date.localeCompare(b.next_expected_date);
        if (sortBy === 'confidence') return b.confidence - a.confidence;
        return a.display_name.localeCompare(b.display_name);
      });
  }, [rows, statusFilter, typeFilter, cadenceFilter, modelFilter, ownerFilter, taxOnly, search, sortBy]);

  const filteredTotals = useMemo(() => {
    let monthly = 0;
    let annual = 0;
    for (const r of filtered) {
      monthly += monthlyAmount(r.expected_amount, r.cadence_days);
      annual += annualizeAmount(r.expected_amount, r.cadence_days);
    }
    return { monthly, annual };
  }, [filtered]);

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

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pagedRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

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
      <div className="page-header">
        <div>
          <h1 className="page-title">Recurring Series</h1>
          <p className="page-subtitle">
            Series-level detection clustered by merchant, account, amount pattern, and anchor day
          </p>
        </div>
      </div>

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
            style={{ flex: '1 1 220px' }}
          />
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="active">Status: Active</option>
            <option value="review">Status: Review Queue</option>
            <option value="predicted_from_email">Status: Email Predicted</option>
            <option value="cancelled">Status: Cancelled</option>
            <option value="dismissed">Status: Dismissed</option>
            <option value="all">All Statuses</option>
          </select>
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="expense">Type: Expenses</option>
            <option value="income">Type: Income</option>
            <option value="cc_payment">Type: CC Payments</option>
            <option value="transfer">Type: Transfers</option>
            <option value="all">All Types</option>
          </select>
          <select value={cadenceFilter} onChange={(e) => setCadenceFilter(e.target.value)}>
            <option value="all">All Cadences</option>
            <option value="weekly">Weekly</option>
            <option value="biweekly">Biweekly</option>
            <option value="twice_monthly">Twice Monthly</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="semiannual">Semiannual</option>
            <option value="annual">Annual</option>
          </select>
          <select value={modelFilter} onChange={(e) => setModelFilter(e.target.value)}>
            <option value="all">Fixed &amp; Variable</option>
            <option value="fixed">Fixed Only</option>
            <option value="variable">Variable Only</option>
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
            <option value="annual">Sort: Annual Cost</option>
            <option value="amount">Sort: Charge Amount</option>
            <option value="next_date">Sort: Next Date</option>
            <option value="confidence">Sort: Confidence</option>
            <option value="name">Sort: Name</option>
          </select>
          <label className="row" style={{ fontSize: 12.5, color: 'var(--muted)', cursor: 'pointer' }}>
            <input type="checkbox" checked={taxOnly} onChange={(e) => setTaxOnly(e.target.checked)} />
            Tax only
          </label>
        </div>

        <div className="summary-strip">
          <div>
            Showing <strong className="num">{filtered.length}</strong> series
          </div>
          <div className="row" style={{ gap: 18 }}>
            <span>
              Filtered Monthly: <strong className="num" style={{ color: '#fff' }}>{fmtMoney(filteredTotals.monthly)}</strong>
            </span>
            <span>
              Filtered Annualized: <strong className="num" style={{ color: 'var(--accent)' }}>{fmtMoney(filteredTotals.annual)}</strong>
            </span>
          </div>
        </div>

        {selectedBulk.size > 0 && (
          <div className="toolbar">
            <span className="badge info">{selectedBulk.size} selected</span>
            <button className="btn sm danger" onClick={bulkDismiss}>Bulk Dismiss</button>
            {selectedBulk.size === 2 && (
              <button className="btn sm primary" onClick={bulkMerge}>Merge Selected (2)</button>
            )}
            <button className="btn sm ghost" onClick={() => setSelectedBulk(new Set())}>Clear</button>
          </div>
        )}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 32 }}></th>
                <th>Series</th>
                <th>Account</th>
                <th>Cadence</th>
                <th>Charge</th>
                <th>Annualized</th>
                <th>Next / Cancel-By</th>
                <th>Status</th>
                <th style={{ textAlign: 'right' }}>What-If</th>
              </tr>
            </thead>
            <tbody>
              {pagedRows.map((r) => {
                const isOff = whatIfOff.has(r.id);
                const ann = annualizeAmount(r.expected_amount, r.cadence_days);
                return (
                  <tr
                    key={r.id}
                    className="clickable"
                    style={isOff ? { opacity: 0.42 } : undefined}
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
                      <div className="merchant-cell">
                        <MerchantAvatar name={r.display_name} />
                        <div style={{ minWidth: 0 }}>
                          <strong style={{ display: 'block', fontSize: 13.5 }}>{r.display_name}</strong>
                          <div className="row" style={{ marginTop: 2, gap: 4 }}>
                            {r.owner_tag && <span className="badge info">{r.owner_tag}</span>}
                            {r.tax_relevant && <span className="badge purple">Tax</span>}
                            {r.amount_model === 'variable' && <span className="badge">Variable</span>}
                            {r.seasonal_note && <span className="badge warn">{r.seasonal_note}</span>}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="muted">{r.account_name}</td>
                    <td>
                      <span className="badge">{r.cadence.replace(/_/g, ' ')}</span>
                    </td>
                    <td className="num">
                      <strong>{fmtMoney(r.expected_amount)}</strong>
                      {r.amount_model === 'variable' && (
                        <div className="muted" style={{ fontSize: 11 }}>
                          {fmtMoney(r.amount_min)}–{fmtMoney(r.amount_max)}
                        </div>
                      )}
                    </td>
                    <td className="num muted">{fmtMoney(ann)}/yr</td>
                    <td className="num" style={{ fontSize: 12.5 }}>
                      <div>{r.next_expected_date}</div>
                      <div className="muted" style={{ fontSize: 11 }}>by {r.cancel_by_date}</div>
                    </td>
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
                      <div className="progress-track" style={{ width: 60, marginTop: 5 }} title={`Confidence ${Math.round(r.confidence * 100)}%`}>
                        <div
                          className={`progress-fill ${r.confidence >= 0.75 ? 'ok' : r.confidence >= 0.5 ? '' : 'warn'}`}
                          style={{ width: `${Math.round(r.confidence * 100)}%` }}
                        />
                      </div>
                    </td>
                    <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                      <button
                        className={`btn sm ${isOff ? 'primary' : ''}`}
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

        {totalPages > 1 && (
          <div className="pagination">
            <span>
              Page <strong className="num">{page}</strong> of <strong className="num">{totalPages}</strong> ({filtered.length} total)
            </span>
            <div className="row">
              <button className="btn sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </button>
              <button className="btn sm" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                Next
              </button>
            </div>
          </div>
        )}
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
  const [loadingPacket, setLoadingPacket] = useState(false);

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

  if (!detail) return <div className="card muted">Loading series detail…</div>;

  const s = detail.series;
  const chartTxs = [...detail.evidence_transactions].reverse();
  const maxAmt = Math.max(1, ...chartTxs.map((t) => Math.abs(t.amount)));
  const medianY = 124 - (s.amount_median / maxAmt) * 98;
  const annualCost = annualizeAmount(s.expected_amount, s.cadence_days);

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
    setLoadingPacket(true);
    try {
      const res = await apiPost<{ packet: typeof packet }>(`/api/series/${encodeURIComponent(id)}/action-packet`);
      setPacket(res.packet);
    } finally {
      setLoadingPacket(false);
    }
  };

  const runDecode = async () => {
    const raw = detail.evidence_transactions[0]?.merchant_raw || s.display_name;
    const res = await apiPost<{ decoded: typeof decoded }>('/api/decode-descriptor', { descriptor: raw });
    setDecoded(res.decoded);
  };

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="btn sm" onClick={onBack}>
          <IconArrowLeft size={14} /> Back to Series
        </button>
        <div className="row">
          <button className="btn sm" onClick={markUsed}>Mark Used Today</button>
          <button className="btn sm" onClick={runDecode}>Decode Descriptor</button>
          <button className="btn sm primary" onClick={fetchActionPacket} disabled={loadingPacket}>
            <IconSparkles size={14} /> {loadingPacket ? 'Generating…' : 'Action Packet'}
          </button>
        </div>
      </div>

      {/* Hero Series Card */}
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div className="merchant-cell" style={{ gap: 14 }}>
            <MerchantAvatar name={s.display_name} />
            <div>
              <div className="row" style={{ gap: 8 }}>
                <h1 className="page-title" style={{ fontSize: 22 }}>{s.display_name}</h1>
                <span className="badge info">{s.cadence.replace(/_/g, ' ')}</span>
                {s.owner_tag && <span className="badge purple">{s.owner_tag}</span>}
                {s.tax_relevant && <span className="badge warn">Tax-Relevant</span>}
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {detail.account?.name || s.account_id} · {s.confidence_reason}
              </div>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div className="kpi-value num" style={{ margin: 0 }}>{fmtMoney(s.expected_amount)}</div>
            <div className="muted num" style={{ fontSize: 12.5 }}>
              {fmtMoney(annualCost)}/yr · Next {s.next_expected_date} · Cancel-by {s.cancel_by_date}
            </div>
          </div>
        </div>
        {decoded && (
          <div className="banner info" style={{ marginTop: 14, marginBottom: 0 }}>
            <span>
              <strong>Descriptor Decoder ({decoded.source}):</strong> {decoded.decoded_name} ({decoded.category},{' '}
              {Math.round(decoded.confidence * 100)}% confidence)
            </span>
          </div>
        )}
      </div>

      {packet && (
        <div className="card" style={{ borderColor: 'rgba(56, 189, 248, 0.45)' }}>
          <div className="card-header">
            <h3>On-Demand Action Packet</h3>
            <span className="badge info">{packet.source} · cached 30d</span>
          </div>
          {packet.cancel_url && (
            <p style={{ marginTop: 0 }}>
              Subscription portal:{' '}
              <a href={packet.cancel_url} target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>
                {packet.cancel_url}
              </a>
            </p>
          )}
          <ol style={{ paddingLeft: 18, margin: '8px 0 12px' }}>
            {packet.cancel_steps.map((step, i) => (
              <li key={i} style={{ marginBottom: 4 }}>{step}</li>
            ))}
          </ol>
          <p style={{ margin: '8px 0' }}><strong>Retention Script:</strong> {packet.retention_script}</p>
          <p style={{ margin: '8px 0' }}><strong>Expected Save Offer:</strong> {packet.expected_save_offer}</p>
          <div className="muted" style={{ fontSize: 12 }}>{packet.disclaimer}</div>
        </div>
      )}

      <div className="grid-2">
        {/* Upgraded SVG Amount History Chart */}
        <div className="card">
          <div className="card-header">
            <h3>Amount History</h3>
            <span className="muted num" style={{ fontSize: 12 }}>
              Median {fmtMoney(s.amount_median)}
            </span>
          </div>
          {chartTxs.length === 0 ? (
            <div className="muted">No posted evidence transactions yet.</div>
          ) : (
            <svg viewBox="0 0 460 156" style={{ width: '100%', height: 156, display: 'block' }}>
              <line x1="48" y1="26" x2="448" y2="26" stroke="rgba(148,163,184,0.12)" />
              <line x1="48" y1="75" x2="448" y2="75" stroke="rgba(148,163,184,0.12)" />
              <line x1="48" y1="124" x2="448" y2="124" stroke="rgba(148,163,184,0.22)" />
              <text x="42" y="29" textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
                ${Math.round(maxAmt)}
              </text>
              <text x="42" y="78" textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
                ${Math.round(maxAmt / 2)}
              </text>
              <text x="42" y="127" textAnchor="end" fill="#64748b" fontSize="10" fontFamily="JetBrains Mono, monospace">
                $0
              </text>
              {/* Dashed median line */}
              <line x1="48" y1={medianY} x2="448" y2={medianY} stroke="#f59e0b" strokeDasharray="4 4" opacity="0.7" />
              {chartTxs.map((t, idx) => {
                const slot = 392 / Math.max(1, chartTxs.length);
                const barW = Math.min(26, Math.max(6, slot - 5));
                const x = 52 + idx * slot + (slot - barW) / 2;
                const h = Math.max(4, (Math.abs(t.amount) / maxAmt) * 98);
                const y = 124 - h;
                return (
                  <g key={t.id}>
                    <rect x={x} y={y} width={barW} height={h} rx="4" fill="#38bdf8" opacity="0.88" />
                    {(idx === 0 || idx === chartTxs.length - 1 || idx === Math.floor(chartTxs.length / 2)) && (
                      <text
                        x={x + barW / 2}
                        y={142}
                        textAnchor="middle"
                        fill="#64748b"
                        fontSize="10"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {t.date.slice(2, 7)}
                      </text>
                    )}
                    <title>{`${t.date}: $${Math.abs(t.amount).toFixed(2)}`}</title>
                  </g>
                );
              })}
            </svg>
          )}
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            Observed range: <strong className="num">{fmtMoney(s.amount_min)} – {fmtMoney(s.amount_max)}</strong>
            {s.last_used_at ? ` · Last used ${s.last_used_at.slice(0, 10)}` : ''}
          </div>
        </div>

        {/* Corrections & Renewal Decision */}
        <div className="card">
          <div className="card-header">
            <h3>Permanent Corrections &amp; Renewal Decision</h3>
          </div>
          <div className="stack-sm">
            <div className="row">
              <input value={rename} onChange={(e) => setRename(e.target.value)} style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => apply('rename', { display_name: rename })}>Rename</button>
            </div>
            <div className="row">
              <select value={owner} onChange={(e) => setOwner(e.target.value)} style={{ flex: 1 }}>
                <option value="">Owner: Unassigned</option>
                <option value="Primary">Primary</option>
                <option value="Partner">Partner</option>
                <option value="Shared">Shared</option>
                <option value="Household">Household</option>
              </select>
              <button className="btn sm" onClick={() => apply('owner', { owner_tag: owner || null })}>Save Owner</button>
              <button className={`btn sm ${s.tax_relevant ? 'primary' : ''}`} onClick={() => apply('tax', { tax_relevant: !s.tax_relevant })}>
                {s.tax_relevant ? 'Tax ✓' : 'Tax Flag'}
              </button>
            </div>
            <div className="row">
              <input placeholder="Notes..." value={notes} onChange={(e) => setNotes(e.target.value)} style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => apply('notes', { notes })}>Save Note</button>
            </div>
            <div className="row" style={{ marginTop: 4 }}>
              <button className="btn sm primary" onClick={() => apply('confirm')}>Confirm Active</button>
              <button className="btn sm" onClick={() => apply('cancel')}>Mark Cancelled</button>
              <button className="btn sm danger" onClick={() => apply('dismiss')}>Dismiss Forever</button>
            </div>
            <div style={{ borderTop: '1px solid var(--border)', margin: '8px 0 4px', paddingTop: 10 }}>
              <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>Renewal Decision Log</div>
              <div className="row">
                <input
                  placeholder="Decision rationale..."
                  value={decisionReason}
                  onChange={(e) => setDecisionReason(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button className="btn sm" onClick={() => recordDecision('keep')}>Keep</button>
                <button className="btn sm danger" onClick={() => recordDecision('cancel')}>Cancel</button>
              </div>
              {detail.decisions.length > 0 && (
                <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
                  Latest: <strong style={{ color: 'var(--text)' }}>{detail.decisions[0].decision.toUpperCase()}</strong> ({detail.decisions[0].created_at.slice(0, 10)})
                  {detail.decisions[0].reason ? ` — ${detail.decisions[0].reason}` : ''}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Evidence Transactions */}
      <div className="card">
        <div className="card-header">
          <h3>Evidence Transactions ({detail.evidence_transactions.length})</h3>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Raw Merchant</th>
                <th>Category</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {detail.evidence_transactions.map((t) => (
                <tr key={t.id}>
                  <td className="num">{t.date}</td>
                  <td>{t.merchant_raw}</td>
                  <td className="muted">{t.category || '—'}</td>
                  <td className="num" style={{ textAlign: 'right', fontWeight: 600 }}>{fmtMoney(Math.abs(t.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
