import { z } from 'zod';
import { UserId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { pageOf, pageQuery, SearchText } from '../paging.ts';

export const SYSTEM_USER_SORT_FIELDS = ['createdAt', 'email'] as const;

/**
 * Query of `GET /api/system/users`: every account, oldest first by default. `q` matches the email or
 * the name. Each request is audited as `user.listed`.
 */
export const SystemUserQuery = pageQuery(SYSTEM_USER_SORT_FIELDS, { field: 'createdAt', dir: 'asc' }).extend({
  q: SearchText.optional(),
});
export type SystemUserQuery = z.infer<typeof SystemUserQuery>;

export const SystemUser = z.strictObject({
  id: UserId,
  email: z.string(),
  name: z.string(),
  createdAt: Timestamp,
  /** Workspaces the account is a member of. */
  workspaceCount: z.number().int().min(0),
  /** How it signs in (`credential`, `google`, …), sorted. */
  providers: z.array(z.string()),
});
export type SystemUser = z.infer<typeof SystemUser>;

export const SystemUserPage = pageOf(SystemUser);
export type SystemUserPage = z.infer<typeof SystemUserPage>;
