import { z } from 'zod';
import { UserId } from '../../ids.ts';

/** `GET /api/system/me`: the system admin signed in to the back office. */
export const SystemMe = z.strictObject({
  user: z.strictObject({ id: UserId, email: z.string(), name: z.string() }),
});
export type SystemMe = z.infer<typeof SystemMe>;
