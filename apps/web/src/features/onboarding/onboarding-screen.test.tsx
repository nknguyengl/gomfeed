import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { HubFetcher } from '@/data/hub/fetcher';
import { createFakeFetcher, eventStream, SUGGESTED_BUYER_KEYWORDS, SUGGESTED_EXCLUDE_KEYWORDS } from '@/test/fake-fetcher';
import { CREATED_INDUSTRY_ID, INDUSTRY } from '@/test/fixtures/settings';
import { SOURCE_ID, SOURCE_LIST } from '@/test/fixtures/sources';
import { renderWithApp } from '@/test/render';
import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

import { NEW_WORKSPACE_DRAFT, onboardingDraftStorageKey, readOnboardingDraft } from './onboarding-draft-storage';
import { NewWorkspaceOnboarding, OnboardingScreen } from './onboarding-screen';

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
const create = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth-client', async (original) => ({ ...(await original<typeof import('@/lib/auth-client')>()), workspaceAuth: { create } }));

const WS = TEST_WORKSPACE_ID;
const DRAFT_KEY = { userId: TEST_ME.user.id, ws: WS };
/** The run screen's link: the fake hub adds no source as the settings save, its industry's catalog serving the workspace. */
const RUN = `/w/${WS}/onboarding/run`;

/** The fake hub, with `routes` ("METHOD /path" after the workspace) answered first; every call spied. */
function hub(routes: Record<string, (init?: RequestInit) => Response> = {}, base: HubFetcher = createFakeFetcher()) {
  return vi.fn<HubFetcher>(async (path, init) => {
    const route = routes[`${init?.method ?? 'GET'} ${path.replace(`/w/${WS}`, '')}`];
    return route ? route(init) : base(path, init);
  });
}

const problem = (code: string) => () => Response.json({ error: { code, message: 'no' } }, { status: 422 });

const writes = (fetcher: ReturnType<typeof hub>) =>
  fetcher.mock.calls.filter(([, init]) => (init?.method ?? 'GET') !== 'GET').map(([path, init]) => `${init?.method} ${path.replace(`/w/${WS}`, '')}`);

const sentBody = (fetcher: ReturnType<typeof hub>, route: string) => {
  const call = fetcher.mock.calls.find(([path, init]) => `${init?.method} ${path.replace(`/w/${WS}`, '')}` === route);
  return JSON.parse(String(call?.[1]?.body)) as Record<string, unknown>;
};

const CONFIRM = 'Gomfeed hiểu như thế này, đúng không?';
const KEYWORDS = 'Khách của bạn hay viết gì?';
const DRAFT = 'Hồ sơ đang hình thành';

async function analyze(user: ReturnType<typeof userEvent.setup>, text: string) {
  const field = await screen.findByLabelText('Website, fanpage hoặc mô tả');
  await user.clear(field);
  await user.type(field, text);
  await user.click(screen.getByRole('button', { name: 'Phân tích' }));
}

/** From the confirmed profile to the keywords step. */
async function toKeywords(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: CONFIRM });
  await user.click(screen.getByRole('button', { name: 'Đúng rồi, xem từ khóa' }));
  await screen.findByRole('heading', { name: KEYWORDS });
}

describe('OnboardingScreen', () => {
  beforeEach(() => {
    push.mockReset();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('reads a link, confirms the profile, shows the keywords and where the system looks', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');

    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    expect(screen.getByText(/Đọc từ 2 trang của website/)).toBeTruthy();
    const company = screen.getByRole('region', { name: 'Doanh nghiệp' });
    expect(within(company).getByText('Xưởng App Việt')).toBeTruthy();
    const customers = screen.getByRole('region', { name: 'Khách bạn cần tìm' });
    expect(within(customers).getByText(`Ngành: ${INDUSTRY.nameVi}`)).toBeTruthy();
    expect(within(customers).getByText('có sẵn trong hệ thống')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Đúng rồi, xem từ khóa' }));
    await screen.findByRole('heading', { name: KEYWORDS });
    // The keywords are open to edit; the sources are a count per kind, with no switch to pick them.
    expect(screen.getByRole('heading', { name: 'Từ khóa khách hay dùng · 2' })).toBeTruthy();
    const where = screen.getByRole('region', { name: 'Nơi hệ thống tìm' });
    expect(within(where).getAllByRole('listitem')).toHaveLength(1);
    expect(within(where).getByText('1 nguồn')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
    const keywords = screen.getByRole('list', { name: 'Từ khóa' });
    expect(within(keywords).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['làm app', 'thuê dev']);
    await user.click(screen.getByRole('button', { name: 'Bỏ từ khóa thuê dev' }));
    await user.type(screen.getByRole('textbox', { name: 'Thêm từ khóa' }), 'cần làm app{Enter}');
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(readOnboardingDraft(DRAFT_KEY)).toBeNull();
    expect(writes(fetcher)).toEqual(['POST /industries/suggest/stream', 'PUT /topics']);
    expect(sentBody(fetcher, 'POST /industries/suggest/stream')).toEqual({ url: 'xuongapp.example.com' });
    expect(sentBody(fetcher, 'PUT /topics')).toMatchObject({
      industryId: INDUSTRY.id,
      keywords: ['làm app', 'cần làm app'],
      // Without answers about clients the exclude keywords start from the industry's defaults.
      excludeKeywords: INDUSTRY.defaultExcludeKeywords,
      siteUrl: 'https://xuongapp.example.com/',
    });
  });

  it('sends the answers about clients and starts from the words drawn from them', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await user.type(await screen.findByLabelText('Khách của bạn thường viết gì khi cần bạn? (không bắt buộc)'), 'cần làm app gấp');
    await user.type(screen.getByLabelText('Ai hay dùng những từ đó nhưng không phải khách? (không bắt buộc)'), 'dân dev đi tuyển người');
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);

    expect(within(screen.getByRole('list', { name: 'Từ khóa' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(SUGGESTED_BUYER_KEYWORDS);
    await user.click(screen.getByRole('button', { name: /Từ khóa loại trừ · 1/ }));
    const excluded = screen.getByRole('list', { name: 'Từ khóa loại trừ' });
    expect(within(excluded).getAllByRole('listitem').map((li) => li.textContent)).toEqual(SUGGESTED_EXCLUDE_KEYWORDS);
    await user.type(screen.getByRole('textbox', { name: 'Thêm từ khóa loại trừ' }), 'bên em nhận{Enter}');
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));

    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(sentBody(fetcher, 'POST /industries/suggest/stream')).toEqual({
      url: 'xuongapp.example.com',
      buyerWords: 'cần làm app gấp',
      notBuyers: 'dân dev đi tuyển người',
    });
    expect(sentBody(fetcher, 'PUT /topics')).toMatchObject({
      keywords: SUGGESTED_BUYER_KEYWORDS,
      excludeKeywords: [...SUGGESTED_EXCLUDE_KEYWORDS, 'bên em nhận'],
    });
  });

  it('starts from a link field, and switches to describing the business in words and back', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    const link = await screen.findByLabelText<HTMLInputElement>('Website, fanpage hoặc mô tả');
    expect(link.tagName).toBe('INPUT');
    await user.clear(link);
    expect(screen.getByRole('button', { name: 'thiepcuoihongan.vn' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Chưa có website? Kể vài câu' }));
    const words = screen.getByLabelText<HTMLTextAreaElement>('Mô tả doanh nghiệp');
    expect(words.tagName).toBe('TEXTAREA');
    expect(document.activeElement).toBe(words);
    expect(screen.queryByRole('button', { name: 'thiepcuoihongan.vn' })).toBeNull();
    await user.type(words, 'Xưởng in thiệp cưới ở Tân Bình');
    await user.click(screen.getByRole('button', { name: 'Phân tích' }));
    await waitFor(() => expect(sentBody(fetcher, 'POST /industries/suggest/stream')).toEqual({ description: 'Xưởng in thiệp cưới ở Tân Bình' }));
  });

  it('goes back from the words to the link field and focuses it', async () => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />);
    await user.click(await screen.findByRole('button', { name: 'Chưa có website? Kể vài câu' }));
    await user.click(screen.getByRole('button', { name: 'Có website hoặc fanpage? Dán link' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Website, fanpage hoặc mô tả'));
  });

  it('keeps what was typed when switching fields', async () => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />);
    const link = await screen.findByLabelText<HTMLInputElement>('Website, fanpage hoặc mô tả');
    await user.clear(link);
    await user.type(link, 'Xưởng in thiệp cưới');
    await user.click(screen.getByRole('button', { name: 'Chưa có website? Kể vài câu' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Mô tả doanh nghiệp').value).toBe('Xưởng in thiệp cưới');
  });

  it('shows the research steps it will run before it starts', async () => {
    renderWithApp(<OnboardingScreen ws={WS} />);
    const steps = await screen.findByRole('list', { name: 'Từ đây hệ thống sẽ dựng' });
    expect(within(steps).getAllByRole('listitem').map((li) => li.getAttribute('data-state'))).toEqual(['waiting', 'waiting', 'waiting', 'waiting']);
    expect(within(steps).getByText('Đọc website hoặc fanpage')).toBeTruthy();
  });

  it('tells a link from a description as it is typed', async () => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />);
    const field = await screen.findByLabelText('Website, fanpage hoặc mô tả');
    await user.clear(field);
    await user.type(field, 'facebook.com/tentrang');
    expect(screen.getByText('Sẽ đọc fanpage facebook.com/tentrang')).toBeTruthy();
    expect(screen.getByRole('button', { name: '+ Thêm điều trang web chưa nói' })).toBeTruthy();
    await user.clear(field);
    await user.type(field, 'In thiệp cưới ở Tân Bình');
    expect(screen.getByText('Sẽ phân tích từ mô tả của bạn')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '+ Thêm điều trang web chưa nói' })).toBeNull();
  });

  it('suggests from a description alone, keeps the keyword edits going back, and saves a proposed industry first', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'Studio chụp ảnh cưới ở Đà Lạt');

    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    expect(screen.getByText(/Dựa trên mô tả của bạn/)).toBeTruthy();
    expect(screen.getByText('Ngành: Chụp ảnh cưới')).toBeTruthy();
    expect(screen.getByText('ngành mới')).toBeTruthy();
    expect(screen.getByText(/cả những người làm cùng nghề/)).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Đúng rồi, xem từ khóa' }));
    await user.type(await screen.findByRole('textbox', { name: 'Thêm từ khóa' }), 'chụp cưới đà lạt{Enter}');

    await user.click(screen.getByRole('button', { name: 'Quay lại' }));
    await toKeywords(user);
    expect(within(screen.getByRole('list', { name: 'Từ khóa' })).getByText('chụp cưới đà lạt')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(writes(fetcher)).toEqual(['POST /industries/suggest/stream', 'POST /industries', 'PUT /topics']);
    expect(sentBody(fetcher, 'POST /industries/suggest/stream')).toEqual({ description: 'Studio chụp ảnh cưới ở Đà Lạt' });
    expect(sentBody(fetcher, 'PUT /topics')).toMatchObject({ industryId: CREATED_INDUSTRY_ID, siteUrl: null });
  });

  it.each([
    ['URL_BLOCKED', 'tencongty.vn', /không phải trang web công khai/],
    ['UNREACHABLE', 'tencongty.vn', /Không mở được trang/],
    ['NOT_HTML', 'tencongty.vn/menu.pdf', /trỏ tới một file/],
    ['TOO_LITTLE_TEXT', 'tencongty.vn', /gần như không có chữ/],
    ['READER_UNAVAILABLE', 'facebook.com/tentrang', /Tạm thời không đọc được/],
    ['TOO_LITTLE_TEXT', 'facebook.com/tentrang', /Không đọc được fanpage này/],
  ])('says why a %s link was not read and asks for words in place, keeping the link', async (code, url, message) => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher: hub({ 'POST /industries/suggest/stream': problem(code) }) });
    await analyze(user, url);
    const alert = await screen.findByText(message);
    expect(alert.closest('[role="alert"]')?.textContent).toContain('link vẫn được giữ');
    const steps = screen.getByRole('list', { name: 'Các bước phân tích' });
    expect(within(steps).getByText('Không đọc được trang').closest('li')?.getAttribute('data-state')).toBe('failed');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Bạn bán gì, cho ai, ở đâu?')));
    await user.click(screen.getByRole('button', { name: 'Quay lại' }));
    expect((await screen.findByLabelText<HTMLTextAreaElement>('Website, fanpage hoặc mô tả')).value).toBe(url);
  });

  it('goes on from the words given after a link could not be read', async () => {
    const user = userEvent.setup();
    let calls = 0;
    const base = createFakeFetcher();
    const fetcher = hub({
      'POST /industries/suggest/stream': (init) => (calls++ === 0 ? problem('UNREACHABLE')() : (base(`/w/${WS}/industries/suggest/stream`, init) as unknown as Response)),
    });
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'tencongty.vn');
    const field = await screen.findByLabelText('Bạn bán gì, cho ai, ở đâu?');
    await user.click(screen.getByRole('button', { name: 'Phân tích từ mô tả' }));
    expect(await screen.findByText('Viết ít nhất 10 ký tự.')).toBeTruthy();
    await user.type(field, 'Studio chụp ảnh cưới ở Đà Lạt');
    await user.click(screen.getByRole('button', { name: 'Phân tích từ mô tả' }));
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
  });

  it('starts the description from what was typed beside a link that could not be read', async () => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher: hub({ 'POST /industries/suggest/stream': problem('UNREACHABLE') }) });
    const field = await screen.findByLabelText('Website, fanpage hoặc mô tả');
    await user.clear(field);
    await user.type(field, 'tencongty.vn');
    await user.click(screen.getByRole('button', { name: '+ Thêm điều trang web chưa nói' }));
    await user.type(screen.getByLabelText(/Thêm mô tả/), 'In thiệp cưới ở Tân Bình');
    await user.click(screen.getByRole('button', { name: 'Phân tích' }));
    expect(((await screen.findByLabelText('Bạn bán gì, cho ai, ở đâu?')) as HTMLTextAreaElement).value).toBe('In thiệp cưới ở Tân Bình');
  });

  it('shows each research step and the profile as the model writes it', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const encoder = new TextEncoder();
    let push: (event: unknown) => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        finish = () => controller.close();
      },
    });
    const fetcher = hub({ 'POST /industries/suggest/stream': () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) });
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');
    const draft = await screen.findByRole('region', { name: DRAFT });
    const steps = screen.getByRole('list', { name: 'Các bước phân tích' });
    const stateOf = (text: string) => within(steps).getByText(text).closest('li')?.getAttribute('data-state');

    push({ type: 'reading', kind: 'website', host: 'xuongapp.example.com' });
    expect(await within(steps).findByText('Đang đọc website xuongapp.example.com')).toBeTruthy();
    expect(stateOf('Tìm hiểu doanh nghiệp')).toBe('waiting');
    push({ type: 'read', read: { kind: 'website', url: 'https://xuongapp.example.com/', pages: 3, chars: 4000, problem: null } });
    push({ type: 'thinking' });
    expect(await within(steps).findByText('Đã đọc 3 trang của website')).toBeTruthy();
    await waitFor(() => expect(stateOf('Tìm hiểu doanh nghiệp')).toBe('active'));
    push({ type: 'draft', stage: 'company', company: { name: 'Xưởng App', services: ['App di động'] } });
    expect(await within(draft).findByText('Xưởng App')).toBeTruthy();
    expect(within(draft).getByText('App di động')).toBeTruthy();
    expect(steps.getAttribute('aria-live')).toBeNull();
    push({ type: 'draft', stage: 'industry', company: { name: 'Xưởng App', services: ['App di động', 'Web'], customers: ['Chủ shop'] } });
    expect(await within(steps).findByText('Bán: App di động, Web')).toBeTruthy();
    expect(within(steps).queryByText('Khách: Chủ shop')).toBeNull();
    push({ type: 'draft', stage: 'sources', company: { name: 'Xưởng App Việt', customers: ['Chủ shop', 'Startup'] } });
    await waitFor(() => expect(stateOf('Xác định khách cần tìm')).toBe('done'));
    expect(within(steps).getByText('Khách: Chủ shop · Startup')).toBeTruthy();
    expect(stateOf('Chọn nguồn có khách')).toBe('active');
    expect(screen.queryByRole('heading', { name: CONFIRM })).toBeNull();

    const done = await createFakeFetcher()(`/w/${WS}/industries/suggest/stream`, { method: 'POST', body: JSON.stringify({ url: 'xuongapp.example.com' }) });
    const last = (await done.text()).trim().split('\n\n').at(-1)!;
    push(JSON.parse(last.slice('data: '.length)));
    finish();
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    expect(screen.queryByRole('region', { name: DRAFT })).toBeNull();
  });

  it('says why when the research fails inside the stream, after the steps it ran', async () => {
    const user = userEvent.setup();
    const failed = () =>
      eventStream([
        { type: 'reading', kind: 'website', host: 'tencongty.vn' },
        { type: 'error', status: 422, code: 'UNREACHABLE', message: 'The site did not answer.' },
      ]);
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher: hub({ 'POST /industries/suggest/stream': failed }) });
    await analyze(user, 'tencongty.vn');
    expect(await screen.findByText(/Không mở được trang/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: CONFIRM })).toBeNull();
  });

  it('reads the research again when the connection drops, or when the previous one is still running', async () => {
    const user = userEvent.setup();
    const whole = async () => {
      const res = await createFakeFetcher()(`/w/${WS}/industries/suggest/stream`, { method: 'POST', body: JSON.stringify({ url: 'xuongapp.example.com' }) });
      return eventStream((await res.text()).trim().split('\n\n').slice(1).map((block) => JSON.parse(block.slice('data: '.length)) as unknown));
    };
    const encoder = new TextEncoder();
    const dropped = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'thinking' })}\n\n`));
            controller.error(new TypeError('network error'));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const resumed = await whole();
    const fetcher = hub({ 'POST /industries/suggest/stream': dropped, 'GET /industries/suggest/stream': () => resumed });
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();

    const running = await whole();
    const busy = hub({
      'POST /industries/suggest/stream': () => Response.json({ error: { code: 'RATE_LIMITED', message: 'running' } }, { status: 429 }),
      'GET /industries/suggest/stream': () => running,
    });
    cleanup();
    // A fresh wizard, not the profile the first research left in the tab.
    sessionStorage.clear();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher: busy });
    await analyze(user, 'xuongapp.example.com');
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
  });

  it('reads the research again when the page comes back from the background over a silent stream', async () => {
    const user = userEvent.setup();
    const res = await createFakeFetcher()(`/w/${WS}/industries/suggest/stream`, { method: 'POST', body: JSON.stringify({ url: 'xuongapp.example.com' }) });
    const resumed = eventStream((await res.text()).trim().split('\n\n').slice(1).map((block) => JSON.parse(block.slice('data: '.length)) as unknown));
    const encoder = new TextEncoder();
    // A phone suspended the page: the connection is gone, but the stream neither ends nor fails.
    const silent = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'thinking' })}\n\n`));
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetcher = hub({ 'POST /industries/suggest/stream': silent, 'GET /industries/suggest/stream': () => resumed });
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');
    expect(await screen.findByRole('region', { name: DRAFT })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: CONFIRM })).toBeNull();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    warn.mockRestore();
  });

  it('calls a stream that ends without a result a busy hub, back at the input', async () => {
    const user = userEvent.setup();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher: hub({ 'POST /industries/suggest/stream': () => eventStream([{ type: 'thinking' }]) }) });
    await analyze(user, 'xuongapp.example.com');
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa kết nối được tới Gomfeed, hoặc hệ thống đang bận.');
    expect((screen.getByLabelText('Website, fanpage hoặc mô tả') as HTMLTextAreaElement).value).toBe('xuongapp.example.com');
  });

  it('asks for a link or words before sending anything', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await user.clear(await screen.findByLabelText('Website, fanpage hoặc mô tả'));
    await user.click(screen.getByRole('button', { name: 'Phân tích' }));
    expect(await screen.findByText(/Dán link website, fanpage hoặc kể vài câu/)).toBeTruthy();
    await analyze(user, 'quá ngắn');
    expect(await screen.findByText('Viết ít nhất 10 ký tự.')).toBeTruthy();
    const field = screen.getByLabelText('Website, fanpage hoặc mô tả');
    await user.clear(field);
    await user.click(field);
    await user.paste(`https://tencongty.vn/${'a'.repeat(500)}`);
    await user.click(screen.getByRole('button', { name: 'Phân tích' }));
    expect(await screen.findByText('Link dài quá 500 ký tự.')).toBeTruthy();
    expect(writes(fetcher)).toEqual([]);
  });

  it('takes only words when the hub does not read sites', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher, me: { ...TEST_ME, siteReading: false } });
    expect(await screen.findByText('Chưa đọc được website lúc này, hãy mô tả bằng lời.')).toBeTruthy();
    const field = screen.getByLabelText<HTMLTextAreaElement>('Mô tả doanh nghiệp');
    expect(field.tagName).toBe('TEXTAREA');
    expect(field.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Có website hoặc fanpage? Dán link' })).toBeNull();
    await user.type(field, 'xuongapp.example.com');
    await user.click(screen.getByRole('button', { name: 'Phân tích' }));
    expect(screen.getAllByText('Chưa đọc được website lúc này, hãy mô tả bằng lời.').length).toBeGreaterThan(0);
    expect(writes(fetcher)).toEqual([]);
  });

  it('lets the member correct the profile and saves the correction', async () => {
    const user = userEvent.setup();
    const fetcher = hub();
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');
    await screen.findByRole('heading', { name: CONFIRM });
    await user.click(screen.getByRole('button', { name: 'Sửa hồ sơ' }));
    expect((screen.getByRole('button', { name: 'Đúng rồi, xem từ khóa' }) as HTMLButtonElement).disabled).toBe(true);
    const area = screen.getByRole('textbox', { name: 'Khu vực' });
    await user.clear(area);
    await user.type(area, 'Hà Nội');
    await user.click(screen.getByRole('button', { name: 'Lưu thay đổi' }));
    expect(screen.getByText('Hà Nội')).toBeTruthy();
    await toKeywords(user);
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    const profile = sentBody(fetcher, 'PUT /topics').serviceProfile as { area: string; notes: string };
    expect(profile.area).toBe('Hà Nội');
    expect(profile.notes).not.toContain('Khu vực');
  });

  it('keeps the wizard open when a step fails, and the retry saves the settings again before reading the assigned sources', async () => {
    const user = userEvent.setup();
    const base = createFakeFetcher();
    // The first read is the list before the save; the second, after it, finds the new sources.
    let reads = 0;
    const fetcher = hub({
      'GET /sources': () => {
        reads += 1;
        if (reads !== 2) return base(`/w/${WS}/sources`) as unknown as Response;
        return Response.json({ error: { code: 'BUSY', message: 'down' } }, { status: 503 });
      },
    });
    renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa bật xong các nguồn của ngành.');
    expect(push).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Thử lại phần còn lại' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(writes(fetcher)).toEqual(['POST /industries/suggest/stream', 'PUT /topics', 'PUT /topics']);
  });

  describe('after a reload', () => {
    it('keeps the description typed', async () => {
      const user = userEvent.setup();
      const first = renderWithApp(<OnboardingScreen ws={WS} />);
      await user.click(await screen.findByRole('button', { name: 'Chưa có website? Kể vài câu' }));
      const words = screen.getByLabelText('Mô tả doanh nghiệp');
      await user.clear(words);
      await user.type(words, 'Xưởng in thiệp cưới ở Tân Bình');
      first.unmount();

      renderWithApp(<OnboardingScreen ws={WS} />);
      expect((await screen.findByLabelText<HTMLTextAreaElement>('Mô tả doanh nghiệp')).value).toBe('Xưởng in thiệp cưới ở Tân Bình');
    });

    it('reopens the profile with the research result, and the keywords step with the edits made', async () => {
      const user = userEvent.setup();
      const fetcher = hub();
      const first = renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
      await analyze(user, 'xuongapp.example.com');
      await screen.findByRole('heading', { name: CONFIRM });
      first.unmount();

      const second = renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
      expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
      expect(within(screen.getByRole('region', { name: 'Doanh nghiệp' })).getByText('Xưởng App Việt')).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Đúng rồi, xem từ khóa' }));
      await screen.findByRole('heading', { name: KEYWORDS });
      await user.type(screen.getByRole('textbox', { name: 'Thêm từ khóa' }), 'app bán hàng{Enter}');
      second.unmount();

      renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
      await screen.findByRole('heading', { name: KEYWORDS });
      expect(within(screen.getByRole('list', { name: 'Từ khóa' })).getByText('app bán hàng')).toBeTruthy();
      expect(writes(fetcher)).toEqual(['POST /industries/suggest/stream']);
    });

    it('does not run the research again: it goes back to the input it was sent from', async () => {
      const user = userEvent.setup();
      const fetcher = hub({ 'POST /industries/suggest/stream': () => new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } }) });
      const first = renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
      await analyze(user, 'xuongapp.example.com');
      await screen.findByRole('list', { name: 'Các bước phân tích' });
      first.unmount();

      renderWithApp(<OnboardingScreen ws={WS} />, { fetcher });
      expect((await screen.findByLabelText<HTMLInputElement>('Website, fanpage hoặc mô tả')).value).toBe('xuongapp.example.com');
      expect(screen.queryByRole('list', { name: 'Các bước phân tích' })).toBeNull();
      expect(writes(fetcher)).toEqual(['POST /industries/suggest/stream']);
    });

    it('starts over from a corrupt draft', async () => {
      sessionStorage.setItem(onboardingDraftStorageKey(DRAFT_KEY), '{"version":1,"view":');
      renderWithApp(<OnboardingScreen ws={WS} />);
      expect(await screen.findByLabelText('Website, fanpage hoặc mô tả')).toBeTruthy();
    });
  });
});

describe('NewWorkspaceOnboarding', () => {
  const NEW_KEY = { userId: TEST_ME.user.id, ws: NEW_WORKSPACE_DRAFT };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  beforeEach(() => {
    push.mockReset();
    create.mockReset();
    create.mockResolvedValue({ id: WS });
    sessionStorage.clear();
    localStorage.clear();
  });

  /** The fake hub, with the account's research answered as the workspace's would be. */
  function meHub(routes: Record<string, (init?: RequestInit) => Response> = {}) {
    const base = createFakeFetcher();
    return hub(routes, (path, init) => base(path === '/me/industries/suggest/stream' ? `/w/${WS}/industries/suggest/stream` : path, init));
  }

  async function name(user: ReturnType<typeof userEvent.setup>, value = 'Acme') {
    await screen.findByText(/lấy theo máy bạn/);
    await user.type(screen.getByLabelText('Tên không gian làm việc'), value);
    await user.click(screen.getByRole('button', { name: 'Tiếp tục' }));
  }

  it('names the workspace, researches before it exists, and creates it only when the wizard saves', async () => {
    const user = userEvent.setup();
    const fetcher = meHub();
    renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    expect(await screen.findByRole('heading', { name: 'Tạo không gian làm việc' })).toBeTruthy();
    await name(user);
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);
    expect(create).not.toHaveBeenCalled();
    expect(writes(fetcher)).toEqual(['POST /me/industries/suggest/stream']);

    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(create).toHaveBeenCalledExactlyOnceWith('Acme', zone);
    expect(writes(fetcher)).toEqual(['POST /me/industries/suggest/stream', 'PUT /topics']);
    expect(sentBody(fetcher, 'PUT /topics')).toMatchObject({ industryId: INDUSTRY.id, siteUrl: 'https://xuongapp.example.com/' });
    expect(readOnboardingDraft(NEW_KEY)).toBeNull();
  });

  it('creates nothing when left halfway, and a reload reopens it with the name chosen', async () => {
    const user = userEvent.setup();
    const fetcher = meHub();
    const first = renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    await name(user);
    await analyze(user, 'xuongapp.example.com');
    await screen.findByRole('heading', { name: CONFIRM });
    first.unmount();
    expect(create).not.toHaveBeenCalled();

    renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    expect(await screen.findByRole('heading', { name: CONFIRM })).toBeTruthy();
    expect(screen.getByText('Thiết lập · Acme')).toBeTruthy();
    expect(readOnboardingDraft(NEW_KEY)?.workspace).toEqual({ name: 'Acme', timezone: zone });
  });

  it('does not create a second workspace when the save is retried, nor after a reload', async () => {
    const user = userEvent.setup();
    // The settings never save in this tab; the reload below meets a hub that works again.
    const fetcher = meHub({ 'PUT /topics': () => Response.json({ error: { code: 'BUSY', message: 'down' } }, { status: 503 }) });
    const first = renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    await name(user);
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa lưu được ngành và từ khóa.');
    await user.click(screen.getByRole('button', { name: 'Thử lại phần còn lại' }));
    await waitFor(() => expect(writes(fetcher).filter((w) => w === 'PUT /topics')).toHaveLength(2));
    expect(create).toHaveBeenCalledOnce();
    expect(readOnboardingDraft(NEW_KEY)?.workspaceId).toBe(WS);
    first.unmount();

    renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher: hub() });
    await screen.findByRole('heading', { name: KEYWORDS });
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(create).toHaveBeenCalledOnce();
  });

  it('creates the workspace anew when the one an earlier save made is gone', async () => {
    const user = userEvent.setup();
    const fetcher = meHub({ 'PUT /topics': () => Response.json({ error: { code: 'BUSY', message: 'down' } }, { status: 503 }) });
    const first = renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    await name(user);
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await screen.findByRole('alert');
    first.unmount();

    // Deleted since: the user is no longer in it.
    renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher: hub(), me: { ...TEST_ME, workspaces: [] } });
    await screen.findByRole('heading', { name: KEYWORDS });
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('says the workspace was not created, and creates it on the retry', async () => {
    const user = userEvent.setup();
    create.mockRejectedValueOnce(new Error('auth down'));
    const fetcher = meHub();
    renderWithApp(<NewWorkspaceOnboarding exit={null} />, { fetcher });
    await name(user);
    await analyze(user, 'xuongapp.example.com');
    await toKeywords(user);
    await user.click(screen.getByRole('button', { name: 'Bắt đầu tìm khách' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chưa tạo được không gian làm việc.');
    await user.click(screen.getByRole('button', { name: 'Thử lại phần còn lại' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(RUN));
    expect(create).toHaveBeenCalledTimes(2);
  });
});
