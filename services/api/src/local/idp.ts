import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exportJWK, generateKeyPair, importJWK, SignJWT, type CryptoKey, type JWK } from 'jose';
import { loadUsers, passwordMatches, type LocalUser } from './users.js';

/**
 * Local stand-in for a Cognito user pool: signs RS256 access tokens with the same claims Cognito
 * puts in an access token after the pre-token-generation trigger ran, and publishes the public key
 * as a JWKS. The API verifies these tokens with exactly the code it uses against Cognito.
 */
export interface LocalIdp {
  issuer: string;
  clientId: string;
  jwks(): { keys: JWK[] };
  issue(user: Pick<LocalUser, 'userId' | 'email' | 'tenantId' | 'role'>, options?: { ttlSeconds?: number; clientId?: string; issuer?: string; tokenUse?: string }): Promise<string>;
  signIn(email: string, password: string): Promise<{ user: LocalUser; token: string; expiresIn: number } | null>;
}

const KID = 'local-signing-key-1';

async function loadOrCreateKey(file: string): Promise<{ privateKey: CryptoKey; publicJwk: JWK }> {
  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as { privateJwk: JWK; publicJwk: JWK };
    return { privateKey: (await importJWK(stored.privateJwk, 'RS256')) as CryptoKey, publicJwk: stored.publicJwk };
  } catch {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const privateJwk = { ...(await exportJWK(privateKey)), kid: KID, alg: 'RS256', use: 'sig' };
    const publicJwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ privateJwk, publicJwk }), { mode: 0o600 });
    return { privateKey, publicJwk };
  }
}

export async function createLocalIdp(opts: { issuer: string; clientId: string; keyFile: string; usersFile: string }): Promise<LocalIdp> {
  const { privateKey, publicJwk } = await loadOrCreateKey(opts.keyFile);
  const issue: LocalIdp['issue'] = async (user, o = {}) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      'cognito:groups': [user.role],
      'custom:tenant_id': user.tenantId,
      client_id: o.clientId ?? opts.clientId,
      token_use: o.tokenUse ?? 'access',
      scope: 'aws.cognito.signin.user.admin',
      auth_time: now,
      username: user.email,
      origin_jti: randomUUID(),
      event_id: randomUUID(),
    })
      .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
      .setSubject(user.userId)
      .setIssuer(o.issuer ?? opts.issuer)
      .setIssuedAt(now)
      .setExpirationTime(now + (o.ttlSeconds ?? 3600))
      .setJti(randomUUID())
      .sign(privateKey);
  };
  return {
    issuer: opts.issuer,
    clientId: opts.clientId,
    jwks: () => ({ keys: [publicJwk] }),
    issue,
    async signIn(email, password) {
      const users = await loadUsers(opts.usersFile);
      const user = users.find((u) => u.email.toLowerCase() === email.trim().toLowerCase());
      if (!user || !passwordMatches(user, password)) return null;
      return { user, token: await issue(user), expiresIn: 3600 };
    },
  };
}
