import Link from 'next/link';
import { RANGE_LABELS } from '@/lib/format';
import type { RangeKey } from '@/lib/types';

export function RangePicker({ base, current }: { base: string; current: RangeKey }) {
  return (
    <div className="segmented" role="tablist" aria-label="Time range">
      {(Object.keys(RANGE_LABELS) as RangeKey[]).map((key) => (
        <Link key={key} href={`${base}?range=${key}`} className={key === current ? 'segment active' : 'segment'} role="tab" aria-selected={key === current} scroll={false}>
          {key}
        </Link>
      ))}
    </div>
  );
}
