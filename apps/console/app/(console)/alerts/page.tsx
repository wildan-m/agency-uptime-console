import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertPill, SeverityTag } from '@/components/Pills';
import { api } from '@/lib/api';
import { dateTime, duration, minutes } from '@/lib/format';
import type { ActiveAlert, AlertEvent, Me, RulesResponse } from '@/lib/types';

export const metadata: Metadata = { title: 'Alerts' };

const TABS = [
  { key: 'active', label: 'Active' },
  { key: 'rules', label: 'Rules' },
  { key: 'history', label: 'History' },
] as const;

/** Confirmation shown after a rule form redirects back to the list. */
const SAVED: Record<string, string> = {
  created: 'Rule created. It is evaluated from the next minute.',
  updated: 'Rule saved. The change applies from the next evaluation.',
  deleted: 'Rule deleted.',
};

export default async function AlertsPage({ searchParams }: { searchParams: Promise<{ tab?: string; saved?: string }> }) {
  const { tab: rawTab, saved } = await searchParams;
  const tab = TABS.some((t) => t.key === rawTab) ? rawTab! : 'active';
  const me = await api<Me>('/v1/me');
  const canEdit = me.user.role !== 'viewer';
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Alerts</h1>
          <p className="muted">Rules are evaluated every minute. Each alert moves from OK to pending to firing to resolved, with one notification per episode.</p>
        </div>
        {canEdit ? (
          <Link className="button primary" href="/alerts/rules/new">
            New rule
          </Link>
        ) : null}
      </header>
      {saved && saved in SAVED ? <p className="notice page-notice">{SAVED[saved]}</p> : null}
      <div className="tabs">
        {TABS.map((t) => (
          <Link key={t.key} href={`/alerts?tab=${t.key}`} className={t.key === tab ? 'tab active' : 'tab'}>
            {t.label}
          </Link>
        ))}
      </div>
      {tab === 'active' ? <Active tz={me.tenant.timezone} /> : null}
      {tab === 'rules' ? <Rules canEdit={canEdit} /> : null}
      {tab === 'history' ? <History tz={me.tenant.timezone} /> : null}
    </>
  );
}

async function Active({ tz }: { tz: string }) {
  const { alerts } = await api<{ alerts: ActiveAlert[] }>('/v1/alerts/active');
  if (alerts.length === 0) return <div className="card empty">Nothing is firing or pending right now.</div>;
  return (
    <section className="card table-card">
      <table className="table">
        <thead>
          <tr>
            <th>State</th>
            <th>Rule</th>
            <th>Check</th>
            <th>Current value</th>
            <th>Since</th>
          </tr>
        </thead>
        <tbody>
          {alerts.map((a) => (
            <tr key={`${a.ruleId}-${a.checkId}`}>
              <td>
                <AlertPill state={a.state} /> <SeverityTag severity={a.severity} />
              </td>
              <td>
                <Link href={`/alerts/rules/${a.ruleId}`} className="strong-link">
                  {a.ruleName}
                </Link>
                <div className="muted small">{a.description}</div>
              </td>
              <td>
                <Link href={`/checks/${a.checkId}?range=6h`}>{a.checkName}</Link>
              </td>
              <td>{a.valueText}</td>
              <td>
                {dateTime(a.since, tz)}
                <div className="muted small">for {duration(a.since)}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

async function Rules({ canEdit }: { canEdit: boolean }) {
  const data = await api<RulesResponse>('/v1/alerts/rules');
  const channelName = new Map(data.channels.map((c) => [c.channelId, `${c.type === 'slack' ? 'Slack' : 'Email'}: ${c.name}`]));
  return (
    <section className="card table-card">
      {!canEdit ? <p className="notice pad">Your role can view rules but not change them.</p> : null}
      <table className="table">
        <thead>
          <tr>
            <th>Rule</th>
            <th>Applies to</th>
            <th>Pending / cooldown</th>
            <th>Notifies</th>
            <th>Now</th>
          </tr>
        </thead>
        <tbody>
          {data.rules.map((r) => (
            <tr key={r.ruleId} className={r.enabled ? '' : 'disabled-row'}>
              <td>
                <Link href={`/alerts/rules/${r.ruleId}`} className="strong-link">
                  {r.name}
                </Link>{' '}
                <SeverityTag severity={r.severity} />
                <div className="muted small">{r.description}</div>
              </td>
              <td>{r.checkName}</td>
              <td>
                {minutes(r.forMinutes)} / {minutes(r.cooldownMinutes)}
              </td>
              <td className="small">
                {r.channelIds.map((id) => (
                  <div key={id}>{channelName.get(id) ?? id}</div>
                ))}
              </td>
              <td>
                {!r.enabled ? <span className="muted">disabled</span> : r.firing ? <span className="pill alert-firing">{r.firing} firing</span> : r.pending ? <span className="pill alert-pending">{r.pending} pending</span> : <span className="pill alert-ok">OK</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

async function History({ tz }: { tz: string }) {
  const { events } = await api<{ events: AlertEvent[] }>('/v1/alerts/events?limit=200');
  return (
    <section className="card table-card">
      <table className="table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Rule</th>
            <th>Check</th>
            <th>Transition</th>
            <th>Notification</th>
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={`${e.atMs}-${e.ruleId}-${e.checkId}`}>
              <td className="mono nowrap">{dateTime(e.atMs, tz)}</td>
              <td>
                {e.ruleName} <SeverityTag severity={e.severity} />
              </td>
              <td>
                <Link href={`/checks/${e.checkId}`}>{e.checkName}</Link>
              </td>
              <td className="nowrap">
                <AlertPill state={e.from} /> → <AlertPill state={e.to} />
              </td>
              <td className="small">
                {e.suppressed ? (
                  <span className="muted">Held back: {e.notify === 'firing' ? 'inside cooldown' : 'firing message was not sent'}</span>
                ) : e.deliveredTo.length ? (
                  <span>Sent to {e.deliveredTo.join(', ')}</span>
                ) : (
                  <span className="muted">–</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
