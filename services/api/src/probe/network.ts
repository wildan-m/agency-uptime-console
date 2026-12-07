import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { Check } from '../domain/model.js';

export interface ProbeOutcome {
  ok: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
  tlsExpiresAt: string | null;
  remoteIp: string | null;
}

/**
 * How a probe reaches an endpoint. Returning null means the probe produced no result at all (the
 * agent itself did not run), which the no-data rule is there to catch.
 */
export interface Network {
  probe(tenantId: string, check: Check, region: string, atMs: number): Promise<ProbeOutcome | null>;
}

/** Real HTTP(S) probe: time to response headers, status check, and the peer certificate's expiry. */
export class HttpNetwork implements Network {
  probe(_tenantId: string, check: Check, _region: string): Promise<ProbeOutcome> {
    const url = new URL(check.url);
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const started = performance.now();
    return new Promise((resolve) => {
      const req = request(
        url,
        { method: check.method, timeout: check.timeoutMs, headers: { 'user-agent': 'uptime-console-probe/1.4' } },
        (res) => {
          const latencyMs = Math.round(performance.now() - started);
          const socket = res.socket as TLSSocket;
          const cert = typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate() : null;
          const tlsExpiresAt = cert?.valid_to ? new Date(cert.valid_to).toISOString() : null;
          const ok = res.statusCode === check.expectedStatus;
          res.resume();
          resolve({
            ok,
            statusCode: res.statusCode ?? null,
            latencyMs,
            error: ok ? null : `HTTP ${res.statusCode}`,
            tlsExpiresAt,
            remoteIp: socket.remoteAddress ?? null,
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error(`No response within ${check.timeoutMs} ms`)));
      req.on('error', (err) =>
        resolve({ ok: false, statusCode: null, latencyMs: null, error: err.message, tlsExpiresAt: null, remoteIp: null }),
      );
      req.end();
    });
  }
}
