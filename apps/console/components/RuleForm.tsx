'use client';

import { useActionState, useState } from 'react';
import { removeRule, saveRule, type FormState } from '@/app/actions';
import type { Channel, RuleKind } from '@/lib/types';
import { SubmitButton } from './SubmitButton';

const KINDS: Record<RuleKind, { label: string; unit: string; help: string; threshold: number }> = {
  latency_p95: { label: 'p95 latency above', unit: 'ms', help: 'Fires when the 95th percentile response time over the window is above the threshold.', threshold: 800 },
  availability: { label: 'Availability below', unit: '%', help: 'Fires when the share of successful probes over the window drops below the threshold.', threshold: 99 },
  consecutive_failures: { label: 'Failed probe rounds in a row', unit: 'rounds', help: 'A round fails when at least half of the probe regions fail in the same minute.', threshold: 3 },
  no_data: { label: 'No probe results for', unit: 'minutes', help: 'Fires when no probe result arrived for the check for this long.', threshold: 10 },
  tls_expiry: { label: 'TLS certificate expires within', unit: 'days', help: 'Fires when the certificate served by the endpoint expires sooner than this.', threshold: 14 },
};

export interface RuleFormValues {
  ruleId?: string;
  name: string;
  checkId: string;
  kind: RuleKind;
  threshold: number;
  windowMinutes: number;
  forMinutes: number;
  cooldownMinutes: number;
  severity: 'critical' | 'warning';
  channelIds: string[];
  enabled: boolean;
}

export function RuleForm({
  initial,
  checks,
  channels,
  canEdit,
}: {
  initial: RuleFormValues;
  checks: Array<{ checkId: string; name: string }>;
  channels: Channel[];
  canEdit: boolean;
}) {
  const [state, action] = useActionState<FormState, FormData>(saveRule, { error: null });
  const [deleteState, deleteAction] = useActionState<FormState, FormData>(removeRule, { error: null });
  const [kind, setKind] = useState<RuleKind>(initial.kind);
  const meta = KINDS[kind];
  return (
    <div className="card">
      <form action={action} className="form grid-form">
        {initial.ruleId ? <input type="hidden" name="ruleId" value={initial.ruleId} /> : null}
        {canEdit ? null : <p className="notice span-2">Your role can view alert rules but not change them.</p>}
        <fieldset disabled={!canEdit} className="plain">
          <label className="span-2">
            Name
            <input name="name" defaultValue={initial.name} required minLength={3} maxLength={80} placeholder="Checkout p95 over 1 s" />
          </label>
          <label>
            Applies to
            <select name="checkId" defaultValue={initial.checkId}>
              <option value="*">All checks of this client</option>
              {checks.map((c) => (
                <option key={c.checkId} value={c.checkId}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Condition
            <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as RuleKind)}>
              {(Object.keys(KINDS) as RuleKind[]).map((k) => (
                <option key={k} value={k}>
                  {KINDS[k].label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Threshold ({meta.unit})
            <input key={kind} name="threshold" type="number" step="any" defaultValue={kind === initial.kind ? initial.threshold : meta.threshold} required />
          </label>
          <label>
            Window (minutes)
            <input name="windowMinutes" type="number" min={1} max={1440} defaultValue={initial.windowMinutes} required />
          </label>
          <label>
            Pending for (minutes)
            <input name="forMinutes" type="number" min={0} max={240} defaultValue={initial.forMinutes} required />
          </label>
          <label>
            Cooldown between notifications (minutes)
            <input name="cooldownMinutes" type="number" min={0} max={1440} defaultValue={initial.cooldownMinutes} required />
          </label>
          <label>
            Severity
            <select name="severity" defaultValue={initial.severity}>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
            </select>
          </label>
          <p className="help span-2">{meta.help} The alert stays pending for the set time before it fires, and repeat notifications inside the cooldown are recorded but not sent.</p>
          <div className="span-2">
            <div className="label">Notify</div>
            <div className="checks">
              {channels.map((c) => (
                <label key={c.channelId} className="check">
                  <input type="checkbox" name="channelIds" value={c.channelId} defaultChecked={initial.channelIds.includes(c.channelId)} />
                  <span>
                    {c.type === 'slack' ? 'Slack' : 'Email'} · {c.name} <span className="muted">{c.target}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <label className="check span-2">
            <input type="checkbox" name="enabled" defaultChecked={initial.enabled} /> Rule enabled
          </label>
        </fieldset>
        {state.error ? <div className="form-error span-2" role="alert">{state.error}</div> : null}
        {canEdit ? (
          <div className="span-2 actions">
            <SubmitButton>{initial.ruleId ? 'Save changes' : 'Create rule'}</SubmitButton>
          </div>
        ) : null}
      </form>
      {canEdit && initial.ruleId ? (
        <form action={deleteAction} className="delete-form">
          <input type="hidden" name="ruleId" value={initial.ruleId} />
          {deleteState.error ? <span className="form-error">{deleteState.error}</span> : null}
          <SubmitButton className="button danger" pendingText="Deleting…">
            Delete rule
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
