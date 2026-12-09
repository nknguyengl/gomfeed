// The sources a model suggests for an industry, checked as the source form would. Decorator-free:
// the `hub` CLI checks the sources of an industry it drafts too.
import { SUGGESTED_SOURCE_KINDS, SUGGESTED_SOURCES_MAX, SUGGESTED_SOURCES_MIN, type Channel, type SourceSuggestion } from '@gomfeed/contracts';
import { canonicalParams, checkSourceSpec } from '../../collect/system.ts';

/** Which param of each suggested kind the model's `value` fills. */
const SOURCE_PARAM: Record<(typeof SUGGESTED_SOURCE_KINDS)[number], string> = {
  'threads.search': 'q',
  'reddit.search': 'q',
  'reddit.subreddit': 'sub',
  'bluesky.search': 'q',
  'facebook.group': 'group',
};

/** A group's id or address name; a model that names a group by its title invented it. */
const FACEBOOK_GROUP = /^[A-Za-z0-9._-]{2,100}$/;

/** The longest phrase made into a search: these searches match the exact phrase. */
const FALLBACK_WORDS = 4;
const FALLBACK_WHY = 'Khách tìm dịch vụ này';
const SEARCH_KINDS = new Set(['threads.search', 'reddit.search', 'bluesky.search']);

/** Lower case, no diacritics, letters and digits only: "Lan Anh Studio" and "lananhstudio.example" meet. */
const compact = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** What names the business itself: its name and the name in its link (the host, or a fanpage's path). */
function brandKeys(name: string, url: string | null): string[] {
  const keys = [compact(name)];
  if (url !== null && URL.canParse(url)) {
    const link = new URL(url);
    const host = link.hostname.replace(/^(www|m)\./, '');
    keys.push(compact(/(^|\.)facebook\.com$|(^|\.)fb\.com$/.test(host) ? (link.pathname.split('/').find((part) => part !== '') ?? '') : (host.split('.')[0] ?? '')));
  }
  // A key this short would match ordinary words.
  return keys.filter((key) => key.length >= 3);
}

/** The business the searches are for: a search for its own name finds its own posts, not buyers. */
export interface SourceBrand {
  name: string;
  url: string | null;
  services: readonly string[];
  /** The industry's keywords: searches made from them fill the sources up to the minimum. */
  keywords?: readonly string[];
  /** The language the customers write in, as the model judged it; left out, the keywords tell. */
  customerLanguage?: 'vi' | 'en';
}

/** A letter only Vietnamese of the languages the finder serves writes: a vowel with a tone or hat mark, or đ. */
const VIETNAMESE_LETTER = /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i;

/** Whether customers write in Vietnamese: the model says so, or a keyword is written in Vietnamese. */
export const writesVietnamese = (customerLanguage: 'vi' | 'en' | undefined, keywords: readonly string[]): boolean =>
  customerLanguage === 'vi' || keywords.some((keyword) => VIETNAMESE_LETTER.test(keyword.normalize('NFC')));

/** One from each list in turn, first entries first: "a1, b1, a2, b2…". */
function interleave<T>(a: readonly T[], b: readonly T[]): T[] {
  return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => [a[i], b[i]]).flat().filter((x): x is T => x !== undefined);
}

/**
 * The model's sources that the hub can read through RSSHub, as the source form would check them;
 * a wrong kind, an unusable value, a repeat or a search for the business's own name is dropped,
 * never refused. Customers who write in Vietnamese get no Reddit source: they do not post their
 * needs there. Below `SUGGESTED_SOURCES_MIN`, the business's short services and the industry's
 * short keywords become Threads searches, in turn, as a buyer names what they need.
 */
export function checkedSources(raw: readonly { kind: string; value: string; why: string }[], brand: SourceBrand = { name: '', url: null, services: [] }): SourceSuggestion[] {
  const keys = brandKeys(brand.name, brand.url);
  const noReddit = writesVietnamese(brand.customerLanguage, brand.keywords ?? []);
  const names = (value: string) => keys.some((key) => compact(value).includes(key));
  const seen = new Set<string>();
  const out: SourceSuggestion[] = [];
  const add = (s: { kind: string; value: string; why: string }): void => {
    if (out.length >= SUGGESTED_SOURCES_MAX) return;
    if (!Object.hasOwn(SOURCE_PARAM, s.kind) || s.value === '' || s.value.length > 200) return;
    if (noReddit && s.kind.startsWith('reddit.')) return;
    if (SEARCH_KINDS.has(s.kind) && names(s.value)) return;
    const [channel, action] = s.kind.split('.') as [Channel, string];
    const checked = checkSourceSpec({ channel, action, backend: 'public', params: { [SOURCE_PARAM[s.kind as keyof typeof SOURCE_PARAM]]: s.value } });
    if (!checked.ok) return;
    if (s.kind === 'facebook.group' && !FACEBOOK_GROUP.test(checked.params.group ?? '')) return;
    const params = canonicalParams(checked.params);
    const key = `${s.kind}:${JSON.stringify(params).toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ channel, action, params, why: s.why });
  };
  for (const s of raw) add(s);
  const short = (list: readonly string[]) => list.map((s) => s.trim().replace(/\s+/g, ' ').toLowerCase()).filter((s) => s.split(' ').length <= FALLBACK_WORDS && s.length <= 60);
  for (const phrase of interleave(short(brand.services), short(brand.keywords ?? []))) {
    if (out.length >= SUGGESTED_SOURCES_MIN) break;
    add({ kind: 'threads.search', value: phrase, why: FALLBACK_WHY });
  }
  return out;
}
