import type { Metadata } from 'next';
import Link from 'next/link';
import { RuleForm } from '@/components/RuleForm';
import { api } from '@/lib/api';
import type { Me, RulesResponse } from '@/lib/types';

export const metadata: Metadata = { title: 'New alert rule' };

export default async function NewRulePage() {
  const [me, data] = await Promise.all([api<Me>('/v1/me'), api<RulesResponse>('/v1/alerts/rules')]);
  return (
    <>
      <div className="crumbs">
        <Link href="/alerts?tab=rules">Alerts</Link> / New rule
      </div>
      <header className="page-head">
        <h1>New alert rule</h1>
      </header>
      <RuleForm
        canEdit={me.user.role !== 'viewer'}
        checks={data.checks}
        channels={data.channels}
        initial={{ name: '', checkId: '*', kind: 'latency_p95', threshold: 800, windowMinutes: 5, forMinutes: 3, cooldownMinutes: 30, severity: 'warning', channelIds: [], enabled: true }}
      />
    </>
  );
}
