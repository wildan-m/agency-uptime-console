import { describe, expect, it } from 'vitest';
import { bucketIndex, emptyHistogram, LATENCY_BOUNDS_MS, mergeHistograms, percentile } from '../src/domain/histogram.js';
import {
  addReading,
  availability,
  emptyRollup,
  meanLatency,
  mergeAll,
  mergeRollups,
  p50,
  p95,
  rollupFromAttributes,
  rollupIncrement,
  rollupToAttributes,
} from '../src/domain/rollups.js';

const readings = (latencies: Array<number | null>, failEvery = 0) =>
  latencies.map((latencyMs, i) => ({ ok: failEvery === 0 || (i + 1) % failEvery !== 0, latencyMs }));

describe('latency histogram', () => {
  it('places values in the first bucket whose upper bound holds them', () => {
    expect(bucketIndex(0)).toBe(0);
    expect(bucketIndex(25)).toBe(0);
    expect(bucketIndex(25.1)).toBe(1);
    expect(bucketIndex(1000)).toBe(LATENCY_BOUNDS_MS.indexOf(1000));
    expect(bucketIndex(999_999)).toBe(LATENCY_BOUNDS_MS.length - 1);
  });

  it('interpolates percentiles inside a bucket', () => {
    const h = emptyHistogram();
    h[bucketIndex(120)] = 10; // ten probes in (100, 150]
    expect(percentile(h, 0.5)).toBe(125);
    expect(percentile(h, 1)).toBe(150);
    expect(percentile(emptyHistogram(), 0.95)).toBeNull();
  });

  it('reports the lower bound for the open-ended bucket', () => {
    const h = emptyHistogram();
    h[h.length - 1] = 3;
    expect(percentile(h, 0.95)).toBe(10000);
  });
});

describe('rollups', () => {
  const minuteA = readings([110, 130, 140, 900, null], 5);
  const minuteB = readings([95, 105, 120, 2100, 140, 160]);

  it('counts probes, failures and timed probes', () => {
    const r = minuteA.reduce(addReading, emptyRollup(0));
    expect(r.count).toBe(5);
    expect(r.failures).toBe(1);
    expect(r.timedCount).toBe(4);
    expect(availability(r)).toBe(0.8);
    expect(meanLatency(r)).toBe(Math.round((110 + 130 + 140 + 900) / 4));
  });

  it('gives the same answer whether merged from parts or built from all probes', () => {
    const a = minuteA.reduce(addReading, emptyRollup(0));
    const b = minuteB.reduce(addReading, emptyRollup(60_000));
    const whole = [...minuteA, ...minuteB].reduce(addReading, emptyRollup(0));
    const merged = mergeRollups(a, b);
    expect(merged).toEqual(whole);
    expect(p95(merged)).toBe(p95(whole));
    expect(mergeAll(0, [a, b])).toEqual(whole);
    expect(mergeHistograms(a.hist, b.hist)).toEqual(whole.hist);
  });

  it('keeps p50 below p95 and both within the data range', () => {
    const r = readings(Array.from({ length: 200 }, (_, i) => 80 + (i % 50) * 4)).reduce(addReading, emptyRollup(0));
    expect(p50(r)!).toBeLessThan(p95(r)!);
    expect(p95(r)!).toBeLessThanOrEqual(300);
    expect(p50(r)!).toBeGreaterThanOrEqual(75);
  });

  it('round-trips through the DynamoDB attribute layout', () => {
    const r = [...minuteA, ...minuteB].reduce(addReading, emptyRollup(1_700_000_000_000));
    expect(rollupFromAttributes(rollupToAttributes(r) as unknown as Record<string, unknown>)).toEqual(r);
  });

  it('builds an atomic ADD update for one probe result', () => {
    const timed = rollupIncrement({ ok: true, latencyMs: 130 }, 0, 99);
    expect(timed.UpdateExpression).toContain('ADD #probes :one, #failures :fail, #sum :lat, #timed :one, #bucket :one');
    expect(timed.ExpressionAttributeNames['#bucket']).toBe(`b${String(bucketIndex(130)).padStart(2, '0')}`);
    expect(timed.ExpressionAttributeValues[':fail']).toBe(0);
    const timeout = rollupIncrement({ ok: false, latencyMs: null }, 0, 99);
    expect(timeout.UpdateExpression).not.toContain('#bucket');
    expect(timeout.ExpressionAttributeValues[':fail']).toBe(1);
  });
});
