import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWTPayload } from 'jose';
import type { AuthConfig } from '../../src/auth/verify.js';

export const AUTH: AuthConfig = { issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_TestPool', clientId: 'console-client', jwksUrl: 'https://unused.test/jwks.json' };

export async function keyMaterial() {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  return { privateKey, getKey: createLocalJWKSet({ keys: [jwk] }) };
}

export interface TokenOptions {
  sub?: string;
  tenant?: string | null;
  groups?: string[];
  clientId?: string;
  issuer?: string;
  tokenUse?: string;
  expiresIn?: number;
  extra?: JWTPayload;
}

export async function token(privateKey: CryptoKey, o: TokenOptions = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const claims: JWTPayload = {
    client_id: o.clientId ?? AUTH.clientId,
    token_use: o.tokenUse ?? 'access',
    'cognito:groups': o.groups ?? ['viewer'],
    username: `${o.sub ?? 'user-1'}@agency.test`,
    ...(o.tenant === null ? {} : { 'custom:tenant_id': o.tenant ?? 'tenant-a' }),
    ...o.extra,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(o.sub ?? 'user-1')
    .setIssuer(o.issuer ?? AUTH.issuer)
    .setIssuedAt(now - 10)
    .setExpirationTime(now + (o.expiresIn ?? 600))
    .sign(privateKey);
}
