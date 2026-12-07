import type { ScheduledEvent } from 'aws-lambda';
import { evaluateAll } from '../alerting/evaluator.js';
import { config } from '../config.js';
import { services } from '../services.js';

/** EventBridge Scheduler, every minute: alert rules of every tenant. */
export async function handler(event: Pick<ScheduledEvent, 'time'>) {
  const nowMs = Date.parse(event.time) || Date.now();
  const results = await evaluateAll(nowMs, { notifier: services().notifier, consoleUrl: config().consoleUrl });
  console.log(JSON.stringify({ level: 'info', msg: 'evaluation', results }));
  return results;
}
