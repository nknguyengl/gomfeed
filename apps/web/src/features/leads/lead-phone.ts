/** A Vietnamese mobile number found in a post: `digits` as `0xxxxxxxxx` for links, `display` grouped for reading. */
export interface LeadPhone {
  display: string;
  digits: string;
}

/**
 * `0` or `+84`/`84`, then a mobile prefix (3, 5, 7, 8, 9) and eight more digits; a space, dot or dash
 * may separate the groups. No digit may touch either end, so order codes, account numbers and
 * prices do not match.
 */
const MOBILE = /(?<![\d+])(?:\+84|84|0)[\s.-]?([35789](?:[\s.-]?\d){8})(?![\d])/;

/** The first Vietnamese mobile number in `text`, or null when there is none. */
export function phoneOf(text: string): LeadPhone | null {
  const match = MOBILE.exec(text);
  if (!match) return null;
  const digits = `0${match[1]!.replace(/\D/g, '')}`;
  return { digits, display: `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}` };
}
