# gomfeed.com (`apps/site`)

The public site: what Gomfeed does, where to download the app, and the user guides. It is plain files. `next build` exports every page to `apps/site/out/`, and Cloudflare serves that folder as the static assets of the `gomfeed-site` Worker, with no Worker script. Nothing on it reads a cookie, a header or a session. It has no sign-up, no sign-in and no account pages: those belong to whichever server a person runs (the self-hosted web app opens at `/app`).

## Routes

Vietnamese is at the root and English is under `/en`. The language comes from the path alone.

| Path | Page |
|---|---|
| `/`, `/en/` | The intro page (`src/features/landing/`) |
| `/download/`, `/en/download/` | The desktop app for macOS and Windows, the agent's install commands, and a link to running your own server (`src/features/download/`) |
| `/docs/…`, `/en/docs/…` | The user guides. Search is served from the exported `search.json` |
| `/install.sh`, `/install.ps1` | The agent install scripts, copied from `packaging/install/` at build (`scripts/copy-install-scripts.ts`) and served as plain text (`public/_headers`) |
| `/robots.txt`, `/sitemap.xml` | Every page in both languages |
| any other path | `out/404.html` with a 404 status (`src/app/global-not-found.tsx`) |

Every address ends with `/` (`trailingSlash`), because `out/download/index.html` answers `/download/`.

The download buttons link to `https://releases.gomfeed.com/latest/download/<file>`, using the file names in `packages/web-kit/src/desktop-download.ts`. The static HTML always links to `/download/`. In the browser, the button switches to the macOS or Windows file once it knows the system (`use-desktop-os.ts`). Phones and tablets keep `/download/`.

## Shared code

- **The guides.** `src/lib/docs-source.ts` compiles the web app's own MDX (`apps/web/content/docs`), so a self-hosted server and gomfeed.com show the same text. A guide links to another guide by its `/docs/...` path, which both hosts serve, and names no host.
- **The web kit.** The brand, the theme, the docs layout and the download names come from `packages/web-kit`, which both apps use.

## Run it locally

```sh
pnpm --filter site dev        # http://127.0.0.1:3300
pnpm --filter site build      # exports to apps/site/out
pnpm --filter site test:out   # every link in out/ must be a file the site serves
```

## Deploy

[`.github/workflows/deploy-site.yml`](../.github/workflows/deploy-site.yml) runs on a push to `main` that changes any of these:

- the site;
- the web kit;
- the guides;
- the install scripts.

It can also be run by hand from `main`. It has two jobs:

- `build` installs the workspace, tests, exports the site and checks its links, with no secret;
- `deploy` receives only the exported files, and runs `wrangler deploy` with [`apps/site/wrangler.jsonc`](../apps/site/wrangler.jsonc). It uses the wrangler pinned in [`.github/deploy-site/package-lock.json`](../.github/deploy-site/package-lock.json), so the token never runs next to the workspace's dependencies.

The CI `site` job runs the same checks on every push.

The deploy job reads `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the `site` environment of the GitHub repository, which deploys from `main` only. The token needs two permissions:

- Account · Workers Scripts · Edit;
- Zone gomfeed.com · Workers Routes · Edit.

To deploy from a machine where `wrangler login` was run, run `npx wrangler deploy` in `apps/site` after a build.

The Worker serves `gomfeed.com` as a custom domain. Cloudflare keeps the DNS record and the certificate for it, so the zone has no record of its own for the apex. `www.gomfeed.com` is a proxied `AAAA 100::` record. A zone Redirect Rule sends it with a 301 to `https://gomfeed.com` with the same path and query. The rule only matches `https://`, so the zone also has "Always Use HTTPS" on (SSL/TLS → Edge Certificates): `http://` requests are moved to `https://` first, then the rule applies. Both live in the Cloudflare dashboard, and the deploy token cannot change them. `releases.gomfeed.com` (the R2 release host) and the mail records are unrelated to the site.

To roll back, deploy an earlier version (`npx wrangler rollback` in `apps/site`), or remove the custom domain in the dashboard.

## Add a system to download for

1. Add the system and its release file to `DESKTOP_OSES` and `DOWNLOAD_ASSETS` in `packages/web-kit/src/desktop-download.ts`, and teach `detectDesktopOs` to recognise it.
2. Add its texts to `apps/site/messages/{vi,en}.json`: `landing.way.<os>`, `download.<os>` and `download.cli.<os>`.
3. The download page shows one card and one install command for each system in `DESKTOP_OSES`. Check that the card's notes fit the new system, and that `installCommand` gives the right shell for it.
