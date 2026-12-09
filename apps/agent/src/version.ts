import pkg from '../package.json' with { type: 'json' };
import { AgentVersion } from '@gomfeed/contracts/agent';

/** Inlined by the bundler in a packaged build, read from package.json when running from source. */
export const AGENT_VERSION: string = AgentVersion.parse(pkg.version);

const parse = (v: string) => {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim());
  if (!m) return null;
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] };
};

/** Semver precedence: negative when a < b, 0 when equal, null when either does not parse. */
export function compareVersions(a: string, b: string): number | null {
  const va = parse(a);
  const vb = parse(b);
  if (!va || !vb) return null;
  for (let i = 0; i < 3; i++) if (va.core[i] !== vb.core[i]) return va.core[i]! - vb.core[i]!;
  // A release outranks its pre-releases (1.0.0 > 1.0.0-rc.1).
  if (!va.pre.length || !vb.pre.length) return vb.pre.length - va.pre.length;
  for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
    const pa = va.pre[i];
    const pb = vb.pre[i];
    if (pa === undefined) return -1;
    if (pb === undefined) return 1;
    if (pa === pb) continue;
    const na = /^\d+$/.test(pa) ? Number(pa) : null;
    const nb = /^\d+$/.test(pb) ? Number(pb) : null;
    if (na !== null && nb !== null) return na - nb;
    if (na !== null) return -1;
    if (nb !== null) return 1;
    return pa < pb ? -1 : 1;
  }
  return 0;
}

/** True when `version` is below `minVersion`; an unparseable pair counts as outdated (fail closed). */
export const isBelow = (version: string, minVersion: string): boolean => (compareVersions(version, minVersion) ?? -1) < 0;
