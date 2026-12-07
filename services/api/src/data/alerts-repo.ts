import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { TenantContext } from '../auth/context.js';
import { ConflictError } from '../errors.js';
import type { AlertEvent, AlertRule, AlertState, Severity } from '../domain/alerts.js';
import { keys, RETENTION, ttlFrom } from '../domain/keys.js';
import { db, isConditionalFailure, queryAll, table } from './dynamo.js';
import type { Scope } from './scope.js';

type Item = Record<string, unknown>;

function clean<T>(item: Item): T {
  const { PK: _pk, SK: _sk, expiresAt: _ttl, ...rest } = item;
  return rest as T;
}

export async function listRules(scope: Scope): Promise<AlertRule[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
    ExpressionAttributeValues: { ':pk': keys.tenantPartition(scope.tenantId), ':p': 'RULE#' },
  });
  return items.map((i) => clean<AlertRule>(i));
}

export async function getRule(scope: Scope, ruleId: string): Promise<AlertRule | null> {
  const res = await db().send(new GetCommand({ TableName: table(), Key: keys.alertRule(scope.tenantId, ruleId) }));
  return res.Item ? clean<AlertRule>(res.Item) : null;
}

export async function putRule(ctx: TenantContext, rule: AlertRule, mode: 'create' | 'update'): Promise<void> {
  try {
    await db().send(
      new PutCommand({
        TableName: table(),
        Item: { ...keys.alertRule(ctx.tenantId, rule.ruleId), ...rule },
        ConditionExpression: mode === 'create' ? 'attribute_not_exists(PK)' : 'attribute_exists(PK)',
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) {
      throw new ConflictError(mode === 'create' ? 'A rule with this id already exists.' : 'Rule no longer exists.');
    }
    throw err;
  }
}

export async function deleteRule(ctx: TenantContext, ruleId: string): Promise<boolean> {
  try {
    await db().send(
      new DeleteCommand({
        TableName: table(),
        Key: keys.alertRule(ctx.tenantId, ruleId),
        ConditionExpression: 'attribute_exists(PK)',
      }),
    );
    return true;
  } catch (err) {
    if (isConditionalFailure(err)) return false;
    throw err;
  }
}

export async function listAlertStates(scope: Scope): Promise<AlertState[]> {
  const items = await queryAll({
    KeyConditionExpression: 'PK = :pk AND begins_with(SK, :p)',
    ExpressionAttributeValues: { ':pk': keys.tenantPartition(scope.tenantId), ':p': 'ALERTSTATE#' },
  });
  return items.map((i) => clean<AlertState>(i));
}

/**
 * Saves a state only if nobody else saved a newer one since it was read (optimistic locking on
 * `version`). Two overlapping evaluator runs therefore cannot both send the same notification:
 * the second write fails and that run drops its transition.
 */
export async function saveAlertState(scope: Scope, state: AlertState, readVersion: number): Promise<boolean> {
  try {
    await db().send(
      new PutCommand({
        TableName: table(),
        Item: { ...keys.alertState(scope.tenantId, state.ruleId, state.checkId), ...state, version: readVersion + 1 },
        ConditionExpression: readVersion === 0 ? 'attribute_not_exists(PK) OR #version = :v' : '#version = :v',
        ExpressionAttributeNames: { '#version': 'version' },
        ExpressionAttributeValues: { ':v': readVersion },
      }),
    );
    return true;
  } catch (err) {
    if (isConditionalFailure(err)) return false;
    throw err;
  }
}

export interface StoredAlertEvent extends AlertEvent {
  ruleName: string;
  checkName: string;
  severity: Severity;
  /** Channels the notification went to (empty when suppressed or not a notifying transition). */
  deliveredTo: string[];
}

export async function appendAlertEvent(scope: Scope, event: StoredAlertEvent): Promise<void> {
  await db().send(
    new PutCommand({
      TableName: table(),
      Item: {
        ...keys.alertEvent(scope.tenantId, event.atMs, event.ruleId, event.checkId),
        ...event,
        expiresAt: ttlFrom(event.atMs, RETENTION.alertEventMs),
      },
    }),
  );
}

export async function listAlertEvents(
  scope: Scope,
  opts: { limit?: number; sinceMs?: number; checkId?: string } = {},
): Promise<StoredAlertEvent[]> {
  const limit = opts.limit ?? 100;
  const items = await queryAll(
    {
      KeyConditionExpression: opts.sinceMs ? 'PK = :pk AND SK >= :since' : 'PK = :pk',
      ExpressionAttributeValues: {
        ':pk': keys.alertEventPartition(scope.tenantId),
        ...(opts.sinceMs ? { ':since': new Date(opts.sinceMs).toISOString() } : {}),
        ...(opts.checkId ? { ':check': opts.checkId } : {}),
      },
      ...(opts.checkId ? { FilterExpression: 'checkId = :check' } : {}),
      ScanIndexForward: false,
    },
    limit,
  );
  return items.map((i) => clean<StoredAlertEvent>(i));
}
