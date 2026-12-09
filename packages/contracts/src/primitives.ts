import { z } from 'zod';

/** Timestamps travel as ISO 8601 strings (JSON has no date type). */
export const Timestamp = z.iso.datetime({ offset: true });
