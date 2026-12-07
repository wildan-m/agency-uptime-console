import { FirehoseClient, PutRecordBatchCommand } from '@aws-sdk/client-firehose';
import { dayStamp } from '../domain/ids.js';
import type { ProbeResult } from '../domain/model.js';

/**
 * One probe result as it is kept in the S3 archive. `tenant_id` and `dt` become the Hive partition
 * folders (raw/tenant_id=<t>/dt=<yyyy-mm-dd>/) through Firehose dynamic partitioning; the other
 * fields are the Parquet columns of the Glue table.
 */
export interface ArchiveRow {
  tenant_id: string;
  dt: string;
  check_id: string;
  region: string;
  ts_ms: number;
  ok: boolean;
  status_code: number | null;
  latency_ms: number | null;
  error: string | null;
}

export function toArchiveRow(r: ProbeResult): ArchiveRow {
  return {
    tenant_id: r.tenantId,
    dt: dayStamp(r.atMs),
    check_id: r.checkId,
    region: r.region,
    ts_ms: r.atMs,
    ok: r.ok,
    status_code: r.statusCode,
    latency_ms: r.latencyMs === null ? null : Math.round(r.latencyMs),
    error: r.error,
  };
}

export interface ArchiveSink {
  write(rows: ArchiveRow[]): Promise<void>;
}

/** Sends rows to the Firehose stream that buffers, converts to Parquet and writes them to S3. */
export class FirehoseSink implements ArchiveSink {
  constructor(
    private readonly client: FirehoseClient,
    private readonly stream: string,
  ) {}

  async write(rows: ArchiveRow[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      let batch = rows.slice(i, i + 500).map((row) => ({ Data: Buffer.from(`${JSON.stringify(row)}\n`) }));
      for (let attempt = 0; batch.length > 0; attempt += 1) {
        if (attempt > 4) throw new Error(`Firehose rejected ${batch.length} records after retries`);
        const res = await this.client.send(new PutRecordBatchCommand({ DeliveryStreamName: this.stream, Records: batch }));
        if (!res.FailedPutCount) break;
        batch = batch.filter((_, idx) => res.RequestResponses?.[idx]?.ErrorCode);
        await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      }
    }
  }
}
