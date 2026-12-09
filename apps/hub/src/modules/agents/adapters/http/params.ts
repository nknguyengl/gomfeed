import { z } from 'zod';
import { HubHttpError } from '../../../../platform/nest/error-filter.ts';

const Uuid = z.uuid();

/** A path id; 400 instead of a database cast error when it is not a uuid. */
export function parseUuid(value: string): string {
  const parsed = Uuid.safeParse(value);
  if (!parsed.success) throw new HubHttpError(400, 'BAD_INPUT', 'Id is not valid');
  return parsed.data;
}

/** A header that must hold one uuid; anything else counts as absent. */
export function optionalUuid(value: string | string[] | undefined): string | undefined {
  const parsed = Uuid.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
