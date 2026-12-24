import { MemberId, UserId } from '@gomfeed/contracts';

import { TEST_MEMBER_ID } from '@/test/workspace';

/**
 * The moment every fixture is dated from. The screens measure relative times against it too, so
 * "12 phút trước" stays true however long after it the static app is opened.
 */
export const FIXTURE_NOW = Date.parse('2026-11-28T09:30:00+07:00');

const MINUTE = 60_000;

/** An ISO timestamp `minutes` before the fixture clock. */
export const ago = (minutes: number): string => new Date(FIXTURE_NOW - minutes * MINUTE).toISOString();

/** An ISO timestamp `minutes` after the fixture clock. */
export const ahead = (minutes: number): string => new Date(FIXTURE_NOW + minutes * MINUTE).toISOString();

/**
 * A stable, well-formed UUID (version 4, RFC variant) for fixture row `n` of a kind. The prefix
 * keeps kinds apart, so an id read in a URL tells which fixture it came from.
 */
export function fixtureId(prefix: string, n: number): string {
  return `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export const ID_PREFIX = {
  source: '50000000',
  run: '51000000',
  job: '10b00000',
  item: '17000000',
  lead: '1e000000',
  agent: 'a9000000',
  account: 'ac000000',
  user: 'c5000000',
  artifact: 'a7000000',
  reply: '7e000000',
  llm: '11000000',
  audit: 'ad000000',
  apiKey: 'a1000000',
  invitation: '1a000000',
} as const;

export const ME = TEST_MEMBER_ID;
/** A teammate who holds one lead and approved another. */
export const TEAMMATE = MemberId.parse('e0000000-0000-4000-8000-000000000002');

export const OWNER_USER = UserId.parse(fixtureId(ID_PREFIX.user, 1));
export const TEAMMATE_USER = UserId.parse(fixtureId(ID_PREFIX.user, 2));
