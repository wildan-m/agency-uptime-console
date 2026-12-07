import type { Severity } from '../domain/alerts.js';

export interface AlertMessage {
  tenantId: string;
  tenantName: string;
  ruleName: string;
  ruleDescription: string;
  checkName: string;
  checkUrl: string;
  severity: Severity;
  kind: 'firing' | 'resolved';
  value: string;
  atMs: number;
  consoleLink: string;
  /** Stable per alert episode; receivers can use it to thread or de-duplicate messages. */
  fingerprint: string;
}

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function headline(m: AlertMessage): string {
  return m.kind === 'firing'
    ? `[${m.severity.toUpperCase()}] ${m.ruleName} on ${m.checkName}`
    : `[RESOLVED] ${m.ruleName} on ${m.checkName}`;
}

export function renderEmail(m: AlertMessage): EmailContent {
  const when = new Date(m.atMs).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const status = m.kind === 'firing' ? 'is firing' : 'has resolved';
  const lines = [
    `${m.ruleName} ${status} for ${m.checkName} (${m.tenantName}).`,
    '',
    `Condition: ${m.ruleDescription}`,
    `Current value: ${m.value}`,
    `Endpoint: ${m.checkUrl}`,
    `Time: ${when}`,
    '',
    `Open in the console: ${m.consoleLink}`,
    '',
    `Alert id: ${m.fingerprint}`,
  ];
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;color:#0f172a">
<p style="font-size:16px"><strong>${escapeHtml(m.ruleName)}</strong> ${status} for <strong>${escapeHtml(m.checkName)}</strong> (${escapeHtml(m.tenantName)}).</p>
<table cellpadding="4" style="font-size:14px">
<tr><td style="color:#64748b">Condition</td><td>${escapeHtml(m.ruleDescription)}</td></tr>
<tr><td style="color:#64748b">Current value</td><td>${escapeHtml(m.value)}</td></tr>
<tr><td style="color:#64748b">Endpoint</td><td>${escapeHtml(m.checkUrl)}</td></tr>
<tr><td style="color:#64748b">Time</td><td>${when}</td></tr>
</table>
<p><a href="${escapeHtml(m.consoleLink)}">Open in the console</a></p>
<p style="font-size:12px;color:#94a3b8">Alert id ${escapeHtml(m.fingerprint)}</p>
</body></html>`;
  return { subject: headline(m), text: lines.join('\n'), html };
}

/** Slack incoming-webhook payload (Block Kit). */
export function renderSlack(m: AlertMessage): Record<string, unknown> {
  const icon = m.kind === 'resolved' ? ':white_check_mark:' : m.severity === 'critical' ? ':red_circle:' : ':large_orange_circle:';
  return {
    text: `${headline(m)}: ${m.value}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `${icon} *${headline(m)}*\n${m.ruleDescription}` } },
      {
        type: 'section',
        fields: [
          { type: 'mrkdwn', text: `*Client*\n${m.tenantName}` },
          { type: 'mrkdwn', text: `*Value*\n${m.value}` },
          { type: 'mrkdwn', text: `*Endpoint*\n${m.checkUrl}` },
          { type: 'mrkdwn', text: `*Time*\n<!date^${Math.floor(m.atMs / 1000)}^{date_short_pretty} {time}|${new Date(m.atMs).toISOString()}>` },
        ],
      },
      {
        type: 'actions',
        elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in console' }, url: m.consoleLink }],
      },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `Alert id ${m.fingerprint}` }] },
    ],
  };
}
