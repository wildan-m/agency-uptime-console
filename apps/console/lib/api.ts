import { notFound, redirect } from 'next/navigation';
import { sessionToken, settings } from './session';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

/**
 * Server-side call to the API with the signed-in user's access token. The token stays in an
 * httpOnly cookie and never reaches browser JavaScript.
 */
export async function apiCall<T>(path: string, init: RequestInit = {}): Promise<ApiResult<T>> {
  const token = await sessionToken();
  if (!token) redirect('/login');
  const res = await fetch(`${settings.apiUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
    cache: 'no-store',
  });
  if (res.status === 401) redirect('/login?expired=1');
  if (res.status === 204) return { ok: true, data: null as T };
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) return { ok: false, status: res.status, error: body.error ?? `Request failed (${res.status})` };
  return { ok: true, data: body as T };
}

/** For pages: 404 becomes the not-found page, other failures the error boundary. */
export async function api<T>(path: string): Promise<T> {
  const result = await apiCall<T>(path);
  if (result.ok) return result.data;
  if (result.status === 404) notFound();
  throw new Error(result.error);
}
