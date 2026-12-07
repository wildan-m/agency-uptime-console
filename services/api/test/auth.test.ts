import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, UnsecuredJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { bearerToken, verifyAccessToken } from '../src/auth/verify.js';
import { hasRole, requireRole } from '../src/auth/context.js';
import { ForbiddenError, UnauthorizedError } from '../src/errors.js';
import { AUTH, keyMaterial, token } from './helpers/tokens.js';

let keys: Awaited<ReturnType<typeof keyMaterial>>;

beforeAll(async () => {
  keys = await keyMaterial();
});

async function rejection(jwt: string, getKey = keys.getKey) {
  try {
    await verifyAccessToken(jwt, AUTH, getKey);
  } catch (err) {
    expect(err).toBeInstanceOf(UnauthorizedError);
    return (err as UnauthorizedError).reason;
  }
  throw new Error('token was accepted');
}

describe('access token verification', () => {
  it('accepts a valid Cognito access token and takes the tenant from the claim', async () => {
    const ctx = await verifyAccessToken(await token(keys.privateKey, { tenant: 'client-one', groups: ['viewer', 'operator'] }), AUTH, keys.getKey);
    expect(ctx).toMatchObject({ tenantId: 'client-one', role: 'operator', userId: 'user-1' });
  });

  it('rejects an expired token', async () => {
    expect(await rejection(await token(keys.privateKey, { expiresIn: -60 }))).toBe('token expired');
  });

  it('rejects a token issued for another app client (audience)', async () => {
    expect(await rejection(await token(keys.privateKey, { clientId: 'other-client' }))).toBe('token issued for another app client');
  });

  it('rejects a token from another issuer', async () => {
    expect(await rejection(await token(keys.privateKey, { issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Other' }))).toMatch(/claim check failed: iss/);
  });

  it('rejects an ID token presented as an access token', async () => {
    expect(await rejection(await token(keys.privateKey, { tokenUse: 'id' }))).toBe('token_use was id');
  });

  it('rejects a token signed with a key that is not in the JWKS', async () => {
    const other = await generateKeyPair('RS256');
    expect(await rejection(await token(other.privateKey))).toMatch(/token rejected/);
  });

  it('rejects an unsigned token and a symmetric-key token', async () => {
    const unsigned = new UnsecuredJWT({ 'custom:tenant_id': 'client-one', token_use: 'access', client_id: AUTH.clientId }).setIssuer(AUTH.issuer).setSubject('x').setIssuedAt().setExpirationTime('5m').encode();
    expect(await rejection(unsigned)).toMatch(/token rejected/);
    const hs = await new SignJWT({ token_use: 'access', client_id: AUTH.clientId, 'custom:tenant_id': 'client-one' })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setIssuer(AUTH.issuer)
      .setSubject('x')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-that-is-long-enough-32b'));
    expect(await rejection(hs)).toMatch(/token rejected/);
  });

  it('rejects a token whose payload was edited after signing', async () => {
    const [h, p, s] = (await token(keys.privateKey, { tenant: 'client-one' })).split('.');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    claims['custom:tenant_id'] = 'client-two';
    const forged = [h, Buffer.from(JSON.stringify(claims)).toString('base64url'), s].join('.');
    expect(await rejection(forged)).toMatch(/token rejected/);
  });

  it('rejects tokens without a tenant claim or with a malformed one', async () => {
    expect(await rejection(await token(keys.privateKey, { tenant: null }))).toBe('token has no tenant claim');
    expect(await rejection(await token(keys.privateKey, { tenant: 'client#one' }))).toBe('token has no tenant claim');
  });

  it('rejects users who are in no console group', async () => {
    expect(await rejection(await token(keys.privateKey, { groups: ['billing'] }))).toBe('user is in no console group');
  });

  it('only reads the bearer scheme', () => {
    expect(bearerToken('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(() => bearerToken('Basic dXNlcjpwYXNz')).toThrow(UnauthorizedError);
    expect(() => bearerToken(undefined)).toThrow(UnauthorizedError);
  });

  it('rejects a token whose key id is not published in the JWKS', async () => {
    const old = await generateKeyPair('RS256');
    const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(old.publicKey)), kid: 'k0', alg: 'RS256' }] });
    expect(await rejection(await token(keys.privateKey), jwks)).toMatch(/token rejected/);
  });
});

describe('roles', () => {
  it('orders viewer < operator < admin', async () => {
    const ctx = await verifyAccessToken(await token(keys.privateKey, { groups: ['operator'] }), AUTH, keys.getKey);
    expect(hasRole(ctx, 'viewer')).toBe(true);
    expect(hasRole(ctx, 'operator')).toBe(true);
    expect(() => requireRole(ctx, 'admin')).toThrow(ForbiddenError);
  });
});
