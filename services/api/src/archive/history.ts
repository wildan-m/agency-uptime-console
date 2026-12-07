import {
  AthenaClient,
  GetQueryExecutionCommand,
  GetQueryResultsCommand,
  StartQueryExecutionCommand,
} from '@aws-sdk/client-athena';
import { assertId, dayStamp, TIME } from '../domain/ids.js';
import { pointFromAggregates, type SeriesPoint } from '../domain/series.js';
import type { Scope } from '../data/scope.js';

export type Dialect = 'athena' | 'duckdb';

export interface HistoryQuery {
  sql: string;
  /** Positional values for the `?` placeholders, in order. The tenant id is always first. */
  params: Array<string | number>;
}

export interface HistoryRow {
  bucketMs: number;
  probes: number;
  failures: number;
  p50: number | null;
  p95: number | null;
}

export interface HistoryEngine {
  run(query: HistoryQuery): Promise<HistoryRow[]>;
}

const PERCENTILE: Record<Dialect, (col: string, q: number) => string> = {
  athena: (col, q) => `approx_percentile(${col}, ${q})`,
  duckdb: (col, q) => `approx_quantile(${col}, ${q})`,
};

/**
 * Builds the archive query for one check. The tenant predicate is part of the fixed SQL text and its
 * value comes from the verified scope, so no caller input can widen or remove it. In Athena the
 * `tenant_id` partition uses injected projection, which makes the engine itself reject any query
 * that does not pin a single tenant. Only the bucket width is inlined, and it is a server-side
 * integer from the range table.
 */
export function buildHistoryQuery(
  dialect: Dialect,
  scope: Scope,
  checkId: string,
  fromMs: number,
  toMs: number,
  bucketMs: number,
): HistoryQuery {
  if (!Number.isInteger(bucketMs) || bucketMs < TIME.MINUTE_MS) throw new Error('Invalid bucket width');
  const sql = [
    'SELECT',
    `  CAST(floor(ts_ms / ${bucketMs}) * ${bucketMs} AS BIGINT) AS bucket_ms,`,
    '  count(*) AS probes,',
    '  sum(CASE WHEN ok THEN 0 ELSE 1 END) AS failures,',
    `  ${PERCENTILE[dialect]('latency_ms', 0.5)} AS p50_ms,`,
    `  ${PERCENTILE[dialect]('latency_ms', 0.95)} AS p95_ms`,
    'FROM probe_results',
    'WHERE tenant_id = ?',
    '  AND check_id = ?',
    '  AND dt BETWEEN ? AND ?',
    '  AND ts_ms >= ? AND ts_ms < ?',
    'GROUP BY 1',
    'ORDER BY 1',
  ].join('\n');
  return {
    sql,
    params: [
      assertId('tenant id', scope.tenantId),
      assertId('check id', checkId),
      dayStamp(fromMs),
      dayStamp(toMs - 1),
      fromMs,
      toMs,
    ],
  };
}

/** Lays archive buckets onto the full grid so missing buckets show as gaps. */
export function historyToPoints(rows: HistoryRow[], fromMs: number, toMs: number, bucketMs: number, latencyBudgetMs: number): SeriesPoint[] {
  const byBucket = new Map(rows.map((r) => [r.bucketMs, r]));
  const points: SeriesPoint[] = [];
  for (let t = Math.floor(fromMs / bucketMs) * bucketMs; t < toMs; t += bucketMs) {
    const row = byBucket.get(t);
    points.push(
      row
        ? pointFromAggregates(t, row.probes, row.failures, row.p50, row.p95, latencyBudgetMs)
        : { t, probes: 0, failures: 0, availability: null, p50: null, p95: null, status: 'no-data' },
    );
  }
  return points;
}

/**
 * Athena runner: parameterised execution in a dedicated workgroup (which enforces the result
 * location, encryption and a per-query scan limit), polled until it finishes.
 */
export class AthenaHistoryEngine implements HistoryEngine {
  constructor(
    private readonly client: AthenaClient,
    private readonly workGroup: string,
    private readonly database: string,
    private readonly table: string,
    private readonly timeoutMs = 25_000,
  ) {}

  async run(query: HistoryQuery): Promise<HistoryRow[]> {
    const sql = query.sql.replace('FROM probe_results', `FROM "${this.database}"."${this.table}"`);
    const start = await this.client.send(
      new StartQueryExecutionCommand({
        QueryString: sql,
        WorkGroup: this.workGroup,
        QueryExecutionContext: { Database: this.database },
        // Athena takes parameters as SQL literals: strings quoted, numbers bare. Both kinds were
        // validated above (ids match [a-z0-9-], dates are generated), so quoting cannot be escaped.
        ExecutionParameters: query.params.map((p) => (typeof p === 'number' ? String(p) : `'${p}'`)),
      }),
    );
    const id = start.QueryExecutionId!;
    const deadline = Date.now() + this.timeoutMs;
    for (let delay = 200; ; delay = Math.min(delay * 1.5, 1500)) {
      const exec = await this.client.send(new GetQueryExecutionCommand({ QueryExecutionId: id }));
      const state = exec.QueryExecution?.Status?.State;
      if (state === 'SUCCEEDED') break;
      if (state === 'FAILED' || state === 'CANCELLED') {
        throw new Error(`Athena query ${state}: ${exec.QueryExecution?.Status?.StateChangeReason ?? 'no reason'}`);
      }
      if (Date.now() > deadline) throw new Error('Athena query timed out');
      await new Promise((r) => setTimeout(r, delay));
    }
    const rows: HistoryRow[] = [];
    let NextToken: string | undefined;
    let header = true;
    do {
      const page = await this.client.send(new GetQueryResultsCommand({ QueryExecutionId: id, NextToken }));
      for (const row of page.ResultSet?.Rows ?? []) {
        if (header) {
          header = false;
          continue;
        }
        const v = (row.Data ?? []).map((d) => d.VarCharValue);
        rows.push({
          bucketMs: Number(v[0]),
          probes: Number(v[1]),
          failures: Number(v[2]),
          p50: v[3] === undefined ? null : Number(v[3]),
          p95: v[4] === undefined ? null : Number(v[4]),
        });
      }
      NextToken = page.NextToken;
    } while (NextToken);
    return rows;
  }
}
