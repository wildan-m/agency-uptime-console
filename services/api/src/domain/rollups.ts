import {
  addToHistogram,
  bucketAttribute,
  bucketIndex,
  BUCKET_COUNT,
  emptyHistogram,
  mergeHistograms,
  percentile,
  type Histogram,
} from './histogram.js';

/** Aggregate of probe results for one check over one time bucket (minute, hour or wider). */
export interface Rollup {
  startMs: number;
  count: number;
  failures: number;
  latencySumMs: number;
  /** Probes that produced a response time (timeouts and connection errors do not). */
  timedCount: number;
  hist: Histogram;
}

export interface ProbeReading {
  ok: boolean;
  latencyMs: number | null;
}

export function emptyRollup(startMs: number): Rollup {
  return { startMs, count: 0, failures: 0, latencySumMs: 0, timedCount: 0, hist: emptyHistogram() };
}

export function addReading(rollup: Rollup, reading: ProbeReading): Rollup {
  const timed = reading.latencyMs !== null;
  return {
    startMs: rollup.startMs,
    count: rollup.count + 1,
    failures: rollup.failures + (reading.ok ? 0 : 1),
    latencySumMs: rollup.latencySumMs + (timed ? Math.round(reading.latencyMs!) : 0),
    timedCount: rollup.timedCount + (timed ? 1 : 0),
    hist: timed ? addToHistogram(rollup.hist, reading.latencyMs!) : rollup.hist,
  };
}

export function mergeRollups(a: Rollup, b: Rollup): Rollup {
  return {
    startMs: Math.min(a.startMs, b.startMs),
    count: a.count + b.count,
    failures: a.failures + b.failures,
    latencySumMs: a.latencySumMs + b.latencySumMs,
    timedCount: a.timedCount + b.timedCount,
    hist: mergeHistograms(a.hist, b.hist),
  };
}

export function mergeAll(startMs: number, rollups: Rollup[]): Rollup {
  return rollups.reduce((acc, r) => mergeRollups(acc, r), emptyRollup(startMs));
}

/** Share of successful probes, 0..1, or null when nothing was probed. */
export function availability(r: Rollup): number | null {
  return r.count === 0 ? null : (r.count - r.failures) / r.count;
}

export function meanLatency(r: Rollup): number | null {
  return r.timedCount === 0 ? null : Math.round(r.latencySumMs / r.timedCount);
}

export function p50(r: Rollup): number | null {
  return percentile(r.hist, 0.5);
}

export function p95(r: Rollup): number | null {
  return percentile(r.hist, 0.95);
}

/** Flat attribute layout used for rollup items in DynamoDB (atomic ADD works on top-level numbers). */
export interface RollupAttributes {
  startMs: number;
  probes: number;
  failures: number;
  latencySumMs: number;
  timedCount: number;
  [bucket: `b${string}`]: number;
}

export function rollupToAttributes(r: Rollup): RollupAttributes {
  const attrs: RollupAttributes = {
    startMs: r.startMs,
    probes: r.count,
    failures: r.failures,
    latencySumMs: r.latencySumMs,
    timedCount: r.timedCount,
  };
  r.hist.forEach((count, i) => {
    if (count > 0) attrs[bucketAttribute(i) as `b${string}`] = count;
  });
  return attrs;
}

export function rollupFromAttributes(item: Record<string, unknown>): Rollup {
  const num = (v: unknown) => (typeof v === 'number' ? v : Number(v ?? 0));
  const hist = emptyHistogram();
  for (let i = 0; i < BUCKET_COUNT; i += 1) hist[i] = num(item[bucketAttribute(i)]);
  return {
    startMs: num(item.startMs),
    count: num(item.probes),
    failures: num(item.failures),
    latencySumMs: num(item.latencySumMs),
    timedCount: num(item.timedCount),
    hist,
  };
}

/**
 * UpdateItem pieces that fold one probe result into a rollup item with atomic counters. Two probe
 * regions writing the same minute at the same moment both land, and nothing is read first.
 */
export function rollupIncrement(reading: ProbeReading, startMs: number, expiresAt: number) {
  const names: Record<string, string> = {
    '#probes': 'probes',
    '#failures': 'failures',
    '#start': 'startMs',
    '#ttl': 'expiresAt',
  };
  const values: Record<string, number> = {
    ':one': 1,
    ':fail': reading.ok ? 0 : 1,
    ':start': startMs,
    ':ttl': expiresAt,
  };
  const adds = ['#probes :one', '#failures :fail'];
  if (reading.latencyMs !== null) {
    const bucket = bucketAttribute(bucketIndex(reading.latencyMs));
    names['#sum'] = 'latencySumMs';
    names['#timed'] = 'timedCount';
    names['#bucket'] = bucket;
    values[':lat'] = Math.round(reading.latencyMs);
    adds.push('#sum :lat', '#timed :one', '#bucket :one');
  }
  return {
    UpdateExpression: `ADD ${adds.join(', ')} SET #start = if_not_exists(#start, :start), #ttl = if_not_exists(#ttl, :ttl)`,
    ExpressionAttributeNames: names,
    ExpressionAttributeValues: values,
  };
}
