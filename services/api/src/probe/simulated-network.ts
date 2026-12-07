import { TIME } from '../domain/ids.js';
import type { Check } from '../domain/model.js';
import type { Network, ProbeOutcome } from './network.js';

/**
 * Deterministic network for local runs, where monitored hosts live on reserved .test domains that
 * cannot be reached. The same (check, region, minute) always produces the same result, so seeded
 * history and live probing after start-up form one continuous, reproducible series.
 */

export interface CheckProfile {
  tenantId: string;
  checkId: string;
  baseLatencyMs: number;
  ip: string;
  tlsExpiresAt: string | null;
  /** Share of probes that time out on a normal day. */
  noiseFailureRate: number;
}

export interface Incident {
  tenantId: string;
  checkId: string;
  startMs: number;
  endMs: number;
  latencyFactor?: number;
  errorRate?: number;
  errorKind?: 'http' | 'refused' | 'timeout';
  errorStatus?: number;
  noData?: boolean;
}

export const REGION_OFFSET_MS: Record<string, number> = { 'eu-west-1': 0, 'eu-central-1': 16, 'us-east-1': 78 };
const REGION_INDEX: Record<string, number> = { 'eu-west-1': 1, 'eu-central-1': 2, 'us-east-1': 3 };
const STATUS_TEXT: Record<number, string> = { 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' };

function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Integer hash of four integers to [0, 1). */
function unit(a: number, b: number, c: number, d: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (b + 0x7f4a7c15), 0xc2b2ae35) ^ (h >>> 13);
  h = Math.imul(h ^ Math.imul(c, 0x27d4eb2d), 0x165667b1) ^ (h >>> 16);
  h = Math.imul(h ^ d, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export class SimulatedNetwork implements Network {
  private readonly profiles = new Map<string, CheckProfile & { seed: number }>();
  private readonly incidents = new Map<string, Incident[]>();

  constructor(profiles: CheckProfile[], incidents: Incident[]) {
    for (const p of profiles) this.profiles.set(`${p.tenantId}/${p.checkId}`, { ...p, seed: seedOf(`${p.tenantId}/${p.checkId}`) });
    for (const i of incidents) {
      const key = `${i.tenantId}/${i.checkId}`;
      this.incidents.set(key, [...(this.incidents.get(key) ?? []), i]);
    }
  }

  probe(tenantId: string, check: Check, region: string, atMs: number): Promise<ProbeOutcome | null> {
    return Promise.resolve(this.outcome(tenantId, check, region, atMs));
  }

  outcome(tenantId: string, check: Pick<Check, 'checkId' | 'expectedStatus' | 'timeoutMs'>, region: string, atMs: number): ProbeOutcome | null {
    const key = `${tenantId}/${check.checkId}`;
    const profile = this.profiles.get(key);
    if (!profile) return null;
    const minute = Math.floor(atMs / TIME.MINUTE_MS);
    const incident = this.incidents.get(key)?.find((i) => atMs >= i.startMs && atMs < i.endMs);
    if (incident?.noData) return null;

    const r = REGION_INDEX[region] ?? 7;
    const u = (salt: number) => unit(profile.seed, r, minute, salt);
    const gauss = Math.sqrt(-2 * Math.log(u(1) || 1e-9)) * Math.cos(2 * Math.PI * u(2));
    const hourOfDay = (atMs % TIME.DAY_MS) / TIME.HOUR_MS;
    const diurnal = 1 + 0.22 * Math.sin((2 * Math.PI * (hourOfDay - 9)) / 24);
    const offset = REGION_OFFSET_MS[region] ?? 50;

    let latency = (profile.baseLatencyMs * diurnal + offset) * Math.exp(0.17 * gauss);
    if (u(3) < 0.002) latency *= 1.7 + 1.6 * u(4);
    if (incident?.latencyFactor) latency *= incident.latencyFactor * (0.85 + 0.3 * u(5));

    const roll = u(6);
    if (incident?.errorRate && roll < incident.errorRate) {
      if (incident.errorKind === 'refused') {
        return this.failed(`connect ECONNREFUSED ${profile.ip}:443`, profile);
      }
      if (incident.errorKind === 'timeout') {
        return this.failed(`No response within ${check.timeoutMs} ms`, profile);
      }
      const status = incident.errorStatus ?? 503;
      return {
        ok: false,
        statusCode: status,
        latencyMs: Math.round(30 + 45 * u(7) + offset),
        error: `HTTP ${status} ${STATUS_TEXT[status] ?? ''}`.trim(),
        tlsExpiresAt: profile.tlsExpiresAt,
        remoteIp: profile.ip,
      };
    }
    if (roll > 1 - profile.noiseFailureRate) {
      return this.failed(`No response within ${check.timeoutMs} ms`, profile);
    }
    return {
      ok: true,
      statusCode: check.expectedStatus,
      latencyMs: Math.max(5, Math.round(latency)),
      error: null,
      tlsExpiresAt: profile.tlsExpiresAt,
      remoteIp: profile.ip,
    };
  }

  private failed(error: string, profile: CheckProfile): ProbeOutcome {
    return { ok: false, statusCode: null, latencyMs: null, error, tlsExpiresAt: profile.tlsExpiresAt, remoteIp: profile.ip };
  }
}
