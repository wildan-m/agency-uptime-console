import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import type { Channel } from '../domain/model.js';
import { renderEmail, type AlertMessage } from './messages.js';
import type { DeliveryResult, Notifier } from './notifier.js';

/** Sends alert email through Amazon SES (v2 API) from a verified sender identity. */
export class SesNotifier implements Notifier {
  constructor(
    private readonly client: SESv2Client,
    private readonly from: string,
  ) {}

  async deliver(channel: Channel, message: AlertMessage): Promise<DeliveryResult> {
    const email = renderEmail(message);
    const to = channel.target.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: to },
        Content: {
          Simple: {
            Subject: { Data: email.subject, Charset: 'UTF-8' },
            Body: { Text: { Data: email.text, Charset: 'UTF-8' }, Html: { Data: email.html, Charset: 'UTF-8' } },
          },
        },
        EmailTags: [
          { Name: 'tenant', Value: message.tenantId },
          { Name: 'kind', Value: message.kind },
        ],
      }),
    );
    return { channelId: channel.channelId, ok: true, reference: res.MessageId ?? null, error: null };
  }
}
