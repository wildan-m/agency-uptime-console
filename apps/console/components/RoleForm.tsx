'use client';

import { useActionState } from 'react';
import { changeRole, type FormState } from '@/app/actions';
import type { Role } from '@/lib/types';
import { SubmitButton } from './SubmitButton';

export function RoleForm({ userId, role, self }: { userId: string; role: Role; self: boolean }) {
  const [state, action] = useActionState<FormState, FormData>(changeRole, { error: null });
  return (
    <form action={action} className="inline-form">
      <input type="hidden" name="userId" value={userId} />
      {/* Keyed by the saved role: React resets the form after the action, and a new select resets to the new role. */}
      <select key={role} name="role" defaultValue={role} disabled={self} aria-label="Role">
        <option value="viewer">Viewer</option>
        <option value="operator">Operator</option>
        <option value="admin">Admin</option>
      </select>
      {self ? <span className="muted small">your account</span> : <SubmitButton className="button small">Save</SubmitButton>}
      {state.error ? <span className="form-error small">{state.error}</span> : null}
      {state.saved ? <span className="saved small">Saved. Applies at next sign-in.</span> : null}
    </form>
  );
}
