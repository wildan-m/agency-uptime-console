import type { Metadata } from 'next';
import Link from 'next/link';
import { StatusPill } from '@/components/Pills';
import { Sparkline } from '@/components/Sparkline';
import { api } from '@/lib/api';
import { ago, ms, pct } from '@/lib/format';
import type { Overview } from '@/lib/types';

export const metadata: Metadata = { title: 'Overview' };

export default async function OverviewPage() {
  const data = await api<Overview>('/v1/overview');
  const { totals } = data;
  const now = Date.parse(data.generatedAt);
  const sites = [...new Set(data.checks.map((c) => c.siteName))];
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="muted">
            {data.tenant.name} · {totals.checks} checks probed every minute from up to 3 regions
          </p>
        </div>
      </header>

      <section className="kpis">
        <div className="kpi">
          <div className="kpi-label">Up now</div>
          <div className="kpi-value up">
            {totals.up}
            <span className="kpi-of">/ {totals.checks}</span>
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Degraded or down</div>
          <div className={totals.degraded + totals.down > 0 ? 'kpi-value warn' : 'kpi-value'}>{totals.degraded + totals.down}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Firing alerts</div>
          <div className={totals.firingAlerts > 0 ? 'kpi-value bad' : 'kpi-value'}>
            <Link href="/alerts">{totals.firingAlerts}</Link>
            {totals.pendingAlerts ? <span className="kpi-of"> + {totals.pendingAlerts} pending</span> : null}
          </div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Availability, 7 days</div>
          <div className="kpi-value">{pct(totals.availability7d, 3)}</div>
        </div>
      </section>

      {sites.map((site) => (
        <section key={site} className="card table-card">
          <h2>{site}</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Check</th>
                <th>Status</th>
                <th>Last probe</th>
                <th className="num">p95, 24 h</th>
                <th className="num">24 h</th>
                <th className="num">7 days</th>
                <th>p95 trend, 24 h</th>
                <th className="num">TLS</th>
                <th>Alerts</th>
              </tr>
            </thead>
            <tbody>
              {data.checks
                .filter((c) => c.siteName === site)
                .map((c) => (
                  <tr key={c.checkId}>
                    <td>
                      <Link href={`/checks/${c.checkId}`} className="strong-link">
                        {c.name}
                      </Link>
                      <div className="muted small mono">{c.url}</div>
                    </td>
                    <td>
                      <StatusPill status={c.current} />
                    </td>
                    <td>
                      <div>{ms(c.lastLatencyMs)}</div>
                      <div className="muted small">{ago(c.lastCheckedAt, now)}</div>
                    </td>
                    <td className={c.p95_24h !== null && c.p95_24h > c.latencyBudgetMs ? 'num warn-text' : 'num'}>{ms(c.p95_24h)}</td>
                    <td className="num">{pct(c.availability24h)}</td>
                    <td className="num">{pct(c.availability7d)}</td>
                    <td>
                      <Sparkline points={c.sparkline} budget={c.latencyBudgetMs} />
                    </td>
                    <td className={c.tlsDaysLeft !== null && c.tlsDaysLeft < 14 ? 'num warn-text' : 'num'}>{c.tlsDaysLeft === null ? '–' : `${c.tlsDaysLeft} d`}</td>
                    <td>{c.firingAlerts ? <span className="pill alert-firing">{c.firingAlerts} firing</span> : <span className="muted">–</span>}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      ))}
    </>
  );
}
