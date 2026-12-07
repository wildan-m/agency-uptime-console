import type { Channel } from '../domain/model.js';
import type { AlertMessage } from './messages.js';

export interface DeliveryResult {
  channelId: string;
  ok: boolean;
  /** SES message id, Slack response or outbox entry id. */
  reference: string | null;
  error: string | null;
}

/**
 * One interface for every way an alert leaves the system. The evaluator only knows this interface;
 * which implementation it gets (SES and Slack in AWS, the local outbox otherwise) is decided once at
 * start-up from configuration.
 */
export interface Notifier {
  deliver(channel: Channel, message: AlertMessage): Promise<DeliveryResult>;
}

/** Routes each channel to the notifier for its type. */
export class ChannelRouter implements Notifier {
  constructor(private readonly byType: Record<Channel['type'], Notifier>) {}

  async deliver(channel: Channel, message: AlertMessage): Promise<DeliveryResult> {
    try {
      return await this.byType[channel.type].deliver(channel, message);
    } catch (err) {
      return { channelId: channel.channelId, ok: false, reference: null, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
