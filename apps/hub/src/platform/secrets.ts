import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordAudit, type AuditEntryInput } from './audit.ts';
import { secrets, workspaceKeys } from './db/platform-schema.ts';
import type { Tx } from './db/with-tenant.ts';

/**
 * Envelope encryption. The KEK (32 bytes, HUB_KEK) lives only in the environment, never in the
 * database or its backups. Each workspace has DEKs by `key_version`, stored wrapped with the KEK.
 * Secret values are encrypted with the workspace's latest DEK; older versions stay readable after
 * `rotate`. Both layers use AES-256-GCM with AAD binding the ciphertext to its row, so a value
 * copied to another workspace, name or version fails authentication.
 */

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const MAX_VALUE_BYTES = 64 * 1024;
/** Values shorter than this show no last4: four characters of a short value reveal too much. */
const LAST4_MIN_LENGTH = 8;

export class SecretDecryptError extends Error {
  constructor(what: string) {
    super(`cannot decrypt ${what}: wrong KEK or tampered data`);
    this.name = 'SecretDecryptError';
  }
}

export interface WrappedKey {
  version: number;
  /** base64(iv | tag | ciphertext) */
  wrappedDek: string;
}

export interface StoredSecret {
  name: string;
  ciphertext: string;
  iv: string;
  tag: string;
  keyVersion: number;
  last4: string;
}

export type Actor = AuditEntryInput['actor'];

/** Persistence used by the secret service; one instance per transaction. */
export interface SecretsRepo {
  latestKey(workspaceId: string): Promise<WrappedKey | null>;
  key(workspaceId: string, version: number): Promise<WrappedKey | null>;
  insertKey(workspaceId: string, key: WrappedKey): Promise<void>;
  upsertSecret(workspaceId: string, secret: StoredSecret): Promise<void>;
  findSecret(workspaceId: string, name: string): Promise<StoredSecret | null>;
  audit(entry: AuditEntryInput): Promise<void>;
}

/** Repo over the tenant transaction; RLS already limits it to the current workspace. */
export function drizzleSecretsRepo(tx: Tx): SecretsRepo {
  return {
    async latestKey(workspaceId) {
      const rows = await tx
        .select({ version: workspaceKeys.keyVersion, wrappedDek: workspaceKeys.wrappedDek })
        .from(workspaceKeys)
        .where(eq(workspaceKeys.workspaceId, workspaceId))
        .orderBy(desc(workspaceKeys.keyVersion))
        .limit(1);
      return rows[0] ?? null;
    },
    async key(workspaceId, version) {
      const rows = await tx
        .select({ version: workspaceKeys.keyVersion, wrappedDek: workspaceKeys.wrappedDek })
        .from(workspaceKeys)
        .where(and(eq(workspaceKeys.workspaceId, workspaceId), eq(workspaceKeys.keyVersion, version)));
      return rows[0] ?? null;
    },
    async insertKey(workspaceId, key) {
      await tx.insert(workspaceKeys).values({ workspaceId, keyVersion: key.version, wrappedDek: key.wrappedDek });
    },
    async upsertSecret(workspaceId, secret) {
      const values = { ...secret, workspaceId, updatedAt: new Date() };
      await tx
        .insert(secrets)
        .values(values)
        .onConflictDoUpdate({ target: [secrets.workspaceId, secrets.name], set: values });
    },
    async findSecret(workspaceId, name) {
      const rows = await tx
        .select({
          name: secrets.name,
          ciphertext: secrets.ciphertext,
          iv: secrets.iv,
          tag: secrets.tag,
          keyVersion: secrets.keyVersion,
          last4: secrets.last4,
        })
        .from(secrets)
        .where(and(eq(secrets.workspaceId, workspaceId), eq(secrets.name, name)));
      return rows[0] ?? null;
    },
    audit: (entry) => recordAudit(tx, entry),
  };
}

function seal(key: Buffer, plaintext: Buffer, aad: string): { iv: Buffer; tag: Buffer; ciphertext: Buffer } {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

function open(key: Buffer, parts: { iv: Buffer; tag: Buffer; ciphertext: Buffer }, aad: string, what: string): Buffer {
  try {
    const decipher = createDecipheriv(ALGORITHM, key, parts.iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(parts.tag);
    return Buffer.concat([decipher.update(parts.ciphertext), decipher.final()]);
  } catch {
    throw new SecretDecryptError(what);
  }
}

const dekAad = (workspaceId: string, version: number) => `hub:dek:${workspaceId}:${version}`;
const secretAad = (workspaceId: string, name: string, version: number) =>
  `hub:secret:${workspaceId}:${name}:${version}`;

const WorkspaceIdInput = z.uuid();
const SecretName = z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,99}$/, 'secret name: lowercase, digits, _ . -');
const SecretValue = z
  .string()
  .min(1)
  .refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_VALUE_BYTES, 'secret value too large');

export interface Secrets<TTx> {
  /** Encrypt and store (insert or replace) a secret with the workspace's latest DEK. */
  put(tx: TTx, input: { workspaceId: string; name: string; value: string; actor: Actor }): Promise<{ last4: string }>;
  /** Decrypt a secret; every read is audited (`secret.read`). Returns null when absent. */
  get(tx: TTx, input: { workspaceId: string; name: string; actor: Actor }): Promise<string | null>;
  /** Create the next DEK version; new writes use it, older versions remain readable. */
  rotate(tx: TTx, input: { workspaceId: string; actor: Actor }): Promise<number>;
  /** Create the first DEK if the workspace has none (workspace creation). Returns the latest version. */
  ensureKey(tx: TTx, input: { workspaceId: string; actor: Actor }): Promise<number>;
}

export function createSecrets(kek: Buffer): Secrets<Tx>;
export function createSecrets<TTx>(kek: Buffer, repoFor: (tx: TTx) => SecretsRepo): Secrets<TTx>;
export function createSecrets<TTx>(kek: Buffer, repoFor?: (tx: TTx) => SecretsRepo): Secrets<TTx> {
  if (kek.length !== KEY_BYTES) throw new TypeError('KEK must be 32 bytes');
  const repoOf = repoFor ?? (drizzleSecretsRepo as unknown as (tx: TTx) => SecretsRepo);

  function unwrap(workspaceId: string, key: WrappedKey): Buffer {
    const raw = Buffer.from(key.wrappedDek, 'base64');
    return open(
      kek,
      {
        iv: raw.subarray(0, IV_BYTES),
        tag: raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES),
        ciphertext: raw.subarray(IV_BYTES + TAG_BYTES),
      },
      dekAad(workspaceId, key.version),
      `workspace key v${key.version}`,
    );
  }

  async function createKey(repo: SecretsRepo, workspaceId: string, actor: Actor): Promise<number> {
    const latest = await repo.latestKey(workspaceId);
    const version = (latest?.version ?? 0) + 1;
    const sealed = seal(kek, randomBytes(KEY_BYTES), dekAad(workspaceId, version));
    const wrappedDek = Buffer.concat([sealed.iv, sealed.tag, sealed.ciphertext]).toString('base64');
    await repo.insertKey(workspaceId, { version, wrappedDek });
    await repo.audit({
      workspaceId,
      actor,
      action: 'secret.key_created',
      target: `workspace_key:${version}`,
    });
    return version;
  }

  return {
    async put(tx, input) {
      const workspaceId = WorkspaceIdInput.parse(input.workspaceId);
      const name = SecretName.parse(input.name);
      const value = SecretValue.parse(input.value);
      const repo = repoOf(tx);
      const key = (await repo.latestKey(workspaceId)) ?? (await repo.key(workspaceId, await createKey(repo, workspaceId, input.actor)));
      if (!key) throw new Error('workspace key missing right after creation');
      const sealed = seal(unwrap(workspaceId, key), Buffer.from(value, 'utf8'), secretAad(workspaceId, name, key.version));
      const last4 = value.length >= LAST4_MIN_LENGTH ? value.slice(-4) : '';
      await repo.upsertSecret(workspaceId, {
        name,
        ciphertext: sealed.ciphertext.toString('base64'),
        iv: sealed.iv.toString('base64'),
        tag: sealed.tag.toString('base64'),
        keyVersion: key.version,
        last4,
      });
      await repo.audit({ workspaceId, actor: input.actor, action: 'secret.write', target: `secret:${name}` });
      return { last4 };
    },

    async get(tx, input) {
      const workspaceId = WorkspaceIdInput.parse(input.workspaceId);
      const name = SecretName.parse(input.name);
      const repo = repoOf(tx);
      const stored = await repo.findSecret(workspaceId, name);
      if (!stored) return null;
      const key = await repo.key(workspaceId, stored.keyVersion);
      if (!key) throw new SecretDecryptError(`secret ${name} (key v${stored.keyVersion} missing)`);
      const plaintext = open(
        unwrap(workspaceId, key),
        {
          iv: Buffer.from(stored.iv, 'base64'),
          tag: Buffer.from(stored.tag, 'base64'),
          ciphertext: Buffer.from(stored.ciphertext, 'base64'),
        },
        secretAad(workspaceId, name, stored.keyVersion),
        `secret ${name}`,
      );
      await repo.audit({ workspaceId, actor: input.actor, action: 'secret.read', target: `secret:${name}` });
      return plaintext.toString('utf8');
    },

    async rotate(tx, input) {
      const workspaceId = WorkspaceIdInput.parse(input.workspaceId);
      return createKey(repoOf(tx), workspaceId, input.actor);
    },

    async ensureKey(tx, input) {
      const workspaceId = WorkspaceIdInput.parse(input.workspaceId);
      const repo = repoOf(tx);
      const latest = await repo.latestKey(workspaceId);
      return latest ? latest.version : createKey(repo, workspaceId, input.actor);
    },
  };
}
