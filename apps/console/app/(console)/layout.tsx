import { signOut } from '@/app/actions';
import { Nav } from '@/components/Nav';
import { api } from '@/lib/api';
import type { ActiveAlert, Me } from '@/lib/types';

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const [me, active] = await Promise.all([api<Me>('/v1/me'), api<{ alerts: ActiveAlert[] }>('/v1/alerts/active')]);
  const firing = active.alerts.filter((a) => a.state === 'firing').length;
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark" aria-hidden />
          Uptime Console
        </div>
        <div className="tenant-box">
          <div className="tenant-label">Client organisation</div>
          <div className="tenant-name">{me.tenant.name}</div>
          <div className="tenant-meta">
            {me.tenant.plan} plan · {me.tenant.timezone}
          </div>
        </div>
        <Nav role={me.user.role} outbox={me.features.outbox} firing={firing} />
        <div className="sidebar-foot">
          <div className="user-name">{me.user.name}</div>
          <div className="user-meta">
            {me.user.username} · <span className={`role role-${me.user.role}`}>{me.user.role}</span>
          </div>
          <form action={signOut}>
            <button type="submit" className="button ghost small">
              Sign out
            </button>
          </form>
        </div>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}
