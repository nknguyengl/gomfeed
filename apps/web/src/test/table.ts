import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/** The named table once its page has arrived: a server table renders busy skeleton rows first. */
export async function findLoadedTable(name: string): Promise<HTMLElement> {
  const table = await screen.findByRole('table', { name });
  await waitFor(() => expect(table.getAttribute('aria-busy')).toBeNull());
  return table;
}
