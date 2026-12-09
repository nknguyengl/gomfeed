import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AuditEntryInput } from '../../src/platform/audit.ts';
import {
  createSecrets,
  SecretDecryptError,
  type SecretsRepo,
  type StoredSecret,
  type WrappedKey,
} from '../../src/platform/secrets.ts';

/** In-memory store standing in for workspace_keys / secrets / audit_log. */
class MemoryStore {
  keys = new Map<string, WrappedKey[]>();
  secrets = new Map<string, StoredSecret>();
  audit: AuditEntryInput[] = [];

  repo(): SecretsRepo {
    return {
      latestKey: async (ws) => (this.keys.get(ws) ?? []).at(-1) ?? null,
      key: async (ws, version) => (this.keys.get(ws) ?? []).find((k) => k.version === version) ?? null,
      insertKey: async (ws, key) => {
        this.keys.set(ws, [...(this.keys.get(ws) ?? []), key]);
      },
      upsertSecret: async (ws, secret) => {
        this.secrets.set(`${ws}/${secret.name}`, secret);
      },
      findSecret: async (ws, name) => this.secrets.get(`${ws}/${name}`) ?? null,
      audit: async (entry) => {
        this.audit.push(entry);
      },
    };
  }
}

const actor = { type: 'user' as const, id: 'user-1' };

function setup(kek = randomBytes(32)) {
  const store = new MemoryStore();
  const secrets = createSecrets(kek, (s: MemoryStore) => s.repo());
  return { store, secrets, kek };
}

describe('secrets envelope encryption', () => {
  it('round-trips a value and never stores the plaintext', async () => {
    const { store, secrets } = setup();
    const workspaceId = randomUUID();
    const value = 'tg-throwaway-value-1234';
    const { last4 } = await secrets.put(store, { workspaceId, name: 'telegram.bot', value, actor });
    expect(last4).toBe('1234');
    expect(JSON.stringify([...store.secrets.values(), ...store.keys.values()])).not.toContain(value);
    expect(await secrets.get(store, { workspaceId, name: 'telegram.bot', actor })).toBe(value);
  });

  it('audits key creation, writes and every read, without the value', async () => {
    const { store, secrets } = setup();
    const workspaceId = randomUUID();
    await secrets.put(store, { workspaceId, name: 'llm.key', value: 'throwaway-abcdefgh', actor });
    await secrets.get(store, { workspaceId, name: 'llm.key', actor });
    await secrets.get(store, { workspaceId, name: 'llm.key', actor });
    expect(store.audit.map((e) => e.action)).toEqual(['secret.key_created', 'secret.write', 'secret.read', 'secret.read']);
    expect(JSON.stringify(store.audit)).not.toContain('throwaway-abcdefgh');
  });

  it('hides last4 for short values', async () => {
    const { store, secrets } = setup();
    const { last4 } = await secrets.put(store, { workspaceId: randomUUID(), name: 'pin', value: 'abc123', actor });
    expect(last4).toBe('');
  });

  it('returns null for a missing secret', async () => {
    const { store, secrets } = setup();
    expect(await secrets.get(store, { workspaceId: randomUUID(), name: 'nope', actor })).toBeNull();
  });

  it('fails with a wrong KEK', async () => {
    const { store, secrets } = setup();
    const workspaceId = randomUUID();
    await secrets.put(store, { workspaceId, name: 'a', value: 'throwaway-value', actor });
    const other = createSecrets(randomBytes(32), (s: MemoryStore) => s.repo());
    await expect(other.get(store, { workspaceId, name: 'a', actor })).rejects.toBeInstanceOf(SecretDecryptError);
  });

  it('fails when a ciphertext is moved to another workspace or name', async () => {
    const { store, secrets } = setup();
    const ws1 = randomUUID();
    const ws2 = randomUUID();
    await secrets.put(store, { workspaceId: ws1, name: 'a', value: 'throwaway-one', actor });
    await secrets.put(store, { workspaceId: ws2, name: 'a', value: 'throwaway-two', actor });
    // Copy ws1's key and secret rows into ws2 / another name: AAD must reject both.
    store.keys.set(ws2, store.keys.get(ws1)!);
    store.secrets.set(`${ws2}/a`, store.secrets.get(`${ws1}/a`)!);
    await expect(secrets.get(store, { workspaceId: ws2, name: 'a', actor })).rejects.toBeInstanceOf(SecretDecryptError);
    const { store: s2, secrets: sec2 } = setup();
    await sec2.put(s2, { workspaceId: ws1, name: 'a', value: 'throwaway-one', actor });
    s2.secrets.set(`${ws1}/b`, { ...s2.secrets.get(`${ws1}/a`)!, name: 'b' });
    await expect(sec2.get(s2, { workspaceId: ws1, name: 'b', actor })).rejects.toBeInstanceOf(SecretDecryptError);
  });

  it('keeps old values readable after rotate and encrypts new values with the new key', async () => {
    const { store, secrets } = setup();
    const workspaceId = randomUUID();
    await secrets.put(store, { workspaceId, name: 'old', value: 'throwaway-old', actor });
    expect(await secrets.rotate(store, { workspaceId, actor })).toBe(2);
    await secrets.put(store, { workspaceId, name: 'new', value: 'throwaway-new', actor });
    expect(store.secrets.get(`${workspaceId}/old`)?.keyVersion).toBe(1);
    expect(store.secrets.get(`${workspaceId}/new`)?.keyVersion).toBe(2);
    expect(await secrets.get(store, { workspaceId, name: 'old', actor })).toBe('throwaway-old');
    expect(await secrets.get(store, { workspaceId, name: 'new', actor })).toBe('throwaway-new');
  });

  it('ensureKey creates the first key once', async () => {
    const { store, secrets } = setup();
    const workspaceId = randomUUID();
    expect(await secrets.ensureKey(store, { workspaceId, actor })).toBe(1);
    expect(await secrets.ensureKey(store, { workspaceId, actor })).toBe(1);
    expect(store.keys.get(workspaceId)).toHaveLength(1);
  });

  it('validates inputs at the boundary', async () => {
    const { store, secrets } = setup();
    await expect(secrets.put(store, { workspaceId: 'x', name: 'a', value: 'v', actor })).rejects.toThrow();
    await expect(secrets.put(store, { workspaceId: randomUUID(), name: 'Bad Name', value: 'v', actor })).rejects.toThrow();
    await expect(secrets.put(store, { workspaceId: randomUUID(), name: 'a', value: '', actor })).rejects.toThrow();
    expect(() => createSecrets(randomBytes(16))).toThrow(/32 bytes/);
  });
});
