import { randomBytes } from 'node:crypto';
import { inject } from 'vitest';
import { resetConfig } from '../../src/config.js';
import { resetDb } from '../../src/data/dynamo.js';
import { recreateTable } from '../../src/local/table.js';

/** Points the data layer at a fresh, uniquely named table in DynamoDB Local. */
export async function useFreshTable(): Promise<string> {
  const name = `it-${randomBytes(4).toString('hex')}`;
  Object.assign(process.env, {
    TABLE_NAME: name,
    DYNAMODB_ENDPOINT: inject('dynamoEndpoint'),
    AWS_REGION: 'eu-west-1',
  });
  resetConfig();
  resetDb();
  await recreateTable();
  return name;
}
