import type { AccountAssignment } from '@gomfeed/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import { AGENT_ID, AGENT_LIST } from '@/test/fixtures/agents';
import { renderWithApp } from '@/test/render';
import { chooseOption, optionTexts } from '@/test/select';

import { AssignmentPicker } from './assignment-picker';

function Harness({ onValue }: { onValue: (v: AccountAssignment | null) => void }) {
  const [value, setValue] = useState<AccountAssignment | null>(null);
  return (
    <AssignmentPicker
      agents={AGENT_LIST.items}
      value={value}
      onChange={(next) => {
        setValue(next);
        onValue(next);
      }}
    />
  );
}

describe('AssignmentPicker', () => {
  it('never offers a revoked agent', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness onValue={() => undefined} />);
    const agents = await optionTexts(user, 'Agent');
    expect(agents).toContain('mac-mini-01 (Nguyễn Văn An, Trực tuyến)');
    expect(agents.some((text) => text.startsWith('old-thinkpad'))).toBe(false);
    expect(screen.queryByRole('combobox', { name: 'Hồ sơ trình duyệt' })).toBeNull();
  });

  it('offers only the profiles of the chosen agent and picks its first one', async () => {
    const values: (AccountAssignment | null)[] = [];
    const user = userEvent.setup();
    renderWithApp(<Harness onValue={(v) => values.push(v)} />);

    await chooseOption(user, 'Agent', 'mac-mini-01 (Nguyễn Văn An, Trực tuyến)');
    expect(await optionTexts(user, 'Hồ sơ trình duyệt')).toEqual(['facebook-sales', 'x-ops', 'reddit-main']);
    expect(values.at(-1)).toEqual({ agentId: AGENT_ID.macMini1, profile: 'facebook-sales' });

    await chooseOption(user, 'Agent', 'mac-mini-02 (Nguyễn Văn An, Ngoại tuyến)');
    expect(await optionTexts(user, 'Hồ sơ trình duyệt')).toEqual(['instagram-studio', 'threads-main']);
    await chooseOption(user, 'Hồ sơ trình duyệt', 'threads-main');
    expect(values.at(-1)).toEqual({ agentId: AGENT_ID.macMini2, profile: 'threads-main' });

    await chooseOption(user, 'Agent', 'Chưa gán');
    expect(values.at(-1)).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Hồ sơ trình duyệt' })).toBeNull();
  });
});
