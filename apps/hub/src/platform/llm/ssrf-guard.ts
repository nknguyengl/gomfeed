import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Keeps workspace-configured LLM base URLs off the hub's own network: a URL whose host resolves to
 * a private, loopback, link-local, CGNAT or otherwise non-public address is refused, unless the
 * operator allowed that origin (`HUB_LLM_ALLOWED_HOSTS`, or the origin of `HUB_OLLAMA_URL`).
 * Checked when a provider is saved and again before every call, since DNS answers change; the
 * call then connects to the addresses this check approved, never to a second DNS answer.
 */

// Two lists: one BlockList would match every IPv4 address against the IPv4-mapped rule below.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  // Unspecified, loopback and the deprecated IPv4-compatible block.
  ['::', 96],
  // IPv4-mapped addresses are judged by their IPv4 address below; this only catches a form that slipped past.
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

/** `::ffff:a.b.c.d` as the URL parser writes it: `::ffff:` and two hex groups. */
const MAPPED_V4 = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

/** An IPv6 address in the URL parser's canonical form (lowercase, shortest, mapped IPv4 in hex), or null. */
function canonicalIpv6(address: string): string | null {
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
}

/** True when `address` (an IP literal) is not a public unicast address. Non-IP input counts as blocked. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedV4.check(address, 'ipv4');
  if (family !== 6) return true;
  const ip = canonicalIpv6(address);
  if (ip === null) return true;
  const mapped = MAPPED_V4.exec(ip);
  if (mapped) {
    const high = Number.parseInt(mapped[1]!, 16);
    const low = Number.parseInt(mapped[2]!, 16);
    return blockedV4.check(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`, 'ipv4');
  }
  return blockedV6.check(ip, 'ipv6');
}

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

export type HostLookup = (hostname: string) => Promise<readonly string[]>;

const systemLookup: HostLookup = async (hostname) => (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => a.address);

/** What a check approved. */
export interface CheckedUrl {
  /**
   * The public addresses the host resolved to: connect to these only. null when the operator
   * allowed the origin, whose host may resolve as it likes.
   */
  addresses: readonly string[] | null;
}

export interface UrlGuard {
  /** Resolves when `url` may be called; throws `UnsafeUrlError` otherwise. */
  check(url: string): Promise<CheckedUrl>;
}

const HOST_PORT = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})$/;

const defaultPort = (protocol: string): string => (protocol === 'https:' ? '443' : '80');

/**
 * One entry of the operator's allow list, normalized: an origin (`http://10.0.0.5:8000`, a scheme
 * and its host and port) or `host:port` (that host and port over http or https), lowercased.
 * null when it is neither: a bare host would open every port of it.
 */
export function normalizeAllowedTarget(entry: string): string | null {
  const value = entry.trim().toLowerCase();
  if (value.includes('://')) {
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url.origin;
  }
  const match = HOST_PORT.exec(value);
  if (!match || !URL.canParse(`http://${value}/`)) return null;
  const port = Number(match[2]);
  if (port < 1 || port > 65_535) return null;
  return `${new URL(`http://${value}/`).hostname}:${port}`;
}

/**
 * `allowedHosts`: the operator's allow list, each entry an origin or `host:port` (see
 * `normalizeAllowedTarget`); an entry that is neither is a configuration bug.
 */
export function createUrlGuard(options: { allowedHosts: readonly string[]; lookup?: HostLookup }): UrlGuard {
  const allowed = new Set<string>();
  for (const entry of options.allowedHosts) {
    const target = normalizeAllowedTarget(entry);
    if (target === null) throw new TypeError(`not an origin or host:port: ${entry}`);
    allowed.add(target);
  }
  const lookup = options.lookup ?? systemLookup;
  return {
    async check(url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new UnsafeUrlError('The base URL is not a valid URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new UnsafeUrlError('The base URL must be http or https');
      if (parsed.username || parsed.password) throw new UnsafeUrlError('The base URL must not carry credentials');
      if (parsed.search || parsed.hash) throw new UnsafeUrlError('The base URL must not have a query or a fragment');
      if (allowed.has(parsed.origin) || allowed.has(`${parsed.hostname}:${parsed.port || defaultPort(parsed.protocol)}`)) {
        return { addresses: null };
      }
      const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
      let addresses: readonly string[];
      if (isIP(host)) addresses = [host];
      else {
        try {
          addresses = await lookup(host);
        } catch {
          throw new UnsafeUrlError(`The host ${host} does not resolve`);
        }
      }
      if (addresses.length === 0) throw new UnsafeUrlError(`The host ${host} does not resolve`);
      if (addresses.some(isBlockedAddress)) {
        throw new UnsafeUrlError(`The host ${host} is on a private or reserved network; the hub operator must allow it first`);
      }
      return { addresses };
    },
  };
}
