import {
  AdminAddUserToGroupCommand,
  AdminGetUserCommand,
  AdminRemoveUserFromGroupCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { NotFoundError } from '../errors.js';
import type { Role } from './context.js';
import { TENANT_CLAIM } from './verify.js';

const ROLES: Role[] = ['admin', 'operator', 'viewer'];

/** Where console users and their groups live: Cognito in AWS, a local file when run locally. */
export interface Directory {
  setRole(tenantId: string, userId: string, role: Role): Promise<void>;
}

export class CognitoDirectory implements Directory {
  constructor(
    private readonly client: CognitoIdentityProviderClient,
    private readonly userPoolId: string,
  ) {}

  async setRole(tenantId: string, userId: string, role: Role): Promise<void> {
    const user = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: userId }));
    // The DynamoDB member item already matched the caller's tenant; this second check uses the
    // user's immutable Cognito attribute so a stale member item can never cross tenants.
    const tenant = user.UserAttributes?.find((a) => a.Name === TENANT_CLAIM)?.Value;
    if (tenant !== tenantId) throw new NotFoundError('No such member in this tenant.');
    for (const other of ROLES.filter((r) => r !== role)) {
      await this.client.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: this.userPoolId, Username: userId, GroupName: other }));
    }
    await this.client.send(new AdminAddUserToGroupCommand({ UserPoolId: this.userPoolId, Username: userId, GroupName: role }));
  }
}
