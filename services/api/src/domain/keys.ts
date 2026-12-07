import { assertId, dayStamp, hourStamp, minuteStamp, monthStamp, TIME } from './ids.js';

/**
 * Single-table key layout. Every tenant-owned item has the tenant id in its partition key, so a
 * query can only ever reach the partitions of the tenant whose id was used to build the key.
 *
 *   TENANT#<t>                         PROFILE | SITE#<s> | CHECK#<c> | STATUS#<c> | RULE#<r>
 *                                      ALERTSTATE#<r>#<c> | CHANNEL#<ch> | USER#<u>
 *   TENANT#<t>#CHECK#<c>#RAW           <minute>#<region>          raw probe results, TTL 48 h
 *   TENANT#<t>#CHECK#<c>#M1#<day>      <minute>                   1-minute rollups, TTL 3 days
 *   TENANT#<t>#CHECK#<c>#H1#<month>    <hour>                     1-hour rollups, TTL 15 days
 *   TENANT#<t>#ALERTS                  <ts>#<r>#<c>               alert transitions, TTL 180 days
 *   TENANT#<t>#AUDIT                   <ts>#<id>                  admin changes, TTL 400 days
 *   TENANTS                            <t>                        tenant registry (system jobs)
 *   GSI1: CHECKS / <t>#<c>                                        every check, for the probe job
 *
 * Rollup partitions are sharded by day (minutes) and month (hours) so no partition grows without
 * bound and a range query touches at most a few partitions.
 */

export interface Key {
  PK: string;
  SK: string;
}

const tenant = (tenantId: string) => `TENANT#${assertId('tenant id', tenantId)}`;
const checkScope = (tenantId: string, checkId: string) =>
  `${tenant(tenantId)}#CHECK#${assertId('check id', checkId)}`;

export const RETENTION = {
  rawMs: 48 * TIME.HOUR_MS,
  minuteRollupMs: 3 * TIME.DAY_MS,
  hourRollupMs: 15 * TIME.DAY_MS,
  alertEventMs: 180 * TIME.DAY_MS,
  auditMs: 400 * TIME.DAY_MS,
} as const;

/** DynamoDB TTL is in epoch seconds. */
export function ttlFrom(ms: number, retentionMs: number): number {
  return Math.floor((ms + retentionMs) / 1000);
}

export const keys = {
  tenantRegistry: (tenantId: string): Key => ({ PK: 'TENANTS', SK: assertId('tenant id', tenantId) }),
  tenantProfile: (tenantId: string): Key => ({ PK: tenant(tenantId), SK: 'PROFILE' }),
  tenantPartition: (tenantId: string): string => tenant(tenantId),

  site: (tenantId: string, siteId: string): Key => ({
    PK: tenant(tenantId),
    SK: `SITE#${assertId('site id', siteId)}`,
  }),
  check: (tenantId: string, checkId: string): Key => ({
    PK: tenant(tenantId),
    SK: `CHECK#${assertId('check id', checkId)}`,
  }),
  checkIndex: (tenantId: string, checkId: string) => ({
    GSI1PK: 'CHECKS',
    GSI1SK: `${assertId('tenant id', tenantId)}#${assertId('check id', checkId)}`,
  }),
  checkStatus: (tenantId: string, checkId: string): Key => ({
    PK: tenant(tenantId),
    SK: `STATUS#${assertId('check id', checkId)}`,
  }),

  raw: (tenantId: string, checkId: string, atMs: number, region: string): Key => ({
    PK: `${checkScope(tenantId, checkId)}#RAW`,
    SK: `${minuteStamp(atMs)}#${assertId('region', region)}`,
  }),
  rawPartition: (tenantId: string, checkId: string): string => `${checkScope(tenantId, checkId)}#RAW`,

  minuteRollup: (tenantId: string, checkId: string, atMs: number): Key => ({
    PK: `${checkScope(tenantId, checkId)}#M1#${dayStamp(atMs)}`,
    SK: minuteStamp(atMs),
  }),
  minutePartition: (tenantId: string, checkId: string, dayMs: number): string =>
    `${checkScope(tenantId, checkId)}#M1#${dayStamp(dayMs)}`,

  hourRollup: (tenantId: string, checkId: string, atMs: number): Key => ({
    PK: `${checkScope(tenantId, checkId)}#H1#${monthStamp(atMs)}`,
    SK: hourStamp(atMs),
  }),
  hourPartition: (tenantId: string, checkId: string, monthMs: number): string =>
    `${checkScope(tenantId, checkId)}#H1#${monthStamp(monthMs)}`,

  alertRule: (tenantId: string, ruleId: string): Key => ({
    PK: tenant(tenantId),
    SK: `RULE#${assertId('rule id', ruleId)}`,
  }),
  alertState: (tenantId: string, ruleId: string, checkId: string): Key => ({
    PK: tenant(tenantId),
    SK: `ALERTSTATE#${assertId('rule id', ruleId)}#${assertId('check id', checkId)}`,
  }),
  alertEvent: (tenantId: string, atMs: number, ruleId: string, checkId: string): Key => ({
    PK: `${tenant(tenantId)}#ALERTS`,
    SK: `${new Date(atMs).toISOString()}#${assertId('rule id', ruleId)}#${assertId('check id', checkId)}`,
  }),
  alertEventPartition: (tenantId: string): string => `${tenant(tenantId)}#ALERTS`,

  channel: (tenantId: string, channelId: string): Key => ({
    PK: tenant(tenantId),
    SK: `CHANNEL#${assertId('channel id', channelId)}`,
  }),
  member: (tenantId: string, userId: string): Key => ({
    PK: tenant(tenantId),
    SK: `USER#${assertId('user id', userId)}`,
  }),
  audit: (tenantId: string, atMs: number, entryId: string): Key => ({
    PK: `${tenant(tenantId)}#AUDIT`,
    SK: `${new Date(atMs).toISOString()}#${assertId('audit id', entryId)}`,
  }),
  auditPartition: (tenantId: string): string => `${tenant(tenantId)}#AUDIT`,
} as const;

/** Day partitions (UTC) a minute-rollup query over [fromMs, toMs) has to read. */
export function daysCovering(fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  if (toMs <= fromMs) return out;
  let day = Math.floor(fromMs / TIME.DAY_MS) * TIME.DAY_MS;
  while (day < toMs) {
    out.push(day);
    day += TIME.DAY_MS;
  }
  return out;
}

/** Month partitions (UTC) an hour-rollup query over [fromMs, toMs) has to read. */
export function monthsCovering(fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  if (toMs <= fromMs) return out;
  const start = new Date(fromMs);
  let cursor = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
  while (cursor < toMs) {
    out.push(cursor);
    const d = new Date(cursor);
    cursor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  }
  return out;
}
