import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Role } from '../auth/context.js';
import type { Directory } from '../auth/directory.js';
import { NotFoundError } from '../errors.js';

/** Local user directory: the part of a Cognito user pool the console needs. */
export interface LocalUser {
  userId: string;
  name: string;
  email: string;
  tenantId: string;
  role: Role;
  salt: string;
  passwordHash: string;
}

export function hashPassword(password: string, salt = randomBytes(16).toString('hex')) {
  return { salt, passwordHash: scryptSync(password, salt, 32).toString('hex') };
}

export function passwordMatches(user: LocalUser, password: string): boolean {
  const candidate = scryptSync(password, user.salt, 32);
  return timingSafeEqual(candidate, Buffer.from(user.passwordHash, 'hex'));
}

export async function loadUsers(file: string): Promise<LocalUser[]> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as LocalUser[];
  } catch {
    return [];
  }
}

export async function saveUsers(file: string, users: LocalUser[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(users, null, 2));
}

/** Role changes made in the console land here and apply at the user's next sign-in, as with Cognito groups. */
export class LocalDirectory implements Directory {
  constructor(private readonly file: string) {}

  async setRole(tenantId: string, userId: string, role: Role): Promise<void> {
    const users = await loadUsers(this.file);
    const user = users.find((u) => u.userId === userId && u.tenantId === tenantId);
    if (!user) throw new NotFoundError('No such member in this tenant.');
    user.role = role;
    await saveUsers(this.file, users);
  }
}
