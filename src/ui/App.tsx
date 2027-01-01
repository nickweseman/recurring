import React, { useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';
import { DashboardData, DashboardView } from './views/DashboardView';
import { SeriesView } from './views/SeriesView';
import { ForecastView } from './views/ForecastView';
import { FindingsView, ReviewQueueView } from './views/FindingsAndReviewViews';
import { AccountsView, InsightsView, SettingsView } from './views/InsightsAndOpsViews';
import {
  IconAccounts,
  IconDashboard,
  IconFindings,
  IconForecast,
  IconInsights,
  IconReview,
  IconSeries,
  IconSettings,
} from './components/Icons';

type Tab = 'dashboard' | 'series' | 'forecast' | 'findings' | 'review' | 'insights' | 'accounts' | 'settings';

interface NavItem {
  key: Tab;
  label: string;
  section: 'core' | 'ops';
  icon: React.ReactNode;
  badge?: number;
  badgeTone?: 'warn' | 'info';
}

export function App() {
  const [tab, setTab] = useState<Tab>('dashboard');
  const [selectedSeriesId, setSelectedSeriesId] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);

  const loadDashboard = async () => {
    try {
      const d = await apiGet<DashboardData>('/api/dashboard');
      setDashboard(d);
    } catch {
      // ignore initial offline error
    }
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const openSeries = (id: string) => {
    setSelectedSeriesId(id);
    setTab('series');
  };

  const seedDemo = async () => {
    await apiPost('/api/demo/seed');
    await loadDashboard();
  };

  const monarchSync = dashboard?.sync_state?.find((s) => s.source === 'monarch');
  const degradedSync = dashboard?.sync_state?.find((s) => s.status === 'degraded');

  const navItems: NavItem[] = [
    { key: 'dashboard', label: 'Dashboard', section: 'core', icon: <IconDashboard /> },
    { key: 'series', label: 'Series', section: 'core', icon: <IconSeries />, badge: dashboard?.active_series_count, badgeTone: 'info' },
    { key: 'forecast', label: 'Forecast', section: 'core', icon: <IconForecast /> },
    { key: 'findings', label: 'Findings', section: 'core', icon: <IconFindings />, badge: dashboard?.open_findings_count, badgeTone: 'warn' },
    { key: 'review', label: 'Review Queue', section: 'core', icon: <IconReview />, badge: dashboard?.review_queue_count, badgeTone: 'info' },
    { key: 'insights', label: 'Insights', section: 'core', icon: <IconInsights /> },
    { key: 'accounts', label: 'Accounts & Sync', section: 'ops', icon: <IconAccounts /> },
    { key: 'settings', label: 'Settings', section: 'ops', icon: <IconSettings /> },
  ];

  const handleNav = (key: Tab) => {
    setTab(key);
    if (key !== 'series') setSelectedSeriesId(null);
  };

  const renderNavBtn = (item: NavItem, compact = false) => (
    <button
      key={item.key}
      className={`nav-btn ${tab === item.key ? 'active' : ''}`}
      onClick={() => handleNav(item.key)}
    >
      <span className="nav-btn-left">
        {item.icon}
        <span>{compact && item.key === 'accounts' ? 'Accounts' : compact && item.key === 'review' ? 'Review' : item.label}</span>
      </span>
      {typeof item.badge === 'number' && item.badge > 0 && (
        <span className={`badge ${item.badgeTone || 'info'}`}>{item.badge}</span>
      )}
    </button>
  );

  return (
    <div className="app-shell">
      {/* Desktop Sidebar */}
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">RA</div>
          <div>
            <div className="brand-title">Recurring Auditor</div>
            <div className="brand-sub">Series-Level Cash Flow</div>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Main navigation">
          <div className="nav-section-label">Audit</div>
          {navItems.filter((i) => i.section === 'core').map((i) => renderNavBtn(i))}
          <div className="nav-section-label">System</div>
          {navItems.filter((i) => i.section === 'ops').map((i) => renderNavBtn(i))}
        </nav>

        <div className="sidebar-footer">
          <div className="sync-pill">
            <span
              className={`status-dot ${
                monarchSync?.status === 'ok' ? '' : monarchSync?.status === 'degraded' ? 'warn' : 'muted'
              }`}
            />
            <span>
              {monarchSync?.status === 'ok'
                ? `Synced · ${dashboard?.total_accounts_count ?? 0} accts`
                : monarchSync?.status === 'degraded'
                  ? 'Sync degraded'
                  : 'Awaiting sync'}
            </span>
          </div>
          {monarchSync?.last_success_at && (
            <div className="muted num" style={{ fontSize: 11 }}>
              Last: {monarchSync.last_success_at.slice(0, 10)}
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="mobile-header">
        <div className="mobile-header-top">
          <div className="row" style={{ gap: 9 }}>
            <div className="brand-mark" style={{ width: 26, height: 26, fontSize: 12, borderRadius: 8 }}>RA</div>
            <strong style={{ fontSize: 15, letterSpacing: '-0.02em' }}>Recurring Auditor</strong>
          </div>
          <div className="sync-pill" style={{ fontSize: 11.5 }}>
            <span className={`status-dot ${monarchSync?.status === 'ok' ? '' : monarchSync?.status === 'degraded' ? 'warn' : 'muted'}`} />
            <span>{monarchSync?.status === 'ok' ? 'Synced' : monarchSync?.status || 'Idle'}</span>
          </div>
        </div>
        <nav className="mobile-nav" aria-label="Mobile navigation">
          {navItems.map((i) => renderNavBtn(i, true))}
        </nav>
      </header>

      {/* Main Content */}
      <div className="workspace">
        <main className="main">
          {degradedSync && (
            <div className="banner">
              <span>
                <strong>Sync degraded ({degradedSync.source}):</strong> {degradedSync.last_error || 'Upstream unreachable.'} Showing cached data; stale accounts will never trigger false overdue alerts.
              </span>
              <button className="btn sm" onClick={() => handleNav('accounts')}>Inspect Sync</button>
            </div>
          )}

          {tab === 'dashboard' && (
            <DashboardView
              data={dashboard}
              onOpenSeries={openSeries}
              onGoTab={(t) => handleNav(t as Tab)}
              onSeedDemo={seedDemo}
            />
          )}
          {tab === 'series' && (
            <SeriesView
              selectedId={selectedSeriesId}
              onSelect={setSelectedSeriesId}
              onRefreshDashboard={loadDashboard}
            />
          )}
          {tab === 'forecast' && <ForecastView onOpenSeries={openSeries} />}
          {tab === 'findings' && <FindingsView onOpenSeries={openSeries} onChanged={loadDashboard} />}
          {tab === 'review' && <ReviewQueueView onOpenSeries={openSeries} onChanged={loadDashboard} />}
          {tab === 'insights' && <InsightsView onOpenSeries={openSeries} />}
          {tab === 'accounts' && <AccountsView onSynced={loadDashboard} />}
          {tab === 'settings' && <SettingsView />}
        </main>

        <footer className="build-footer">
          <span>
            {dashboard?.latest_backtest
              ? `Backtest (${dashboard.latest_backtest.as_of_date}, ${dashboard.latest_backtest.horizon_days}d): Precision ${dashboard.latest_backtest.precision}% · Recall ${dashboard.latest_backtest.recall}% · F1 ${dashboard.latest_backtest.f1}%`
              : 'Backtest: awaiting history'}
          </span>
          <span className="num">Build {__BUILD_SHA__}</span>
        </footer>
      </div>
    </div>
  );
}
