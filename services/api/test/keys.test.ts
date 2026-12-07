import { describe, expect, it } from 'vitest';
import { daysCovering, keys, monthsCovering, RETENTION, ttlFrom } from '../src/domain/keys.js';
import { ValidationError } from '../src/errors.js';

const at = Date.UTC(2026, 11, 8, 9, 41, 27);

describe('key builders', () => {
  it('puts the tenant id first in every tenant-owned partition key', () => {
    const built = [
      keys.tenantProfile('client-one').PK,
      keys.site('client-one', 'storefront').PK,
      keys.check('client-one', 'checkout-api').PK,
      keys.checkStatus('client-one', 'checkout-api').PK,
      keys.raw('client-one', 'checkout-api', at, 'eu-west-1').PK,
      keys.minuteRollup('client-one', 'checkout-api', at).PK,
      keys.hourRollup('client-one', 'checkout-api', at).PK,
      keys.alertRule('client-one', 'rule-1').PK,
      keys.alertState('client-one', 'rule-1', 'checkout-api').PK,
      keys.alertEvent('client-one', at, 'rule-1', 'checkout-api').PK,
      keys.channel('client-one', 'ops-slack').PK,
      keys.member('client-one', 'user-1').PK,
      keys.audit('client-one', at, 'entry-1').PK,
    ];
    for (const pk of built) expect(pk.startsWith('TENANT#client-one')).toBe(true);
  });

  it('builds time-sorted sort keys and sharded rollup partitions', () => {
    expect(keys.raw('t1', 'c1', at, 'eu-west-1')).toEqual({ PK: 'TENANT#t1#CHECK#c1#RAW', SK: '2026-12-08T09:41#eu-west-1' });
    expect(keys.minuteRollup('t1', 'c1', at)).toEqual({ PK: 'TENANT#t1#CHECK#c1#M1#2026-12-08', SK: '2026-12-08T09:41' });
    expect(keys.hourRollup('t1', 'c1', at)).toEqual({ PK: 'TENANT#t1#CHECK#c1#H1#2026-12', SK: '2026-12-08T09' });
    expect(keys.alertEvent('t1', at, 'r1', 'c1').SK).toBe('2026-12-08T09:41:27.000Z#r1#c1');
    expect(keys.checkIndex('t1', 'c1')).toEqual({ GSI1PK: 'CHECKS', GSI1SK: 't1#c1' });
  });

  it('rejects ids that could break out of their key segment', () => {
    for (const bad of ['a#b', 'TENANT', '', 'x', "x'y", 'a/b', 'a b', 'a'.repeat(64), 'tenant-b#CHECK#c']) {
      expect(() => keys.check(bad, 'c1')).toThrow(ValidationError);
      expect(() => keys.check('t1', bad)).toThrow(ValidationError);
    }
  });

  it('lists the day and month partitions a time range touches', () => {
    const from = Date.UTC(2026, 11, 7, 22, 0);
    const to = Date.UTC(2026, 11, 8, 2, 0);
    expect(daysCovering(from, to).map((d) => new Date(d).toISOString().slice(0, 10))).toEqual(['2026-12-07', '2026-12-08']);
    expect(monthsCovering(Date.UTC(2026, 10, 25), Date.UTC(2026, 11, 9)).map((m) => new Date(m).toISOString().slice(0, 7))).toEqual(['2026-11', '2026-12']);
    expect(daysCovering(from, from)).toEqual([]);
  });

  it('computes TTL in epoch seconds after the retention period', () => {
    expect(ttlFrom(at, RETENTION.rawMs)).toBe(Math.floor((at + 48 * 3600_000) / 1000));
  });
});
