import type { Metadata } from 'next';
import { LoginForm, type LocalAccount } from '@/components/LoginForm';
import { settings } from '@/lib/session';

export const metadata: Metadata = { title: 'Sign in' };

async function localAccounts(): Promise<{ password: string | null; accounts: LocalAccount[] }> {
  if (settings.authMode !== 'local') return { password: null, accounts: [] };
  try {
    const res = await fetch(`${settings.localIdpUrl}/accounts`, { cache: 'no-store' });
    return (await res.json()) as { password: string; accounts: LocalAccount[] };
  } catch {
    return { password: null, accounts: [] };
  }
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  const { expired } = await searchParams;
  const local = await localAccounts();
  return (
    <main className="centered login-bg">
      <div className="card login-card">
        <div className="brand large">
          <span className="brand-mark" aria-hidden />
          Uptime Console
        </div>
        <p className="muted">Uptime and response times for every client site and API the agency runs.</p>
        <LoginForm accounts={local.accounts} localPassword={local.password} notice={expired ? 'Your session ended. Sign in again.' : null} />
      </div>
    </main>
  );
}
