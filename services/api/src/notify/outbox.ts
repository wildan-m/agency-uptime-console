import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Channel } from '../domain/model.js';
import { renderEmail, renderSlack, type AlertMessage } from './messages.js';
import type { DeliveryResult, Notifier } from './notifier.js';

export interface OutboxEntry {
  id: string;
  tenantId: string;
  at: string;
  channelId: string;
  channelName: string;
  type: Channel['type'];
  target: string;
  kind: AlertMessage['kind'];
  subject: string;
  /** Exactly what SES or the Slack webhook would have received. */
  email?: ReturnType<typeof renderEmail>;
  slack?: Record<string, unknown>;
}

/**
 * Local stand-in for SES and Slack: renders the same payloads and appends them to an NDJSON file
 * that the console's Outbox page reads, so alert flows can be followed without sending anything.
 */
export class OutboxNotifier implements Notifier {
  constructor(private readonly file: string) {}

  async deliver(channel: Channel, message: AlertMessage): Promise<DeliveryResult> {
    const entry = buildOutboxEntry(channel, message);
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, `${JSON.stringify(entry)}\n`);
    return { channelId: channel.channelId, ok: true, reference: entry.id, error: null };
  }
}

export function buildOutboxEntry(channel: Channel, message: AlertMessage, id: string = randomUUID()): OutboxEntry {
  const email = renderEmail(message);
  return {
    id,
    tenantId: message.tenantId,
    at: new Date(message.atMs).toISOString(),
    channelId: channel.channelId,
    channelName: channel.name,
    type: channel.type,
    target: channel.target,
    kind: message.kind,
    subject: email.subject,
    ...(channel.type === 'email' ? { email } : { slack: renderSlack(message) }),
  };
}

/** Entries for one tenant, newest first. Other tenants' messages never leave this function. */
export async function readOutbox(file: string, tenantId: string, limit = 100): Promise<OutboxEntry[]> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  const entries: OutboxEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const entry = JSON.parse(line) as OutboxEntry;
    if (entry.tenantId === tenantId) entries.push(entry);
  }
  return entries.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
