import { mkdir, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DuckDBInstance, type DuckDBAppender, type DuckDBConnection } from '@duckdb/node-api';
import type { ArchiveRow, ArchiveSink } from './archive.js';
import type { HistoryEngine, HistoryQuery, HistoryRow } from './history.js';

const quote = (path: string) => `'${path.replace(/'/g, "''")}'`;

/**
 * Local replacement for S3 + Firehose + Athena. Rows are staged in an in-process DuckDB table and
 * flushed to Hive-partitioned Parquet files (raw/tenant_id=<t>/dt=<d>/*.parquet), the same layout
 * Firehose writes in AWS. History queries run the Athena SQL (DuckDB dialect) over those files.
 */
export class LocalArchive implements ArchiveSink, HistoryEngine {
  private appender: DuckDBAppender | null = null;
  private staged = 0;

  private constructor(
    private readonly connection: DuckDBConnection,
    private readonly rawDir: string,
  ) {}

  static async open(archiveDir: string): Promise<LocalArchive> {
    const rawDir = resolve(archiveDir, 'raw');
    await mkdir(rawDir, { recursive: true });
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    await connection.run(`CREATE TABLE staging (
      tenant_id VARCHAR, dt VARCHAR, check_id VARCHAR, region VARCHAR, ts_ms BIGINT,
      ok BOOLEAN, status_code INTEGER, latency_ms INTEGER, error VARCHAR)`);
    return new LocalArchive(connection, rawDir);
  }

  /** Deletes every archived file (used before re-seeding). */
  async clear(): Promise<void> {
    await rm(this.rawDir, { recursive: true, force: true });
    await mkdir(this.rawDir, { recursive: true });
  }

  async write(rows: ArchiveRow[]): Promise<void> {
    this.appender ??= await this.connection.createAppender('staging');
    const a = this.appender;
    for (const r of rows) {
      a.appendVarchar(r.tenant_id);
      a.appendVarchar(r.dt);
      a.appendVarchar(r.check_id);
      a.appendVarchar(r.region);
      a.appendBigInt(BigInt(r.ts_ms));
      a.appendBoolean(r.ok);
      if (r.status_code === null) a.appendNull();
      else a.appendInteger(r.status_code);
      if (r.latency_ms === null) a.appendNull();
      else a.appendInteger(r.latency_ms);
      if (r.error === null) a.appendNull();
      else a.appendVarchar(r.error);
      a.endRow();
    }
    this.staged += rows.length;
  }

  /** Writes staged rows as new Parquet files, the way a Firehose buffer interval does. */
  async flush(): Promise<number> {
    if (this.appender) {
      this.appender.closeSync();
      this.appender = null;
    }
    if (this.staged === 0) return 0;
    const count = this.staged;
    await this.connection.run(
      `COPY (SELECT * FROM staging ORDER BY tenant_id, dt, check_id, ts_ms) TO ${quote(this.rawDir)}
       (FORMAT parquet, PARTITION_BY (tenant_id, dt), APPEND, FILENAME_PATTERN 'part-{uuid}', COMPRESSION zstd)`,
    );
    await this.connection.run('DELETE FROM staging');
    this.staged = 0;
    return count;
  }

  async fileCount(): Promise<number> {
    const entries = await readdir(this.rawDir, { recursive: true });
    return entries.filter((e) => String(e).endsWith('.parquet')).length;
  }

  async run(query: HistoryQuery): Promise<HistoryRow[]> {
    // The view is defined per query so files flushed since the last query are always included.
    const source = `read_parquet(${quote(join(this.rawDir, '*', '*', '*.parquet'))}, hive_partitioning = true, hive_types_autocast = false)`;
    const sql = query.sql.replace('FROM probe_results', `FROM ${source} AS probe_results`);
    const reader = await this.connection.runAndReadAll(sql, query.params);
    return reader.getRowObjectsJson().map((row) => ({
      bucketMs: Number(row.bucket_ms),
      probes: Number(row.probes),
      failures: Number(row.failures),
      p50: row.p50_ms === null ? null : Number(row.p50_ms),
      p95: row.p95_ms === null ? null : Number(row.p95_ms),
    }));
  }

  close(): void {
    this.appender?.closeSync();
    this.connection.closeSync();
  }
}
