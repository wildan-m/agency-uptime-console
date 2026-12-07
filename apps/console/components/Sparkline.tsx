'use client';

import { Line, LineChart, ReferenceLine, YAxis } from 'recharts';
import type { BucketStatus } from '@/lib/types';

export function Sparkline({ points, budget }: { points: Array<{ t: number; p95: number | null; status: BucketStatus }>; budget: number }) {
  const worst = points.some((p) => p.status === 'down') ? '#dc2626' : points.some((p) => p.status === 'degraded') ? '#d97706' : '#2563eb';
  const max = Math.max(budget * 1.1, ...points.map((p) => p.p95 ?? 0));
  return (
    <LineChart width={150} height={34} data={points} margin={{ top: 3, right: 2, bottom: 3, left: 2 }}>
      <YAxis hide domain={[0, max]} />
      <ReferenceLine y={budget} stroke="#cbd5e1" strokeDasharray="3 3" />
      <Line type="monotone" dataKey="p95" stroke={worst} strokeWidth={1.6} dot={false} isAnimationActive={false} connectNulls={false} />
    </LineChart>
  );
}
