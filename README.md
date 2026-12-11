# Gom Feed

Gom Feed is a self-hosted hub for small sales teams. It collects posts on a schedule from Facebook, Threads, Reddit, Bluesky, X, Instagram, TikTok, YouTube and forums, labels them with an LLM, finds the posts where someone is looking to buy, and turns those into leads the team can answer, with a drafted reply and a member's approval before anything is posted.

There is no hosted service: you run your own hub, with your own model provider and your own accounts.

## Responsibility for compliance

Gom Feed collects posts, profile names and comments written by real people. **Whoever runs it is solely responsible for how it is used**, in particular for:

- complying with the personal-data protection law where they operate and where the people whose posts they collect live, for example Vietnam's Law on Personal Data Protection (No. 91/2025/QH15) and its decrees, and the EU General Data Protection Regulation (GDPR): a lawful basis for collecting and processing, data minimisation, retention limits, answering the people concerned, and any registration or impact assessment the law requires;
- complying with the terms of service of every platform they read from or post to, and with the rules of every group they read;
- publishing their own privacy policy and terms of use to their members and to anyone whose data they process.

The software ships with no privacy policy, no terms of use and no hosted service. Nothing in this repository is legal advice, and its authors and contributors accept no liability for how it is run (see sections 7 and 8 of the [license](LICENSE)).

## How it fits together

- **`apps/hub/`** is the server: NestJS on Postgres 18. It owns every workspace's data, schedules every job, reads public sources through [RSSHub](https://github.com/DIYgod/RSSHub) without any cookie, and runs the LLM tasks. Workspaces are isolated with row-level security, and sign-in goes through better-auth.
- **`apps/web/`** is the web app on Next.js 16: the workspace pages (`/` opens `/app`), the user guides at `/docs` and the back office at `/admin`. It runs next to the hub behind Caddy and reaches it through a same-origin `/api` rewrite ([docs/web-app.md](docs/web-app.md)).
- **`apps/site/`** is gomfeed.com: the static intro page, the downloads and the same user guides, deployed to Cloudflare ([docs/site.md](docs/site.md)). A self-hosted server does not need it.
- **`apps/agent/`** (the `gomfeed` command) and **`apps/desktop/`** (the Gomfeed app for macOS and Windows) run on each member's own machine. The agent reads private Facebook groups, logged-in home feeds and TikTok searches, and posts approved replies, in a Chrome profile it manages and the member logs in to once. It opens every connection to the hub itself, so it works behind NAT.
- **`packages/contracts/`** holds the zod schemas the hub, the web app and the agent share; **`packages/browser-commands/`** holds the agent's browser commands; **`packages/web-kit/`** holds the brand, the theme, the guides' layout and the download file names the web app and the site share.

What it does, why it is built this way and where each capability lives: [docs/hub-overview.md](docs/hub-overview.md).

## Quick start with Docker Compose

You need Docker Engine with the compose plugin, and an OpenAI-compatible model endpoint (or Anthropic, or Ollama) for the LLM tasks.

1. Copy `.env.example` to `.env` and fill in every value it asks for: the database passwords, `HUB_KEK` (`openssl rand -base64 32`), `BETTER_AUTH_SECRET` and the `HUB_LLM_*` provider ([below](#your-own-llm-provider)). Never commit `.env`, and keep a copy of `HUB_KEK` apart from your backups.
2. Run `docker compose up --detach --wait hub backup`.
3. The hub answers at `BETTER_AUTH_URL` (default `http://localhost:3000`) with the API only.

For the hub and the web app on one HTTPS origin, add [`compose.proxy.yaml`](compose.proxy.yaml), with `HUB_DOMAIN` set to your domain (e.g. `gomfeed.example.com`):

```sh
docker compose -f compose.yaml -f compose.proxy.yaml up --detach --wait
```

Then create your account at `https://<HUB_DOMAIN>/sign-up`. Signup is open: anyone who reaches the server can create an account and is signed in at once, with no code and no verification email. To open the back office (`/admin`) for yourself, put your account's id, from `system users list`, in `HUB_SYSTEM_ADMINS`. Optional overlays put the stack behind a Cloudflare Tunnel ([`compose.tunnel.yaml`](compose.tunnel.yaml)), and send public reads out through a Tailscale exit node ([`compose.tailscale.yaml`](compose.tailscale.yaml)). Running it on a server, with every overlay and the host's hardening: [docs/hub-operations.md](docs/hub-operations.md#running-on-a-server).

Without the proxy, run the web app against the hub yourself: build `apps/web` with `HUB_URL` set to the hub's address, then `pnpm --filter web start` ([docs/web-app.md](docs/web-app.md)). Add the web app's origin to `HUB_TRUSTED_ORIGINS`, next to the `BETTER_AUTH_URL` origin, or the hub refuses its sign-ins with `FORBIDDEN`.

Compose starts its services in this order:
1. `postgres`.
2. `db-init`, which creates the `hub_owner`, `hub_app` and `hub_system` roles and sets their passwords.
3. `migrate`, which backs up the database to the `backups` volume and then applies the migrations. It and `backup` are the only services given the migration URL.
4. `hub` and `backup` (daily dumps, see [docs/hub-backup-restore.md](docs/hub-backup-restore.md)), once `migrate` has finished.

When you upgrade a running hub:
- Give the migration a lock timeout, so a migration that waits for a table the hub is using fails instead of stalling the hub behind it. For example, run `ALTER ROLE hub_owner SET lock_timeout = '10s';` once as the database superuser. All pending migrations run in one transaction, so a timeout leaves the database as it was; run `migrate` again.
- If you run more than one hub process, stop the ones running the old version before `migrate`: a migration can drop or change a column the older code still uses.

The schema starts from one baseline migration, `apps/hub/drizzle/0000_baseline.sql`. A database created by an earlier chain of migrations cannot be moved onto it: `migrate` refuses at the first table that already exists and rolls everything back.

To take the key from a Docker secret instead, leave `HUB_KEK` empty and set `HUB_KEK_FILE` to the path where the secret is mounted. The hub refuses to start if both are set, or if neither is.

Screenshots and other files that agents upload go to the `artifacts` volume, through `HUB_ARTIFACT_DIR=/data/artifacts` set in the image. To use S3 or an S3-compatible store instead, add these variables to the `hub` service:
- `HUB_ARTIFACT_STORE=s3`;
- `HUB_S3_ENDPOINT`, which must be https;
- `HUB_S3_BUCKET` and `HUB_S3_REGION`;
- the `HUB_S3_ACCESS_KEY_ID` / `HUB_S3_SECRET_ACCESS_KEY` pair.

`HUB_MIN_AGENT_VERSION` (default `0.1.0`) is the lowest agent version that still gets jobs.
`HUB_AGENT_AUTH_LIMIT_PER_MINUTE` (default `20`) caps enrollments and failed agent sign-ins per client IP; past it the hub answers 429 `RATE_LIMITED`. Compose passes it only once you add it to the `hub` service, like the variables above.

Operator commands run inside the hub's image. `docker compose exec hub node apps/hub/dist/cli.js --help` lists all of them. They include `migrate`, `backup [--keep-days N]`, `system check-secrets [--actor NAME]`, `system users`, `system industries`, `system industry-sources` and `system backfill`. Most of them are also in the back office at `/admin` once `HUB_SYSTEM_ADMINS` names your account ([docs/hub-operations.md](docs/hub-operations.md#back-office-admin)).

## Your own LLM provider

Every workspace's classification, lead detection, scoring, reply drafts and industry suggestions run on the hub's provider, set with `HUB_LLM_*` in `.env`; leave it unset and no LLM task runs. For any OpenAI-compatible endpoint (a hosted provider, a gateway, or your own vLLM or similar server):

```sh
HUB_LLM_KIND=openai_compatible
HUB_LLM_BASE_URL=https://llm.example.com/v1
HUB_LLM_API_KEY=...
HUB_LLM_MODEL_CLASSIFY=<small model>       # also detect and score, unless set apart
HUB_LLM_MODEL_DRAFT=<stronger model>
HUB_LLM_MODEL_SUGGEST_INDUSTRY=<stronger model>
```

`HUB_LLM_KIND` may also be `anthropic` or `ollama`. `HUB_WORKSPACE_LLM=on` lets each workspace add its own providers in its settings. Choosing and measuring models: [docs/hub-operations.md](docs/hub-operations.md#llm-provider).

## TikTok

The server never reads TikTok. A member adds a TikTok account in the web app, logs in to TikTok once in the agent's Chrome profile, and adds TikTok search sources read with that account: their own agent searches the keyword and reads the comments under the recent videos, like a Facebook group read with an account. Gom Feed only reads TikTok: a TikTok lead is answered by hand on the video, then marked posted. Upgrading a server that ran the old TikTok reader: [docs/hub-operations.md](docs/hub-operations.md#upgrading-from-the-server-tiktok-reader).

## Agent (`apps/agent`)

The agent runs on the member's own machine, next to Chrome. Its command is `gomfeed`. It only runs the job kinds in its allowlist, and only with the profiles named at login. It refuses to post comments until the member turns writes on for that machine (`gomfeed writes on`).

Builds come from the [GitHub Releases of nknguyengl/gomfeed](https://github.com/nknguyengl/gomfeed/releases). On macOS and Windows, members download the Gomfeed app (`apps/desktop`, Tauri), which installs the agent, walks them through setup in a window and stays in the menu bar or tray; technical users install a release with one command and run `gomfeed setup --url https://<your-domain>`. Each published release is copied to `https://releases.gomfeed.com`, and the install scripts, the web app's `/download/*` links, the desktop app's server updates and the agents' self-update download from there; set `GOMFEED_DOWNLOAD_URL` to a release host of your own with the same layout (for example your fork's Releases page) to use your builds instead. An agent updates itself only from the release URL built into it, so a hub that wants its agents to update builds and serves its own releases ([docs/agent-release-signing.md](docs/agent-release-signing.md), [docs/hub-operations.md](docs/hub-operations.md#agent-releases-agent-releases)). [docs/agent-install.md](docs/agent-install.md) covers installing, the background agent, updates and uninstall.

From the repo (any platform, Linux included), run the same commands with `pnpm --filter agent gomfeed <command>`:

1. `login --url <web url>` opens the browser to approve this computer (macOS and Windows). On Linux, add `--token` and paste a one-time `enr_` token an admin copies from the Agents page; it expires after an hour. Each `--profile <name>` names one agent profile (default `Default`); the agent keeps a separate Chrome profile for each.
2. `profile open <name>` for each profile. It opens that profile's Chrome window: log in there once to each network the profile collects from. Jobs open the same Chrome profile and close only the window they opened.
3. `doctor` checks the hub, the credentials, Chrome, and which networks each profile is logged in to (while its window is open).
4. `daemon start` creates a LaunchAgent on macOS or a Scheduled Task on Windows that runs the agent from source. Linux has no service: run `daemon start --foreground` yourself.

`setup` does these four steps in one go. `gomfeed --help` lists every command. Google Chrome must be installed; set `GOMFEED_CHROME_PATH` if it is not in the usual place.

The agent keeps its data in `~/Library/Application Support/gomfeed-agent` on macOS, in `%APPDATA%\gomfeed-agent` on Windows, and in `$XDG_DATA_HOME/gomfeed-agent` (default `~/.local/share`) on Linux. Set `GOMFEED_AGENT_HOME` to use another directory. On Windows, `daemon start` refuses when that variable is set.

That directory holds:
- the config;
- the device secret;
- the job journal;
- the agent's Chrome profiles, in `browsers/<profile>` (under `%LOCALAPPDATA%` on Windows), so the user's own Chrome profiles are never touched.

When an admin revokes the agent, its pending jobs are cancelled and its accounts are unassigned. The agent's next request then gets 401.

## Documentation

- [docs/hub-overview.md](docs/hub-overview.md): what the hub does, its design decisions and where each capability lives;
- [docs/hub-operations.md](docs/hub-operations.md): running on a server, HTTPS behind Caddy, configuration, the LLM provider, sources, the back office, error reporting, agent releases and upgrades;
- [docs/hub-backup-restore.md](docs/hub-backup-restore.md): scheduled backups, the KEK, and restoring; optional off-site copies in [deploy/backup/README.md](deploy/backup/README.md);
- [docs/web-app.md](docs/web-app.md): the web app, its tokens, language, URL state and data layer;
- [docs/agent-install.md](docs/agent-install.md): installing the agent on macOS and Windows, updates and uninstall;
- [docs/desktop-server-integrations.md](docs/desktop-server-integrations.md): the keys of outside services, the administrators and password resets when the desktop app runs Gomfeed;
- [docs/agent-release-signing.md](docs/agent-release-signing.md): the release signing key and the release workflow.

## Development

The repo is a pnpm workspace. Use Node 26 (`nvm install 26`; the repo has an `.nvmrc`), then `corepack enable && pnpm i`. Run `pnpm test`, `pnpm typecheck` and `pnpm build` from the repo root.

| Command | What it does |
|---|---|
| `pnpm --filter hub test` | Hub unit tests. |
| `pnpm --filter hub test:db` | Hub tests against a real Postgres 18 in testcontainers; needs Docker. |
| `pnpm --filter web dev` | The Next.js web app on http://127.0.0.1:3200, talking to the hub at `HUB_URL` (default http://127.0.0.1:3100). |
| `pnpm --filter web dev:hub` | A throwaway hub for the web app on port 3100 (Docker, real Ollama); Ctrl+C deletes its data, `kill -USR2` restarts it and keeps it. |
| `pnpm --filter web test` | Web app component tests. |
| `scripts/compose-smoke.sh` | Builds the image, starts the stack on port 3300 with random secrets and runs smoke checks. Set `SMOKE_DOWN=1` to tear it down afterwards. |
| `scripts/proxy-smoke.sh` | Builds the hub and web images and checks the stack behind Caddy on `https://localhost:8443` ([docs/hub-operations.md](docs/hub-operations.md#smoke-test)). |
| `pnpm boundaries` | Checks module boundaries with dependency-cruiser (`.dependency-cruiser.cjs`). |
| `pnpm boundaries:check` | Proves every boundary rule still catches a violation. |
| `pnpm lint:promises` | Lints for floating promises in the hub, the agent and contracts. |
| `pnpm --filter agent test` | Agent unit tests; no test starts Chrome. |
| `pnpm --filter desktop tunnel` | Builds `gomfeed-tunnel` ([apps/tunnel](apps/tunnel/README.md), Go) into `apps/desktop/src-tauri/binaries/`. Any `cargo` build, clippy or test of the desktop app needs it first; it needs the Go version in `apps/tunnel/go.mod`. |

The hub CLI keeps `import-sqlite` and `cutover` for the data of an install of the earlier single-user collector, which is no longer in the tree.

## Support level

- The hub runs in Docker. CI runs the workspace tests on macOS, Windows and Linux.
- The agent: macOS and Windows, tested by hand and in CI. Linux has no service yet.

## License

Gom Feed is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for the attribution notice that must accompany redistributions.
