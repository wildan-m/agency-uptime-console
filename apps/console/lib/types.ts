export type Role = 'viewer' | 'operator' | 'admin';
export type BucketStatus = 'up' | 'degraded' | 'down' | 'no-data';
export type AlertStateName = 'ok' | 'pending' | 'firing' | 'resolved';
export type RuleKind = 'latency_p95' | 'availability' | 'consecutive_failures' | 'no_data' | 'tls_expiry';
export type RangeKey = '1h' | '6h' | '24h' | '7d' | '14d' | '30d';

export interface Me {
  user: { userId: string; username: string; name: string; role: Role };
  tenant: { tenantId: string; name: string; plan: string; timezone: string };
  features: { outbox: boolean };
}

export interface OverviewCheck {
  checkId: string;
  name: string;
  url: string;
  siteId: string;
  siteName: string;
  enabled: boolean;
  latencyBudgetMs: number;
  current: BucketStatus;
  lastCheckedAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  availability24h: number | null;
  availability7d: number | null;
  p95_24h: number | null;
  sparkline: Array<{ t: number; p95: number | null; status: BucketStatus }>;
  tlsDaysLeft: number | null;
  firingAlerts: number;
}

export interface Overview {
  tenant: Me['tenant'];
  generatedAt: string;
  totals: {
    checks: number;
    up: number;
    degraded: number;
    down: number;
    noData: number;
    firingAlerts: number;
    pendingAlerts: number;
    availability7d: number | null;
  };
  checks: OverviewCheck[];
}

export interface SeriesPoint {
  t: number;
  probes: number;
  failures: number;
  availability: number | null;
  p50: number | null;
  p95: number | null;
  status: BucketStatus;
}

export interface Series {
  checkId: string;
  range: RangeKey;
  source: 'minute-rollups' | 'hour-rollups' | 'archive';
  /** Which engine ran the archive query: Athena in AWS, DuckDB in the local runner. */
  archiveEngine?: 'athena' | 'duckdb';
  bucketMs: number;
  fromMs: number;
  toMs: number;
  latencyBudgetMs: number;
  points: SeriesPoint[];
  summary: { probes: number; failures: number; availability: number | null; downBuckets: number };
}

export interface Check {
  checkId: string;
  siteId: string;
  name: string;
  url: string;
  method: string;
  expectedStatus: number;
  timeoutMs: number;
  latencyBudgetMs: number;
  regions: string[];
  enabled: boolean;
}

export interface CheckDetail {
  check: Check;
  site: { siteId: string; name: string; environment: string } | null;
  status: {
    lastCheckedAt: string;
    lastOk: boolean;
    lastStatusCode: number | null;
    lastLatencyMs: number | null;
    lastError: string | null;
    lastRegion: string;
    tlsExpiresAt: string | null;
    tlsDaysLeft: number | null;
  } | null;
  current: BucketStatus;
  regions: Array<{ region: string; lastAtMs: number | null; ok: boolean | null; statusCode: number | null; latencyMs: number | null; error: string | null }>;
  recent: Array<{ atMs: number; region: string; ok: boolean; statusCode: number | null; latencyMs: number | null; error: string | null }>;
  alerts: Array<{ ruleId: string; ruleName: string; description: string; severity: string; enabled: boolean; state: AlertStateName; since: string | null; valueText: string | null }>;
}

export interface ActiveAlert {
  ruleId: string;
  ruleName: string;
  kind: RuleKind;
  severity: 'critical' | 'warning';
  description: string;
  checkId: string;
  checkName: string;
  state: AlertStateName;
  since: string;
  valueText: string;
  lastEvaluatedAt: string | null;
}

export interface Rule {
  ruleId: string;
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
  updatedAt: string;
  updatedBy: string;
  description: string;
}

export interface Channel {
  channelId: string;
  type: 'email' | 'slack';
  name: string;
  target: string;
  usesSecret: boolean;
}

export interface RulesResponse {
  rules: Array<Rule & { checkName: string; firing: number; pending: number }>;
  checks: Array<{ checkId: string; name: string }>;
  channels: Channel[];
}

export interface AlertEvent {
  atMs: number;
  ruleId: string;
  checkId: string;
  from: AlertStateName;
  to: AlertStateName;
  value: number | null;
  notify: 'firing' | 'resolved' | null;
  suppressed: boolean;
  ruleName: string;
  checkName: string;
  severity: 'critical' | 'warning';
  deliveredTo: string[];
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

export interface OutboxMessage {
  id: string;
  at: string;
  channelId: string;
  channelName: string;
  type: 'email' | 'slack';
  target: string;
  kind: 'firing' | 'resolved';
  subject: string;
  email?: { subject: string; text: string; html: string };
  slack?: { text: string; blocks: Array<Record<string, unknown>> };
}
