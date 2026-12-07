const MINUTE = 60_000;

/** Candidate spacings between axis ticks, smallest first: 5 minutes up to a week. */
const STEPS = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2 * 1440, 3 * 1440, 7 * 1440].map((m) => m * MINUTE);

/** How far the zone's wall clock is ahead of UTC at instant t, in ms. */
function zoneOffsetMs(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(t));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return wallClock - Math.floor(t / 1000) * 1000;
}

/**
 * Axis ticks on round wall-clock times in the tenant's zone (every 10 minutes, every 3 hours, every
 * midnight and so on), with the step picked so the range gets at most `maxTicks` labels. Letting the
 * chart choose numeric ticks puts them at uneven times, and a day label can go missing.
 */
export function timeTicks(fromMs: number, toMs: number, timeZone: string, maxTicks = 10): number[] {
  const span = toMs - fromMs;
  const step = STEPS.find((s) => span / s <= maxTicks) ?? STEPS[STEPS.length - 1];
  const offset = zoneOffsetMs(fromMs, timeZone);
  const ticks: number[] = [];
  for (let wall = Math.ceil((fromMs + offset) / step) * step; ; wall += step) {
    // Back from wall-clock time to an instant, with the offset in force at that moment (DST).
    const t = wall - zoneOffsetMs(wall - offset, timeZone);
    if (t > toMs) break;
    if (t >= fromMs) ticks.push(t);
  }
  return ticks;
}
