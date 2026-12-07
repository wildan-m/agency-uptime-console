'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BucketStatus, SeriesPoint } from '@/lib/types';
import { timeTicks } from '@/lib/time-ticks';

const COLORS: Record<BucketStatus, string> = { up: '#16a34a', degraded: '#d97706', down: '#dc2626', 'no-data': '#94a3b8' };
const LABELS: Record<BucketStatus, string> = { up: 'Up', degraded: 'Degraded', down: 'Down', 'no-data': 'No data' };

interface Band {
  status: BucketStatus;
  x1: number;
  x2: number;
}

/** Consecutive buckets with the same non-up status become one shaded band behind the lines. */
function toBands(points: SeriesPoint[], bucketMs: number): Band[] {
  const out: Band[] = [];
  let current: Band | null = null;
  for (const p of points) {
    if (p.status === 'up') {
      current = null;
      continue;
    }
    if (current && current.status === p.status && current.x2 === p.t) {
      current.x2 = p.t + bucketMs;
    } else {
      current = { status: p.status, x1: p.t, x2: p.t + bucketMs };
      out.push(current);
    }
  }
  return out;
}

function formatter(timeZone: string, short: boolean) {
  const f = new Intl.DateTimeFormat('en-GB', short ? { timeZone, hour: '2-digit', minute: '2-digit', hour12: false } : { timeZone, day: '2-digit', month: 'short' });
  return (t: number) => f.format(new Date(t));
}

function TooltipBody({ point, timeZone }: { point: SeriesPoint | undefined; timeZone: string }) {
  if (!point) return null;
  const when = new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(point.t));
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">
        {when} <span style={{ color: COLORS[point.status] }}>● {LABELS[point.status]}</span>
      </div>
      {point.probes === 0 ? (
        <div>No probe results in this interval</div>
      ) : (
        <>
          <div>p95 {point.p95 ?? '–'} ms · p50 {point.p50 ?? '–'} ms</div>
          <div>
            {point.availability === null ? '–' : `${(point.availability * 100).toFixed(2)}%`} available · {point.failures} of {point.probes} probes failed
          </div>
        </>
      )}
    </div>
  );
}

export function SeriesChart({
  points,
  bucketMs,
  fromMs,
  toMs,
  budgetMs,
  timeZone,
  shortTicks,
}: {
  points: SeriesPoint[];
  bucketMs: number;
  fromMs: number;
  toMs: number;
  budgetMs: number;
  timeZone: string;
  shortTicks: boolean;
}) {
  const bands = toBands(points, bucketMs);
  const tick = formatter(timeZone, shortTicks);
  const ticks = timeTicks(fromMs, toMs, timeZone);
  const bars = points.map((p) => ({ t: p.t, availability: p.availability === null ? null : p.availability * 100, status: p.status, point: p }));
  const lowest = Math.min(100, ...bars.map((b) => b.availability ?? 100));
  const floor = lowest >= 99.5 ? 99 : lowest >= 95 ? 90 : 0;

  return (
    <div className="chart-stack">
      <div className="chart-title">Response time (ms)</div>
      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart data={points} syncId="series" margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
          {bands.map((b) => (
            <ReferenceArea key={`${b.status}-${b.x1}`} x1={b.x1} x2={b.x2} fill={COLORS[b.status]} fillOpacity={0.14} strokeOpacity={0} ifOverflow="hidden" />
          ))}
          <XAxis dataKey="t" type="number" scale="time" domain={[fromMs, toMs]} ticks={ticks} tickFormatter={tick} minTickGap={16} stroke="#94a3b8" fontSize={12} />
          <YAxis width={56} stroke="#94a3b8" fontSize={12} domain={[0, (max: number) => Math.max(max, budgetMs * 1.15)]} tickFormatter={(v: number) => String(Math.round(v))} />
          <ReferenceLine y={budgetMs} stroke="#64748b" strokeDasharray="5 4" label={{ value: `budget ${budgetMs} ms`, position: 'insideTopRight', fill: '#64748b', fontSize: 11 }} />
          <Tooltip content={(p) => <TooltipBody point={p.payload?.[0]?.payload as SeriesPoint | undefined} timeZone={timeZone} />} />
          <Legend verticalAlign="top" height={28} iconType="plainline" />
          <Line name="p95" type="monotone" dataKey="p95" stroke="#7c3aed" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
          <Line name="p50" type="monotone" dataKey="p50" stroke="#0ea5e9" strokeWidth={1.5} dot={false} connectNulls={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      <div className="chart-title">Availability (%)</div>
      <ResponsiveContainer width="100%" height={90}>
        <BarChart data={bars} syncId="series" margin={{ top: 4, right: 16, bottom: 0, left: 0 }} barCategoryGap={0}>
          <XAxis dataKey="t" type="number" scale="time" domain={[fromMs, toMs]} ticks={ticks} tickFormatter={tick} minTickGap={16} stroke="#94a3b8" fontSize={12} />
          <YAxis width={56} domain={[floor, 100]} allowDataOverflow stroke="#94a3b8" fontSize={12} ticks={[floor, 100]} />
          <Tooltip content={(p) => <TooltipBody point={(p.payload?.[0]?.payload as { point?: SeriesPoint } | undefined)?.point} timeZone={timeZone} />} cursor={{ fill: '#e2e8f0' }} />
          <Bar dataKey="availability" isAnimationActive={false} minPointSize={2}>
            {bars.map((b) => (
              <Cell key={b.t} fill={COLORS[b.status]} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
      <div className="legend-row">
        {(['up', 'degraded', 'down', 'no-data'] as BucketStatus[]).map((s) => (
          <span key={s} className="legend-item">
            <span className="legend-swatch" style={{ background: COLORS[s] }} /> {LABELS[s]}
          </span>
        ))}
      </div>
    </div>
  );
}
