# Web app (`apps/web`)

The new Gomfeed web app: Next.js 16 (App Router) on shadcn base-nova and ReUI, styled with the Gomfeed design system (DS). It talks to the hub and replaces the earlier Vite SPA, now removed. On a server it runs as a Docker image behind Caddy, next to the hub ([below](#in-docker-behind-caddy), [hub-operations.md](hub-operations.md#running-on-a-server)).

## Run it

| Command | What it does |
|---|---|
| `pnpm --filter web dev` | Dev server on http://127.0.0.1:3200 |
| `pnpm --filter web test` | Component and unit tests (vitest, jsdom) |
| `pnpm --filter web typecheck` | `next typegen`, then `tsc --noEmit` |
| `pnpm --filter web lint` | ESLint |
| `pnpm --filter web build` | Production build; `pnpm --filter web start` serves it on 3200 |
| `pnpm --filter web dev:hub` | A throwaway hub on http://127.0.0.1:3100 for the app (below) |

### With a local hub

Run `pnpm --filter web dev:hub` in one terminal and `pnpm --filter web dev` in another, then open http://127.0.0.1:3200 and sign up. `dev:hub` starts `apps/hub/scripts/e2e-hub.ts`: Postgres 18 in a Docker container, the hub on port 3100 with http://127.0.0.1:3200 and http://localhost:3200 as its allowed origins (the hub refuses writes from any other origin with `FORBIDDEN`), no SPA of its own, and fake Telegram, Discord and Zalo APIs. It needs Docker.

- **LLM.** Posts are labelled and leads scored by a real Ollama: `OLLAMA_URL` (default `http://127.0.0.1:11434`) and `E2E_CLASSIFY_MODEL` (default `qwen2.5:7b`, which must be pulled first).
- **Data.** Ctrl+C on `dev:hub` stops the hub and deletes the container, with every account and workspace in it. To restart the hub and keep the data, send it `kill -USR2 <pid of the e2e-hub node process>`.
- **Another hub.** The app reaches the hub at `HUB_URL` (an origin only; default `http://127.0.0.1:3100`, `src/data/hub/hub-url.ts`). `next.config.ts` writes it into the build's rewrites, so after changing it, restart `dev` or build again.

The theme and language are in the account menu at the foot of the sidebar.

### In Docker, behind Caddy

[`apps/web/Dockerfile`](../apps/web/Dockerfile) builds the app with `output: 'standalone'` ([`next.config.ts`](../apps/web/next.config.ts)) into a small image that runs `node apps/web/server.js` as a non-root user on port 3200. Build it from the repository root; `compose.proxy.yaml` does, as the `web` service, and Caddy sends it every path the hub does not serve ([hub-operations.md](hub-operations.md#behind-caddy-https)).

- `HUB_URL` (default `http://hub:3000`, the hub on the compose network) is both a build argument, for the `/api` rewrite, and the container's run-time environment, which server rendering reads on every request. Without it at run time, every server-rendered page fails even though the rewrite works.
- `NEXT_PUBLIC_SENTRY_DSN` is a build argument (below).
- The health check fetches a built asset, `/icon.svg`, so a hub restart does not mark the web unhealthy.

### On one domain with the hub, without Docker

The hub image serves the API only. To put both behind one public origin without the bundled proxy, route `/api/*`, `/agent/*` and `/healthz` to the hub and every other path to the web app (`next start`, built with `HUB_URL` set to the hub's local address). Keep `BETTER_AUTH_URL` on the public origin, and list it in `HUB_TRUSTED_ORIGINS` with any local origin you also open the app on. The bundled `compose.tunnel.yaml` sends the whole hostname to Caddy instead; a tunnel without Caddy splits it with two ingress rules for the same hostname: the first with `path: ^/(api|agent)(/|$)|^/healthz$` to the hub, the second without a path to the web app.

## Routes

Every page under `/w/[ws]` checks the session and the permission on the server (`src/data/session.ts`); `src/proxy.ts` passes each page's path in a request header so these checks can send the user back to it after sign-in. Without a session it goes to `/login?next=<this page>`; for a workspace the user is not in, to `/select-workspace`; without the permission, to the forbidden page (`forbidden()`). A workspace id that is not a uuid answers 404, and one in capitals redirects to lower case.

| Path | Permission | Screen |
|---|---|---|
| `/` | — | Redirects to `/app` (`next.config.ts`). The intro page and the downloads are on gomfeed.com, a separate static site ([site.md](site.md)) |
| `/app` | session | The user's default workspace, or `/select-workspace`; the way into the app after signing in |
| `/login`, `/sign-up`, `/invite/[id]`, `/select-workspace` | — / session | Sign-in, sign-up, accepting an invitation, picking or creating a workspace |
| `/new-workspace`, `/w/[ws]/onboarding` | session / `lead:configure` (`/onboarding/run`: `source:manage`) | The setup wizard (`features/onboarding/`). On `/new-workspace` the workspace does not exist yet: the name and time zone come first, the draft stays in sessionStorage under the key `new`, suggestions go to `/api/me/industries/suggest/stream`, and saving creates the workspace (`workspaceAuth.create`), then writes the industry and settings (`save-onboarding.ts`). A failed save keeps the created workspace's id in the draft, so a retry does not create another. `/w/[ws]/onboarding` runs the same steps on an existing workspace. The keywords step shows, per kind, what the system reads for a matched industry with a catalog (`catalogKinds`), or else the sources the suggestion named. The wizard switches on no source: with a catalog the hub adds nothing to the workspace's sources, and without one it adds the suggested sources as the workspace's own. The first-run screen (`/w/[ws]/onboarding/run`, `run-screen.tsx`) reads those added sources and waits up to `RUN_TIMEOUT_MS` for the first posts the system delivers (`GET /sources/system-summary`, `lastDeliveredAt`); past that it says the first posts will arrive on Tổng quan |
| `/cli/authorize` | session | Where `gomfeed login` sends the browser: the member picks the workspace the agent CLI signs in to (`features/agents/cli-authorize.tsx`); a malformed request shows an error and nothing to approve |
| `/install.sh`, `/install.ps1`, `/download/mac`, `/download/windows`, `/download/checksums` | — | The agent install scripts (copied from `packaging/install/` into `public/` at build), and redirects to that file of the newest release (`app/download/[os]/route.ts`), from `GOMFEED_DOWNLOAD_URL` or else the release host `https://releases.gomfeed.com`, which mirrors this repository's GitHub Releases ([agent-install.md](agent-install.md)) |
| `/forgot-password`, `/reset-password` | — | Asking for a password reset link, and setting a new password from it. Only when `/api/public-config` says `mail: true`; otherwise they redirect to `/login`, and sign-in shows no link to them. Sign-up signs the new account in at once and goes on to `next`, mail or not |
| `/docs`, `/docs/...`, `/docs-search` | — | The public user guides, built with Fumadocs from `content/docs/` (route group `(docs)/`, source in `lib/docs-source.ts`, theme in `features/docs/`). Each page is `name.mdx` (Vietnamese) with `name.en.mdx` beside it; the language follows `gf_locale` like the rest of the site, with no locale in the URL, and a page without English falls back to Vietnamese. `/docs-search` answers the search box from the same pages, filtered by language. `features/docs/docs-content.test.ts` fails when a page lacks its pair, a title or a description, or names a model provider or the hub. The sign-in frame's footer and the account menu link to `/docs` |
| `/robots.txt`, `/sitemap.xml` | — | Built from the request origin (`app/robots.ts`, `app/sitemap.ts`). Crawlers may read `/docs` only, and the sitemap lists every guide page; every page under `(app)/` carries `noindex` |
| `/w/[ws]` | `workspace:read` | Tổng quan (Dashboard): the 24-hour lead radar, then what needs attention, the latest runs and the channels |
| `/w/[ws]/sources`, `/items` | `workspace:read` | Sources: the workspace's own sources, under a card of what the system reads for its industry (`system-summary-card.tsx`, from `GET /api/w/:ws/sources/system-summary`): a row per kind with its count, never a source's name, and when the last posts came. Nothing caps own sources. Items |
| `/w/[ws]/leads`, `/outreach`, `/outreach/unknown`, `/replies` | `lead:read` | Leads, Outreach, posts with an unknown outcome, Replies. The Skip dialog has a "not a lead" choice (`features/leads/lead-decision.tsx`). It is sent as `kind: 'not_a_lead'`, and a member with `lead:configure` can add exclude keywords picked from the quoted post there. If saving them fails, the lead is still skipped and a toast links to the settings |
| `/w/[ws]/leads/[leadId]` | `lead:read` | Redirects to `/leads?lead=<leadId>`; 404 for a lead that does not exist |
| `/w/[ws]/agents`, `/accounts` | `workspace:read` | Agents, Accounts |
| `/w/[ws]/agents/enroll` | `agent:manage` | Enrolling an agent |
| `/w/[ws]/settings` | — | Redirects to `/settings/workspace` |
| `/w/[ws]/settings/workspace`, `/members` | `workspace:read` | Workspace settings, members and invitations |
| `/w/[ws]/settings/topics`, `/outreach` | `lead:read` | Lead settings with the industry picker (`features/settings/industry-picker.tsx`), keywords, exclude keywords and, for each saved exclude keyword, how many recent posts it kept out (`GET /api/w/:ws/topics/exclusions`). Also the outreach settings |
| `/w/[ws]/settings/llm` | `llm:manage` | The workspace's own LLM providers and routing; 404, and hidden from the nav, unless the hub runs with `HUB_WORKSPACE_LLM=on` |
| `/w/[ws]/settings/integrations` | `secret:manage` | Telegram, Discord and Zalo bots |
| `/w/[ws]/profile/links` | `workspace:read` | The member's own Telegram, Discord and Zalo links |
| `/w/[ws]/audit` | `audit:read` | Audit log |
| `/kit` | — | DS reference: components, tokens and deviations |
| `/admin`, `/admin/signals`, `/workspaces`, `/users`, `/industries`, `/pool`, `/discovery`, `/audit` | system admin | The system back office (`features/admin/`, hub calls in `data/hub/system/`). `/admin` redirects to `/admin/signals`, the signal room (`features/admin/signals/`): a snapshot read once, then each signal from the hub's SSE stream added by a pure reducer (`signal-state.ts`), read again whenever the stream reconnects or a signal names something only the hub can count. Its dark theme, display font and motion live in `signal-room.css`. On this route only, the back office's frame leaves the sidebar out and carries `.signal-shell` (`features/admin/shell/admin-frame.tsx`): the room takes the whole screen on one dark background, the top bar lists the sections in the sidebar's place, and the room fits one screen from 1280px; every other section keeps the app's theme; reduced motion stops the particles and the counting; workspaces and industries have a detail page at `/[id]`; a workspace's page adds its health panels (last 7 days, its pool subscription with the last delivery and opt-out count, own sources with the failing ones and their params, agents, social accounts; `features/admin/workspaces/workspace-health.tsx`), and `/admin/discovery` lists the group finder's candidates and searches and asks it to search an industry (`features/admin/discovery/`). The layout calls `requireSystemAdmin()`: without a session it goes to `/login`, and a user `/api/me` does not mark `systemAdmin` gets a 404. Every write asks for a reason ([hub-operations.md](hub-operations.md#back-office-admin)) |

Inside a page, actions follow the permissions `/api/me` lists for the workspace (`src/lib/permissions.ts`); the client has no role table, and the hub enforces every call.

## App shell

The shell follows ReUI's `c-sidebar-1`, adapted to Gomfeed (`src/app/(app)/w/[ws]/layout.tsx`, `src/components/app/`):

- **Layout.** The sidebar is the `inset` variant. From 901px up the screen sits in a card beside it that holds the viewport height and scrolls inside. Below that the page scrolls and the sidebar is a drawer. The top bar's button, the strip on the sidebar's edge, or Cmd/Ctrl+B narrow the sidebar to a rail of icons, as in ReUI's `c-sidebar-2`: names show as tooltips, while counts, row menus and group labels hide; a failing source still marks the Sources icon with a red dot. The layout reads the `sidebar_state` cookie, so a reload keeps the choice.
- **Head.** The workspace switcher shows the workspace and the viewer's role, switches workspace, and links to creating one.
- **Nav.** The entries come from `nav-config.ts`.
  - Sources shows how many sources are failing, and Leads how many leads wait for approval (`50+` past one page).
  - The counts use their own query keys under the list prefixes (`navSourcesQuery`, `navPendingLeadsQuery`). A shared key would hand a screen data the server never rendered, because the sidebar hydrates before the screen's streamed boundary.
  - A row menu holds links into that screen's URL filters. A test checks that each one parses.
  - The + beside Thu thập opens the add-source sheet.
- **Foot.** The account menu holds the member, the theme, the language, the chat links and sign-out.
- **Top bar.** The breadcrumb shows the workspace and the current screen, with the live chip (the event stream's state) on the right.

## Layout

| Path | Holds |
|---|---|
| `src/app/` | Routes, under two root layouts. `(docs)/` holds the user guides with Fumadocs' providers. `(app)/` holds every other page, with the app's providers, theme and toasts. Moving between them loads the page afresh. A path no route matches renders `global-not-found.tsx` inside the app's layout. Workspace screens sit in the `(app)/w/[ws]/(screens)/` group with its `loading.tsx`; `w/[ws]/leads/[leadId]/` stays outside it so its redirect or 404 is decided before anything streams. |
| `src/features/<screen>/` | One folder per screen, plus `kit/` for the `/kit` examples. |
| `src/components/ui/`, `components/reui/`, `components/data-table/`, `hooks/use-mobile.ts`, `hooks/use-data-table.ts`, `lib/data-table-*.ts` | Generated by the shadcn CLI (`data-table/` and its hook come from DiceUI). Edited only to match the DS; every edit is listed on `/kit` (see [Deviations](#deviations-from-the-ds)). Licenses: `apps/web/THIRD_PARTY_NOTICES`. |
| `src/components/app/` | House components built on the generated ones (shell, `Panel`, `AppDataTable`, `FilterPills`, `StatusBadge`, …). |
| `src/data/` | The data layer (below). |
| `src/lib/` | Formatting, URL parsers, lead stages, text matching. |
| `src/styles/` | `theme.test.ts`, which checks the theme the app imports from `packages/web-kit/src/styles/` (`tokens.css`, the DS values, and `theme.css`, the shadcn/ReUI variables). |
| `messages/` | `vi.json` and `en.json`. |

## Tokens

- `packages/web-kit/src/styles/tokens.css` holds the DS values under DS names (`--bg`, `--surface`, `--text-muted`, …). Where the DS and shadcn give one name two meanings, shadcn keeps the name: the DS brand ink is `--brand` (not `--accent`) and its blue status tone is `--tone-info` (not `--info`).
- `packages/web-kit/src/styles/theme.css` maps those values onto the shadcn/ReUI variables (`--primary`, `--muted-foreground`, …), in one `:root` block and one `.dark` block. Components read only the shadcn/ReUI names, so a token change reaches every installed component without editing it. `theme.test.ts` checks this file.
- Code the app writes itself may also use `bg-brand`, `text-link`, `bg-surface-raised`, `text-subtle`, `border-subtle`, `shadow-subtle`, `shadow-elevated`, `shadow-rail` (the selected row or card), `shadow-card` (the hairline card edge), the status tone pairs (`text-ok` on `bg-ok-bg`, and `warn`, `err`, `tone-info`, `off`), the hot-lead accent (`text-hot`, `bg-hot`, `bg-hot-bg`, `border-hot/30`; from a score of 75 up, `HOT_SCORE` in `@gomfeed/contracts`) and `focus-mark` / `focus-mark-inset` (the DS focus outline). `--brand` is never a text color.
- No raw hex or px in `.tsx` (a `min-w-[…px]` floor excepted). `src/test/conventions.test.ts` enforces this, along with the badge and button variants the DS allows and that no shipped file imports the test fixtures or the fake fetcher in `src/test/`.
- Breakpoints follow the DS (640, 900, 1180px, bounds included), plus `xl` at 1440px where a list and its detail sit side by side. `use-mobile.ts` uses the 900px bound, not shadcn's 768px; `theme.test.ts` keeps the two equal.
- With `prefers-reduced-motion`, every animation and transition ends at once; spinners only slow down.

## Deviations from the DS

ReUI keeps its component anatomy; sizes, radii, focus, badge colors, cards, buttons (press scale, destructive border and fill), the sliding pill mark and the empty-state dot grid follow the DS. The deliberate differences are listed on the `/kit` page, from `kit.deviations` in the message files, so the list lives in one place. In short:

- Content spans the full width (the DS stops at 1360px).
- A list and its detail sit side by side only from 1440px (`xl`); narrower, the detail opens in a dialog (`components/app/detail-split.tsx`). The DS splits from 1180px, where the Items table has to scroll sideways, and it allows no modal for list detail.
- 12px as the smallest text.
- Below 901px, 40px buttons, inputs and selects, 32px pills and 16px input text.
- An inset focus outline on edge-to-edge rows inside a card.
- A 7% selected tint in both themes (the DS dark tint fails 4.5:1 for muted text).
- Disabled controls at 50% opacity, not 30%.
- Muted placeholders, not the subtle color, which fails contrast.

Where the DS sources disagree, the app follows these:

- **Forms.** `preview/components-forms.html` wins over DESIGN.md and `css/app.css`. Focus turns the border brand, with no ring, and a checked Segmented card has a brand border and tint.
- **Tables.** The dense table of the source pages (32px controls, 13px cells) wins over `preview/components-table.html` (36px search, 60px rows, 13.5px cells).
- **Toast.** The inverse toast of `colors_and_type.css` wins over the blue one in `css/app.css`: text only, bottom right, one at a time, gone after 2.6s. It confirms a finished action; an error that needs action is not a toast.
- **Primary buttons.** At most one primary per page head or drawer foot. A primary inside a detail panel, such as Claim, is allowed.
- **Field labels.** They keep the shadcn `FieldLabel` color.
- **Channel icons.** They use the 6px tag radius, not the off-scale 5px.
- **Product context.** The DS describes an internal English-only studio console. The app is Vietnamese first and aimed at individual users, so the DS voice rules apply only to tone, not to language.

Every list table is an `AppDataTable` (`components/app/data-table/app-data-table.tsx`) on DiceUI's `useDataTable` in server mode: the hub pages, sorts and filters, and returns the total. Page, page size, sort and column filters live in the URL (`page`, `perPage`, `sort`, plus a prefix such as `jobs.` when a screen holds two tables); the free-text search, match, period and source keys (`q`, `match`, `since`, `source`) belong to `useTableExtraFilters` (`lib/use-table-extra-filters.ts`), and every filter change goes back to page 1. `lib/data-table-hub-query.ts` turns that URL into the hub query, so the server render and the browser share one query key. A clicked row opens its detail without touching the checkbox selection, which covers only the page in view.

Lists and details sit in a `Panel` (`components/app/panel.tsx`): a DS card with a toolbar, title row, sections and a count foot. The Dashboard uses `Card` directly for its lower row; its radar is drawn by `features/dashboard/radar/` (below).

The same list on `/kit` names every edit to CLI-generated files: the DS sizes, focus outline and 40px mobile heights in the controls, the button press and destructive style, the card and sheet titles, the sidebar's mobile width and translatable drawer title, the empty-state dot grid, the DS toast in `ui/sonner.tsx` (with its place and slide in `theme.css`), the 900px breakpoint in `hooks/use-mobile.ts`, and the DiceUI data table (labels through next-intl, the app's date format and control sizes, 50 rows a page, the hook's `search` key off).

## Language (next-intl)

- Vietnamese is the default and the source text; English is second. The locale is kept in the `gf_locale` cookie, with no locale in the URL (`src/i18n/config.ts`). Times show in `Asia/Ho_Chi_Minh`.
- Add a string to both `messages/vi.json` and `messages/en.json`. `messages.test.ts` fails when the key sets differ or a value is empty, and a mistyped key fails `typecheck`.
- Plurals use ICU: Vietnamese needs only `other`, English `one` and `other`. Dates and numbers go through `src/lib/format.ts` and the named formats in `config.ts`.
- Write Vietnamese in the product voice: short, verb first, not translated word for word from the English prototype.
- The user guides in `content/docs/` are written in the same voice, use the exact UI labels from `messages/` in bold, and are kept in both languages.
- Never name the software that reads a source, in copy or in code. Say how it is read: `sources.reads.public` ("Nguồn công khai") or `sources.reads.account` ("Đọc bằng tài khoản của bạn"). `src/test/conventions.test.ts` fails on the names.
- Never show a raw error. Say what happened and what to do in the sentence; an error code, a job id or the hub's own message goes only behind **Chi tiết** / **Details** (`FormAlert` and the `details` of `describe-error`). No code, id or command sits in a sentence a seller reads.
- Write the brand as "Gomfeed" (lowercase `gomfeed` only inside a command). Vietnamese puts the tone mark on the main vowel: hủy, xóa, khóa, hóa, tùy.
- Scores are 0–1 in the API and the database, and shown and typed as a percent (`src/lib/percent.ts`).

`src/i18n/messages.test.ts` enforces the wording outside the operators' `admin`, `signals` and `kit` namespaces, which keep the technical terms:

- a seller never reads "lead" or "hub" in Vietnamese, nor "hub" in English;
- Vietnamese seller strings carry none of workspace, token, slug, IANA, LLM, prompt, ngưỡng, UUID, JSON, API, webhook, cron, backend, proxy, cookie, except the keys listed, each with its reason, in `TECHNICAL_WORD_ALLOWED`;
- no "(Mã: …)" / "(Code: …)" in a sentence, the brand is never "Gom Feed", and Vietnamese never spells huỷ, xoá, khoá, hoá, tuỳ;
- every audit action in `features/audit/audit-actions.ts` and every job kind has its sentence in both languages.

Glossary:

| English | Tiếng Việt |
|---|---|
| Sources | Nguồn |
| Items | Bài viết |
| Leads | Khách tiềm năng |
| Outreach | Tiếp cận |
| Replies | Phản hồi |
| Agents (the screen) | Agent: only the screen's name; a sentence says "máy" or "máy chạy Gomfeed" |
| Agent, computer (in a sentence) | Máy; the desktop app is "ứng dụng Gomfeed trên máy tính" |
| Enrollment / connection code | Mã đăng ký (new computer), mã kết nối ("Cấp lại mã kết nối") |
| Accounts | Tài khoản |
| Ramp-up (a new account posts at half its limits) | Tài khoản mới: "đăng một nửa hạn mức" |
| Posting limits, budget | Hạn mức (đăng) |
| Comment (what Gomfeed posts) | Bình luận |
| Reply (what the customer answers) | Phản hồi; "trả lời" only in "soạn trả lời", "bản nháp trả lời" |
| Members | Thành viên |
| Member role | Nhân viên |
| Workspace | Không gian làm việc (never "workspace" in Vietnamese) |
| Integrations (the bots page) | Thông báo qua chat |
| Run | Lượt chạy (a read of a source; a computer's job is "việc") |
| Draft | Bản nháp |
| Claim / handler | Nhận xử lý / Người xử lý |
| File | File (not "tệp") |
| Brand | Gomfeed |

Lead statuses are translated under `states.leadStatus`, one entry per value of `LEAD_STATUSES` in `@gomfeed/contracts`.

## URL state (nuqs)

Filters and the open row live in the URL, so a link or a reload shows the same screen. Parsers are in `src/lib/search-params.ts` and imported from `nuqs/server`, so server pages read them too.

- A value the parser does not know reads as the default, never as an error. Defaults are left out of the URL.
- Search (`q`) replaces the history entry and updates the URL at most every 300ms.
- Channel, backend and topic take their values from the contracts; absent means all.
- `since` keeps a preset (`24h`, `7d`, `30d`, `all`). The cut-off is computed when the list is read.
- The open row (`item`, `lead`) and the add-source sheet (`new`) push a history entry, so Back closes them. The open row accepts only a uuid, lowercased; anything else reads as no selection.
- Leads filter by stage (`all`, `review`, `pending`, `posted`, `closed`). `src/lib/lead-stage.ts` maps each stage to contract statuses; a test checks that each status sits in exactly one stage.
- The audit log filters by one `action`, a dotted verb; anything else reads as no filter. The filter and the rows show each action as a sentence (`audit.actions.*`), the target by the name the hub returns (`targetName`) and the metadata as plain details (`features/audit/audit-actions.ts`).

## Data layer

- **Same origin.** The browser calls `/api/...` on the app; `next.config.ts` rewrites it to the hub, so the hub's session cookie and CSRF check see the app's origin. The rewrite's `proxyTimeout` is 120s, because the event stream is quiet for 25s between pings and the default idle timeout is 30s.
- **Hub client.** `src/data/hub/` has one module per area (`sources.ts`, `leads.ts`, `settings.ts`, …), typed by `@gomfeed/contracts`. Each takes a `HubFetcher`; `request.ts` parses the answer with the contract schema and turns a hub error into a `HubError` with the hub's `ErrorCode`.
- **Server reads.** A page checks the session (`requirePermission`), then prefetches its reads with `serverFetcher`, which forwards the page request's cookie, never caches and gives up after 10s. The data goes to the client through `HydrationBoundary`, so the first paint has the data and no skeleton. The server only reads: every write comes from the browser.
- **Client reads and writes.** Screens use the TanStack Query factories in `src/data/queries.ts` with `useHubFetcher()` (`src/data/data-source-context.tsx`). The query keys are shared, so the server's prefetch and the client's query share a cache entry. `query-adapters.ts` turns URL state into contract queries. A secret (a bot token, an LLM key) is sent through a mutation that is not cached and is reset after, and the hub only ever answers with its last four characters.
- **Live events.** The workspace layout opens one `EventSource` on `/api/w/:ws/events` (`src/lib/use-hub-events.ts`). Events invalidate the queries they touch; after a reconnect or a `resync` every query of the workspace is invalidated. The live chip shows the stream's state.
- **Derived views.** The hub has no dashboard endpoint: `src/data/dashboard-view.ts` derives the Dashboard figures from the lists the other screens read, and `src/data/radar-view.ts` derives the radar from one read of the last 24 hours of leads (`radarLeadsQuery`: `GET /leads?since=…&sort=recent`, newest `detectedAt` first): each blip's angle (its channel's sector) and radius (its age), with the leads that would overlap gathered into one counted blip (`radarBlips`), the summary strip, the dock's newest four, the feed (caught leads, those of one minute as one row, mixed with each source's last run) and which leads just arrived. Two more reads feed it: `itemActivityQuery` (`GET /items/activity?since=…`: posts first read per hour and channel, with how many matched the industry) gives the hourly strip, the dust on the face and the facts of the empty-day card; it is optional, so a hub without the route only hides those. `latestLeadsQuery` (the newest leads of any age) runs only on a day without leads, for the dock's "Khách gần nhất". `systemSummaryQuery` (what the system reads for the industry, by kind) counts like sources: its kinds get radar sectors, count in the listening chip (which listens while the system reads anything, agent or not), tick the getting-started card's source step and, once posts came, its first-read step, and a workspace with system kinds but no own source gets the dashboard, with the summary card in place of the runs and channels cards.
- **Dashboard radar.** `features/dashboard/radar/` draws it: the face and sweep (`radar-stage.tsx`; the sweep turns only while the workspace listens, the tab shows and motion is welcome), the channel pills, the "Đang diễn ra" feed, the "Khách vừa bắt được" dock, the "Nguồn đang nghe" card (the five own sources that are on with the most leads of the day, then a row per kind the system reads for the industry), the 24-hour activity strip, the empty-day card "Vì sao chưa có khách?", and a sheet that opens a lead in place (`?lead=<id>`, the same `LeadDetailContent` as the Leads screen). A lead counts as hot from `HOT_SCORE` (0.75) up across the app. When a read brings a lead the screen has not shown, detected under fifteen minutes ago (a busy run scores leads minutes after catching them), `use-arrival-choreography.ts` plays its arrival with the Web Animations API (blip catch, rings, a spark to the dock, the card rising into the first slot) and a polite live region reads it out; with reduced motion or a hidden tab only the live region speaks. No event is ever made up: the radar only shows leads the hub returned.
- **Security headers.** Pages carry the hub's own headers (`X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy: same-origin`; `SECURITY_HEADERS` in `next.config.ts`). There is no full CSP yet.
- **Tests.** Components render with `renderWithApp` (`src/test/render.tsx`) and a fake fetcher over the fixtures in `src/test/` (`createFakeFetcher`); server pages are tested with the same fetcher.

## Error reporting

With `NEXT_PUBLIC_SENTRY_DSN` set at build time, errors go to Sentry from the browser (`src/instrumentation-client.ts`), from the Next server (`src/instrumentation.ts`, including `onRequestError` for failed server renders), and from the root error page (`global-error.tsx`). Empty or unset, Sentry is never initialised and its SDK is never downloaded: the browser and the root error page import it only when the DSN is set. Next writes `NEXT_PUBLIC_*` into the bundle, so changing the DSN needs a new build.

`src/lib/error-reporting.ts` holds the options every runtime shares and its own scrubbers, tested in `error-reporting.test.ts`. Every URL loses its query and fragment, so a `/reset-password?token=…` URL never reaches Sentry with its token. The `cookie` and `authorization` headers, request and response bodies, and console breadcrumbs are dropped. No user details, cookies or local variables are collected, and tracing is off. The hub's side is described in [hub-operations.md](hub-operations.md#error-reporting-sentry).
