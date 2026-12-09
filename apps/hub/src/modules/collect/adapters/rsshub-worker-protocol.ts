// Messages between the hub and its RSSHub worker; both sides validate what they receive.
import { ErrorCode } from '@gomfeed/contracts';
import { z } from 'zod';
import type { DataItem } from '../domain/item-mapping.ts';

export const WorkerRequest = z.strictObject({
  id: z.number().int().nonnegative(),
  path: z.string().min(1).max(2000),
  limit: z.number().int().min(1).max(100),
});
export type WorkerRequest = z.infer<typeof WorkerRequest>;

/**
 * An item as it crosses IPC (JSON: a Date arrives as its string). A field of an unexpected type
 * becomes absent instead of failing the whole read; other fields pass through for `raw`.
 */
const WireItem = z.looseObject({
  title: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  link: z.string().optional().catch(undefined),
  guid: z.string().optional().catch(undefined),
  pubDate: z.union([z.string(), z.number()]).optional().catch(undefined),
  author: z
    .union([z.string(), z.array(z.object({ name: z.string().optional().catch(undefined) }))])
    .optional()
    .catch(undefined),
});

export const WorkerReply = z.discriminatedUnion('ok', [
  z.object({ id: z.number().int(), ok: z.literal(true), title: z.string().max(500).optional().catch(undefined), items: z.array(WireItem) }),
  z.object({ id: z.number().int(), ok: z.literal(false), code: ErrorCode, message: z.string() }),
]);
export type WorkerReply = { id: number; ok: true; title?: string; items: DataItem[] } | { id: number; ok: false; code: ErrorCode; message: string };
