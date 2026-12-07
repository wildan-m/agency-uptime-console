import { AthenaClient } from '@aws-sdk/client-athena';
import { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import { FirehoseClient } from '@aws-sdk/client-firehose';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { FirehoseSink, type ArchiveSink } from './archive/archive.js';
import { AthenaHistoryEngine, type HistoryEngine } from './archive/history.js';
import { CognitoDirectory, type Directory } from './auth/directory.js';
import { config } from './config.js';
import { ChannelRouter, type Notifier } from './notify/notifier.js';
import { OutboxNotifier } from './notify/outbox.js';
import { SesNotifier } from './notify/ses.js';
import { SlackNotifier } from './notify/slack.js';

export interface Services {
  history: HistoryEngine;
  directory: Directory;
  notifier: Notifier;
  archive: ArchiveSink;
  now: () => number;
}

/**
 * Collaborators chosen from configuration, built on first use so each Lambda only creates the
 * clients its own routes need. The local runner and the tests replace them with `provide`.
 */
const factories: { [K in keyof Services]: () => Services[K] } = {
  history: () => {
    const cfg = config();
    if (cfg.historyEngine !== 'athena') throw new Error('The DuckDB history engine is provided by the local runner');
    return new AthenaHistoryEngine(new AthenaClient({ region: cfg.region }), cfg.athena.workGroup, cfg.athena.database, cfg.athena.table);
  },
  directory: () => {
    const cfg = config();
    if (!cfg.userPoolId) throw new Error('USER_POOL_ID is not set');
    return new CognitoDirectory(new CognitoIdentityProviderClient({ region: cfg.region }), cfg.userPoolId);
  },
  notifier: () => {
    const cfg = config();
    if (cfg.notifier === 'outbox') {
      const outbox = new OutboxNotifier(cfg.outboxFile);
      return new ChannelRouter({ email: outbox, slack: outbox });
    }
    return new ChannelRouter({
      email: new SesNotifier(new SESv2Client({ region: cfg.region }), cfg.sesFrom),
      slack: new SlackNotifier(new SecretsManagerClient({ region: cfg.region })),
    });
  },
  archive: () => {
    const cfg = config();
    if (!cfg.firehoseStream) throw new Error('FIREHOSE_STREAM is not set');
    return new FirehoseSink(new FirehoseClient({ region: cfg.region }), cfg.firehoseStream);
  },
  now: () => () => Date.now(),
};

const built: Partial<Services> = {};

export function services(): Services {
  return new Proxy({} as Services, {
    get: (_target, prop: keyof Services) => {
      if (!(prop in factories)) return undefined;
      (built as Record<string, unknown>)[prop] ??= factories[prop]();
      return built[prop];
    },
  });
}

export function provide(overrides: Partial<Services>): void {
  Object.assign(built, overrides);
}
