import type { ScheduledEvent } from 'aws-lambda';
import { config } from '../config.js';
import { floorToMinute } from '../domain/ids.js';
import { HttpNetwork } from '../probe/network.js';
import { runProbeRound } from '../probe/probe-runner.js';
import { services } from '../services.js';

const network = new HttpNetwork();

/** EventBridge Scheduler, every minute. The scheduled time (not the start time) keys the results. */
export async function handler(event: Pick<ScheduledEvent, 'time'>) {
  const atMs = floorToMinute(Date.parse(event.time) || Date.now());
  const summary = await runProbeRound({ region: config().probeRegion, network, sink: services().archive, atMs });
  console.log(JSON.stringify({ level: 'info', msg: 'probe round', ...summary }));
  return summary;
}
