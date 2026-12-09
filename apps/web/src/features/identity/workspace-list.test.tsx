import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { renderWithApp } from '@/test/render';
import { TEST_ME } from '@/test/workspace';

import { WorkspaceList } from './workspace-list';

describe('WorkspaceList', () => {
  it('links each workspace with its role', () => {
    renderWithApp(<WorkspaceList workspaces={TEST_ME.workspaces} />);
    const list = screen.getByRole('list', { name: 'Không gian làm việc của bạn' });
    const [first] = TEST_ME.workspaces;
    expect(within(list).getByRole('link', { name: first?.name }).getAttribute('href')).toBe(`/w/${first?.id}`);
    expect(within(list).getByText('Chủ sở hữu')).toBeTruthy();
    expect(within(list).getByText('Chỉ xem')).toBeTruthy();
  });

  it('says how to get a workspace when there is none', () => {
    renderWithApp(<WorkspaceList workspaces={[]} />);
    expect(screen.getByText(/Bạn chưa thuộc không gian làm việc nào/)).toBeTruthy();
  });
});
