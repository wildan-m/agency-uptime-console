import { ALERT_LABEL, STATUS_LABEL } from '@/lib/format';
import type { AlertStateName, BucketStatus } from '@/lib/types';

export function StatusPill({ status }: { status: BucketStatus }) {
  return <span className={`pill status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function AlertPill({ state }: { state: AlertStateName }) {
  return <span className={`pill alert-${state}`}>{ALERT_LABEL[state]}</span>;
}

export function SeverityTag({ severity }: { severity: string }) {
  return <span className={`tag severity-${severity}`}>{severity}</span>;
}
