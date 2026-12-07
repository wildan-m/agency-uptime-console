import { toArchiveRow, type ArchiveSink } from '../archive/archive.js';
import { listAllChecksForProbe } from '../data/tenant-repo.js';
import { recordProbeResult } from '../data/metrics-repo.js';
import type { ProbeResult } from '../domain/model.js';
import type { Network } from './network.js';

export interface ProbeRoundSummary {
  region: string;
  checks: number;
  recorded: number;
  duplicates: number;
  failed: number;
  noResult: number;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * One probe round from one region: every enabled check configured for the region is probed, the
 * result stored with its rollups, and the batch handed to the archive. `atMs` is the scheduled
 * minute, which makes a retried round write the same keys (and be ignored as duplicates).
 */
export async function runProbeRound(opts: {
  region: string;
  network: Network;
  sink: ArchiveSink;
  atMs: number;
  concurrency?: number;
}): Promise<ProbeRoundSummary> {
  const checks = (await listAllChecksForProbe()).filter((c) => c.regions.includes(opts.region));
  const summary: ProbeRoundSummary = { region: opts.region, checks: checks.length, recorded: 0, duplicates: 0, failed: 0, noResult: 0 };
  const results = await mapLimit(checks, opts.concurrency ?? 16, async (check) => {
    const outcome = await opts.network.probe(check.tenantId, check, opts.region, opts.atMs);
    if (!outcome) {
      summary.noResult += 1;
      return null;
    }
    const result: ProbeResult = { tenantId: check.tenantId, checkId: check.checkId, region: opts.region, atMs: opts.atMs, ...outcome };
    const fresh = await recordProbeResult(result);
    if (!fresh) {
      summary.duplicates += 1;
      return null;
    }
    summary.recorded += 1;
    if (!result.ok) summary.failed += 1;
    return result;
  });
  const fresh = results.filter((r): r is ProbeResult => r !== null);
  if (fresh.length) await opts.sink.write(fresh.map(toArchiveRow));
  return summary;
}
