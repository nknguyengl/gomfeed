import { describe, expect, it } from 'vitest';
import { parsePartialJson } from '../../src/modules/leads/domain/partial-json.ts';

describe('parsePartialJson', () => {
  it('reads a whole document as JSON.parse does', () => {
    expect(parsePartialJson('{"a":[1,2],"b":"x"}')).toEqual({ a: [1, 2], b: 'x' });
  });

  it('closes the string being written and the open objects and arrays', () => {
    expect(parsePartialJson('{"company":{"name":"Example Sp')).toEqual({ company: { name: 'Example Sp' } });
    expect(parsePartialJson('{"company":{"services":["Gội đầu","Mas')).toEqual({ company: { services: ['Gội đầu', 'Mas'] } });
  });

  it('drops a key without its value, an unfinished literal and a trailing comma', () => {
    expect(parsePartialJson('{"company":{"name":"Lam","sum')).toEqual({ company: { name: 'Lam' } });
    expect(parsePartialJson('{"company":{"name":"Lam","summary":')).toEqual({ company: { name: 'Lam' } });
    expect(parsePartialJson('{"company":{"name":"Lam"},"matchId":nu')).toEqual({ company: { name: 'Lam' } });
    expect(parsePartialJson('{"a":"x",')).toEqual({ a: 'x' });
  });

  it('keeps escapes, and drops one cut in half', () => {
    expect(parsePartialJson('{"a":"say \\"hi\\" ')).toEqual({ a: 'say "hi" ' });
    expect(parsePartialJson('{"a":"x\\')).toEqual({ a: 'x' });
    expect(parsePartialJson('{"a":"x\\u00')).toEqual({ a: 'x' });
    expect(parsePartialJson('{"a":"{[,"')).toEqual({ a: '{[,' });
  });

  it('is undefined before anything usable', () => {
    expect(parsePartialJson('')).toBeUndefined();
    expect(parsePartialJson('{')).toEqual({});
    expect(parsePartialJson('nu')).toBeUndefined();
  });
});
