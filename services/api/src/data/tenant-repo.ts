import { randomUUID } from 'node:crypto';
import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Role, TenantContext } from '../auth/context.js';
import { NotFoundError } from '../errors.js';
import { keys, RETENTION, ttlFrom } from '../domain/keys.js';
import type { AuditEntry, Channel, Check, CheckStatus, Member, Site, Tenant } from '../domain/model.js';
import { db, isConditionalFailure, queryAll, table } from './dynamo.js';
import type { Scope } from './scope.js';

type Item = Record<string, unknown>;

function strip<T>(item: Item | undefined, ...extra: string[]): T | null {
  if (!item) return null;
  const copy: Item = { ...item };
  // Key and TTL attributes only: `type` is a real field on channels (email or slack).
  for (const k of ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'expiresAt', ...extra]) delete copy[k];
  return copy as T;
}

async function bySkPrefix<T>(scope: Scope, prefix: string): Promise<T[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :prefix)',
    ExpressionAttributeValues: { ':pk': keys.tenantPartition(scope.tenantId), ':prefix': prefix },
  });
  return items.map((i) => strip<T>(i)!).filter(Boolean);
}

export async function getTenant(scope: Scope): Promise<Tenant> {
  const res = await db().send(new GetCommand({ TableName: table(), Key: keys.tenantProfile(scope.tenantId) }));
  const tenant = strip<Tenant>(res.Item);
  if (!tenant) throw new NotFoundError('Tenant not found.');
  return tenant;
}

/** Tenant ids for scheduled jobs. */
export async function listTenantIds(): Promise<string[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk',
    ExpressionAttributeValues: { ':pk': 'TENANTS' },
  });
  return items.map((i) => String(i.SK));
}

export const listSites = (scope: Scope) => bySkPrefix<Site>(scope, 'SITE#');
export const listChecks = (scope: Scope) => bySkPrefix<Check>(scope, 'CHECK#');
export const listStatuses = (scope: Scope) => bySkPrefix<CheckStatus>(scope, 'STATUS#');
export const listChannels = (scope: Scope) => bySkPrefix<Channel>(scope, 'CHANNEL#');
export const listMembers = (scope: Scope) => bySkPrefix<Member>(scope, 'USER#');

/** Returns null both when the check does not exist and when it belongs to another tenant. */
export async function getCheck(scope: Scope, checkId: string): Promise<Check | null> {
  const res = await db().send(new GetCommand({ TableName: table(), Key: keys.check(scope.tenantId, checkId) }));
  return strip<Check>(res.Item);
}

export async function getStatus(scope: Scope, checkId: string): Promise<CheckStatus | null> {
  const res = await db().send(new GetCommand({ TableName: table(), Key: keys.checkStatus(scope.tenantId, checkId) }));
  return strip<CheckStatus>(res.Item);
}

export async function getChannel(scope: Scope, channelId: string): Promise<Channel | null> {
  const res = await db().send(new GetCommand({ TableName: table(), Key: keys.channel(scope.tenantId, channelId) }));
  return strip<Channel>(res.Item);
}

/** Every enabled check of every tenant, for the probe job (GSI1, keys only plus the check body). */
export async function listAllChecksForProbe(): Promise<Array<Check & { tenantId: string }>> {
  const items = await queryAll({
    IndexName: 'GSI1',
    KeyConditionExpression: 'GSI1PK = :pk',
    ExpressionAttributeValues: { ':pk': 'CHECKS' },
  });
  return items
    .map((i) => ({ ...(strip<Check>(i) as Check), tenantId: String(i.GSI1SK).split('#')[0]! }))
    .filter((c) => c.enabled);
}

/** Changes a member's role inside the caller's tenant. A user of another tenant is simply not found. */
export async function setMemberRole(ctx: TenantContext, userId: string, role: Role): Promise<Member> {
  try {
    const res = await db().send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.member(ctx.tenantId, userId),
        UpdateExpression: 'SET #role = :role',
        ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeNames: { '#role': 'role' },
        ExpressionAttributeValues: { ':role': role },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return strip<Member>(res.Attributes)!;
  } catch (err) {
    if (isConditionalFailure(err)) throw new NotFoundError('No such member in this tenant.');
    throw err;
  }
}

export async function appendAudit(ctx: TenantContext, action: string, detail: string, nowMs = Date.now()): Promise<void> {
  await db().send(
    new PutCommand({
      TableName: table(),
      Item: {
        ...keys.audit(ctx.tenantId, nowMs, randomUUID()),
        at: new Date(nowMs).toISOString(),
        actor: ctx.username,
        action,
        detail,
        expiresAt: ttlFrom(nowMs, RETENTION.auditMs),
      },
    }),
  );
}

export async function listAudit(ctx: TenantContext, limit = 50): Promise<AuditEntry[]> {
  const items = await queryAll(
    {
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': keys.auditPartition(ctx.tenantId) },
      ScanIndexForward: false,
      Limit: limit,
    },
    limit,
  );
  return items.map((i) => strip<AuditEntry>(i)!);
}
