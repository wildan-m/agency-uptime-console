/** Runtime settings, read from the Lambda environment (set by the SAM template) or the local runner. */
export interface Config {
  tableName: string;
  region: string;
  /** Set only when talking to DynamoDB Local. */
  dynamoEndpoint: string | null;
  historyEngine: 'athena' | 'duckdb';
  athena: { workGroup: string; database: string; table: string };
  archiveDir: string;
  firehoseStream: string | null;
  notifier: 'aws' | 'outbox';
  outboxFile: string;
  sesFrom: string;
  consoleUrl: string;
  probeRegion: string;
  userPoolId: string | null;
  directory: 'cognito' | 'local';
  localDirectoryFile: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    tableName: env.TABLE_NAME ?? 'UptimeConsole',
    region: env.AWS_REGION ?? 'eu-west-1',
    dynamoEndpoint: env.DYNAMODB_ENDPOINT ?? null,
    historyEngine: env.HISTORY_ENGINE === 'duckdb' ? 'duckdb' : 'athena',
    athena: {
      workGroup: env.ATHENA_WORKGROUP ?? 'uptime-console',
      database: env.ATHENA_DATABASE ?? 'uptime_console',
      table: env.ATHENA_TABLE ?? 'probe_results',
    },
    archiveDir: env.ARCHIVE_DIR ?? '.data/archive',
    firehoseStream: env.FIREHOSE_STREAM ?? null,
    notifier: env.NOTIFIER === 'outbox' ? 'outbox' : 'aws',
    outboxFile: env.OUTBOX_FILE ?? '.data/outbox.ndjson',
    sesFrom: env.SES_FROM ?? 'alerts@uptime.agency.test',
    consoleUrl: env.CONSOLE_URL ?? 'http://localhost:3420',
    probeRegion: env.PROBE_REGION ?? env.AWS_REGION ?? 'eu-west-1',
    userPoolId: env.USER_POOL_ID ?? null,
    directory: env.DIRECTORY === 'local' ? 'local' : 'cognito',
    localDirectoryFile: env.LOCAL_DIRECTORY_FILE ?? '.data/users.json',
  };
}

let cached: Config | null = null;

export function config(): Config {
  cached ??= loadConfig();
  return cached;
}

/** For tests and the local runner, which change the environment after import. */
export function resetConfig(): void {
  cached = null;
}
