import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../ui/i18n/en.json';
import vi from '../ui/i18n/vi.json';
import { checkKey } from '../ui/src/steps';

/** Every string of a language file by its dotted key, such as `server.status.logsTitle`. */
function flatten(value: unknown, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'string') out.set(path, v);
    else if (Array.isArray(v)) v.forEach((item, i) => walk(item, `${path}.${i}`));
    else if (v && typeof v === 'object') for (const [k, child] of Object.entries(v)) walk(child, path ? `${path}.${k}` : k);
  };
  walk(value, prefix);
  return out;
}

const VI = flatten(vi);
const EN = flatten(en);

/** Words a member who does not work in IT should never have to read in the Vietnamese window. */
const BANNED: RegExp[] = [
  /workspace/i,
  /\blead\b/i,
  /\bhub\b/i,
  /tailnet/i,
  /funnel/i,
  /postgres/i,
  /tiến trình/i,
  /cơ sở dữ liệu/i,
  /biến môi trường/i,
  /token/i,
  /cổng/i,
  /máy chủ/i,
  /rsshub/i,
  /apify/i,
];

/**
 * Words allowed only where the thing itself has that name: the folder of error logs a helper asks
 * for, the logs card, and the Docker move and the sharing key, which speak to whoever installed it.
 */
const BANNED_UNLESS_ALLOWED: RegExp[] = [/profile/i, /hồ sơ chrome/i, /nhật ký/i];
const ALLOWED: RegExp[] = [/^tray\.openLogs$/, /^server\.logs$/, /^server\.status\.logs/, /^server\.backup\.docker/, /^server\.backup\.copyCommand$/, /^server\.share\.keyDays$/];

describe('the words of the window', () => {
  it('Vietnamese and English have the same keys', () => {
    expect([...VI.keys()].sort()).toEqual([...EN.keys()].sort());
  });

  it('the Vietnamese words use none of the technical terms', () => {
    const hits = [...VI].filter(([, text]) => BANNED.some((re) => re.test(text))).map(([key, text]) => `${key}: ${text}`);
    expect(hits).toEqual([]);
  });

  it('the Vietnamese words name profiles and logs only where the thing is called that', () => {
    const hits = [...VI]
      .filter(([key, text]) => BANNED_UNLESS_ALLOWED.some((re) => re.test(text)) && !ALLOWED.some((re) => re.test(key)))
      .map(([key, text]) => `${key}: ${text}`);
    expect(hits).toEqual([]);
  });

  it('the Vietnamese words write the brand and place the tone marks one way', () => {
    const hits = [...VI]
      .filter(([, text]) => /Gom Feed|\b(khoá|xoá|hoá|huỷ|tuỳ)|[óòỏõọ]a\p{L}|[úùủũụ]y\p{L}/iu.test(text))
      .map(([key, text]) => `${key}: ${text}`);
    expect(hits).toEqual([]);
  });

  it('no sentence carries an error code for the member to read', () => {
    for (const strings of [VI, EN]) {
      const hits = [...strings].filter(([, text]) => /\((Mã|Code):/i.test(text)).map(([key]) => key);
      expect(hits).toEqual([]);
    }
  });
});

describe("the checks the agent's doctor runs", () => {
  /** The check names as the agent lists them, read from its source so a new check fails here first. */
  const doctor = readFileSync(join(__dirname, '../../agent/src/doctor.ts'), 'utf8');
  const list = /export const DOCTOR_CHECKS = \[([^\]]*)\]/.exec(doctor)?.[1] ?? '';
  const names = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  /** The profile checks carry the profile's own name; one example stands in for every name. */
  const asRun = (name: string) => (name === 'profile' ? 'profile Default' : name === 'profile login' ? 'profile Work login' : name);

  it('are found in the agent', () => {
    expect(names.length).toBeGreaterThan(0);
  });

  it('each have their own words, failed and warned, in both languages', () => {
    for (const name of names) {
      const key = checkKey(asRun(name));
      expect(key, name).not.toBe('other');
      for (const strings of [VI, EN]) {
        expect(strings.get(`finish.checks.${key}.fail`), `${name} fail`).toBeTruthy();
        expect(strings.get(`finish.checks.${key}.warn`), `${name} warn`).toBeTruthy();
      }
    }
  });

  it('a check the app does not know yet still has words', () => {
    expect(checkKey('disk space')).toBe('other');
    for (const strings of [VI, EN]) {
      expect(strings.get('finish.checks.other.fail')).toBeTruthy();
      expect(strings.get('finish.checks.other.warn')).toBeTruthy();
    }
  });
});
