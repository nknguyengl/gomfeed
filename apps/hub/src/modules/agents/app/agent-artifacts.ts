import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { PresignResponse, type PresignRequest } from '@gomfeed/contracts';
import { and, count, eq, isNull, sql } from 'drizzle-orm';
import type { Logger } from '../../../platform/logger.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { LOGGER } from '../../../platform/nest/tokens.ts';
import { ARTIFACT_STORE, artifactKey, type ArtifactContent, type ArtifactStore } from '../adapters/artifact-store.ts';
import { MAX_ARTIFACTS_PER_JOB } from '../domain/agent-rules.ts';
import { agentJobs, artifacts } from '../schema.ts';
import { AgentAccess } from './agent-access.ts';
import { heldBy, leaseExpired } from './agent-jobs.ts';

export interface ArtifactUpload {
  workspaceId: string;
  agentId: string;
  artifactId: string;
  leaseToken: string | undefined;
  contentType: string | undefined;
  body: unknown;
}

/**
 * Screenshots and dumps attached to a job. Only the agent holding the job's lease may add one,
 * the key is always `{workspace}/{job}/{uuid}` generated here, and type and size are fixed at
 * presign time; the store refuses any other key shape, so a client-chosen name never reaches a path.
 */
@Injectable()
export class AgentArtifacts {
  constructor(
    private readonly tenant: TenantTx,
    private readonly access: AgentAccess,
    @Inject(ARTIFACT_STORE) private readonly store: ArtifactStore,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async presign(agentId: string, request: PresignRequest): Promise<PresignResponse> {
    const tx = this.tenant.tx;
    const [job] = await tx
      .select({ id: agentJobs.id })
      .from(agentJobs)
      .where(heldBy(agentId, request.jobId, request.leaseToken))
      .for('update');
    if (!job) throw leaseExpired();
    const [existing] = await tx.select({ n: count() }).from(artifacts).where(eq(artifacts.jobId, job.id));
    if ((existing?.n ?? 0) >= MAX_ARTIFACTS_PER_JOB) {
      throw new HubHttpError(400, 'BAD_INPUT', `A job keeps at most ${MAX_ARTIFACTS_PER_JOB} artifacts`);
    }
    const artifactId = randomUUID();
    const key = artifactKey(this.tenant.workspaceId, job.id, artifactId);
    await tx.insert(artifacts).values({
      id: artifactId,
      workspaceId: this.tenant.workspaceId,
      jobId: job.id,
      key,
      contentType: request.contentType,
      size: request.size,
    });
    const target = this.store.uploadTarget({ key, artifactId, contentType: request.contentType, size: request.size });
    const headers = this.store.receivesUploads ? { ...target.headers, 'x-lease-token': request.leaseToken } : target.headers;
    return PresignResponse.parse({ artifactId, method: 'PUT', url: target.url, headers });
  }

  /**
   * Disk store only: the bytes of a presigned artifact, sent to the hub by the lease holder. In
   * its own tenant transaction; the file is written last, and removed again (best effort) when
   * that transaction does not commit.
   */
  async upload(upload: ArtifactUpload): Promise<void> {
    if (!this.store.receivesUploads) throw new HubHttpError(404, 'NOT_FOUND', 'Uploads go to the object store');
    let written: string | null = null;
    try {
      await this.access.inTenant(upload.workspaceId, async () => {
        const { key, body } = await this.recordUpload(upload);
        await this.store.put(key, body);
        written = key;
      });
    } catch (err) {
      if (written !== null) {
        const key: string = written;
        await this.store.remove(key).catch((removeErr: unknown) => {
          this.logger.warn({ err: removeErr, key }, 'could not remove the file of a failed artifact upload');
        });
      }
      throw err;
    }
  }

  /** Checks the lease, type and size and marks the artifact uploaded; returns its key and the checked bytes. */
  private async recordUpload(upload: ArtifactUpload): Promise<{ key: string; body: Buffer }> {
    const tx = this.tenant.tx;
    const [artifact] = await tx
      .select({ id: artifacts.id, key: artifacts.key, jobId: artifacts.jobId, contentType: artifacts.contentType, size: artifacts.size })
      .from(artifacts)
      .where(and(eq(artifacts.id, upload.artifactId), isNull(artifacts.uploadedAt)))
      .for('update');
    if (!artifact) throw new HubHttpError(404, 'NOT_FOUND', 'No pending artifact with that id');
    if (!upload.leaseToken) throw leaseExpired();
    const [job] = await tx.select({ id: agentJobs.id }).from(agentJobs).where(heldBy(upload.agentId, artifact.jobId, upload.leaseToken));
    if (!job) throw leaseExpired();

    const mime = upload.contentType?.split(';')[0]?.trim().toLowerCase();
    if (mime !== artifact.contentType) throw new HubHttpError(415, 'BAD_INPUT', 'Content type differs from the presigned one');
    if (!Buffer.isBuffer(upload.body) || upload.body.length !== artifact.size) {
      throw new HubHttpError(400, 'BAD_INPUT', 'Body size differs from the presigned one');
    }
    await tx.update(artifacts).set({ uploadedAt: sql`now()` }).where(eq(artifacts.id, artifact.id));
    return { key: artifact.key, body: upload.body };
  }

  /** For the SPA: the artifact of the current workspace (RLS), or null when absent or not uploaded. */
  async open(artifactId: string): Promise<{ contentType: string; content: ArtifactContent } | null> {
    const [artifact] = await this.tenant.tx
      .select({ key: artifacts.key, contentType: artifacts.contentType, uploadedAt: artifacts.uploadedAt })
      .from(artifacts)
      .where(eq(artifacts.id, artifactId));
    if (!artifact) return null;
    // With S3 the hub never sees the upload; the presigned GET answers 404 if it never happened.
    if (this.store.receivesUploads && !artifact.uploadedAt) return null;
    const content = await this.store.open(artifact.key);
    return content ? { contentType: artifact.contentType, content } : null;
  }
}
