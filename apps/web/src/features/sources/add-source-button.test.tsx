import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';

import { AddSourceButton } from './add-source-button';

describe('AddSourceButton', () => {
  it('is always on: no plan caps the sources a workspace adds itself', async () => {
    renderWithApp(<AddSourceButton />);
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Thêm nguồn' });
    // Still on once everything the screen reads has come back.
    await new Promise((done) => setTimeout(done, 50));
    expect(button.disabled).toBe(false);
    expect(screen.queryByRole('link')).toBeNull();
  });
});
