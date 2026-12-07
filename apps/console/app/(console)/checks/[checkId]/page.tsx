import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertPill, SeverityTag, StatusPill } from '@/components/Pills';
import { RangePicker } from '@/components/RangePicker';
import { SeriesChart } from '@/components/SeriesChart';
import { api } from '@/lib/api';
import { ago, dateTime, ms, pct, RANGE_LABELS, timeOnly } from '@/lib/format';
import type { AlertEvent, CheckDetail, Me, RangeKey, Series } from '@/lib/types';

export const metadata: Metadata = { title: 'Check' };

const SOURCE: Record<Series['source'], string> = {
  'minute-rollups': '1-minute rollups in DynamoDB',
  'hour-rollups': '1-hour rollups in DynamoDB',
  archive: 'S3 archive through Athena',
};

/** The local runner answers archive queries with DuckDB over Parquet files, so the label says so. */
function sourceLabel(series: Series): string {
  return series.archiveEngine === 'duckdb' ? 'Parquet archive through DuckDB' : SOURCE[series.source];
}

export default async function CheckPage({ params, searchParams }: { params: Promise<{ checkId: string }>; searchParams: Promise<{ range?: string }> }) {
  const { checkId } = await params;
  const { range: rawRange } = await searchParams;
  const range = (rawRange && rawRange in RANGE_LABELS ? rawRange : '24h') as RangeKey;
  const id = encodeURIComponent(checkId);
  const [me, detail, series, history] = await Promise.all([
    api<Me>('/v1/me'),
    api<CheckDetail>(`/v1/checks/${id}`),
    api<Series>(`/v1/checks/${id}/series?range=${range}`),
    api<{ events: AlertEvent[] }>(`/v1/alerts/events?checkId=${id}&limit=12`),
  ]);
  const tz = me.tenant.timezone;
  const { check, status } = detail;
  const shortTicks = range === '1h' || range === '6h' || range === '24h';

  return (
    <>
      <div className="crumbs">
        <Link href="/overview">Overview</Link> / {detail.site?.name ?? check.siteId}
      </div>
      <header className="page-head">
        <div>
          <h1>
            {check.name} <StatusPill status={detail.current} />
          </h1>
          <p className="muted mono">
            {check.method} {check.url} · expects {check.expectedStatus} · budget {check.latencyBudgetMs} ms · timeout {check.timeoutMs / 1000} s
          </p>
        </div>
        <div className="head-facts">
          <div>
            <div className="fact-label">Last probe</div>
            <div>{status ? `${ms(status.lastLatencyMs)} · ${ago(status.lastCheckedAt)}` : '–'}</div>
          </div>
          <div>
            <div className="fact-label">TLS certificate</div>
            <div className={status?.tlsDaysLeft !== null && (status?.tlsDaysLeft ?? 99) < 14 ? 'warn-text' : ''}>
              {status?.tlsDaysLeft === null || !status ? '–' : `${status.tlsDaysLeft} days left`}
            </div>
          </div>
        </div>
      </header>

      <section className="card">
        <div className="card-head">
          <RangePicker base={`/checks/${checkId}`} current={range} />
          <div className="series-summary">
            <span>
              <strong>{pct(series.summary.availability, 3)}</strong> available
            </span>
            <span>
              <strong>{series.summary.failures}</strong> failed of {series.summary.probes.toLocaleString('en-GB')} probes
            </span>
            <span className="muted">
              {series.points.length} points of {Math.round(series.bucketMs / 60000)} min from {sourceLabel(series)}
            </span>
          </div>
        </div>
        <SeriesChart points={series.points} bucketMs={series.bucketMs} fromMs={series.fromMs} toMs={series.toMs} budgetMs={series.latencyBudgetMs} timeZone={tz} shortTicks={shortTicks} />
      </section>

      <div className="two-col">
        <section className="card table-card">
          <h2>Probe regions</h2>
          <table className="table">
            <thead>
              <tr>
                <th>Region</th>
                <th>Result</th>
                <th className="num">Latency</th>
                <th>When</th>
              </tr>
            </thead>
            <tbody>
              {detail.regions.map((r) => (
                <tr key={r.region}>
                  <td className="mono">{r.region}</td>
                  <td>{r.ok === null ? '–' : r.ok ? <span className="ok-text">{r.statusCode} OK</span> : <span className="bad-text">{r.error}</span>}</td>
                  <td className="num">{ms(r.latencyMs)}</td>
                  <td className="muted">{r.lastAtMs ? timeOnly(r.lastAtMs, tz) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card table-card">
          <h2>Alert rules on this check</h2>
          <table className="table">
            <tbody>
              {detail.alerts.map((a) => (
                <tr key={a.ruleId}>
                  <td>
                    <Link href={`/alerts/rules/${a.ruleId}`} className="strong-link">
                      {a.ruleName}
                    </Link>
                    <div className="muted small">{a.description}</div>
                  </td>
                  <td>
                    <SeverityTag severity={a.severity} />
                  </td>
                  <td>
                    <AlertPill state={a.state} />
                    {a.valueText ? <div className="muted small">{a.valueText}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      <div className="two-col">
        <section className="card table-card">
          <h2>Latest probe results</h2>
          <table className="table compact">
            <thead>
              <tr>
                <th>Time</th>
                <th>Region</th>
                <th>Result</th>
                <th className="num">Latency</th>
              </tr>
            </thead>
            <tbody>
              {detail.recent.slice(0, 15).map((r) => (
                <tr key={`${r.atMs}-${r.region}`}>
                  <td className="mono">{timeOnly(r.atMs, tz)}</td>
                  <td className="mono">{r.region}</td>
                  <td>{r.ok ? <span className="ok-text">{r.statusCode}</span> : <span className="bad-text">{r.error}</span>}</td>
                  <td className="num">{ms(r.latencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card table-card">
          <h2>Alert history</h2>
          {history.events.length === 0 ? <p className="muted pad">No alerts on this check in the last 180 days.</p> : null}
          <table className="table compact">
            <tbody>
              {history.events.map((e) => (
                <tr key={`${e.atMs}-${e.ruleId}`}>
                  <td className="mono nowrap">{dateTime(e.atMs, tz)}</td>
                  <td>{e.ruleName}</td>
                  <td className="nowrap">
                    <AlertPill state={e.from} /> → <AlertPill state={e.to} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </>
  );
}
