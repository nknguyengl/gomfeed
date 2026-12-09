import { Industry, type IndustryProfile } from '@gomfeed/contracts';
import { asc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { industries, leadSettings } from '../schema.ts';

export type IndustryRow = typeof industries.$inferSelect;

export function toIndustry(row: IndustryRow): Industry {
  return Industry.parse({
    id: row.id,
    nameVi: row.nameVi,
    nameEn: row.nameEn,
    leadDefinition: row.leadDefinition,
    scoreCriteria: row.scoreCriteria,
    defaultKeywords: row.defaultKeywords,
    defaultExcludeKeywords: row.defaultExcludeKeywords,
    defaultServiceProfile: row.defaultServiceProfile,
    status: row.status,
  });
}

/** An industry the tenant workspace can see (approved, added by it, or retired while it uses it: RLS hides the rest); null otherwise. */
export async function findIndustry(tx: Tx, id: string): Promise<Industry | null> {
  const [row] = await tx.select().from(industries).where(eq(industries.id, id));
  return row ? toIndustry(row) : null;
}

/** The tenant workspace's industry; null without one, or when it is no longer visible to the workspace. */
export async function workspaceIndustry(tx: Tx): Promise<Industry | null> {
  const [row] = await tx.select({ industry: industries }).from(leadSettings).innerJoin(industries, eq(industries.id, leadSettings.industryId));
  return row ? toIndustry(row.industry) : null;
}

/** The tenant workspace's industry and how far back its lead screening looks; null without an industry it can see. */
export async function screeningIndustry(tx: Tx): Promise<{ industry: Industry; staleAfterHours: number } | null> {
  const [row] = await tx
    .select({ industry: industries, staleAfterHours: leadSettings.staleAfterHours })
    .from(leadSettings)
    .innerJoin(industries, eq(industries.id, leadSettings.industryId));
  return row ? { industry: toIndustry(row.industry), staleAfterHours: row.staleAfterHours } : null;
}

/** Most industries offered to the suggester as matches. */
const CATALOG_MAX = 200;

/** The industries the tenant workspace may pick: the approved ones (a retired one is never offered). */
export async function pickableIndustries(tx: Tx): Promise<Industry[]> {
  const rows = await tx.select().from(industries).where(eq(industries.status, 'approved')).orderBy(asc(industries.nameEn)).limit(CATALOG_MAX);
  return rows.map(toIndustry);
}

/** The name as duplicates compare: lower case, no diacritics, words of letters and digits. */
export function industryNameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Adds `profile` to the shared catalog as approved by the hub (`reviewed_by = 'auto'`, the only
 * insert RLS allows a tenant), unless an approved industry already has its Vietnamese or English
 * name: that one is answered instead, with `created: false`. Industries are added one at a time
 * across the hub, so two requests with the same name cannot both pass the check.
 */
export async function addAutoIndustry(tx: Tx, workspaceId: string, profile: IndustryProfile): Promise<{ industry: Industry; created: boolean }> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('industry-create'))`);
  const keys = new Set([industryNameKey(profile.nameVi), industryNameKey(profile.nameEn)].filter((key) => key !== ''));
  const approved = await tx.select().from(industries).where(eq(industries.status, 'approved'));
  const same = approved.find((row) => keys.has(industryNameKey(row.nameVi)) || keys.has(industryNameKey(row.nameEn)));
  if (same) return { industry: toIndustry(same), created: false };
  const [row] = await tx
    .insert(industries)
    // Where one business serves and what it notes are its own, never the shared defaults.
    .values({
      ...profile,
      defaultServiceProfile: { ...profile.defaultServiceProfile, area: '', notes: '' },
      status: 'approved',
      reviewedBy: 'auto',
      reviewedAt: sql`now()`,
      createdByWorkspaceId: workspaceId,
    })
    .returning();
  return { industry: toIndustry(row!), created: true };
}
