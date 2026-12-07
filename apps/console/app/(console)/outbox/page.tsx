import type { Metadata } from 'next';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { Me, OutboxMessage } from '@/lib/types';

export const metadata: Metadata = { title: 'Outbox' };

function slackText(m: OutboxMessage): string {
  const lines: string[] = [];
  for (const block of m.slack?.blocks ?? []) {
    const text = (block.text as { text?: string } | undefined)?.text;
    if (text) lines.push(text);
    for (const f of (block.fields as Array<{ text: string }> | undefined) ?? []) lines.push(f.text.replace(/<!date\^\d+\^[^|]*\|([^>]+)>/, '$1'));
    for (const e of (block.elements as Array<{ text?: string | { text: string } }> | undefined) ?? []) {
      if (typeof e.text === 'string') lines.push(e.text);
    }
  }
  return lines.join('\n');
}

export default async function OutboxPage() {
  const [me, data] = await Promise.all([api<Me>('/v1/me'), api<{ messages: OutboxMessage[] }>('/v1/outbox')]);
  const tz = me.tenant.timezone;
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Outbox</h1>
          <p className="muted">When the console runs locally, alert email (SES) and Slack messages land here instead of being sent. Each entry is the exact payload the real channel would receive.</p>
        </div>
      </header>
      {data.messages.length === 0 ? <div className="card empty">No messages yet.</div> : null}
      <div className="outbox">
        {data.messages.map((m) => (
          <details key={m.id} className="card outbox-item">
            <summary>
              <span className={m.type === 'slack' ? 'tag slack' : 'tag email'}>{m.type === 'slack' ? 'Slack' : 'Email'}</span>
              <span className={m.kind === 'resolved' ? 'pill alert-resolved' : 'pill alert-firing'}>{m.kind === 'resolved' ? 'Resolved' : 'Firing'}</span>
              <span className="strong">{m.subject}</span>
              <span className="muted small">
                {m.channelName} · {dateTime(m.at, tz)}
              </span>
            </summary>
            <div className="outbox-body">
              <div className="muted small">To: {m.target}</div>
              <pre>{m.type === 'email' ? m.email?.text : slackText(m)}</pre>
            </div>
          </details>
        ))}
      </div>
    </>
  );
}
