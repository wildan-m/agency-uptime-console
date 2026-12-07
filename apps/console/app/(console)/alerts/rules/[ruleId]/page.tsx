import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertPill } from '@/components/Pills';
import { RuleForm } from '@/components/RuleForm';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { ActiveAlert, Channel, Me, Rule } from '@/lib/types';

export const metadata: Metadata = { title: 'Alert rule' };

interface RuleResponse {
  rule: Rule;
  states: ActiveAlert[];
  checks: Array<{ checkId: string; name: string }>;
  channels: Channel[];
}

export default async function RulePage({ params }: { params: Promise<{ ruleId: string }> }) {
  const { ruleId } = await params;
  const [me, data] = await Promise.all([api<Me>('/v1/me'), api<RuleResponse>(`/v1/alerts/rules/${encodeURIComponent(ruleId)}`)]);
  const { rule } = data;
  const tz = me.tenant.timezone;
  return (
    <>
      <div className="crumbs">
        <Link href="/alerts?tab=rules">Alerts</Link> / {rule.name}
      </div>
      <header className="page-head">
        <div>
          <h1>{rule.name}</h1>
          <p className="muted">
            {rule.description} · last changed {dateTime(rule.updatedAt, tz)} by {rule.updatedBy}
          </p>
        </div>
      </header>
      {data.states.length ? (
        <section className="card table-card">
          <h2>State per check</h2>
          <table className="table compact">
            <tbody>
              {data.states.map((s) => (
                <tr key={s.checkId}>
                  <td>
                    <Link href={`/checks/${s.checkId}`}>{s.checkName}</Link>
                  </td>
                  <td>
                    <AlertPill state={s.state} />
                  </td>
                  <td>{s.valueText}</td>
                  <td className="muted">since {dateTime(s.since, tz)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
      <RuleForm canEdit={me.user.role !== 'viewer'} checks={data.checks} channels={data.channels} initial={rule} />
    </>
  );
}
