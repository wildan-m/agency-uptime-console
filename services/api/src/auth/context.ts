import { ForbiddenError } from '../errors.js';

export type Role = 'viewer' | 'operator' | 'admin';

const RANK: Record<Role, number> = { viewer: 1, operator: 2, admin: 3 };

declare const verified: unique symbol;

/**
 * Who is calling and which tenant they belong to. Only the token verifier can create one, so every
 * data access that takes a TenantContext is scoped by a tenant id that came from a verified token
 * claim, never from the request path, query string or body.
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly userId: string;
  readonly username: string;
  readonly role: Role;
  readonly [verified]: true;
}

export function createContext(fields: Omit<TenantContext, typeof verified>): TenantContext {
  return Object.freeze({ ...fields }) as TenantContext;
}

export function roleFromGroups(groups: unknown): Role | null {
  if (!Array.isArray(groups)) return null;
  let best: Role | null = null;
  for (const g of groups as unknown[]) {
    if (g === 'admin' || g === 'operator' || g === 'viewer') {
      if (!best || RANK[g] > RANK[best]) best = g;
    }
  }
  return best;
}

export function hasRole(ctx: TenantContext, minimum: Role): boolean {
  return RANK[ctx.role] >= RANK[minimum];
}

export function requireRole(ctx: TenantContext, minimum: Role): void {
  if (!hasRole(ctx, minimum)) {
    throw new ForbiddenError(
      minimum === 'admin'
        ? `Only admins can do this. Your role is ${ctx.role}.`
        : `Your role (${ctx.role}) can only view this tenant.`,
    );
  }
}
