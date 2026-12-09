import { createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { scramVerifier } from '../../src/platform/db/prestart.ts';

describe('scramVerifier', () => {
  it('builds the verifier Postgres stores, which proves the password through the SCRAM keys', () => {
    const salt = Buffer.from('0123456789abcdef');
    const verifier = scramVerifier('pencil', salt);
    const match = /^SCRAM-SHA-256\$4096:([A-Za-z0-9+/=]+)\$([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)$/.exec(verifier);
    expect(match).not.toBeNull();
    expect(Buffer.from(match![1]!, 'base64')).toEqual(salt);
    const salted = pbkdf2Sync('pencil', salt, 4096, 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    expect(match![2]).toBe(createHash('sha256').update(clientKey).digest('base64'));
    expect(match![3]).toBe(createHmac('sha256', salted).update('Server Key').digest('base64'));
    expect(verifier).not.toContain('pencil');
  });

  it('uses a fresh salt each time and refuses passwords SASLprep could change', () => {
    expect(scramVerifier('pencil')).not.toBe(scramVerifier('pencil'));
    for (const password of ['', 'two words', 'mật khẩu', 'tab\there']) {
      expect(() => scramVerifier(password), password).toThrow(RangeError);
    }
  });
});
