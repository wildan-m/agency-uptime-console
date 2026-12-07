import type { Metadata } from 'next';
import { RoleForm } from '@/components/RoleForm';
import { api, apiCall } from '@/lib/api';
import { ago, dateTime } from '@/lib/format';
import type { AuditEntry, Channel, Me, Member } from '@/lib/types';

export const metadata: Metadata = { title: 'Admin' };

export default async function AdminPage() {
  const me = await api<Me>('/v1/me');
  const members = await apiCall<{ members: Member[] }>('/v1/admin/members');
  if (!members.ok) {
    return (
      <>
        <header className="page-head">
          <h1>Admin</h1>
        </header>
        <div className="card empty">
          <strong>{members.status === 403 ? 'Admins only' : 'Could not load members'}</strong>
          <p className="muted">{members.error}</p>
        </div>
      </>
    );
  }
  const [audit, channels] = await Promise.all([api<{ entries: AuditEntry[] }>('/v1/admin/audit'), api<{ channels: Channel[] }>('/v1/channels')]);
  const tz = me.tenant.timezone;
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Admin</h1>
          <p className="muted">People and notification channels of {me.tenant.name}. Roles map to Cognito groups: viewers read, operators also manage alert rules, admins also manage people.</p>
        </div>
      </header>
      <section className="card table-card">
        <h2>Members</h2>
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Last sign-in</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            {members.data.members.map((m) => (
              <tr key={m.userId}>
                <td className="strong">{m.name}</td>
                <td className="mono">{m.email}</td>
                <td className="muted">{ago(m.lastSignInAt)}</td>
                <td>
                  <RoleForm userId={m.userId} role={m.role} self={m.userId === me.user.userId} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <div className="two-col">
        <section className="card table-card">
          <h2>Notification channels</h2>
          <table className="table compact">
            <tbody>
              {channels.channels.map((c) => (
                <tr key={c.channelId}>
                  <td>
                    <span className="tag">{c.type === 'slack' ? 'Slack' : 'Email'}</span>
                  </td>
                  <td className="strong">{c.name}</td>
                  <td className="muted small">{c.usesSecret ? 'Webhook URL kept in AWS Secrets Manager' : c.target}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card table-card">
          <h2>Audit log</h2>
          <table className="table compact">
            <tbody>
              {audit.entries.map((e) => (
                <tr key={`${e.at}-${e.action}`}>
                  <td className="mono nowrap">{dateTime(e.at, tz)}</td>
                  <td>
                    <div className="strong small">{e.action}</div>
                    <div className="small">{e.detail}</div>
                    <div className="muted small">{e.actor}</div>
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
