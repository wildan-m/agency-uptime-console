import type { Role } from '../auth/context.js';
import type { AlertRule } from '../domain/alerts.js';
import { TIME } from '../domain/ids.js';
import type { Channel, Check, Site, Tenant } from '../domain/model.js';
import type { CheckProfile, Incident } from '../probe/simulated-network.js';

/**
 * Local data set. Every organisation, person and host here is fictional: hosts use the reserved
 * .test top-level domain and addresses come from 192.0.2.0/24 (TEST-NET-1). Times are relative to
 * the moment the local stack starts, so the history always ends "now".
 */

export const LOCAL_PASSWORD = 'Uptime-Local-2026';
export const REGIONS = ['eu-west-1', 'eu-central-1', 'us-east-1'];

export const TENANTS: Tenant[] = [
  { tenantId: 'client-one', name: 'Client One Retail', plan: 'priority', timezone: 'Europe/Dublin' },
  { tenantId: 'client-two', name: 'Client Two Travel', plan: 'standard', timezone: 'Europe/Berlin' },
  { tenantId: 'client-three', name: 'Client Three Learning', plan: 'standard', timezone: 'Europe/London' },
];

export const SITES: Record<string, Site[]> = {
  'client-one': [
    { siteId: 'storefront', name: 'Storefront', environment: 'production' },
    { siteId: 'commerce-api', name: 'Commerce API', environment: 'production' },
    { siteId: 'media', name: 'Media delivery', environment: 'production' },
  ],
  'client-two': [
    { siteId: 'booking', name: 'Booking site', environment: 'production' },
    { siteId: 'partner-api', name: 'Partner integrations', environment: 'production' },
  ],
  'client-three': [{ siteId: 'campus', name: 'Campus platform', environment: 'production' }],
};

interface CheckFixture extends Check {
  tenantId: string;
  baseLatencyMs: number;
  ip: string;
  tlsDays: number;
  noiseFailureRate: number;
}

const check = (
  tenantId: string,
  checkId: string,
  siteId: string,
  name: string,
  url: string,
  baseLatencyMs: number,
  latencyBudgetMs: number,
  ip: string,
  tlsDays: number,
  extra: Partial<CheckFixture> = {},
): CheckFixture => ({
  tenantId,
  checkId,
  siteId,
  name,
  url,
  method: 'GET',
  expectedStatus: 200,
  timeoutMs: 10000,
  latencyBudgetMs,
  regions: REGIONS,
  enabled: true,
  baseLatencyMs,
  ip,
  tlsDays,
  noiseFailureRate: 0,
  ...extra,
});

export const CHECKS: CheckFixture[] = [
  check('client-one', 'storefront-home', 'storefront', 'Storefront home page', 'https://shop.client-one.test/', 240, 800, '192.0.2.10', 61),
  check('client-one', 'account-sign-in', 'storefront', 'Account sign-in page', 'https://shop.client-one.test/account/sign-in', 300, 900, '192.0.2.10', 61),
  check('client-one', 'checkout-api', 'commerce-api', 'Checkout API', 'https://api.client-one.test/checkout/health', 170, 600, '192.0.2.11', 44),
  check('client-one', 'order-status-api', 'commerce-api', 'Order status API', 'https://api.client-one.test/orders/status', 130, 500, '192.0.2.11', 44),
  check('client-one', 'image-cdn', 'media', 'Image CDN', 'https://img.client-one.test/health.png', 60, 300, '192.0.2.12', 9.25, { method: 'HEAD' }),
  check('client-two', 'booking-search', 'booking', 'Booking search', 'https://book.client-two.test/search', 400, 1200, '192.0.2.20', 73),
  check('client-two', 'marketing-site', 'booking', 'Marketing site', 'https://www.client-two.test/', 280, 900, '192.0.2.21', 52),
  check('client-two', 'booking-engine-api', 'partner-api', 'Booking engine API', 'https://api.client-two.test/v2/health', 200, 700, '192.0.2.22', 38),
  check('client-two', 'partner-feed', 'partner-api', 'Partner availability feed', 'https://feeds.client-two.test/availability.json', 480, 1500, '192.0.2.23', 38, { noiseFailureRate: 0.0006 }),
  check('client-three', 'campus-portal', 'campus', 'Campus portal', 'https://campus.client-three.test/', 330, 1000, '192.0.2.30', 87, { regions: ['eu-west-1', 'us-east-1'] }),
  check('client-three', 'course-api', 'campus', 'Course API', 'https://api.client-three.test/health', 150, 600, '192.0.2.31', 87, { regions: ['eu-west-1', 'us-east-1'] }),
  check('client-three', 'video-cdn', 'campus', 'Video CDN', 'https://media.client-three.test/ping', 55, 300, '192.0.2.32', 112, { regions: ['eu-west-1', 'us-east-1'] }),
];

export function checkRecord(c: CheckFixture): Check {
  const { tenantId: _t, baseLatencyMs: _b, ip: _i, tlsDays: _d, noiseFailureRate: _n, ...rest } = c;
  return rest;
}

export function profiles(anchorMs: number): CheckProfile[] {
  return CHECKS.map((c) => ({
    tenantId: c.tenantId,
    checkId: c.checkId,
    baseLatencyMs: c.baseLatencyMs,
    ip: c.ip,
    tlsExpiresAt: new Date(anchorMs + c.tlsDays * TIME.DAY_MS).toISOString(),
    noiseFailureRate: c.noiseFailureRate,
  }));
}

const min = (days: number, hours: number, minutes: number) => -(days * 1440 + hours * 60 + minutes);

interface IncidentFixture extends Omit<Incident, 'startMs' | 'endMs'> {
  startMin: number;
  durationMin: number;
}

/** Start offsets are minutes before start-up; the order status incident is still running then. */
export const INCIDENTS: IncidentFixture[] = [
  { tenantId: 'client-one', checkId: 'storefront-home', startMin: min(22, 4, 10), durationMin: 35, errorRate: 1, errorKind: 'http', errorStatus: 503 },
  { tenantId: 'client-one', checkId: 'storefront-home', startMin: min(9, 3, 17), durationMin: 12, errorRate: 1, errorKind: 'http', errorStatus: 502 },
  { tenantId: 'client-one', checkId: 'checkout-api', startMin: min(3, 5, 20), durationMin: 40, latencyFactor: 8.5 },
  { tenantId: 'client-one', checkId: 'order-status-api', startMin: -25, durationMin: 180, latencyFactor: 5.5, errorRate: 0.3, errorKind: 'http', errorStatus: 503 },
  { tenantId: 'client-two', checkId: 'booking-search', startMin: min(6, 2, 0), durationMin: 90, latencyFactor: 2.3 },
  { tenantId: 'client-two', checkId: 'booking-engine-api', startMin: min(5, 7, 4), durationMin: 18, noData: true },
  { tenantId: 'client-two', checkId: 'partner-feed', startMin: min(2, 3, 41), durationMin: 7, errorRate: 1, errorKind: 'refused' },
  { tenantId: 'client-three', checkId: 'course-api', startMin: min(12, 9, 30), durationMin: 3, errorRate: 1, errorKind: 'timeout' },
];

export function incidents(anchorMs: number): Incident[] {
  return INCIDENTS.map(({ startMin, durationMin, ...rest }) => ({
    ...rest,
    startMs: anchorMs + startMin * TIME.MINUTE_MS,
    endMs: anchorMs + (startMin + durationMin) * TIME.MINUTE_MS,
  }));
}

export interface UserFixture {
  userId: string;
  name: string;
  email: string;
  tenantId: string;
  role: Role;
}

export const USERS: UserFixture[] = [
  { userId: '6f1d2c3a-0000-4000-8000-000000000001', name: 'Test Admin', email: 'admin@agency.test', tenantId: 'client-one', role: 'admin' },
  { userId: '6f1d2c3a-0000-4000-8000-000000000002', name: 'Test Operator 1', email: 'operator1@agency.test', tenantId: 'client-one', role: 'operator' },
  { userId: '6f1d2c3a-0000-4000-8000-000000000003', name: 'Test Viewer 1', email: 'viewer1@agency.test', tenantId: 'client-one', role: 'viewer' },
  { userId: '6f1d2c3a-0000-4000-8000-000000000004', name: 'Test Admin 2', email: 'admin2@agency.test', tenantId: 'client-two', role: 'admin' },
  { userId: '6f1d2c3a-0000-4000-8000-000000000005', name: 'Test Operator 2', email: 'operator2@agency.test', tenantId: 'client-two', role: 'operator' },
  { userId: '6f1d2c3a-0000-4000-8000-000000000006', name: 'Test Viewer 3', email: 'viewer3@agency.test', tenantId: 'client-three', role: 'viewer' },
];

export const CHANNELS: Record<string, Channel[]> = {
  'client-one': [
    { channelId: 'oncall-email', type: 'email', name: 'Agency on-call email', target: 'oncall@agency.test, it@client-one.test', secretRef: null },
    { channelId: 'ops-slack', type: 'slack', name: '#client-one-ops', target: '#client-one-ops', secretRef: 'uptime-console/client-one/slack/ops-slack' },
  ],
  'client-two': [
    { channelId: 'travel-email', type: 'email', name: 'Client Two operations', target: 'ops@client-two.test', secretRef: null },
    { channelId: 'travel-slack', type: 'slack', name: '#client-two-alerts', target: '#client-two-alerts', secretRef: 'uptime-console/client-two/slack/travel-slack' },
  ],
  'client-three': [{ channelId: 'learning-email', type: 'email', name: 'Campus IT', target: 'it@client-three.test', secretRef: null }],
};

type RuleFixture = Omit<AlertRule, 'updatedAt' | 'updatedBy' | 'enabled'>;

const rule = (r: RuleFixture) => r;

export const RULES: Record<string, RuleFixture[]> = {
  'client-one': [
    rule({ ruleId: 'availability-99', name: 'Availability below 99%', checkId: '*', kind: 'availability', threshold: 99, windowMinutes: 5, forMinutes: 2, cooldownMinutes: 30, severity: 'critical', channelIds: ['oncall-email', 'ops-slack'] }),
    rule({ ruleId: 'checkout-latency', name: 'Checkout p95 over 1 s', checkId: 'checkout-api', kind: 'latency_p95', threshold: 1000, windowMinutes: 5, forMinutes: 3, cooldownMinutes: 30, severity: 'warning', channelIds: ['ops-slack'] }),
    rule({ ruleId: 'order-status-latency', name: 'Order status p95 over 600 ms', checkId: 'order-status-api', kind: 'latency_p95', threshold: 600, windowMinutes: 10, forMinutes: 5, cooldownMinutes: 60, severity: 'critical', channelIds: ['oncall-email', 'ops-slack'] }),
    rule({ ruleId: 'tls-expiry', name: 'TLS certificate expiring', checkId: '*', kind: 'tls_expiry', threshold: 14, windowMinutes: 60, forMinutes: 0, cooldownMinutes: 1440, severity: 'warning', channelIds: ['oncall-email'] }),
  ],
  'client-two': [
    rule({ ruleId: 'booking-engine-no-data', name: 'Booking engine stopped reporting', checkId: 'booking-engine-api', kind: 'no_data', threshold: 10, windowMinutes: 10, forMinutes: 0, cooldownMinutes: 30, severity: 'critical', channelIds: ['travel-email'] }),
    rule({ ruleId: 'partner-feed-failures', name: 'Partner feed failing', checkId: 'partner-feed', kind: 'consecutive_failures', threshold: 3, windowMinutes: 5, forMinutes: 0, cooldownMinutes: 15, severity: 'critical', channelIds: ['travel-slack'] }),
    rule({ ruleId: 'availability-995', name: 'Availability below 99.5%', checkId: '*', kind: 'availability', threshold: 99.5, windowMinutes: 10, forMinutes: 3, cooldownMinutes: 60, severity: 'warning', channelIds: ['travel-email'] }),
  ],
  'client-three': [
    rule({ ruleId: 'availability-99', name: 'Availability below 99%', checkId: '*', kind: 'availability', threshold: 99, windowMinutes: 10, forMinutes: 5, cooldownMinutes: 30, severity: 'warning', channelIds: ['learning-email'] }),
  ],
};

export const AUDIT: Array<{ tenantId: string; daysAgo: number; actor: string; action: string; detail: string }> = [
  { tenantId: 'client-one', daysAgo: 24, actor: 'admin@agency.test', action: 'channel.created', detail: 'Slack channel #client-one-ops (webhook stored in Secrets Manager)' },
  { tenantId: 'client-one', daysAgo: 12, actor: 'operator1@agency.test', action: 'rule.updated', detail: 'Order status p95 over 600 ms: p95 latency above 800 ms over 10 min → p95 latency above 600 ms over 10 min' },
  { tenantId: 'client-one', daysAgo: 4, actor: 'admin@agency.test', action: 'member.role_changed', detail: 'Test Viewer 1: operator → viewer' },
  { tenantId: 'client-two', daysAgo: 16, actor: 'admin2@agency.test', action: 'rule.created', detail: 'Partner feed failing: 3 failed probe rounds in a row' },
];
