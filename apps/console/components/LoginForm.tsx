'use client';

import { useActionState, useState } from 'react';
import { signIn, type FormState } from '@/app/actions';
import { SubmitButton } from './SubmitButton';

export interface LocalAccount {
  email: string;
  name: string;
  role: string;
  tenant: string;
}

export function LoginForm({ accounts, localPassword, notice }: { accounts: LocalAccount[]; localPassword: string | null; notice: string | null }) {
  const [state, action] = useActionState<FormState, FormData>(signIn, { error: null });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  return (
    <>
      <form action={action} className="form">
        {notice ? <div className="notice">{notice}</div> : null}
        <label>
          Email
          <input name="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label>
          Password
          <input name="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        {state.error ? <div className="form-error" role="alert">{state.error}</div> : null}
        <SubmitButton pendingText="Signing in…">Sign in</SubmitButton>
      </form>
      {accounts.length ? (
        <div className="local-accounts">
          <div className="local-accounts-title">Local accounts (password {localPassword})</div>
          {accounts.map((a) => (
            <button
              key={a.email}
              type="button"
              className="account-row"
              onClick={() => {
                setEmail(a.email);
                setPassword(localPassword ?? '');
              }}
            >
              <span>
                <strong>{a.name}</strong> <span className="muted">{a.email}</span>
              </span>
              <span className="muted">
                {a.role} · {a.tenant}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
