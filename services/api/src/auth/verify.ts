import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { UnauthorizedError } from '../errors.js';
import { isValidId } from '../domain/ids.js';
import { createContext, roleFromGroups, type TenantContext } from './context.js';

export interface AuthConfig {
  /** https://cognito-idp.<region>.amazonaws.com/<userPoolId> in AWS, the local issuer when run locally. */
  issuer: string;
  /** Cognito app client id. Access tokens carry it as `client_id` (they have no `aud`). */
  clientId: string;
  jwksUrl: string;
}

/** Claim the pre-token-generation trigger copies from the user's immutable custom attribute. */
export const TENANT_CLAIM = 'custom:tenant_id';

const keySets = new Map<string, JWTVerifyGetKey>();

function keySetFor(jwksUrl: string): JWTVerifyGetKey {
  let set = keySets.get(jwksUrl);
  if (!set) {
    // jose caches the key set and refetches on an unknown `kid`, so key rotation needs no deploy.
    set = createRemoteJWKSet(new URL(jwksUrl), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 });
    keySets.set(jwksUrl, set);
  }
  return set;
}

export function authConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  const issuer = env.AUTH_ISSUER;
  const clientId = env.AUTH_CLIENT_ID;
  if (!issuer || !clientId) throw new Error('AUTH_ISSUER and AUTH_CLIENT_ID must be set');
  return { issuer, clientId, jwksUrl: env.AUTH_JWKS_URL ?? `${issuer}/.well-known/jwks.json` };
}

export function bearerToken(header: string | undefined): string {
  const match = header ? /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(header.trim()) : null;
  if (!match) throw new UnauthorizedError('missing or malformed Authorization header');
  return match[1]!;
}

/**
 * Verifies a Cognito access token (signature against the pool's JWKS, issuer, expiry, token use and
 * app client) and returns the caller's tenant context. Any failure is a 401 with a generic message;
 * the precise reason is kept for the logs.
 */
export async function verifyAccessToken(
  token: string,
  config: AuthConfig,
  getKey: JWTVerifyGetKey = keySetFor(config.jwksUrl),
): Promise<TenantContext> {
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, getKey, {
      issuer: config.issuer,
      algorithms: ['RS256'],
      clockTolerance: 5,
      requiredClaims: ['exp', 'iat', 'sub'],
    }));
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired) throw new UnauthorizedError('token expired');
    if (err instanceof joseErrors.JWTClaimValidationFailed) throw new UnauthorizedError(`claim check failed: ${err.claim}`);
    if (err instanceof joseErrors.JOSEError) throw new UnauthorizedError(`token rejected: ${err.code}`);
    throw new UnauthorizedError('token could not be verified');
  }

  if (payload.token_use !== 'access') throw new UnauthorizedError(`token_use was ${String(payload.token_use)}`);
  if (payload.client_id !== config.clientId) throw new UnauthorizedError('token issued for another app client');

  const tenantId = payload[TENANT_CLAIM];
  if (!isValidId(tenantId)) throw new UnauthorizedError('token has no tenant claim');

  const role = roleFromGroups(payload['cognito:groups']);
  if (!role) throw new UnauthorizedError('user is in no console group');

  const username = typeof payload.username === 'string' ? payload.username : String(payload.sub);
  return createContext({ tenantId, userId: String(payload.sub), username, role });
}
