import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import type { Channel } from '../domain/model.js';
import { renderSlack, type AlertMessage } from './messages.js';
import type { DeliveryResult, Notifier } from './notifier.js';

/**
 * Posts to a Slack incoming webhook. Webhook URLs are credentials, so the channel item only holds
 * the name of a Secrets Manager secret; the URL is fetched at send time and cached for 5 minutes.
 */
export class SlackNotifier implements Notifier {
  private readonly cache = new Map<string, { url: string; until: number }>();

  constructor(
    private readonly secrets: SecretsManagerClient,
    private readonly timeoutMs = 4000,
  ) {}

  private async webhookUrl(secretRef: string): Promise<string> {
    const hit = this.cache.get(secretRef);
    if (hit && hit.until > Date.now()) return hit.url;
    const res = await this.secrets.send(new GetSecretValueCommand({ SecretId: secretRef }));
    const url = res.SecretString?.trim();
    if (!url?.startsWith('https://hooks.slack.com/')) throw new Error('Secret does not hold a Slack webhook URL');
    this.cache.set(secretRef, { url, until: Date.now() + 5 * 60_000 });
    return url;
  }

  async deliver(channel: Channel, message: AlertMessage): Promise<DeliveryResult> {
    if (!channel.secretRef) throw new Error(`Channel ${channel.channelId} has no webhook secret`);
    const res = await fetch(await this.webhookUrl(channel.secretRef), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(renderSlack(message)),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const body = await res.text();
    if (!res.ok) return { channelId: channel.channelId, ok: false, reference: null, error: `Slack returned ${res.status}: ${body}` };
    return { channelId: channel.channelId, ok: true, reference: body, error: null };
  }
}
