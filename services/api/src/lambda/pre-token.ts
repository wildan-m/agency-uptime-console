import type { PreTokenGenerationV2TriggerEvent } from 'aws-lambda';
import { isValidId } from '../domain/ids.js';

/**
 * Cognito pre-token-generation trigger (event version V2_0). Access tokens do not carry custom user
 * attributes by default, so the tenant id is copied from the user's immutable `custom:tenant_id`
 * attribute into the access token. A user without a valid tenant cannot sign in at all.
 */
export async function handler(event: PreTokenGenerationV2TriggerEvent): Promise<PreTokenGenerationV2TriggerEvent> {
  const tenantId = event.request.userAttributes['custom:tenant_id'];
  if (!isValidId(tenantId)) throw new Error('This account is not assigned to a client organisation.');
  event.response = {
    claimsAndScopeOverrideDetails: {
      accessTokenGeneration: { claimsToAddOrOverride: { 'custom:tenant_id': tenantId } },
    },
  };
  return event;
}
