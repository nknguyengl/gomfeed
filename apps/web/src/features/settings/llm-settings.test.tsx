import { DEFAULT_ANTHROPIC_MODEL } from '@gomfeed/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher } from '@/test/fake-fetcher';
import { LLM_PROVIDER_ID } from '@/test/fixtures/settings';
import { cacheText } from '@/test/cache-text';
import { renderWithApp } from '@/test/render';
import { findLoadedTable } from '@/test/table';
import { chooseOption, optionTexts } from '@/test/select';
import { TEST_WORKSPACE_ID } from '@/test/workspace';

import { LlmSettings } from './llm-settings';

vi.mock('sonner', () => ({ toast: vi.fn() }));
afterEach(() => vi.clearAllMocks());

const WS = TEST_WORKSPACE_ID;
// Shaped like a real key, made up for the tests.
const SECRET = `sk-ant-${'x'.repeat(20)}1234`;

const recording = (mode?: 'empty') => vi.fn<HubFetcher>(createFakeFetcher(mode));
const bodiesOf = (fetcher: ReturnType<typeof recording>, suffix: string, method: string) =>
  fetcher.mock.calls.filter(([path, init]) => path.endsWith(suffix) && (init?.method ?? 'GET') === method).map(([, init]) => JSON.parse(String(init?.body)) as unknown);
const addForm = async () => within(await screen.findByRole('form', { name: 'Thêm nhà cung cấp AI' }));

describe('LlmSettings', () => {
  it('lists the providers with a stored key by its last four characters only', async () => {
    renderWithApp(<LlmSettings ws={WS} />);
    const table = within(await findLoadedTable('Nhà cung cấp AI'));
    expect(table.getAllByTestId('llm-key').map((cell) => cell.textContent)).toEqual(['Không có', '••••k9Qz']);
    expect(table.getByText('http://127.0.0.1:11434')).toBeTruthy();
    expect(table.getByText('API Anthropic')).toBeTruthy();
  });

  it('says every task uses the hub default when there is no provider', async () => {
    renderWithApp(<LlmSettings ws={WS} />, { fetcher: recording('empty') });
    expect(await screen.findByText('Chưa có nhà cung cấp nào: mọi việc dùng AI mặc định của Gomfeed.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('adds an Anthropic provider: no base URL, default model suggested, key sent once and cleared', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    const { queryClient } = renderWithApp(<LlmSettings ws={WS} />, { fetcher });
    const form = await addForm();
    expect(form.getByLabelText('Địa chỉ máy chủ AI (Base URL)')).toBeTruthy();
    await chooseOption(user, form.getByLabelText('Loại'), 'Anthropic');
    expect(form.queryByLabelText('Base URL')).toBeNull();
    expect(form.getByLabelText('Mô hình')).toHaveProperty('value', DEFAULT_ANTHROPIC_MODEL);

    await user.type(form.getByLabelText('Tên'), 'Claude');
    const key = form.getByLabelText('Khóa API');
    await user.type(key, SECRET);
    await user.click(form.getByRole('button', { name: 'Thêm nhà cung cấp' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã thêm Claude'));
    expect(bodiesOf(fetcher, '/llm/providers', 'POST')).toEqual([{ kind: 'anthropic', name: 'Claude', model: DEFAULT_ANTHROPIC_MODEL, apiKey: SECRET }]);
    expect(key).toHaveProperty('value', '');
    expect(document.body.innerHTML).not.toContain(SECRET);
    await waitFor(() => expect(cacheText(queryClient)).not.toContain(SECRET));
  });

  it('refuses an Anthropic provider without a key, and a base URL with a query, without calling the hub', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LlmSettings ws={WS} />, { fetcher });
    const form = await addForm();
    await chooseOption(user, form.getByLabelText('Loại'), 'Anthropic');
    await user.type(form.getByLabelText('Tên'), 'Claude');
    await user.click(form.getByRole('button', { name: 'Thêm nhà cung cấp' }));
    expect(form.getByText('Anthropic cần khóa API')).toBeTruthy();

    await chooseOption(user, form.getByLabelText('Loại'), 'OpenAI-compatible');
    await user.clear(form.getByLabelText('Mô hình'));
    await user.type(form.getByLabelText('Mô hình'), 'gpt-x');
    await user.type(form.getByLabelText('Địa chỉ máy chủ AI (Base URL)'), 'https://llm.example.com/v1?key=abc');
    await user.click(form.getByRole('button', { name: 'Thêm nhà cung cấp' }));
    expect(form.getByText('no query or fragment in the URL')).toBeTruthy();
    expect(form.getByLabelText('Địa chỉ máy chủ AI (Base URL)').getAttribute('aria-invalid')).toBe('true');
    expect(bodiesOf(fetcher, '/llm/providers', 'POST')).toEqual([]);
  });

  it('shows the result of a connection test, connected or failed', async () => {
    const user = userEvent.setup();
    renderWithApp(<LlmSettings ws={WS} />);
    await user.click(await screen.findByRole('button', { name: 'Thử kết nối Ollama trên máy' }));
    await user.click(screen.getByRole('button', { name: 'Thử kết nối Anthropic' }));
    await waitFor(() => expect(screen.getAllByTestId('llm-test-result')).toHaveLength(2));
    const [ok, failed] = screen.getAllByTestId('llm-test-result');
    expect(ok?.textContent).toBe('Đã kết nối840 ms');
    expect(failed?.textContent).toMatch(/^Nhà cung cấp trả lời không đúng cách\. .*· 120 ms/);
    expect(failed?.textContent).not.toContain('The provider refused the key.');
    await user.click(within(failed!).getByRole('button', { name: 'Chi tiết' }));
    expect(within(failed!).getByText(/The provider refused the key\./)).toBeTruthy();
    expect(within(failed!).getByText(/UPSTREAM_BROKEN/)).toBeTruthy();
  });

  it('routes a task to a provider and back to the hub default', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LlmSettings ws={WS} />, { fetcher });
    const form = within(await screen.findByRole('form', { name: 'Nhà cung cấp cho từng việc' }));
    const score = form.getByLabelText('Chấm điểm khách tiềm năng');
    expect(await optionTexts(user, score)).toEqual(['Mặc định của Gomfeed (qwen2.5:7b)', 'Ollama trên máy (qwen2.5:7b)', `Anthropic (${DEFAULT_ANTHROPIC_MODEL})`]);
    const save = form.getByRole('button', { name: 'Lưu lựa chọn' });
    expect(save.matches(':disabled')).toBe(true);
    await chooseOption(user, score, `Anthropic (${DEFAULT_ANTHROPIC_MODEL})`);
    await chooseOption(user, form.getByLabelText('Soạn trả lời'), 'Mặc định của Gomfeed (qwen2.5:14b)');
    await user.click(save);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu lựa chọn'));
    expect(bodiesOf(fetcher, '/llm/routing', 'PUT')).toEqual([
      { routes: { classify: LLM_PROVIDER_ID.ollama, detect: LLM_PROVIDER_ID.ollama, score: LLM_PROVIDER_ID.anthropic, draft: null, suggest_industry: null } },
    ]);
  });

  it('replaces an Anthropic key through the write-only field, which offers no removal', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    const { queryClient } = renderWithApp(<LlmSettings ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Khóa API của Anthropic' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByTestId('secret-status').textContent).toContain('••••k9Qz');
    expect(dialog.queryByRole('button', { name: 'Xóa khóa' })).toBeNull();
    await user.type(dialog.getByLabelText('Khóa API'), 'sk-new-key-9999');
    await user.click(dialog.getByRole('button', { name: 'Thay' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu khóa của Anthropic'));
    expect(bodiesOf(fetcher, `/llm/providers/${LLM_PROVIDER_ID.anthropic}`, 'PATCH')).toEqual([{ apiKey: 'sk-new-key-9999' }]);
    await waitFor(() => expect(cacheText(queryClient)).not.toContain('sk-new-key-9999'));
  });

  it('edits a provider with only the changed fields, and deletes one after asking', async () => {
    const user = userEvent.setup();
    const fetcher = recording();
    renderWithApp(<LlmSettings ws={WS} />, { fetcher });
    await user.click(await screen.findByRole('button', { name: 'Sửa Ollama trên máy' }));
    const edit = within(await screen.findByRole('alertdialog'));
    await user.clear(edit.getByLabelText('Mô hình'));
    await user.type(edit.getByLabelText('Mô hình'), 'llama3.1:8b');
    await user.click(edit.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã lưu Ollama trên máy'));
    expect(bodiesOf(fetcher, `/llm/providers/${LLM_PROVIDER_ID.ollama}`, 'PATCH')).toEqual([{ model: 'llama3.1:8b' }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'Xóa Anthropic' }));
    const remove = within(await screen.findByRole('alertdialog'));
    await user.click(remove.getByRole('button', { name: 'Xóa' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Đã xóa Anthropic'));
    expect(fetcher.mock.calls.some(([path, init]) => path.endsWith(`/llm/providers/${LLM_PROVIDER_ID.anthropic}`) && init?.method === 'DELETE')).toBe(true);
  });
});
