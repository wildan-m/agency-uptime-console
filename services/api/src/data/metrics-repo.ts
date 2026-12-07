import { PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { floorToHour, floorToMinute, hourStamp, minuteStamp } from '../domain/ids.js';
import { daysCovering, keys, monthsCovering, RETENTION, ttlFrom } from '../domain/keys.js';
import type { ProbeResult } from '../domain/model.js';
import { rollupFromAttributes, rollupIncrement, type Rollup } from '../domain/rollups.js';
import { db, isConditionalFailure, queryAll, table } from './dynamo.js';
import type { Scope } from './scope.js';

/**
 * Stores one probe result and folds it into the 1-minute and 1-hour rollups.
 *
 * The raw put is conditional on the (check, minute, region) key not existing yet, and the rollups
 * are only incremented after it succeeds. A retried Lambda invocation therefore cannot count the
 * same probe twice. Returns false for such a duplicate.
 */
export async function recordProbeResult(result: ProbeResult): Promise<boolean> {
  const { tenantId, checkId, region, atMs } = result;
  try {
    await db().send(
      new PutCommand({
        TableName: table(),
        Item: {
          ...keys.raw(tenantId, checkId, atMs, region),
          atMs,
          region,
          ok: result.ok,
          statusCode: result.statusCode,
          latencyMs: result.latencyMs,
          error: result.error,
          remoteIp: result.remoteIp,
          expiresAt: ttlFrom(atMs, RETENTION.rawMs),
        },
        ConditionExpression: 'attribute_not_exists(PK)',
      }),
    );
  } catch (err) {
    if (isConditionalFailure(err)) return false;
    throw err;
  }

  const reading = { ok: result.ok, latencyMs: result.latencyMs };
  const minuteStart = floorToMinute(atMs);
  const hourStart = floorToHour(atMs);
  await Promise.all([
    db().send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.minuteRollup(tenantId, checkId, atMs),
        ...rollupIncrement(reading, minuteStart, ttlFrom(minuteStart, RETENTION.minuteRollupMs)),
      }),
    ),
    db().send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.hourRollup(tenantId, checkId, atMs),
        ...rollupIncrement(reading, hourStart, ttlFrom(hourStart, RETENTION.hourRollupMs)),
      }),
    ),
    db().send(
      new UpdateCommand({
        TableName: table(),
        Key: keys.checkStatus(tenantId, checkId),
        UpdateExpression:
          'SET checkId = :c, lastCheckedAt = :at, lastOk = :ok, lastStatusCode = :sc, lastLatencyMs = :lat, ' +
          `lastError = :err, lastRegion = :region${result.tlsExpiresAt ? ', tlsExpiresAt = :tls' : ''}`,
        // Older results arriving late must not overwrite a newer status.
        ConditionExpression: 'attribute_not_exists(lastCheckedAt) OR lastCheckedAt <= :at',
        ExpressionAttributeValues: {
          ':c': checkId,
          ':at': new Date(atMs).toISOString(),
          ':ok': result.ok,
          ':sc': result.statusCode,
          ':lat': result.latencyMs,
          ':err': result.error,
          ':region': region,
          ...(result.tlsExpiresAt ? { ':tls': result.tlsExpiresAt } : {}),
        },
      }),
    ).catch((err: unknown) => {
      if (!isConditionalFailure(err)) throw err;
    }),
  ]);
  return true;
}

/** 1-minute rollups for [fromMs, toMs), read from the day partitions the window touches. */
export async function readMinuteRollups(scope: Scope, checkId: string, fromMs: number, toMs: number): Promise<Rollup[]> {
  const pages = await Promise.all(
    daysCovering(fromMs, toMs).map((day) =>
      queryAll({
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': keys.minutePartition(scope.tenantId, checkId, day),
          ':from': minuteStamp(fromMs),
          ':to': minuteStamp(toMs - 1),
        },
      }),
    ),
  );
  return pages.flat().map(rollupFromAttributes);
}

/** 1-hour rollups for [fromMs, toMs), read from the month partitions the window touches. */
export async function readHourRollups(scope: Scope, checkId: string, fromMs: number, toMs: number): Promise<Rollup[]> {
  const pages = await Promise.all(
    monthsCovering(fromMs, toMs).map((month) =>
      queryAll({
        KeyConditionExpression: 'PK = :pk AND SK BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': keys.hourPartition(scope.tenantId, checkId, month),
          ':from': hourStamp(fromMs),
          ':to': hourStamp(toMs - 1),
        },
      }),
    ),
  );
  return pages.flat().map(rollupFromAttributes);
}

export interface RawRow {
  atMs: number;
  region: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
}

/** Raw probe results since `sinceMs`, newest first. */
export async function readRecentRaw(scope: Scope, checkId: string, sinceMs: number, limit = 200): Promise<RawRow[]> {
  const items = await queryAll(
    {
      KeyConditionExpression: 'PK = :pk AND SK >= :since',
      ExpressionAttributeValues: {
        ':pk': keys.rawPartition(scope.tenantId, checkId),
        ':since': minuteStamp(sinceMs),
      },
      ScanIndexForward: false,
      Limit: limit,
    },
    limit,
  );
  return items.map((i) => ({
    atMs: Number(i.atMs),
    region: String(i.region),
    ok: Boolean(i.ok),
    statusCode: (i.statusCode as number | null) ?? null,
    latencyMs: (i.latencyMs as number | null) ?? null,
    error: (i.error as string | null) ?? null,
  }));
}

/**
 * Failed probe rounds in a row, newest first. A round (one minute) fails when at least half of the
 * regions that probed in it failed, so one region's network trouble does not page anyone.
 */
export function consecutiveFailedRounds(rows: RawRow[]): number {
  const rounds = new Map<number, { total: number; failed: number }>();
  for (const r of rows) {
    const minute = floorToMinute(r.atMs);
    const round = rounds.get(minute) ?? { total: 0, failed: 0 };
    round.total += 1;
    if (!r.ok) round.failed += 1;
    rounds.set(minute, round);
  }
  let streak = 0;
  for (const minute of [...rounds.keys()].sort((a, b) => b - a)) {
    const round = rounds.get(minute)!;
    if (round.failed * 2 >= round.total) streak += 1;
    else break;
  }
  return streak;
}
