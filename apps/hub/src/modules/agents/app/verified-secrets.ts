import { createHash } from 'node:crypto';

interface Entry {
  agentId: string;
  storedHash: string;
  expiresAt: number;
}

/**
 * Device secrets that passed scrypt recently, so a busy agent does not pay a scrypt per request.
 * Keyed by SHA-256 of `agentId:secret` (the secret itself is never kept) and bound to the stored
 * hash it was checked against: a rotated or replaced hash misses. This only skips the hash; the
 * caller still reads the agent row on every request, so revocation and owner removal apply at
 * once. Bounded; the oldest entry goes first.
 */
export class VerifiedSecrets {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly ttlMs = 60_000,
    private readonly maxEntries = 10_000,
    private readonly clock: () => number = Date.now,
  ) {}

  private static key(agentId: string, secret: string): string {
    return createHash('sha256').update(`${agentId}:${secret}`).digest('hex');
  }

  has(agentId: string, secret: string, storedHash: string): boolean {
    const key = VerifiedSecrets.key(agentId, secret);
    const entry = this.entries.get(key);
    if (!entry) return false;
    if (entry.expiresAt <= this.clock() || entry.agentId !== agentId || entry.storedHash !== storedHash) {
      this.entries.delete(key);
      return false;
    }
    return true;
  }

  remember(agentId: string, secret: string, storedHash: string): void {
    const key = VerifiedSecrets.key(agentId, secret);
    this.entries.delete(key);
    this.entries.set(key, { agentId, storedHash, expiresAt: this.clock() + this.ttlMs });
    if (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
  }
}
