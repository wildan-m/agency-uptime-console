import type { AlertStateName, BucketStatus, RangeKey } from './types';

export const RANGE_LABELS: Record<RangeKey, string> = { '1h': '1 hour', '6h': '6 hours', '24h': '24 hours', '7d': '7 days', '14d': '14 days', '30d': '30 days' };

export const STATUS_LABEL: Record<BucketStatus, string> = { up: 'Up', degraded: 'Degraded', down: 'Down', 'no-data': 'No data' };
export const ALERT_LABEL: Record<AlertStateName, string> = { ok: 'OK', pending: 'Pending', firing: 'Firing', resolved: 'Resolved' };

export function pct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined) return '–';
  return `${(value * 100).toFixed(digits)}%`;
}

export function ms(value: number | null | undefined): string {
  if (value === null || value === undefined) return '–';
  return value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;
}

export function dateTime(value: string | number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}

export function timeOnly(value: string | number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(value));
}

export function ago(value: string | number | null, now = Date.now()): string {
  if (value === null) return 'never';
  const s = Math.max(0, Math.round((now - new Date(value).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** A setting given in minutes, in the largest whole unit: "5 min", "1 h", "24 h", "1 h 30 min". */
export function minutes(total: number): string {
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  return total % 60 === 0 ? `${h} h` : `${h} h ${total % 60} min`;
}

export function duration(fromIso: string, now = Date.now()): string {
  const m = Math.max(0, Math.round((now - new Date(fromIso).getTime()) / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60} min`;
  return `${Math.floor(h / 24)} days ${h % 24} h`;
}
