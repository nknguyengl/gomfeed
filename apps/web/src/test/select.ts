import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

/** A select trigger, found by its accessible name unless the element itself is given. */
type Trigger = string | RegExp | HTMLElement;
/** An option by its visible label, or by the value it stands for. */
type Option = string | RegExp | { value: string };

const triggerOf = (select: Trigger): HTMLElement =>
  select instanceof HTMLElement ? select : screen.getByRole('combobox', { name: select });

async function openList(user: UserEvent, select: Trigger): Promise<HTMLElement> {
  const trigger = triggerOf(select);
  if (trigger.getAttribute('aria-expanded') !== 'true') await user.click(trigger);
  return screen.findByRole('listbox');
}

async function closeList(user: UserEvent) {
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

/** Opens the select and picks one option, as a person would. */
export async function chooseOption(user: UserEvent, select: Trigger, option: Option): Promise<void> {
  const list = await openList(user, select);
  const item =
    typeof option === 'object' && !(option instanceof RegExp)
      ? within(list)
          .getAllByRole('option')
          .find((o) => o.dataset.value === option.value)
      : within(list).getByRole('option', { name: option });
  if (!item) throw new Error(`No option with value "${(option as { value: string }).value}"`);
  await user.click(item);
  await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
}

/** The labels of every option the select offers, read by opening and closing it. */
export async function optionTexts(user: UserEvent, select: Trigger): Promise<string[]> {
  const list = await openList(user, select);
  const texts = within(list)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '');
  await closeList(user);
  return texts;
}

/** A toolbar filter's trigger: its name starts with the filter's title, then the values chosen. */
export function filterTrigger(title: string): HTMLElement {
  const name = new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  const trigger = screen.getAllByRole('button', { name }).find((button) => !button.closest('thead'));
  if (!trigger) throw new Error(`No filter named "${title}"`);
  return trigger;
}

/** Opens a toolbar filter and picks one value, as a person would. */
export async function chooseFilter(user: UserEvent, title: string, option: string | RegExp): Promise<void> {
  await user.click(filterTrigger(title));
  await user.click(await screen.findByRole('option', { name: option }));
  if (screen.queryByRole('listbox')) await closeList(user);
}
