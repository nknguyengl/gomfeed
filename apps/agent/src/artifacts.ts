// Uploads a screenshot or JSON evidence for the job the agent holds the lease of, within the contract limits.
import { ARTIFACT_CONTENT_TYPES, ARTIFACT_MAX_BYTES, type ArtifactId, type JobId } from '@gomfeed/contracts/agent';
import { AgentError } from './agent-error.ts';
import type { HubClient } from './hub-client.ts';

export type ArtifactContentType = (typeof ARTIFACT_CONTENT_TYPES)[number];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const startsWith = (body: Uint8Array, sig: number[]) => sig.every((b, i) => body[i] === b);

/** Checks size and that the bytes really are what `contentType` claims. */
export function validateArtifact(contentType: string, body: Uint8Array): asserts contentType is ArtifactContentType {
  if (!(ARTIFACT_CONTENT_TYPES as readonly string[]).includes(contentType)) {
    throw new AgentError('BAD_INPUT', `artifact type ${contentType} is not allowed (${ARTIFACT_CONTENT_TYPES.join(', ')})`);
  }
  if (body.byteLength < 1 || body.byteLength > ARTIFACT_MAX_BYTES) {
    throw new AgentError('BAD_INPUT', `artifact is ${body.byteLength} bytes; allowed 1..${ARTIFACT_MAX_BYTES}`);
  }
  const ok =
    contentType === 'image/png'
      ? startsWith(body, PNG_SIGNATURE)
      : contentType === 'image/jpeg'
        ? startsWith(body, JPEG_SIGNATURE)
        : isJson(body);
  if (!ok) throw new AgentError('BAD_INPUT', `artifact bytes are not ${contentType}`);
}

function isJson(body: Uint8Array): boolean {
  try {
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    return true;
  } catch {
    return false;
  }
}

export async function uploadArtifact(
  client: HubClient,
  req: { jobId: JobId; leaseToken: string; contentType: string; body: Uint8Array<ArrayBuffer> },
  signal?: AbortSignal,
): Promise<ArtifactId> {
  validateArtifact(req.contentType, req.body);
  const presigned = await client.presign(
    { jobId: req.jobId, leaseToken: req.leaseToken, contentType: req.contentType, size: req.body.byteLength },
    signal,
  );
  await client.upload(presigned, req.body, signal);
  return presigned.artifactId;
}
