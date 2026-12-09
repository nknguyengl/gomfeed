import { describe, expect, it } from 'vitest';
import { SystemWriteGate } from '../../src/modules/identity/adapters/http/system-write-gate.ts';
import { HubHttpError } from '../../src/platform/nest/error-filter.ts';

const request = (userId: string) => ({ session: { userId }, headers: {}, path: '/api/system/x' }) as never;

describe('system write gate', () => {
  it('names the web admin as actor', () => {
    expect(new SystemWriteGate().admit(request('u1'))).toBe('web:u1');
  });

  it('answers 429 past 30 writes a minute for one admin', () => {
    const gate = new SystemWriteGate();
    for (let i = 0; i < 30; i++) gate.admit(request('u1'));
    let refused: unknown;
    try {
      gate.admit(request('u1'));
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(HubHttpError);
    expect((refused as HubHttpError).getStatus()).toBe(429);
    expect(gate.admit(request('u2'))).toBe('web:u2');
  });
});
