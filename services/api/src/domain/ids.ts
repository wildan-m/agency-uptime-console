import { ValidationError } from '../errors.js';

/**
 * Identifiers become parts of DynamoDB keys and Athena partition values, so they are restricted to
 * lowercase letters, digits and hyphens. A '#' (the key separator) or a quote can never get through.
 */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function assertId(kind: string, value: unknown): string {
  if (!isValidId(value)) {
    throw new ValidationError(`Invalid ${kind}.`);
  }
  return value;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export function floorToMinute(ms: number): number {
  return Math.floor(ms / MINUTE_MS) * MINUTE_MS;
}

export function floorToHour(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/** 2026-12-08T09:41 */
export function minuteStamp(ms: number): string {
  return new Date(floorToMinute(ms)).toISOString().slice(0, 16);
}

/** 2026-12-08T09 */
export function hourStamp(ms: number): string {
  return new Date(floorToHour(ms)).toISOString().slice(0, 13);
}

/** 2026-12-08 */
export function dayStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** 2026-12 */
export function monthStamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

export const TIME = { MINUTE_MS, HOUR_MS, DAY_MS: 24 * HOUR_MS } as const;
