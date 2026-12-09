import { createHash } from 'node:crypto';

/** Namespace of the posting idempotency keys (a fixed random UUID). */
const POST_KEY_NAMESPACE = '6f1c2a9e-3b7d-4f20-9a51-8c4e2d7b1f03';

/** RFC 4122 version-5 UUID of `name` in `namespace`. */
export function uuidv5(name: string, namespace: string = POST_KEY_NAMESPACE): string {
  const ns = Buffer.from(namespace.replaceAll('-', ''), 'hex');
  const hash = createHash('sha1').update(ns).update(name, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x50;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The idempotency key of a lead's posting attempt: the agent never posts the same key twice. */
export const postIdempotencyKey = (leadId: string, attempt: number): string => uuidv5(`post:${leadId}:${attempt}`);
