import type { TenantContext } from '../auth/context.js';
import { assertId } from '../domain/ids.js';

declare const system: unique symbol;

/**
 * Tenant scope for scheduled jobs (probe, evaluator), which act for every tenant in turn and have
 * no caller token. Only those jobs create one, from tenant ids they read from the registry.
 */
export interface SystemScope {
  readonly tenantId: string;
  readonly [system]: true;
}

export type Scope = TenantContext | SystemScope;

export function systemScope(tenantId: string): SystemScope {
  return Object.freeze({ tenantId: assertId('tenant id', tenantId) }) as SystemScope;
}
