import React, { useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';
import { DashboardData, DashboardView } from './views/DashboardView';
import { SeriesView } from './views/SeriesView';
import { ForecastView } from './views/ForecastView';
import { FindingsView, ReviewQueueView } from './views/FindingsAndReviewViews';
import { AccountsView, InsightsView, SettingsView } from './views/InsightsAndOpsViews';

type Tab = 'dashboard' | 'series' | 'forecast' | 'findings' | 'review' | 'insights' | 'accounts' | 'settings';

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

  const degradedSync = dashboard?.sync_state?.find((s) => s.status === 'degraded');

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <span>Recurring Auditor</span>
        </div>
        <nav className="nav">
          {(
            [
              ['dashboard', 'Dashboard'],
              ['series', 'Series'],
              ['forecast', 'Forecast'],
              ['findings', 'Findings', dashboard?.open_findings_count],
              ['review', 'Review', dashboard?.review_queue_count],
              ['insights', 'Insights'],
              ['accounts', 'Accounts'],
              ['settings', 'Settings'],
            ] as Array<[Tab, string, number?]>
          ).map(([key, label, count]) => (
            <button
              key={key}
              className={tab === key ? 'active' : ''}
              onClick={() => {
                setTab(key);
                if (key !== 'series') setSelectedSeriesId(null);
              }}
            >
              {label}
              {typeof count === 'number' && count > 0 && (
                <span className={`badge ${key === 'findings' ? 'warn' : 'info'}`}>{count}</span>
              )}
            </button>
          ))}
        </nav>
      </header>

      <main className="main">
        {degradedSync && (
          <div className="banner">
            <span>
              <strong>Sync degraded ({degradedSync.source}):</strong> {degradedSync.last_error || 'Upstream unreachable.'} Showing cached data; stale accounts will never trigger false overdue alerts.
            </span>
          </div>
        )}

        {tab === 'dashboard' && (
          <DashboardView
            data={dashboard}
            onOpenSeries={openSeries}
            onGoTab={(t) => setTab(t as Tab)}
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
  );
}
