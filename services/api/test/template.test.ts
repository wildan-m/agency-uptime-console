import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse, type CollectionTag, type ScalarTag } from 'yaml';
import { routes } from '../src/api/routes.js';

/** CloudFormation short-form intrinsics, kept as plain objects so the template can be inspected. */
const intrinsic = (tag: string, key: string): Array<ScalarTag | CollectionTag> => [
  { tag: `!${tag}`, resolve: (value: string) => ({ [key]: value }) } as ScalarTag,
  { tag: `!${tag}`, collection: 'seq', resolve: (value: unknown) => ({ [key]: value }) } as unknown as CollectionTag,
];
const customTags = [
  ...intrinsic('Ref', 'Ref'),
  ...intrinsic('Sub', 'Fn::Sub'),
  ...intrinsic('GetAtt', 'Fn::GetAtt'),
  ...intrinsic('If', 'Fn::If'),
  ...intrinsic('Equals', 'Fn::Equals'),
  ...intrinsic('Join', 'Fn::Join'),
];

// Template properties are inspected loosely; the assertions below pin the shapes that matter.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Resource = { Type: string; Properties: Record<string, any> };
const template = parse(readFileSync(resolve(import.meta.dirname, '../../../infra/template.yaml'), 'utf8'), { customTags }) as {
  Resources: Record<string, Resource>;
};
const res = template.Resources;
const FUNCTION_FOR_GROUP = { read: 'ReadApiFunction', rules: 'RulesApiFunction', admin: 'AdminApiFunction' } as const;

function statements(fn: string): Array<{ Action: string[]; Resource: unknown }> {
  return res[fn]!.Properties.Policies.flatMap((p: { Statement: unknown[] }) => p.Statement);
}

describe('infra/template.yaml', () => {
  it('wires every API route to the function of its group, and nothing else', () => {
    for (const [group, fn] of Object.entries(FUNCTION_FOR_GROUP)) {
      const declared = Object.values(res[fn]!.Properties.Events as Record<string, { Type: string; Properties: { Method: string; Path: string } }>)
        .filter((e) => e.Type === 'HttpApi')
        .map((e) => `${e.Properties.Method} ${e.Properties.Path}`)
        .sort();
      const expected = routes
        .filter((r) => r.group === group)
        .map((r) => `${r.method} ${r.path}`)
        .sort();
      expect(declared).toEqual(expected);
    }
  });

  it('protects every route with the Cognito JWT authorizer', () => {
    const auth = res.HttpApi!.Properties.Auth;
    expect(auth.DefaultAuthorizer).toBe('CognitoJwt');
    expect(auth.Authorizers.CognitoJwt.JwtConfiguration.audience).toEqual([{ Ref: 'UserPoolClient' }]);
  });

  it('gives the read API no write access and scopes every function to named resources', () => {
    const readActions = statements('ReadApiFunction').flatMap((s) => s.Action);
    expect(readActions.filter((a) => /dynamodb:(Put|Update|Delete|BatchWrite)/.test(a))).toEqual([]);
    for (const fn of ['ReadApiFunction', 'RulesApiFunction', 'AdminApiFunction', 'ProbeFunction', 'EvaluatorFunction']) {
      for (const s of statements(fn)) expect(JSON.stringify(s.Resource)).not.toBe('"*"');
    }
    const cognitoUsers = Object.keys(FUNCTION_FOR_GROUP)
      .map((g) => FUNCTION_FOR_GROUP[g as keyof typeof FUNCTION_FOR_GROUP])
      .filter((fn) => statements(fn).some((s) => s.Action.some((a) => a.startsWith('cognito-idp:'))));
    expect(cognitoUsers).toEqual(['AdminApiFunction']);
  });

  it('keeps the tenant attribute immutable and out of the client write list', () => {
    const attr = res.UserPool!.Properties.Schema.find((a: { Name: string }) => a.Name === 'tenant_id');
    expect(attr.Mutable).toBe(false);
    expect(res.UserPoolClient!.Properties.WriteAttributes).not.toContain('custom:tenant_id');
    expect(res.UserPool!.Properties.LambdaConfig.PreTokenGenerationConfig.LambdaVersion).toBe('V2_0');
  });

  it('declares the table with TTL, point-in-time recovery and the probe index', () => {
    const table = res.Table!.Properties;
    expect(table.TimeToLiveSpecification).toEqual({ AttributeName: 'expiresAt', Enabled: true });
    expect(table.PointInTimeRecoverySpecification.PointInTimeRecoveryEnabled).toBe(true);
    expect(table.GlobalSecondaryIndexes[0].IndexName).toBe('GSI1');
  });

  it('forces a tenant predicate on archive queries through injected partition projection', () => {
    const params = res.ProbeResultsTable!.Properties.TableInput.Parameters;
    expect(params['projection.tenant_id.type']).toBe('injected');
    expect(res.ArchiveStream!.Properties.ExtendedS3DestinationConfiguration.Prefix).toContain('tenant_id=!{partitionKeyFromQuery:tenant_id}');
    expect(res.AthenaWorkGroup!.Properties.WorkGroupConfiguration.EnforceWorkGroupConfiguration).toBe(true);
  });
});
