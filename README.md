# Uptime Console

Multi-tenant uptime and latency monitoring for the websites and APIs a web agency runs for its clients. Each client organisation is a tenant: its people sign in, see only their own checks, read response-time charts over any range from one hour to 30 days, and manage the alert rules that page them by email and Slack.

- **Console:** Next.js 16 (App Router, server components, server actions), Recharts.
- **API and jobs:** Node.js 24 and TypeScript Lambda handlers behind an API Gateway HTTP API, AWS SDK v3.
- **Storage:** DynamoDB single-table design with rollups, an S3 archive in Parquet, Athena for long ranges.
- **Identity:** Cognito user pool with `admin`, `operator` and `viewer` groups and a tenant claim in every access token.
- **Infrastructure:** one AWS SAM template, `infra/template.yaml`.

Everything runs locally with one command and no AWS account.

## Walkthrough

![Walkthrough of Uptime Console: an admin reads the overview and the response-time charts from one hour to 30 days, reviews active alerts and their history, edits an alert rule, opens the outbox and changes a member's role, then a viewer finds the rules read-only and another client's check out of reach](docs/agency-uptime-console-walkthrough.gif)

The recording signs in as the seeded admin, goes through the overview, the check charts, alerts, the outbox and the admin page, then signs in as a viewer to show what that role cannot do. Everything in it is fictional test data.

## Run it locally

You need Node.js 24 (`.nvmrc`) and Java 17 or newer (for DynamoDB Local).

```bash
npm install
npm run dev:local
```

The command downloads DynamoDB Local into `.tools/` on first run (the archive is checked against the SHA-256 AWS publishes next to it). It then starts three processes and stops all of them on Ctrl+C:

| Process | URL | Stands in for |
| --- | --- | --- |
| Console | http://localhost:3420 | Next.js app (Amplify, App Runner or any Node host in AWS) |
| Local API | http://localhost:3421 | API Gateway + Lambda handlers, EventBridge schedules, Cognito token issuer (`/local-idp`) |
| DynamoDB Local | http://localhost:3422 | DynamoDB, in memory |

At start-up the API creates the table and seeds 30 days of probe history ending at the current minute, so the charts always reach "now". After that, a probe round and an alert evaluation run every minute, as they would on the EventBridge schedules.

### Local stand-ins

| AWS | Locally | What stays the same |
| --- | --- | --- |
| DynamoDB | DynamoDB Local 3.x | Same table, keys, conditional writes and atomic counters |
| S3 + Firehose + Glue + Athena | DuckDB over Hive-partitioned Parquet in `.data/archive/raw/tenant_id=<t>/dt=<day>/` | Same SQL shape and parameters; only the percentile function name differs (`approx_percentile` vs `approx_quantile`) |
| Cognito | Local RS256 issuer with a JWKS endpoint | Same access-token claims; the API verifies them with the same code |
| SES and Slack | Outbox file, shown on the console's Outbox page | Same rendered email and Slack Block Kit payloads |
| Probe network | Deterministic simulated network | Monitored hosts use the reserved `.test` domain, so probes cannot leave the machine |

### Seeded logins

Every account uses the password `Uptime-Local-2026`. The login page lists them and fills the form on click.

| Name | Email | Role | Client organisation |
| --- | --- | --- | --- |
| Test Admin | admin@agency.test | admin | Client One Retail |
| Test Operator 1 | operator1@agency.test | operator | Client One Retail |
| Test Viewer 1 | viewer1@agency.test | viewer | Client One Retail |
| Test Admin 2 | admin2@agency.test | admin | Client Two Travel |
| Test Operator 2 | operator2@agency.test | operator | Client Two Travel |
| Test Viewer 3 | viewer3@agency.test | viewer | Client Three Learning |

All people, organisations, hosts and records are fictional test data. Hosts sit under `.test` and addresses come from 192.0.2.0/24.

The seeded history includes:

- An order status API incident that starts 25 minutes before start-up and lasts three hours, so two alerts are firing when you open the console.
- An image CDN certificate that expires in 9 days, which keeps the TLS alert firing.
- Past incidents that fired and resolved: storefront 502s (9 days ago), checkout latency (3 days), a booking engine that stopped reporting (5 days), and a partner feed refusing connections (2 days).
- A 35-minute storefront outage 22 days ago, which only the 30-day view (archive) reaches.

Alert history is not typed in. It comes from replaying the real alert state machine over the seeded data around each incident.

## How it works

```
              ┌─────────────── Next.js console (server components, httpOnly session cookie)
              │                         │ Bearer access token
              │                         ▼
 Cognito ──JWT──► API Gateway HTTP API (JWT authorizer)
 (groups,         ├─ ReadApiFunction   GET routes        DynamoDB read, Athena + Glue + S3 read
  tenant claim)   ├─ RulesApiFunction  rule changes      DynamoDB put/delete
                  └─ AdminApiFunction  roles, audit      DynamoDB update, Cognito group changes

 EventBridge Scheduler (every minute)
  ├─ ProbeFunction      probes checks → raw result + 1-min/1-h rollups in DynamoDB → Firehose → S3 Parquet
  └─ EvaluatorFunction  rules → alert state machine → SES email / Slack webhook (URL in Secrets Manager)
```

### DynamoDB single table

| Item | PK | SK | TTL |
| --- | --- | --- | --- |
| Tenant profile, sites, checks, status, rules, alert state, channels, members | `TENANT#<t>` | `PROFILE`, `SITE#<s>`, `CHECK#<c>`, `STATUS#<c>`, `RULE#<r>`, `ALERTSTATE#<r>#<c>`, `CHANNEL#<ch>`, `USER#<u>` | |
| Raw probe results | `TENANT#<t>#CHECK#<c>#RAW` | `<minute>#<region>` | 48 h |
| 1-minute rollups | `TENANT#<t>#CHECK#<c>#M1#<day>` | `<minute>` | 3 days |
| 1-hour rollups | `TENANT#<t>#CHECK#<c>#H1#<month>` | `<hour>` | 15 days |
| Alert history | `TENANT#<t>#ALERTS` | `<timestamp>#<rule>#<check>` | 180 days |
| Audit log | `TENANT#<t>#AUDIT` | `<timestamp>#<id>` | 400 days |
| Tenant registry (scheduled jobs) | `TENANTS` | `<t>` | |
| Probe check list (sparse GSI1) | `CHECKS` | `<t>#<c>` | |

Every tenant-owned partition key starts with the tenant id, and sort keys are time-ordered ISO strings, so each chart is a single `Query` with `BETWEEN`. Rollup partitions are sharded by day and month, so none grows without bound.

### Rollups, percentiles and chart resolution

- Each probe result is written once with a conditional put keyed by check, minute and region. Only after that succeeds are the minute and hour rollups updated with atomic `ADD`. A retried Lambda run therefore cannot count a probe twice.
- A rollup holds probe and failure counts, a latency sum and a fixed 22-bucket latency histogram. Because the bucket boundaries never change, histograms from different minutes, hours and regions add up exactly. p50 and p95 for any window are read from the merged histogram by interpolating inside the bucket that holds the rank.
- Each range has a source. 1 h and 6 h read minute rollups at 1-minute buckets. 24 h reads minute rollups at 5-minute buckets. 7 and 14 days read hour rollups. 30 days queries the S3 archive through Athena at 2-hour buckets (DuckDB over the local Parquet files when run locally).
- When a series still has more points than the chart budget (360 by default, or `?points=`), neighbouring buckets are merged pairwise. Merging histograms keeps percentiles honest, where averaging percentiles would not. Missing buckets stay empty and show as gaps.
- Every bucket gets a status. It is down when at least half the probes failed, and degraded when any probe failed or p95 went over the check's latency budget. The chart draws these as bands behind the p50 and p95 lines, with an availability strip below. Axis ticks sit on round times in the client's time zone: every 10 minutes for the last hour, every 3 hours for 24 hours, every midnight for 7 days.

### Tenant isolation

1. The API verifies the Cognito access token in the function itself, in addition to the API Gateway JWT authorizer. It checks the RS256 signature against the pool JWKS, the issuer, the expiry, `token_use = access` and `client_id`.
2. The tenant id comes only from the verified `custom:tenant_id` claim. A Cognito pre-token-generation trigger (V2_0) copies it from an immutable user attribute that the app client cannot write. The verifier creates the only `TenantContext` there is.
3. Every repository function takes that context and builds keys from it. A tenant id in a path, query string or body is never read: rule input is parsed field by field and anything else is dropped. A check, rule or member of another tenant is looked up under the caller's key and returns 404.
4. Ids are restricted to `[a-z0-9-]`, so a value can never carry a `#` into another key segment or a quote into SQL.
5. Archive queries are built server-side with the tenant predicate fixed in the SQL text and passed as the first parameter. The Glue table uses injected partition projection for `tenant_id`, so Athena itself refuses a query that does not pin one tenant. The workgroup enforces its settings and a scan limit.

### Alerts

- **Rule kinds:** p95 latency above a threshold over a window, availability below a threshold, failed probe rounds in a row (a round fails when at least half the regions fail), no probe results for N minutes, and TLS certificate expiry.
- **States:** `ok → pending → firing → resolved`. A breach must hold for the rule's pending period before it fires. A breach that clears while pending goes back to ok without notifying.
- **One message per episode:** a firing alert notifies once, and its resolve notifies once with the same alert id. A re-fire inside the cooldown is recorded in the history but not sent, and neither is the resolve of that quiet episode. Missing data never resolves an alert.
- **No duplicate sends:** the state item carries a version. The evaluator saves the new state with a condition on the version it read, and only then sends. If two runs overlap, the second save fails and that run drops its transition.
- **Notifiers:** one `Notifier` interface with SES (v2), Slack incoming webhook, and the local outbox.

### Security

- Each Lambda has its own role. The read API cannot write. Only the admin API can change Cognito groups. The probe can query only the GSI and write items. The evaluator can send mail only from the configured sender and read only `uptime-console/*` secrets.
- No secrets in code or config. Slack webhook URLs live in Secrets Manager, and channel items only hold the secret name.
- The access token stays in an httpOnly, SameSite cookie and is used server-side. Browser JavaScript never sees it.
- Admins cannot remove their own admin role. Every rule and role change goes to the audit log.

## Tests and checks

```bash
npm test            # Vitest: unit tests plus integration tests against DynamoDB Local (started automatically)
npm run typecheck   # API and console
npm run lint
```

The suite covers:

- Tenant isolation on every API route, with a tenant id planted in query strings and bodies. A test fails if a new route is added without being covered.
- Role rules for viewers, operators and admins.
- The alert state machine, including cooldown and missing data.
- Rollup, percentile and bucket-merging math, and the DynamoDB key builders.
- Token failures: expired, wrong client (audience), wrong issuer, ID token, unknown key, unsigned, HS256 and an edited payload.
- Idempotent probe writes and the evaluator end to end against DynamoDB Local.
- Archive queries on real Parquet files through DuckDB.
- A check that the SAM template wires every route to the right function with scoped permissions.

## Deploying to AWS

```bash
npm ci
sam build -t infra/template.yaml
sam deploy --guided   # parameters: Stage, ConsoleUrl, AlertSender (a verified SES identity)
```

Before the first alert can go out:

- Verify the sender identity in SES.
- Store each Slack webhook URL as a secret named `uptime-console/<tenant>/slack/<channel>`.
- Create users with the `custom:tenant_id` attribute and add them to one of the groups.

The user pool uses the Essentials tier, which access-token customisation requires. Then run the console with the stack outputs (see `.env.template`):

```bash
API_URL=<ApiUrl output> AUTH_MODE=cognito COGNITO_CLIENT_ID=<UserPoolClientId output> COGNITO_REGION=<region> npm run build -w apps/console
```

## Project layout

```
apps/console/          Next.js console: pages, charts, server actions
services/api/src/
  api/                 router (API Gateway v2 events) and routes
  auth/                token verification, tenant context, Cognito directory
  domain/              keys, histogram and rollup math, series and bucket merging, alert state machine
  data/                DynamoDB repositories, all scoped by tenant
  archive/             Firehose sink, Athena and DuckDB history engines
  alerting/            evaluator
  notify/              SES, Slack and outbox notifiers
  probe/               HTTP probe, simulated network, probe round
  lambda/              one entry point per deployed function
  local/               local runner, token issuer, seed
services/api/test/     unit and integration tests
infra/template.yaml    AWS SAM template
scripts/               dev-local launcher, DynamoDB Local download
```

## License

Proprietary. The code is public to read, but you may not use, copy, modify or distribute it without written permission. See [LICENSE](LICENSE).
