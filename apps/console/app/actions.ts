'use server';

import { CognitoIdentityProviderClient, InitiateAuthCommand } from '@aws-sdk/client-cognito-identity-provider';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { apiCall } from '@/lib/api';
import { SESSION_COOKIE, settings } from '@/lib/session';

export interface FormState {
  error: string | null;
  saved?: boolean;
}

async function exchangePassword(email: string, password: string): Promise<{ token: string; expiresIn: number } | null> {
  if (settings.authMode === 'cognito') {
    const client = new CognitoIdentityProviderClient({ region: settings.cognitoRegion });
    try {
      const res = await client.send(
        new InitiateAuthCommand({
          AuthFlow: 'USER_PASSWORD_AUTH',
          ClientId: settings.cognitoClientId,
          AuthParameters: { USERNAME: email, PASSWORD: password },
        }),
      );
      const auth = res.AuthenticationResult;
      return auth?.AccessToken ? { token: auth.AccessToken, expiresIn: auth.ExpiresIn ?? 3600 } : null;
    } catch {
      return null;
    }
  }
  const res = await fetch(`${settings.localIdpUrl}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: email, password }),
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { access_token: string; expires_in: number };
  return { token: body.access_token, expiresIn: body.expires_in };
}

export async function signIn(_prev: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get('email') ?? '').trim();
  const password = String(form.get('password') ?? '');
  if (!email || !password) return { error: 'Enter your email and password.' };
  const session = await exchangePassword(email, password);
  if (!session) return { error: 'Email or password is not correct.' };
  (await cookies()).set(SESSION_COOKIE, session.token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: session.expiresIn,
  });
  redirect('/overview');
}

export async function signOut(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

function ruleBody(form: FormData) {
  return {
    name: String(form.get('name') ?? ''),
    checkId: String(form.get('checkId') ?? '*'),
    kind: String(form.get('kind') ?? ''),
    threshold: Number(form.get('threshold')),
    windowMinutes: Number(form.get('windowMinutes')),
    forMinutes: Number(form.get('forMinutes')),
    cooldownMinutes: Number(form.get('cooldownMinutes')),
    severity: String(form.get('severity') ?? 'warning'),
    channelIds: form.getAll('channelIds').map(String),
    enabled: form.get('enabled') === 'on',
  };
}

export async function saveRule(_prev: FormState, form: FormData): Promise<FormState> {
  const ruleId = String(form.get('ruleId') ?? '');
  const result = await apiCall(ruleId ? `/v1/alerts/rules/${encodeURIComponent(ruleId)}` : '/v1/alerts/rules', {
    method: ruleId ? 'PUT' : 'POST',
    body: JSON.stringify(ruleBody(form)),
  });
  if (!result.ok) return { error: result.error };
  revalidatePath('/alerts');
  redirect(`/alerts?tab=rules&saved=${ruleId ? 'updated' : 'created'}`);
}

export async function removeRule(_prev: FormState, form: FormData): Promise<FormState> {
  const ruleId = String(form.get('ruleId') ?? '');
  const result = await apiCall(`/v1/alerts/rules/${encodeURIComponent(ruleId)}`, { method: 'DELETE' });
  if (!result.ok) return { error: result.error };
  revalidatePath('/alerts');
  redirect('/alerts?tab=rules&saved=deleted');
}

export async function changeRole(_prev: FormState, form: FormData): Promise<FormState> {
  const userId = String(form.get('userId') ?? '');
  const result = await apiCall(`/v1/admin/members/${encodeURIComponent(userId)}/role`, {
    method: 'PUT',
    body: JSON.stringify({ role: String(form.get('role') ?? '') }),
  });
  if (!result.ok) return { error: result.error };
  revalidatePath('/admin');
  return { error: null, saved: true };
}
