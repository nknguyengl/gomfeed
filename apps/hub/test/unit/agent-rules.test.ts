import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { checkpointLockHours, dayIn, platformOfSource } from '../../src/modules/accounts/domain/account-rules.ts';
import { artifactKey, createDiskArtifactStore, createS3ArtifactStore } from '../../src/modules/agents/adapters/artifact-store.ts';
import { presignUrl, uriEncode } from '../../src/modules/agents/adapters/sigv4.ts';
import {
  hashDeviceSecret,
  hashEnrollmentToken,
  newDeviceSecret,
  newEnrollmentToken,
  parseAgentBearer,
  verifyDeviceSecret,
} from '../../src/modules/agents/app/key-hashing.ts';
import { sqlStateOf } from '../../src/modules/agents/app/sql-errors.ts';
import {
  compareVersions,
  expiredLeaseAction,
  isOutdated,
  isTerminal,
  MAX_READ_ATTEMPTS,
  requeueDelaySeconds,
  retryDelaySeconds,
  shouldRetryFailure,
} from '../../src/modules/agents/domain/agent-rules.ts';

describe('agent versions', () => {
  it('orders numerically, and a pre-release before its release', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')).toBeLessThan(0);
  });

  it('flags only versions below the minimum as outdated', () => {
    expect(isOutdated('0.1.0', '0.2.0')).toBe(true);
    expect(isOutdated('0.2.0', '0.2.0')).toBe(false);
    expect(isOutdated('1.0.0', '0.2.0')).toBe(false);
  });
});

describe('expired leases', () => {
  it('requeues reads and unstarted writes, and never retries a started write', () => {
    expect(expiredLeaseAction('read.feed', 'leased', 1)).toBe('requeue');
    expect(expiredLeaseAction('read.feed', 'started', 1)).toBe('requeue');
    expect(expiredLeaseAction('write.comment', 'leased', 1)).toBe('requeue');
    expect(expiredLeaseAction('write.comment', 'started', 1)).toBe('unknown');
    expect(expiredLeaseAction('write.comment', 'started', MAX_READ_ATTEMPTS + 3)).toBe('unknown');
  });

  it('fails a job that keeps losing its lease', () => {
    expect(expiredLeaseAction('read.feed', 'leased', MAX_READ_ATTEMPTS)).toBe('fail');
  });

  it('backs off exponentially with bounded jitter', () => {
    expect(requeueDelaySeconds(1, 0)).toBe(15);
    expect(requeueDelaySeconds(2, 0)).toBe(30);
    expect(requeueDelaySeconds(1, 1)).toBe(23);
    expect(requeueDelaySeconds(20, 0)).toBe(600);
    expect(requeueDelaySeconds(20, 1)).toBe(900);
    expect(requeueDelaySeconds(3, 5)).toBe(requeueDelaySeconds(3, 1));
  });

  it('retries a retryable failure of a read or verify while attempts remain, never a write', () => {
    expect(shouldRetryFailure('read.feed', true, 1)).toBe(true);
    expect(shouldRetryFailure('verify.comment', true, MAX_READ_ATTEMPTS - 1)).toBe(true);
    expect(shouldRetryFailure('read.feed', true, MAX_READ_ATTEMPTS)).toBe(false);
    expect(shouldRetryFailure('read.feed', false, 1)).toBe(false);
    expect(shouldRetryFailure('write.comment', true, 1)).toBe(false);
  });

  it('waits 30 seconds per attempt before a retry', () => {
    expect(retryDelaySeconds(1)).toBe(30);
    expect(retryDelaySeconds(3)).toBe(90);
    expect(retryDelaySeconds(0)).toBe(30);
  });

  it('knows the terminal states', () => {
    expect(isTerminal('unknown')).toBe(true);
    expect(isTerminal('cancelled')).toBe(true);
    expect(isTerminal('started')).toBe(false);
  });
});

describe('agent credentials', () => {
  it('verifies a device secret against its salted hash only', async () => {
    const secret = newDeviceSecret();
    const stored = await hashDeviceSecret(secret);
    expect(stored).not.toContain(secret);
    expect(await hashDeviceSecret(secret)).not.toBe(stored);
    expect(await verifyDeviceSecret(secret, stored)).toBe(true);
    expect(await verifyDeviceSecret(newDeviceSecret(), stored)).toBe(false);
    expect(await verifyDeviceSecret(secret, null)).toBe(false);
    expect(await verifyDeviceSecret(secret, 'scrypt$1$1$1$x$y')).toBe(false);
    expect(await verifyDeviceSecret(secret, 'garbage')).toBe(false);
  });

  it('hashes enrollment tokens deterministically for lookup', async () => {
    const token = newEnrollmentToken();
    expect(await hashEnrollmentToken(token)).toBe(await hashEnrollmentToken(token));
    expect(await hashEnrollmentToken(token)).not.toBe(await hashEnrollmentToken(newEnrollmentToken()));
  });

  it('parses only `Bearer agentId:secret`', () => {
    const agentId = randomUUID();
    const secret = newDeviceSecret();
    expect(parseAgentBearer(`Bearer ${agentId}:${secret}`)).toEqual({ agentId, secret });
    expect(parseAgentBearer(undefined)).toBeNull();
    expect(parseAgentBearer(`Basic ${agentId}:${secret}`)).toBeNull();
    expect(parseAgentBearer(`Bearer not-a-uuid:${secret}`)).toBeNull();
    expect(parseAgentBearer(`Bearer ${agentId}:short`)).toBeNull();
    expect(parseAgentBearer([`Bearer ${agentId}:${secret}`])).toBeNull();
  });

  it('finds the SQLSTATE through wrapped errors', () => {
    const pgError = Object.assign(new Error('duplicate'), { code: '23505' });
    expect(sqlStateOf(new Error('query failed', { cause: pgError }))).toBe('23505');
    expect(sqlStateOf(new Error('plain'))).toBeUndefined();
  });
});

describe('SigV4 presigning', () => {
  // The GET example of the AWS "Authenticating Requests: Using Query Parameters" documentation.
  const example = {
    method: 'GET' as const,
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    region: 'us-east-1',
    service: 's3',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    date: new Date('2013-05-24T00:00:00Z'),
    expiresSeconds: 86_400,
  };

  it('matches the AWS documentation vector', () => {
    const url = new URL(presignUrl(example));
    expect(url.searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
  });

  it('signs extra headers and refuses bad input', () => {
    const signed = new URL(presignUrl({ ...example, method: 'PUT', headers: { 'Content-Type': 'image/png' } }));
    expect(signed.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host');
    expect(() => presignUrl({ ...example, expiresSeconds: 0 })).toThrow(RangeError);
    expect(() => presignUrl({ ...example, url: `${example.url}?a=1` })).toThrow(TypeError);
  });

  it('encodes as RFC 3986', () => {
    expect(uriEncode('a b/c~')).toBe('a%20b%2Fc~');
    expect(uriEncode('a b/c', true)).toBe('a%20b/c');
  });
});

describe('artifact store', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hub-artifact-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const ids = () => [randomUUID(), randomUUID(), randomUUID()] as const;

  it('accepts only keys made of three uuids', () => {
    const [ws, job, id] = ids();
    expect(artifactKey(ws, job, id)).toBe(`${ws}/${job}/${id}`);
    expect(() => artifactKey(ws, job, '../../etc/passwd')).toThrow(TypeError);
    expect(() => artifactKey('..', job, id)).toThrow(TypeError);
  });

  it('stores files inside its directory, private, and refuses other paths', async () => {
    const store = createDiskArtifactStore(dir);
    const key = artifactKey(...ids());
    await store.put(key, Buffer.from('png bytes'));
    const file = path.join(dir, ...key.split('/'));
    expect(readFileSync(file, 'utf8')).toBe('png bytes');
    // Windows has no POSIX mode bits to check.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await store.open(key)).toEqual({ kind: 'bytes', body: Buffer.from('png bytes') });
    expect(await store.open(artifactKey(...ids()))).toBeNull();
    await expect(store.put('../outside', Buffer.from('x'))).rejects.toThrow(TypeError);
    await expect(store.open(`${randomUUID()}/../../${randomUUID()}`)).rejects.toThrow(TypeError);
  });

  it('presigns S3 uploads with the declared type and size', () => {
    const store = createS3ArtifactStore(
      { kind: 's3', endpoint: 'https://s3.example.test/', bucket: 'hub-artifacts', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'not-a-real-key' },
      () => new Date('2026-01-01T00:00:00Z'),
    );
    const key = artifactKey(...ids());
    const target = store.uploadTarget({ key, artifactId: key.split('/')[2]!, contentType: 'image/png', size: 42 });
    const url = new URL(target.url);
    expect(url.pathname).toBe(`/hub-artifacts/${key}`);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host');
    expect(target.headers).toEqual({ 'content-type': 'image/png', 'content-length': '42' });
    expect(store.receivesUploads).toBe(false);
  });

  it('deletes an S3 object through a presigned DELETE, a missing one included', async () => {
    const store = createS3ArtifactStore(
      { kind: 's3', endpoint: 'https://s3.example.test', bucket: 'hub-artifacts', region: 'auto', accessKeyId: 'AKID', secretAccessKey: 'not-a-real-key' },
      () => new Date('2026-01-01T00:00:00Z'),
    );
    const key = artifactKey(...ids());
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await store.remove(key);
      await store.remove(key);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(new URL(String(url)).pathname).toBe(`/hub-artifacts/${key}`);
      expect(init?.method).toBe('DELETE');
      fetchMock.mockResolvedValueOnce(new Response(null, { status: 403 }));
      await expect(store.remove(key)).rejects.toThrow('403');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('removes a stored file, and a missing one quietly', async () => {
    const store = createDiskArtifactStore(dir);
    const key = artifactKey(...ids());
    await store.put(key, Buffer.from('png bytes'));
    await store.remove(key);
    expect(await store.open(key)).toBeNull();
    await store.remove(key);
  });
});

describe('account rules', () => {
  it('locks longer after each checkpoint', () => {
    expect([1, 2, 3, 4].map(checkpointLockHours)).toEqual([6, 24, 72, 72]);
  });

  it('maps a feed source to its platform', () => {
    expect(platformOfSource('facebook.group')).toBe('facebook');
    expect(platformOfSource('x.feed')).toBe('x');
  });

  it('counts runs by the workspace day, including legacy zone aliases', () => {
    const at = new Date('2026-11-24T18:30:00Z');
    expect(dayIn('Asia/Ho_Chi_Minh', at)).toBe('2026-11-25');
    expect(dayIn('Asia/Saigon', at)).toBe('2026-11-25');
    expect(dayIn('UTC', at)).toBe('2026-11-24');
    expect(dayIn('Not/AZone', at)).toBe('2026-11-24');
  });
});
