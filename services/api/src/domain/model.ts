import type { Role } from '../auth/context.js';

export interface Tenant {
  tenantId: string;
  name: string;
  plan: 'standard' | 'priority';
  timezone: string;
}

export interface Site {
  siteId: string;
  name: string;
  environment: 'production' | 'staging';
}

export interface Check {
  checkId: string;
  siteId: string;
  name: string;
  url: string;
  method: 'GET' | 'HEAD' | 'POST';
  expectedStatus: number;
  timeoutMs: number;
  /** p95 above this marks a bucket as degraded in the charts. */
  latencyBudgetMs: number;
  regions: string[];
  enabled: boolean;
}

export interface CheckStatus {
  checkId: string;
  lastCheckedAt: string;
  lastOk: boolean;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  lastRegion: string;
  tlsExpiresAt: string | null;
}

export interface Channel {
  channelId: string;
  type: 'email' | 'slack';
  name: string;
  /** Email recipients, or a masked Slack webhook. The webhook itself lives in Secrets Manager. */
  target: string;
  secretRef: string | null;
}

export interface Member {
  userId: string;
  name: string;
  email: string;
  role: Role;
  lastSignInAt: string | null;
}

export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface ProbeResult {
  tenantId: string;
  checkId: string;
  region: string;
  atMs: number;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
  tlsExpiresAt: string | null;
  /** Address the probe connected to. */
  remoteIp: string | null;
}

export function tlsDaysLeft(tlsExpiresAt: string | null, nowMs: number): number | null {
  if (!tlsExpiresAt) return null;
  return Math.floor((Date.parse(tlsExpiresAt) - nowMs) / 86_400_000);
}
