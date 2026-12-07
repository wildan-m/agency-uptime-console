import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { JWTVerifyGetKey } from 'jose';
import { requireRole, type Role, type TenantContext } from '../auth/context.js';
import { authConfigFromEnv, bearerToken, verifyAccessToken, type AuthConfig } from '../auth/verify.js';
import { HttpError, UnauthorizedError, ValidationError } from '../errors.js';

export interface ApiRequest {
  ctx: TenantContext;
  params: Record<string, string>;
  /** Query string values. A `tenantId` here is never read by any route. */
  query: Record<string, string | undefined>;
  body: unknown;
  requestId: string;
}

export interface ApiResponse {
  status?: number;
  body: unknown;
}

/** Lambda function a route is deployed in; each one gets its own IAM role. */
export type RouteGroup = 'read' | 'rules' | 'admin' | 'local';

export interface Route {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  group: RouteGroup;
  minRole: Role;
  handle(req: ApiRequest): Promise<ApiResponse>;
}

interface CompiledRoute extends Route {
  pattern: RegExp;
  names: string[];
}

function compile(route: Route): CompiledRoute {
  const names: string[] = [];
  const source = route.path.replace(/\{(\w+)\}/g, (_m, name: string) => {
    names.push(name);
    return '([^/]+)';
  });
  return { ...route, pattern: new RegExp(`^${source}/?$`), names };
}

function json(status: number, body: unknown, requestId: string): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': requestId },
    body: JSON.stringify(body),
  };
}

export interface ApiHandlerOptions {
  auth?: AuthConfig;
  /** Key source override (tests use a local JWKS). */
  getKey?: JWTVerifyGetKey;
}

/**
 * Turns a list of routes into an API Gateway (HTTP API, payload v2) handler. Every route goes
 * through the same steps: match, verify the bearer token, check the role, parse the body, run.
 * The tenant comes only out of the verified token.
 */
export function createApiHandler(routes: Route[], options: ApiHandlerOptions = {}) {
  const compiled = routes.map(compile);
  let auth = options.auth;

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const requestId = event.requestContext?.requestId ?? randomUUID();
    const method = event.requestContext?.http?.method ?? 'GET';
    // With a named stage (not $default) API Gateway keeps the stage name in front of the path.
    const stage = event.requestContext?.stage;
    const path = stage && stage !== '$default' && event.rawPath.startsWith(`/${stage}/`) ? event.rawPath.slice(stage.length + 1) : event.rawPath;
    const started = Date.now();
    let tenantId: string | undefined;
    let status = 500;
    try {
      let params: Record<string, string> = {};
      const route = compiled.find((r) => {
        if (r.method !== method) return false;
        const m = r.pattern.exec(path);
        if (!m) return false;
        params = Object.fromEntries(r.names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]));
        return true;
      });
      if (!route) {
        status = 404;
        return json(404, { error: 'Not found.' }, requestId);
      }

      auth ??= authConfigFromEnv();
      const headers = Object.fromEntries(Object.entries(event.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
      const ctx = await verifyAccessToken(bearerToken(headers.authorization), auth, options.getKey);
      tenantId = ctx.tenantId;
      requireRole(ctx, route.minRole);

      let body: unknown = undefined;
      if (event.body) {
        const text = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
        try {
          body = JSON.parse(text);
        } catch {
          throw new ValidationError('Body must be JSON.');
        }
      }
      const res = await route.handle({ ctx, params, query: event.queryStringParameters ?? {}, body, requestId });
      status = res.status ?? 200;
      return json(status, res.body, requestId);
    } catch (err) {
      if (err instanceof HttpError) {
        status = err.status;
        if (err instanceof UnauthorizedError) {
          console.warn(JSON.stringify({ level: 'warn', msg: 'unauthorized', reason: err.reason, requestId, path }));
        }
        return json(err.status, { error: err.message }, requestId);
      }
      status = 500;
      console.error(JSON.stringify({ level: 'error', msg: 'unhandled', requestId, path, error: err instanceof Error ? err.stack : String(err) }));
      return json(500, { error: 'Something went wrong. Quote this id if it keeps happening.', requestId }, requestId);
    } finally {
      if (process.env.LOG_REQUESTS !== '0') {
        console.log(JSON.stringify({ level: 'info', msg: 'request', method, path, status, tenantId, requestId, ms: Date.now() - started }));
      }
    }
  };
}
