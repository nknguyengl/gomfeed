# Operating the hub

How to run your own hub on a server behind HTTPS, configure it, serve agent releases, report errors, and deploy upgrades. The README's [quick start](../README.md#quick-start-with-docker-compose) covers the basic Docker Compose setup. [`.env.example`](../.env.example) lists every variable with a comment; this page explains the choices. Backups and restores have their own page: [hub-backup-restore.md](hub-backup-restore.md).

## Behind Caddy (HTTPS)

Run the hub and the web app behind the bundled Caddy proxy:

```sh
docker compose -f compose.yaml -f compose.proxy.yaml build hub web
docker compose -f compose.yaml -f compose.proxy.yaml up -d
```

Caddy ([`deploy/caddy/Caddyfile`](../deploy/caddy/Caddyfile), mounted by [`compose.proxy.yaml`](../compose.proxy.yaml)) puts both on one origin: `/api/*`, `/agent/*` and `/healthz` go to the hub, `/agent-releases/` to static files ([below](#agent-releases-agent-releases)), and every other path to the `web` service, the image of [`apps/web/Dockerfile`](../apps/web/Dockerfile) (Next.js standalone on port 3200, see [web-app.md](web-app.md#in-docker-behind-caddy)). It also does what a plain HTTP port cannot:

- **HTTP/2 and HTTP/3.** Each web app tab keeps an event stream open. Over HTTP/1.1 a browser allows six connections per origin, so a few tabs would block the rest. With HTTP/2 every stream shares one connection.
- **Unbuffered event streams.** `/api/w/<ws>/events` and the setup wizard's `/api/w/<ws>/industries/suggest/stream` and `/api/me/industries/suggest/stream` are forwarded as soon as each event arrives and are never compressed. Everything else is compressed.
- **Graceful shutdown.** Caddy waits for open requests, such as agent long-polls, before it stops. Compose gives the hub 40 s and Caddy 45 s, so the proxy stops last.

Set these in `.env` when you use the proxy:

| Variable | Value |
|---|---|
| `HUB_DOMAIN` | The public name of the app and the hub, for example `gomfeed.example.com`. `localhost` for a local run. Several names, comma-separated (`gomfeed.example.com, hub.example.com`), get a certificate each and serve the same site, e.g. while agents still use an old name. |
| `HUB_TLS` | `auto` (default): a public certificate for a public name, Caddy's own CA for `localhost`. `internal`: always Caddy's own CA, for a LAN name without public DNS or behind the tunnel, where Cloudflare holds the public certificate. Any other value makes Caddy refuse the config. |
| `BETTER_AUTH_URL` | `https://<HUB_DOMAIN>`. |
| `HUB_HTTP_PORT`, `HUB_HTTPS_PORT` | Host ports of the proxy, if 80 and 443 are taken. |
| `WEB_IMAGE` | Tag of the web image (default `social-collector-web:local`); set it per release, as `HUB_IMAGE`, to keep the previous one for a rollback. |
| `NEXT_PUBLIC_SENTRY_DSN` | The web app's Sentry DSN ([Error reporting](#error-reporting-sentry)). It is a build argument: written into the web image, so change it, then build again. |
| `HUB_PROXY_NET_PREFIX` | First three octets of the private network shared by Caddy, the hub (`.3`) and the web app (`.4`) (default `172.31.254`). Change it only if that range clashes with a local network; the symptom is that the proxy stack does not come up. |

With the overlay, clients reach the hub and the web app only through Caddy. Neither publishes a port. Caddy, the hub and the web app share their own small network, with fixed addresses, and the overlay sets the hub to believe `X-Forwarded-For` from Caddy's address only. You do not set `HUB_BIND_ADDRESS` or `HUB_TRUST_PROXY` for this setup; the overlay ignores both.

### Behind a Cloudflare Tunnel

[`compose.tunnel.yaml`](../compose.tunnel.yaml), on top of `compose.proxy.yaml`, adds `cloudflared` and removes Caddy's host ports, so the host publishes no port and its address is in no DNS record. It needs `HUB_TUNNEL_TOKEN`, the token of the tunnel `HUB_DOMAIN` is routed to (`cloudflared tunnel token <name>`, after `cloudflared tunnel route dns <name> <HUB_DOMAIN>`), and sets `HUB_TLS=internal` itself; Cloudflare holds the public certificate. Caddy believes `CF-Connecting-IP` only from cloudflared's fixed address and Cloudflare's ranges (the `trusted_proxies` list in [`deploy/caddy/Caddyfile`](../deploy/caddy/Caddyfile)) and hands the hub that one address, so the per-client limits below key on the visitor, not on Cloudflare.

Why this matters: per-client rate limits, such as `HUB_AGENT_AUTH_LIMIT_PER_MINUTE` and better-auth's sign-in limit, key on the client address. Behind a proxy that the hub does not trust, every request comes from the proxy's address, so all clients would share one limit. A hub that trusts too much lets a client forge its address and escape the limits.

### A proxy of your own

`HUB_TRUST_PROXY` is only for a proxy you run yourself instead of the overlay. It names the peers whose `X-Forwarded-For` the hub believes: a hop count (`1`–`99`) or a comma-separated list of `loopback`, `linklocal`, `uniquelocal`, IP addresses and CIDR ranges. `true`, `*` and `0` are refused ([`apps/hub/src/platform/config.ts`](../apps/hub/src/platform/config.ts)). Unset, the hub uses the TCP peer address. The same address feeds the hub's own limits and better-auth's sign-in limit and session records ([`apps/hub/src/platform/nest/client-ip.ts`](../apps/hub/src/platform/nest/client-ip.ts)).

> **Warning.** When you set `HUB_TRUST_PROXY`, make sure only the proxy can reach the hub's port: set `HUB_BIND_ADDRESS=127.0.0.1` (the default is `0.0.0.0`), or block the port with a firewall. Otherwise any machine that can reach the port connects directly with a forged `X-Forwarded-For`. It then escapes the per-client limits, or gets other clients limited in its place.

## Running on a server

A public hub runs `compose.yaml` with `compose.proxy.yaml`, plus the optional overlays it needs:

| Overlay | Adds | Needs |
|---|---|---|
| [`compose.proxy.yaml`](../compose.proxy.yaml) | Caddy and the web app ([above](#behind-caddy-https)) | `HUB_DOMAIN` |
| [`compose.tunnel.yaml`](../compose.tunnel.yaml) | A Cloudflare Tunnel in front of Caddy ([above](#behind-a-cloudflare-tunnel)) | `HUB_TUNNEL_TOKEN` |
| [`compose.tailscale.yaml`](../compose.tailscale.yaml) | Public reads through a Tailscale exit node ([below](#reading-sources-through-an-exit-node)) | `TS_AUTHKEY`, `TS_EXIT_NODE` |
| [`compose.tiktok.yaml`](../compose.tiktok.yaml) | The TikTok reader ([below](#running-the-tiktok-reader)) | `compose.tailscale.yaml`, `TIKTOK_COOKIE_FILE` |

Every compose command must take the same files, so define a shorthand with the ones you use, for example:

```sh
dc() { docker compose -f compose.yaml -f compose.proxy.yaml -f compose.tailscale.yaml -f compose.tiktok.yaml "$@"; }
```

The rest of this page writes `docker compose`; read it as your `dc`. A command left without an overlay changes the stack: without `compose.tiktok.yaml` the hub loses `HUB_TIKTOK_READER_URL` and every TikTok source ends `NEED_SETUP`, and an `up` without it stops treating the reader as part of the project. Do not run `docker compose config` without `--quiet` on the server: it prints the secrets of `.env`.

### The host

The stack runs on any Linux host with Docker Engine and the compose plugin. With every overlay up it uses about 1.4 GB of memory, plus up to 2 GB for the TikTok reader while it reads. A few habits keep it safe:

- **SSH keys only**: `PasswordAuthentication no` and `KbdInteractiveAuthentication no` in the SSH server's configuration.
- **A firewall that allows SSH**, and ports 80 and 443 unless a tunnel carries the web traffic. Docker writes its own iptables rules, and a published port bypasses `ufw`: after every upgrade, check with `sudo ss -ltnp` that only the ports you meant listen on a public address.
- **Security updates** installed automatically, e.g. `unattended-upgrades`.
- **Container logs limited**, in `/etc/docker/daemon.json`: `{ "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } }`.
- **`.env` readable only by you** (mode 600). It holds every secret; keep a copy of `HUB_KEK` apart from the backups ([hub-backup-restore.md](hub-backup-restore.md)).

Start `.env` from [`.env.example`](../.env.example). The values a public hub needs besides the passwords and the KEK:

| Variable | Example |
|---|---|
| `HUB_DOMAIN` | `gomfeed.example.com` |
| `BETTER_AUTH_URL` | `https://gomfeed.example.com` |
| `HUB_TRUSTED_ORIGINS` | Unset, or a list that starts with `https://gomfeed.example.com` |
| `HUB_LLM_*` | Your own model provider ([LLM provider](#llm-provider)) |
| `HUB_IMAGE`, `WEB_IMAGE` | A tag per release, e.g. `gomfeed-hub:<commit>` and `gomfeed-web:<commit>`, so the previous images stay for a rollback |

The CLI runs inside the running hub: `docker compose exec hub node apps/hub/dist/cli.js <command>`. With `compose.proxy.yaml`, `docker compose run hub ...` fails with "Address already in use" while the hub runs, because the hub has a fixed address on the proxy network.

### Reading sources through an exit node

The hub reads public sources through RSSHub from the host's own address, and datacenter addresses are often blocked: Facebook may refuse every anonymous group read and Reddit's search may fail. [`compose.tailscale.yaml`](../compose.tailscale.yaml) sends those reads out through a [Tailscale](https://tailscale.com) exit node instead, such as a machine on a home connection. Only the hub's RSSHub worker uses it (`PROXY_URI=socks5h://tailscale:1055`); the hub's own routes, its LLM calls and Caddy stay on the host's network.

1. On the exit node, run `tailscale set --advertise-exit-node`, then allow it as an exit node in the Tailscale admin console.
2. Set `TS_AUTHKEY` (an auth key for the server) and `TS_EXIT_NODE` (the exit node's Tailscale name or `100.x` address) in `.env`. `TS_HOSTNAME` names the server's node (default `gomfeed-hub`). `PROXY_URL_REGEX` narrows the proxy to some sites, e.g. `facebook\.com|reddit\.com`; unset, every RSSHub read goes through it.
3. Add `-f compose.tailscale.yaml` to every compose command. The hub starts once the `tailscale` container is logged in with its exit node set; `docker compose exec tailscale tailscale status` marks the exit node as in use.
4. Approve the new machine in the admin console unless the key is pre-approved, and disable its key expiry. Once approved, the node keeps its identity in the `tailscale_state` volume and needs the key no more. Do not run `tailscale set` inside the container: the next start's `tailscale up` then refuses the changed settings and the container restarts in a loop.
5. Give the node a tag (e.g. `tag:gomfeed-hub`, through a key that carries it) and grant that tag only `autogroup:internet` in the tailnet policy. The server then goes out through the exit node and reaches no other device of the tailnet, so its SOCKS port is not a way into your network.

Check the route: `docker run --rm --network container:<project>-tailscale-1 curlimages/curl -s -x socks5h://127.0.0.1:1055 https://ifconfig.me` (the project is `social-collector-hub` unless you renamed it) prints the exit node's address, not the server's. Check the limit: the same command with `telnet://<tailnet address of another device>:22` fails with a SOCKS error.

While the exit node is offline, proxied reads fail with `UPSTREAM_BROKEN` on the sources page, and after three failed group probes in a row discovery pauses probing for six hours. They never fall back to the host's address, so the exit node must stay on and awake.

## Running without Docker (`hub prestart`)

Without Compose, one command does what the `db-init` and `migrate` services do. Run it before every start of the hub. It is safe to repeat:

```sh
node apps/hub/dist/cli.js prestart
```

It connects as a superuser and creates the database named in the URL if it does not exist yet. It then runs [`roles.sql`](../apps/hub/src/platform/db/roles.sql) and sets the passwords of `hub_owner`, `hub_app` and `hub_system`. Last, it runs `hub migrate`, which dumps the database first if any migration is pending. When no migration is pending, it takes no dump, sets the same passwords again and exits 0. The passwords are sent as SCRAM verifiers, so the server log and `pg_stat_activity` never hold them in clear text.

| Variable | Value |
|---|---|
| `HUB_ADMIN_DATABASE_URL` | A superuser on the hub's database, for example `postgres` |
| `MIGRATION_DATABASE_URL` | `hub_owner` with its password; prestart takes the owner password from here |
| `HUB_APP_PASSWORD`, `HUB_SYSTEM_PASSWORD` | The passwords `DATABASE_URL` and `SYSTEM_DATABASE_URL` then use |
| `HUB_BACKUP_DIR` | Where the dump taken before a migration goes |

Both URLs must name the same server and database. The database is created as UTF-8, and prestart refuses an existing database in another encoding. Passwords must be printable ASCII without spaces, which keeps them the same in a URL, an env file and the stored verifier. `pg_dump` comes from `PATH`, so put the `bin` folder of the Postgres you run first in `PATH`. On Windows, `HUB_BACKUP_DIR` must be a path without accented letters, because `pg_dump` cannot open such a path.

A Postgres that listens only on a unix socket takes the socket folder as the `host` parameter: `postgres://hub_app:<password>@localhost:5432/hub?host=/path/to/socket-dir`. The port picks the socket file (`.s.PGSQL.5432`). Every database URL of the hub accepts this form. A URL with an empty host (`postgres://u:p@/hub`) is refused.

The web app can be the only front door, on loopback, with no Caddy. It forwards `/api` and `/agent` to the hub at the `HUB_URL` it was built with. `HUB_URL` is fixed at build time, so the hub must listen on that same address. The web app passes `X-Forwarded-For` on unchanged and adds no hop of its own. Set `HUB_TRUST_PROXY=loopback` and `HOST=127.0.0.1`: the hub then trusts only processes on this machine and takes the rightmost address that is not loopback. Session cookies follow the scheme of `BETTER_AUTH_URL`. An `http://` origin gets plain cookies, and an `https://` origin gets `Secure` cookies with the `__Secure-` prefix.

## Signing up

Signup is open: anyone who reaches the app can create an account, with an email and a password or with Google or Facebook ([below](#signing-in-with-google-and-facebook)), and is signed in at once. There is no invite code and no verification email, with or without mail. To keep strangers out of a hub on a public address, put the whole site behind Cloudflare Access or keep it on a private network.

What that means:

- Nobody proves they own the email they sign up with. Someone can take another person's address on your hub; they read nothing of anyone else's, and the real owner takes the address back with "forgot password", which needs [mail](#mail-resend).
- A workspace invitation is accepted by whoever signs in with the invited email from the invitation link, so keep the link private.
- A public hub gets throwaway accounts; better-auth's rate limit per client address still applies to sign-up.

`system users list` prints one JSON line per account (`id`, `email`, `name`, `createdAt`, and the number of `workspaces` it belongs to), oldest first, as `hub_system`; audited as `user.listed`. The [back office](#back-office-admin) shows the same list at `/admin/users`.

A workspace invitation still brings a new person into a workspace: they sign up, or sign in, from the invitation link. A workspace may create at most 10 invitations in any 24 hours, cancelled ones included. The 11th is refused with `429` `RATE_LIMITED`.

## The support link

`HUB_SUPPORT_URL` names where users ask for help and send feedback: an `https:` link (a fanpage or group) or a `mailto:` address, at most 500 characters, without credentials. Anything else stops the hub at start. `GET /api/public-config` answers it as `supportUrl` (`null` when unset), and the web app links it under the sign-in card and in the account menu. Unset, both links are hidden. It reaches the container through the explicit list in `compose.yaml`.

## Mail (Resend)

The hub sends two mails through [Resend](https://resend.com)'s HTTP API: password reset and workspace invitations. Two variables turn it on, and both reach the container through the explicit list in `compose.yaml`:

- `HUB_RESEND_API_KEY`: an API key from Resend (`re_…`), with permission to send only. It goes in the `Authorization` header and nowhere else; log lines redact anything shaped like it.
- `HUB_MAIL_FROM`: the sender, `no-reply@mail.example.com` or `Gom Feed <no-reply@mail.example.com>`, on a domain verified in Resend.

Set both or neither: one without the other stops the hub at start. With neither, there is no forgotten-password page, and invitation links are copied by hand from the members page. `GET /api/public-config` answers `"mail": true` or `false`, and the web app shows the forgotten-password link only with `true`. Turning mail on or off changes nothing for sign-up and sign-in.

### What changes with mail on

- **Forgotten password**: `/forgot-password` mails a reset link (valid 60 minutes, once) and answers the same sentence whether or not the address has an account. Setting the new password signs out every session of the account.
- **Invitations** are mailed to the invitee as well. The link is the same `/invite/<id>` the members page copies, and the copy button stays.

Links are built on `BETTER_AUTH_URL`, never on a request's `Host`, so set it to the public address of the app. The mail's language follows the reader's `gf_locale` cookie, Vietnamese by default. Subjects are generic: a workspace name or a person's name appears only in the body, escaped.

A send runs in the background: a failed or slow send (10 seconds at most) never fails the reset request or the invitation. The log has `mail sent` or `mail failed` with the kind of mail and the user or invitation id, never the content. Each address gets at most one mail of a kind every 5 minutes (per hub process); asking again sooner sends nothing and answers the same. In production better-auth also limits `/request-password-reset` to 3 requests a minute per client address.

### Verifying the domain in Resend

1. In Resend, Domains → Add domain. Use a subdomain such as `mail.example.com`, so the main domain's own mail setup is untouched.
2. Add the records Resend shows at your DNS provider: the SPF `TXT` and `MX` records on the `send` subdomain, and the DKIM `TXT` record (`resend._domainkey`). Add a DMARC record (`_dmarc`, e.g. `v=DMARC1; p=none;`) if the domain has none.
3. Wait until Resend marks the domain Verified, then set `HUB_MAIL_FROM` to an address on it.

### When mail does not arrive

1. Look for `mail failed` in the hub log (`docker compose logs hub | grep mail`). `resend refused the mail: 403` or `422` usually means the sender's domain is not verified, or `HUB_MAIL_FROM` is not on it; `401` a wrong or revoked key; `429` Resend's own rate limit; `could not be reached` or `did not answer` a network problem from the server.
2. `mail skipped` means a mail of that kind went to the address less than 5 minutes ago: wait, then ask again.
3. No line at all for a forgotten password: the address has no account (the page answers the same either way).
4. `mail sent` but nothing in the inbox: look in Resend's Emails log for that message (delivered, bounced or suppressed), and in the reader's spam folder. A bounced address stays on Resend's suppression list until removed there.
5. While it is being fixed, an inviter can still copy the invitation link from the members page.

## Signing in with Google and Facebook

The sign-in and sign-up pages offer "Continue with Google" and "Continue with Facebook" for each provider the hub has a client for. Four variables, in pairs, reach the container through the explicit list in `compose.yaml`:

| Variable | |
|---|---|
| `HUB_GOOGLE_CLIENT_ID`, `HUB_GOOGLE_CLIENT_SECRET` | The OAuth client of a Google Cloud project. Both turn Google on. |
| `HUB_FACEBOOK_CLIENT_ID`, `HUB_FACEBOOK_CLIENT_SECRET` | The App ID and App secret of a Meta app. Both turn Facebook on. |

One of a pair without the other stops the hub at start; empty reads as unset. The secrets are secrets: keep them out of git and docs. The hub never logs them or sends them to the web; its log redaction also catches a `clientSecret` field. `GET /api/public-config` answers `socialProviders` (`["google","facebook"]`, or `[]`), and the web app shows a button only for a listed provider. The callback is built on `BETTER_AUTH_URL`, so set it to the public address of the app.

### Creating the Google client

1. In the [Google Cloud console](https://console.cloud.google.com/), pick or create a project. Under Google Auth Platform (formerly APIs & Services → OAuth consent screen), set up the app: name, support email, and the URLs of your own privacy policy and terms (the app ships none; Google asks for them before publishing). The scopes are the default `openid`, `email` and `profile`; they need no review.
2. Clients → Create client → Web application. Authorized redirect URI: `https://<domain>/api/auth/callback/google` (the same origin as `BETTER_AUTH_URL`).
3. Copy the Client ID and Client secret into the two variables and restart the hub.
4. Publish the app (Audience → Publish app, status In production). While it is in Testing, only the test users listed there can sign in; anyone else sees a Google error page.

### Creating the Meta app

1. In [Meta for Developers](https://developers.facebook.com/apps/), create an app with the use case "Authenticate and request data from users with Facebook Login".
2. Facebook Login → Settings: Valid OAuth Redirect URIs `https://<domain>/api/auth/callback/facebook`. Keep "Use Strict Mode for redirect URIs" on.
3. Permissions: `email` and `public_profile`, the defaults the hub asks for. Neither needs App Review.
4. App settings → Basic: the URLs of your own privacy policy and terms, and the User data deletion setting as "Data deletion instructions URL" pointing to a page of yours that says how to have an account and its provider link deleted. The hub has no automatic deletion callback; a request is handled by hand, as for any account.
5. Copy the App ID and App secret into the two variables, restart the hub, then switch the app to Live. In Development mode only people with a role on the app can sign in. Meta may ask for Business Verification for an app owned by a business; until it is done, run with Google alone (each provider is on by its own pair).

### How accounts are matched

- A person who signs in with a provider for the first time gets a new account, named and pictured from the provider, with the email it gives.
- **Google** links to an existing account with the same email only when both are verified: the account's email and the Google address (Google says it confirmed it). An email is verified only on an account a provider created, or one verified by an earlier hub version; a password account never is, so it is never linked, and no one can take an address by signing up with it first. The page then says to sign in with the password. A Google identity whose address Google has not confirmed is refused with `account_not_linked`.
- **Facebook** never links: with an email that already has an account it comes back with `account_not_linked`, and the page says to sign in with email and password. Facebook does not vouch for emails the way Google does.
- A Facebook account with no email (registered by phone) is refused with `email_not_found`, and the page suggests Google or the email form.
- A new social account signs in at once. Google vouches for its email (marked verified); a Facebook account is kept unverified.

A refusal comes back to the page as `?error=<code>`: better-auth's (`account_not_linked`, `email_not_found`, `access_denied` when the person cancels at the provider). The web app reads each as a sentence and any other value as a general failure. The sign-in request also refuses a redirect off the app's origins (`INVALID_CALLBACK_URL`) and any additional field (`INVALID_SIGNUP_DATA`), so the OAuth state better-auth keeps holds nothing the signup does not read. There is no page yet to link or unlink a provider from an existing account.

## Agent releases (`/agent-releases/`)

Agents download updates from the release URL built into their package ([agent-release-signing.md](agent-release-signing.md#run-the-workflow)). That URL can name any static host, such as an object storage bucket ([deploy/agent-releases/README.md](../deploy/agent-releases/README.md#option-1-a-bucket-with-publish-releasesh)), or the hub host itself ([option 2](../deploy/agent-releases/README.md#option-2-the-hub-serves-the-files)): Caddy can serve the release files from a directory on the hub host, at `https://<HUB_DOMAIN>/agent-releases/`. Only builds made with that URL use it.

- `HUB_AGENT_RELEASES_DIR` (default `./agent-releases`, ignored by git) is the host directory, mounted read-only.
- The directory holds `index.json`, `index.json.sig` and one `<version>/` folder of archives per release. This is exactly the content of the release workflow's `release-source` artifact; copy it in as is.
- Caddy never lists the directory and hides files that start with a dot. The index is cached for 60 s; agents verify its signature anyway.
- If the directory does not exist, Docker creates an empty one (owned by root on Linux) and every request returns 404.

The release URL is built into the agent package and cannot change for agents already installed with it ([agent-release-signing.md](agent-release-signing.md#run-the-workflow)). Agents built without a URL update only by installing again ([agent-install.md](agent-install.md#install-from-the-command-line)).

## LLM provider

Every workspace runs its model tasks (classify, detect, score, draft, industry suggestion) on one provider the operator sets in `.env`; unset, no LLM task runs. The checks are in [`apps/hub/src/platform/config.ts`](../apps/hub/src/platform/config.ts).

| Variable | Value |
|---|---|
| `HUB_LLM_KIND` | `anthropic`, `openai_compatible` or `ollama`. |
| `HUB_LLM_BASE_URL` | Required for `openai_compatible` and `ollama`; refused with `anthropic`. |
| `HUB_LLM_API_KEY` | Required for `anthropic`. A secret: keep it out of git and docs. |
| `HUB_LLM_MODEL_CLASSIFY` | Required. The model of every task that has no model of its own. |
| `HUB_LLM_MODEL_DETECT`, `_SCORE`, `_DRAFT`, `_SUGGEST_INDUSTRY` | Optional model per task. |
| `HUB_WORKSPACE_LLM` | `on` lets workspaces add their own providers and route tasks to them, for self-hosting; the hub does not count their calls. Default `off`: the routes and the `settings/llm` page do not exist. |

### An OpenAI-compatible provider

Any endpoint that speaks the OpenAI chat completions API works: a hosted provider, a gateway, or a server of your own such as vLLM. The key goes in `.env` as `HUB_LLM_API_KEY` like any other secret. Pick a small, cheap model for classify, detect and score, which run on every post, and a stronger one for drafting replies and suggesting industries, which run far less often:

```sh
HUB_LLM_KIND=openai_compatible
HUB_LLM_BASE_URL=https://llm.example.com/v1
HUB_LLM_API_KEY=...
HUB_LLM_MODEL_CLASSIFY=<small model>        # classify, detect and score fall back to it
HUB_LLM_MODEL_DRAFT=<stronger model>
HUB_LLM_MODEL_SUGGEST_INDUSTRY=<stronger model>
```

Measure a candidate on your own labelled posts with `hub eval leads --hub-llm` ([below](#measuring-a-model-hub-eval-leads)) before you put it in `.env`. A server on your own network (for example on the Docker host, `http://host.docker.internal:8000/v1`) is reached directly; `extra_hosts` in `compose.yaml` makes that name work on Linux too.

[OpenCode](https://opencode.ai)'s endpoints need two things the hub already does: they refuse requests without a `User-Agent` header (the hub's calls carry Node's default one; a hand-made `curl` test needs `-A`), and the Go subscription endpoint (`https://opencode.ai/inference/go/v1`) refuses a chat without `x-opencode-session`, so the hub sends `hub-<task>` there to any `opencode.ai` host.

`HUB_OLLAMA_URL` and `HUB_CLASSIFY_MODEL` are deprecated. The hub reads them only while `HUB_LLM_KIND` is empty, as an Ollama provider with that model for every task, and refuses to start when both `HUB_LLM_KIND` and `HUB_OLLAMA_URL` are set.

### Measuring a model (`hub eval leads`)

`hub eval leads` runs the detect prompt over a labelled JSONL file (one `{"text", "author", "channel", "label"}` per line) and prints precision, recall, F1, the confusion matrix, and the input and output tokens of the run with their per-call averages, as the provider reports them. Multiply the token totals by the provider's prices to cost `detect`. It writes nothing to the database. Its code is [`apps/hub/src/cli/eval-leads.ts`](../apps/hub/src/cli/eval-leads.ts).

The model comes from one of three places:

| Flags | Model |
|---|---|
| `--hub-llm` | The hub's own provider from `HUB_LLM_*` in the environment, checked as the hub checks it, on the detect model (`HUB_LLM_MODEL_DETECT`, else `HUB_LLM_MODEL_CLASSIFY`). Use it to try a candidate configuration before putting it in `.env`. |
| `--ollama URL --model M` | An Ollama server. |
| `--provider ID --workspace ID` | A provider stored in a workspace; needs `DATABASE_URL` and `HUB_KEK`, and reads the key as an audited `secret.read`. |

```sh
HUB_LLM_KIND=openai_compatible HUB_LLM_BASE_URL=https://llm.example.com/v1 HUB_LLM_API_KEY=... \
HUB_LLM_MODEL_CLASSIFY=small HUB_LLM_MODEL_DETECT=large \
  hub eval leads --hub-llm --file labels.jsonl --industry profile.json
```

The key is never printed: a wrong variable is reported by name only. `--industry` is an `IndustryProfile` JSON file, required by the current detect prompt; `--prompt detect@vN` picks another version. A call the provider answers without token counts is listed after the totals. `--not-leads EXAMPLES.jsonl` (one `{"text", "reason"}` per line) gives `detect@v5` and later the "not a lead" examples a workspace would send. Each example is cut to 300 characters and its reason to 200, and only the first 5 are used. Prompts before v5 ignore it.

## Industries

Every workspace collects and classifies, and it can pick an industry: classification then marks the posts that match it, and the lead pipeline (detect, score, draft) runs on every workspace with an industry. The hub counts a workspace's calls on its provider for cost only (the back office shows them per month); nothing stops a workspace at a count. A workspace gets at most 10 industry suggestions a day (429 `RATE_LIMITED` past it). A suggestion made while a new workspace is being set up, before it exists, counts against no workspace: the hub's model pays for it, and an account gets at most `HUB_SUGGEST_PER_USER_PER_DAY` (default 10) a day, counted in the hub's memory (a restart starts it again), and the whole hub at most 500 a day (`USER_SUGGESTIONS_HUB_DAILY` in [`industry-suggester.ts`](../apps/hub/src/modules/leads/app/industry-suggester.ts)), counted in `pool_llm_calls` (task `user_suggest_industry`); past either the hub answers 429 `DAILY_LIMIT_REACHED`.

The industry catalog starts empty and is shared by every workspace. When the model finds no catalog industry for a member with `lead:configure`, it drafts a new profile in the setup wizard or the lead settings. The member confirms it, and it joins the catalog at once as approved (`reviewed_by = auto`, audited as `industry.auto_approved`); nobody waits for a review. A new industry whose Vietnamese or English name matches an approved one is not added: the workspace gets the existing one, audited as `industry.reused`. Case, diacritics, spacing and punctuation do not count. The hub adds only the profile its latest suggestion drafted for that workspace (kept in memory for 30 minutes; after a restart the member asks again). A profile drafted before the workspace existed belongs to the account until the next workspace it creates takes it over; the wizard first checks it with `POST /api/me/industries/drafted` (204, or 409 when the hub no longer holds it), so a stale draft fails before any workspace is made, so a client cannot write the shared profile, and each new industry costs one suggestion under the daily limit. The profile is shared, so the suggestion prompt keeps the business's own name, area and services out of it, and the hub empties the served area and notes of its default service profile. A workspace keeps a retired industry it already has, but no workspace can switch to one, and a retired industry's catalog posts are no longer delivered (the signal room raises an alert while workspaces still use it); retire with `--move-to` to keep them served. Those stay in the workspace's lead settings: keywords, services, the served area and notes.

With `HUB_OPS_TELEGRAM_BOT_TOKEN` and `HUB_OPS_TELEGRAM_CHAT_ID` set, the hub sends that chat a message for every new industry once it is saved. The message names the industry, its id, the workspace and the `show` command to read it. The token is a secret and is never logged. A failed send is logged as `operator notice not sent` and never fails the member's request. Either variable missing turns the messages off. The operator reads each new profile afterwards and corrects it if needed:

- `system industries list [--status pending|approved|rejected|retired]`;
- `system industries show <id>` prints the whole profile (lead definition, score criteria, keywords, default exclude keywords, service profile). Members' models write the profile, and every workspace on the industry sends it to the model;
- `system industries update <id> --file profile.json --reason R` replaces the profile of an approved or retired industry with an `IndustryProfile` JSON file (the shape `show` prints, without the id and status). A file without `defaultExcludeKeywords` keeps the industry's own; `[]` empties them. It is audited as `industry.updated` with the fields that changed, and every workspace on the industry uses the new profile from its next model call;
- `system industries rewrite-keywords [--id <id> ...] [--apply --reason R [--workspaces]]` asks the hub's `suggest_industry` model (prompt `rewrite_keywords@v1`) to rewrite an industry's buyer keywords (up to 15) and exclude keywords (up to 10), following the same rules as a new suggestion. Without `--id` it covers every approved industry. It needs the `HUB_LLM_*` settings the hub runs on. Without `--apply`, it only prints one JSON line per industry with the lists before and after and the tokens, and writes nothing. With `--apply`, it writes the lists that changed, audited as `industry.updated`. `--workspaces` also replaces the keywords and exclude keywords of every live workspace on the industry, audited as `lead.settings_updated`. **Do not use `--workspaces` once members have tuned their own keywords: it overwrites them.** An industry the model answers badly is reported and skipped, and the run ends with exit 1;
- `system industries retire <id> --reason R [--move-to <approved id>]` takes an approved or pending industry out of the catalog. No workspace can pick it any more. Without `--move-to`, the workspaces on it keep it and their lead pipeline goes on. With `--move-to`, they move to that approved industry and keep their keywords, service profile and own sources. They are served its catalog from its newest posts on, and their opt-outs of the old catalog are dropped. It is audited as `industry.retired`, plus `industry.moved` on each moved workspace;
- `system industries approve <id> --reason R` and `system industries reject <id> --reason R` review an industry left `pending` from before new ones were approved at once. A rejected one stays only with the workspace that proposed it;
- `system industries create --description D` drafts an industry before any workspace asks for it, and writes nothing. The hub's `suggest_industry` model drafts it from the description with the prompt a workspace's suggestion uses, and the command prints the profile and the sources it suggests, with the tokens; Facebook groups the model names are left out, since discovery finds and measures groups. When the model matches an approved industry it prints that one and exits 1: make it priority instead. It needs the `HUB_LLM_*` settings the hub runs on. Save what it prints to a file, read it and edit it if needed, then `system industries create --from draft.json --apply --reason R [--priority]` writes exactly that file, with no model call: the industry, approved (`reviewed_by` is the actor, no workspace as its creator), audited as `industry.created`, and its sources, each audited as `industry_source.added`. `--priority` makes it priority at once. It refuses a file that lists a Facebook group (exit 2), and an industry whose name the catalog already has (exit 1);
- `system industries priority <id> --on|--off --reason R` makes an approved industry priority, or no longer, audited as `industry.updated` with `changed: ["priority"]` and no workspace (an industry a workspace proposed does not show it in that workspace's log); one already so is left alone and not audited. A priority industry is kept warm before any workspace picks it: group discovery searches it and the pool reads and labels its catalog (see below). A workspace never sees the flag.

The [back office](#back-office-admin) reviews, edits, retires and sets the priority of an industry on its page (`/admin/industries/<id>`).

### Sources of an industry

An industry's catalog is a system asset: the system reads it once for every workspace on the industry, into a shared pool, and each workspace receives the posts through its pool subscription, a cursor on the pool ([hub-overview.md](hub-overview.md#decisions-worth-knowing)). Nothing is copied into a workspace's sources, and no workspace route returns the list; members see only a count per kind. Only public sources fit here (no social account). Run `system industries list --status approved` for the industry ids.

Every catalog source is served to every workspace on the industry.

- `system industry-sources list <industry-id>` prints the sources with their ids;
- `system industry-sources add <industry-id> --channel C --action A --param k=v ... --reason R [--note N]` adds one, for example `--channel reddit --action subreddit --param sub=forhire` (a TikTok search: [below](#tiktok)). It refuses a kind that needs an account and a source the industry already has;
- `system industry-sources set <id> --enabled true|false --reason R` switches one off without losing it;
- `system industry-sources remove <id> --reason R`;
- `system industry-sources sync <industry-id> --reason R` changes nothing: it prints how many workspaces the catalog serves (`workspaces`, those subscribed to the industry's pool). Every catalog edit reaches them by delivery, so there is nothing to sync, and since it writes nothing it leaves no audit row.

A catalog edit applies to new posts only. Adding a source or switching one back on serves the posts the pool labels from then on; posts the pool labelled before are not delivered afterwards. Switching a source off or removing it stops what comes next, and the posts already delivered stay in the workspaces.

The industry's page in the [back office](#back-office-admin) lists, adds, switches, removes and syncs its sources, and `/admin/pool` lists the pool feeds.

- a priority industry no workspace uses yet has its catalog read into the pool and labelled like the others, within 300 classify calls in 24 hours (`POOL_WARMUP_CALLS_PER_DAY` in [`pool-classifier.ts`](../apps/hub/src/modules/classify/app/pool-classifier.ts)), so a workspace that picks it is seeded with posts at once;
- `system pool feeds` lists every pool feed with its read state (`nextRunAt`, `lastRunAt`, `lastFetched`, `failCount`, `emptyCount`, `lastErrorCode`), the number of industries whose enabled catalog lists it (0: no longer read) and its post count. It changes nothing;
- the pool labels with the hub's classify model (`HUB_LLM_MODEL_CLASSIFY`) and delivers only labelled posts: without that model no workspace gets a catalog post (the signal room raises an alert, [below](#the-signal-room-adminsignals));
- `HUB_POOL` is `on` by default. `off` stops the pool reads, labelling, seeding and delivery, so workspaces get no catalog posts at all; their own sources go on. It is no longer a rollback: no workspace holds catalog sources to read live.

**AI-suggested sources.** While an industry's catalog has no enabled source, a workspace that picks it in the wizard or the lead settings gets the sources the industry suggestion named as its own sources, read on its own schedule and audited as `source.suggested_added`. They never become catalog entries, and kinds only the catalog reads (below) are skipped. An industry with a catalog adds none: the subscription serves it.

**Opt-outs.** A workspace can be left out of single catalog feeds, in `pool_feed_optouts` (one row per workspace and read key: `channel`, `action`, `params`). Members cannot add or lift one. Picking another industry, or being moved by a retire, drops all of a workspace's opt-outs. The operator adds and lifts them by hand, and a change applies to new posts only:

```sh
docker compose exec postgres psql -U postgres -d hub -c "select channel, action, params, created_at from pool_feed_optouts where workspace_id = '<workspace id>'"
docker compose exec postgres psql -U postgres -d hub -c "insert into pool_feed_optouts (workspace_id, channel, action, params) values ('<workspace id>', '<channel>', '<action>', '<params as the catalog stores them>'::jsonb)"
docker compose exec postgres psql -U postgres -d hub -c "delete from pool_feed_optouts where workspace_id = '<workspace id>' and channel = '<channel>' and action = '<action>' and params = '<params as the select printed>'::jsonb"
```

The workspace's page in the back office shows its opt-out count.

### Forum boards and YouTube

Three kinds the industry-suggestion model never proposes, so only the catalog gives them to an industry: `forum.board`, `youtube.channel` and `youtube.search` (`CATALOG_SOURCE_KINDS` in [`industries.ts`](../packages/contracts/src/api/industries.ts)). All three are the catalog's alone (`systemOnly` in [`sources.ts`](../packages/contracts/src/api/sources.ts)): they share one YouTube quota and the one address the forums see, so a member adding one gets 400, and "run now" on one a workspace still holds as its own gets 409 `RATE_LIMITED`; only their schedule reads them.

- `--channel forum --action board --param site=otofun --param board=374` reads the RSS feed of one board of a XenForo forum. `site` is one of `FORUM_SITES` in [`sources.ts`](../packages/contracts/src/api/sources.ts) (`otofun`, `voz`); the board number is the one in the board's address (`/forums/<name>.374/`).
- `--channel youtube --action channel --param channel=UC…` reads the newest comments under a channel's videos (the 22-character id after `UC`, from the channel page's source or its `/channel/` address). A channel whose comments are all off fails its reads (`UPSTREAM_BROKEN`): switch it off.
- `--channel youtube --action search --param q=<keyword>` searches videos in Vietnam (`regionCode=VN`) and reads the comments of each video found, skipping a video Google refuses on its own (comments off, gone); a key or quota error fails the read.

YouTube needs `HUB_YOUTUBE_API_KEY`, a YouTube Data API v3 key from the Google Cloud console. It is a secret: the hub sends it in the `X-Goog-Api-Key` header, never in an address, and never logs it or puts Google's error text in a run's error. Without it every YouTube read ends `NEED_SETUP`, and the other channels go on. Google gives a project 100 searches a day of their own, and 10,000 units for the other calls (a comment page or a batch of video titles costs 1), so:

- the hub runs at most 60 searches a Pacific day (Google's quota day), counted in `youtube_search_days` (`YOUTUBE_SEARCH_PER_DAY` in [`youtube-search-budget.ts`](../apps/hub/src/modules/collect/app/youtube-search-budget.ts)); past it a search read ends `RATE_LIMITED` without calling Google, and runs again the next day. `select * from youtube_search_days order by day desc limit 7` shows the last week;
- the catalog holds at most 60 enabled `youtube.search` sources across all industries (`YOUTUBE_SEARCH_SOURCES_MAX`); `industry-sources add` refuses the 61st (exit 1), and switching one off makes room;
- a catalog search is read once a day (100 posts at most); every other catalog source, channels and boards included, every 120 minutes (20 posts at most) ([`system-sources.ts`](../apps/hub/src/modules/collect/app/system-sources.ts)).

Google's developer policies let the hub keep YouTube data 30 days at most (`YOUTUBE_KEEP_DAYS`). A read drops comments older than that, and the daily schedule `collect.purge-youtube` (04:15 UTC, as `hub_system`, actor `schedule:collect.purge-youtube`; it logs the counts it deleted) deletes YouTube posts posted or first seen more than 30 days ago, in every workspace and in the pool, with the leads, drafts and screenings made from them. The same policies ask whoever runs a YouTube source to publish a privacy policy that names the YouTube API Services and links Google's privacy policy and YouTube's terms. The app ships no privacy policy: write your own before enabling a YouTube source.

The forums and Google are read from the host's own address when `PROXY_URL_REGEX` limits the [exit node](#reading-sources-through-an-exit-node) to Facebook and Reddit.

### TikTok

`tiktok.search` is a catalog kind like the YouTube ones (`systemOnly`, never proposed by the industry-suggestion model): the hub asks the TikTok reader ([below](#running-the-tiktok-reader)) for the results of a keyword, and the reader returns the first page of comments under each video of the last 7 days among them, 8 videos at most. TikTok's first results page is often all older videos, so the reader scrolls the search page for up to 7 more pages (12 videos each) and stops early once it has 8 recent videos, the results end, or 55 seconds of the read are spent (the rest is kept for the comments); its log line counts the `pages` it loaded. It reads with a TikTok account of the operator's own, through the exit node. Members see the comments like other catalog posts, never the keyword, the account or how they are read; the post links to the video.

Add a keyword with `system industry-sources add <industry-id> --channel tiktok --action search --param q=<keyword> --reason R`. Add five keywords at most at a time and wait until they were read once before the next ones: a new feed is due at once, and a batch added together reads at about the same hour every day after.

The limits, all about the one account:

- a TikTok feed is read once a day, 100 posts at most ([`system-sources.ts`](../apps/hub/src/modules/collect/app/system-sources.ts));
- the catalog holds at most 40 enabled `tiktok.search` sources across all industries (`TIKTOK_SEARCH_SOURCES_MAX`); `industry-sources add` refuses the 41st;
- the hub asks for at most 48 searches a Vietnamese day, counted in `tiktok_search_days` (`TIKTOK_SEARCH_PER_DAY` in [`youtube-search-budget.ts`](../apps/hub/src/modules/collect/app/youtube-search-budget.ts)). A read the reader refused before it searched (busy, its own day spent, a refused keyword, no answer) gives its count back. `select * from tiktok_search_days order by day desc limit 7` shows the last week;
- the hub reads one TikTok feed at a time; the reader runs one read at a time, stops a read at 90 seconds (the hub waits 105), and refuses more than 60 reads a Vietnamese day on its own count.

A failed read's error, in `system pool feeds` and the signal room:

| Error | Meaning | What to do |
|---|---|---|
| `NEED_SETUP` | The reader is signed out (TikTok asked for a login, or the cookie file is missing), or the hub has no `HUB_TIKTOK_READER_URL` (compose run without `compose.tiktok.yaml`) | Renew the cookie as below, or run compose with `compose.tiktok.yaml` |
| `RATE_LIMITED` | The reader was busy (tried again 15 minutes later) or a day's searches are used up (tried again the next Vietnamese day) | Nothing |
| `UPSTREAM_BROKEN` | TikTok answered nothing or an error, or the reader could not be reached | Several in a row: TikTok may be blocking the account; check `docker compose logs tiktok-reader` and the account in a browser |
| `TIMEOUT` | The read ran past the reader's 90-second deadline; the reader answers at once and stops the browser in the background | Nothing, unless it repeats |

Two alerts in the signal room watch the account, both closed by the next successful TikTok read:

- `tiktok:cookie`: the last read that reached the reader ended `NEED_SETUP`. Reads that never reached TikTok (busy, a spent day) leave it open.
- `tiktok:silent`: TikTok feeds are read, the oldest is over 36 hours old, and no TikTok read succeeded in 36 hours, whatever the failures were.

**A new cookie.** Sign in to the reading account in your own browser and copy the `Cookie` request header of a `tiktok.com` page (developer tools, Network) into a file on your machine; never paste it into a chat or a command line. Copy it to the server at the path `TIKTOK_COOKIE_FILE` names (mode 600, readable by uid 1000, the reader's user), replacing the old one, then `docker compose up --detach --force-recreate tiktok-reader`. The reader loads the new cookie into its profile at its next read. `system pool feeds due --channel tiktok --reason R` makes every TikTok feed due on the next pool tick instead of its next daily turn, so the cookie alert closes within minutes; `system pool feeds due <feed-id> --reason R` does it for one feed.

#### Running the TikTok reader

[`compose.tiktok.yaml`](../compose.tiktok.yaml) adds `tiktok-reader` ([`apps/tiktok-reader`](../apps/tiktok-reader)), which answers the hub's `GET /search?q=` as described above. It needs [`compose.tailscale.yaml`](../compose.tailscale.yaml): every TikTok request leaves through the [exit node](#reading-sources-through-an-exit-node).

- **Network.** The reader is only on `tiktok`, an `internal: true` network shared with the hub and tailscale: it reaches the hub and the SOCKS server `tailscale:1055`, never the Internet, postgres or the other services. It publishes no port. Its browser and its HTTP client both go through `socks5h://tailscale:1055`, and it refuses to start without `TIKTOK_PROXY`. So a TikTok request leaves through the exit node or not at all, and the tailnet policy (step 5 of the exit node setup) keeps that route from reaching other devices of the tailnet.
- **The cookie** is the account's `Cookie` header on one line, in the file `TIKTOK_COOKIE_FILE` names, mode 600, readable by uid 1000. Compose mounts it as the secret `tiktok_cookie`; it is in no environment variable, no image, no log and no table, and the reader puts it in no error. Without the file, or with `TIKTOK_COOKIE_FILE` unset, `up` refuses to start the stack: put the file in place first. An empty or expired cookie makes the reader answer `NEED_LOGIN`, and the hub's TikTok sources `NEED_SETUP`.
- **The profile volume** `tiktok_profile` keeps the browser's profile and fixed fingerprint, a device id and the day's read count across restarts. Keep it: a new profile looks like a new device to TikTok. Remove it only with the account.
- **Building.** `docker compose build tiktok-reader` when `apps/tiktok-reader` changed; the image is `social-collector-tiktok-reader:local`. The build downloads Camoufox and checks it against the checksums in its [Dockerfile](../apps/tiktok-reader/Dockerfile).
- **Memory.** A read peaks at about 1.4 GB; the container is capped at 2 GB and runs one read at a time.

Check it after an upgrade: `docker compose ps tiktok-reader` is healthy; `docker compose port tiktok-reader 8080` prints nothing; `docker compose exec tiktok-reader node -e "fetch('https://example.com').then(()=>console.log('LEAK'),()=>console.log('blocked'))"` prints `blocked`, and so does the same fetch of `http://postgres:5432`. Through the proxy too: `docker compose exec tiktok-reader node -e "import('impit').then(async({Impit})=>{const h=new Impit({proxyUrl:'socks5h://tailscale:1055'});try{await h.fetch('http://postgres:5432',{timeout:5000});console.log('LEAK')}catch{console.log('blocked')}})"` prints `blocked`. Tailscale must keep its exit node selected: `docker compose exec tailscale tailscale status --json` shows `ExitNodeStatus` with `Online: true`; without it the proxy could reach TikTok from the server's own address. When a read's browser survives the kill at its deadline, the reader logs `STUCK` and exits, and compose starts it again (`restart: unless-stopped`); compose does not restart a container for being unhealthy.

**Stopping TikTok**, lightest first; the order matters:

1. Switch off every `tiktok.search` entry in the catalog (`system industry-sources set <id> --enabled false --reason R`). Posts already delivered stay. This is the way to stop TikTok in every ordinary case; the hub keeps running as it is.
2. Only after step 1, remove the reader: `docker compose rm -sf tiktok-reader`, then run compose without `compose.tiktok.yaml` and with `--remove-orphans`, so no container holds the cookie. `docker ps` confirms. Any TikTok source still on ends `NEED_SETUP`.
3. If TikTok locks the account, switch the sources off as in step 1 before anything else.

### Facebook group discovery

The hub fills the catalog of each live industry (approved, picked by a workspace that is not deleted) and each priority industry with public Facebook groups where buyers post, with no operator in the loop. The code is in [`modules/discovery/`](../apps/hub/src/modules/discovery/), and the limits are in [`group-rules.ts`](../apps/hub/src/modules/discovery/domain/group-rules.ts). Groups an operator added by hand are never touched.

| Schedule | When | What it does |
|---|---|---|
| `discovery.find-tick` | hourly at :17 | Searches the web for one industry's groups: the one an operator asked for first, then the one searched longest ago, at most once a week each. Each run also takes the group ids seen in members' account feeds, once a day; only the id leaves the workspace. At most 120 search requests a week across the hub, at least 10 s apart; priority industries no workspace uses yet take at most 40 of them (`SEARCH_WARMUP_PER_WEEK`), and a live industry is searched first when both are due. Each query goes to the engines in order and stops at the first answer: with `HUB_SERPER_API_KEY` set, Serper (Google's results, paid, one credit a query) and then Bing's results page; without it, DuckDuckGo's and then Bing's pages. Bing's page often ignores `site:` and answers `OFF_TARGET`. |
| `discovery.probe-tick` | every 2 minutes | Reads one candidate group anonymously and asks the hub's model, per post of a sample of 20, whether it is a buyer's post. With at least 15% buyer posts the group is added to the industry's catalog (`created_by = discovery`, note `auto: N/20 buyer posts`). A group with fewer than 10 posts, one the model cannot judge (fewer than 10 usable answers), or one that cannot be read, is set aside; an unreadable group is tried again after 7 days. When the hub's model is unusable (out of credit, down) the group stays due and probing pauses for an hour. At most 150 probes a day. A rejected group is not scored again for 90 days. |
| `discovery.review-tick` | hourly at :41 | First adds groups that waited for room. Then, 7 days after a group was added or last reviewed, it reviews what the group delivered in that week. A group is switched off only when it is dead: every read failed for the week, or it had fewer than 5 new posts. Its buyer rate is measured for the record and never switches it off. |
| `discovery.weekly-summary` | Monday 01:00 UTC (08:00 in Vietnam) | Sends the ops channel what discovery added, kept and switched off that week. |

Each industry holds at most 15 discovery groups, and the hub holds at most 100. In a full industry a new group replaces the discovery group with the lowest buyer rate, but only when its own rate is higher. Otherwise it waits as `over_capacity` for up to 30 days. A group added is a catalog source like any other: its posts reach the workspaces on the industry by delivery once the pool reads it, and a switched-off group's posts stop coming. A member's own source of the same group stays.

Commands (as `hub_system`):

- `group-discovery request <industry-id> --reason R` asks for that industry's search on the next `find-tick`. This is audited as `system.write`. It refuses an industry that is not approved, or that no workspace uses and is not priority.
- `group-discovery report [--industry <id>]` prints one JSON line per candidate (`{"candidate": …}`, with its state, how it was found, and the latest score per industry: verdict, `buyerPosts`/`sampleSize`, reason) and one per search of the last 7 days (`{"search": …}`, with the query, the engine, `ok` and the result count). It changes nothing.

The back office shows the same at `/admin/discovery`: the candidates, paged and filtered by industry and state, with the latest score per industry, the searches of the last 7 days, and a *Yêu cầu tìm* button that does what `group-discovery request` does, with a reason (`GET /api/system/group-discovery`, `GET /api/system/group-discovery/searches`, `POST /api/system/group-discovery/requests`). Its reads are not audited, since they show no customer data; a request answers 409 for an industry that is not approved, or that no workspace uses and is not priority, and 404 for one that does not exist. Ticking *Chạy ngay* in that dialog (`POST /api/system/group-discovery/runs`, same body, 202) starts that industry's run at once, whether it is due or not and outside the weekly 120-request budget (one run is at most about 15 queries); it answers before the run ends, and the searches appear as they are sent. It is audited as `run a group discovery search now: <reason>`, and answers 409 without auditing when the finder is off (`HUB_GROUP_DISCOVERY`), a run is in progress, or every engine is blocking the hub.

The ops notices (in Vietnamese) are informational; none of them waits for a reply:

- *Nhóm Facebook tự thêm vào catalog* lists the groups added in the last 10 minutes with their score, and the group each one replaced.
- *mọi công cụ tìm kiếm đang chặn hub* means every engine answered with a challenge or a refusal (for Serper: a wrong key, no credit left, or its rate limit, HTTP 401/402/403/429). Industry searches stop for 24 hours and then retry by themselves, and groups from account feeds are still taken. This notice is sent at most once a day.
- *N lần đọc nhóm Facebook công khai liên tiếp bị lỗi* means three different groups in a row could not be read. Probing pauses for 6 hours. If it repeats, Facebook is probably refusing anonymous reads from the hub's IP, and the pool's own group reads will fail too (see [Reading sources through an exit node](#reading-sources-through-an-exit-node)).
- *Discovery tuần qua* is the weekly summary.

To stop discovery:

- To switch off one group, run `system industry-sources set <id> --enabled false --reason R`. The review never switches it back on, and its posts stop reaching the workspaces.
- To stop the whole feature, set `HUB_GROUP_DISCOVERY=off` (it is `on` by default) and restart. No search, probe or review runs, and the groups already added stay in the catalog and keep being read. `HUB_POOL=off` stops discovery too.
- When the engines stay blocked for days, nothing needs fixing: groups from account feeds still arrive, and `group-discovery request` just moves an industry to the front of the queue for when the engines answer again.

## Zalo bots

A workspace admin can add a Zalo bot in Settings → Integrations next to Telegram and Discord. Zalo only notifies: a linked member gets one message for each new drafted lead, with the platform, the score and the link `/w/<ws>/leads/<id>`, and a message when a reply comes in. The author, the post, the draft and the reply text are never sent to Zalo. Leads are approved on the web.

- **Creating the bot.** In the Zalo app, open Zalo Bot Creator, create a bot and copy its token (`<bot id>:<secret>`). The admin pastes it on the settings page; the hub checks it with `getMe` and keeps it encrypted as the secret `zalo.bot`. The token never appears in logs or in `last_error`.
- **Linking.** A member gets a code in Profile → Links and sends `/link <code>` to the bot in a private chat (Zalo has no link that carries the code). The bot answers with what it sends and how to stop (`/unlink`).
- **One poller per token.** The hub reads messages with `getUpdates` under a leader lock (`zalo-bots`). Zalo gives no error when two processes poll one token: each silently steals the other's messages. Never use one bot token in two hubs (dev and production included).
- **Quota.** The free Zalo Bot plan allows 50 users and 3,000 messages a month. When Zalo refuses a message as over the quota, the bot's status becomes `quota` on the settings page and the hub sends nothing for an hour, then tries again; waiting notices are sent then, once each.
- **Rejected token.** Zalo answering 401 stops the bot and shows `unauthorized`; saving a new token starts it again.
- **A chat Zalo refuses.** A send answered with 410 marks the member's link blocked (shown on their Links page); any message from them to the bot unblocks it.
- `HUB_ZALO_API_ROOT` (default `https://bot-api.zaloplatforms.com`; `https://bot-api.zapps.me` answers the same) changes the API root, for tests only.

## Deleted workspaces

An owner deletes a workspace from Settings → Workspace, confirming with its name (`POST /api/w/:ws/delete`). better-auth's own `organization/delete` and its HTTP `verify-password` are disabled. The deletion only marks `organization.deleted_at`: from then on the workspace answers 403 like one the user never joined, leaves `/api/me`, its pending invitations are cancelled, its schedulers and bots stop, and queued jobs are dropped. Its agents get 423 `WORKSPACE_DELETED` and keep retrying with backoff instead of exiting, so they resume by themselves after a restore. better-auth's organization routes refuse it, including requests that fall back to the session's active workspace. Open event streams get `workspace.deleted` and end.

Every day at 03:00 UTC the `identity.purge-deleted-workspaces` schedule removes workspaces deleted more than 30 days ago: the `organization` row goes and the foreign keys cascade through the tenant tables; its queued jobs are deleted. The audit log keeps `workspace.deleted` and `workspace.purged`. Until then, an operator can undo the deletion (as `hub_system`):

- `system deleted-workspaces` lists the workspaces waiting for purge, with the date each is purged;
- `system restore-workspace <workspace> --reason R` lifts the deletion, audited as `workspace.restored`. Members get the workspace back as it was, and its agents and bots resume within a minute; invitations cancelled by the deletion stay cancelled. It refuses a workspace that is not deleted or whose 30 days are over.

The [back office](#back-office-admin) lists deleted workspaces at `/admin/workspaces` and restores one from its page.

## Reading a website or fanpage

The setup wizard runs in two places. `/new-workspace` sets up a workspace that does not exist yet: it asks the name and time zone first, keeps every answer in the browser, and creates the workspace only when the member saves at the end, then fills in the industry, lead settings and sources. Leaving it halfway leaves no workspace; a retry after a failed save does not create a second workspace. `/w/<ws>/onboarding` runs the same steps on a workspace that already exists.

The setup wizard takes a link, reads it, and suggests the company card, industry, keywords, exclude keywords and sources in one model call (`suggest_industry@v7`). Two optional questions ask what clients write when they need the business and who writes those words without being a client. Each answer is cut to 500 characters, goes to the model as fenced data, and steers it toward keywords in the buyer's voice. Without a reader key the link field is hidden and only the description is asked for. The rules are in [`site-text.ts`](../apps/hub/src/modules/leads/domain/site-text.ts) and the two readers next to it in [`adapters/`](../apps/hub/src/modules/leads/adapters/).

| Variable | Value |
|---|---|
| `HUB_FIRECRAWL_API_KEY` | Optional. Turns on reading websites through [Firecrawl](https://firecrawl.dev)'s hosted API. A secret: keep it out of git and docs; the hub never logs it or sends it to the web. |
| `HUB_SERPER_API_KEY` | Optional. Group discovery searches Google through [Serper](https://serper.dev) first, with Bing's page as the fallback. Discovery sends at most 120 search requests a week, one Serper credit each. A secret: keep it out of git and docs; the hub never logs it. |
| `HUB_FIRECRAWL_URL` | Default `https://api.firecrawl.dev`. A self-hosted Firecrawl must run on a network that reaches only the public internet. The hub checks the link's form but resolves no DNS, so a name such as `10-0-0-5.nip.io` passes and would reach internal services. |

- **The hub never connects to the website itself.** It sends Firecrawl only the public URL. A link with a user or password, an IP address, `localhost` or another private-network name, or a host without a dot is refused before anything is sent.
- **A website** costs one Firecrawl scrape for the home page and up to 3 for pages it links to (about, products, contact), so about 1 to 4 credits a read. Each page waits at most 15 s. The hub logs the host, page count, text length, time and credits, never the page text.
- **A fanpage** (`facebook.com/<name>`, `profile.php?id=`, `/p/<Name>-<id>`) is read from its public link preview, with an 8 s timeout and only at `www.facebook.com`; the link is rebuilt from the checked name, never fetched as typed. Facebook often hides the preview, so this is best-effort.
- **Too little text** (under 300 characters for a website, 60 for a fanpage) is not sent to the model. Firecrawl failing (wrong key, out of credit, over its rate limit, down) shows as `READER_UNAVAILABLE`, and the wizard falls back to the description. Onboarding never blocks on the reader.
- Firecrawl's free plan allows about 10 scrapes a minute: about 2 to 3 website reads a minute across the whole hub.
- The hub sends at most 2 scrapes at once. Up to 6 more may wait, each for at most 20 s. Past that, a read answers `READER_UNAVAILABLE` and the wizard asks for a description.
- A workspace may have at most 20 links read a day, counting the reads that gave nothing, since those cost credits too. The count is kept in the hub process and starts over when the hub restarts.
- **The wizard streams the research** from `POST /api/w/<ws>/industries/suggest/stream`, or `POST /api/me/industries/suggest/stream` before the workspace exists (`text/event-stream`): the page being read, the pages read, then the business card as the model writes it, and last the suggestion or the error the plain `POST .../industries/suggest` would answer. A slow model can take a minute or more, and a proxy such as Cloudflare cuts a request that sends nothing for about 100 s, so the hub also sends a keep-alive comment every 15 s. A proxy in front of the hub must not buffer these routes. A suggestion that has started runs to its end even if the browser leaves. `GET` on the same path reads the member's running suggestion, or the one that ended in the last 30 minutes, again from its first event. The wizard does that by itself when its connection drops, when the stream is silent for 40 s, and when the page comes back from the background (Chrome and Safari on iOS suspend a hidden page and drop its connections, often without an error), and a second `POST` while one is running answers 429. These runs live in the hub's memory, so a restart forgets them. The log line `suggestion stream closed before its end` means a browser lost the stream.

## Error reporting (Sentry)

Hub and web report unexpected errors to Sentry when a DSN is set, and send nothing when it is empty:

- `HUB_SENTRY_DSN`: the hub's DSN (`https://<key>@<host>/<project id>`), through the explicit list in `compose.yaml`. The hub refuses to start with a malformed one, and logs `error reporting` with `sentry` or `off` at startup. It reports the errors it hides behind a generic 500, failures in the auth handler, and requests that fail before routing.
- `NEXT_PUBLIC_SENTRY_DSN`: the web app's DSN, for the browser and the Next server, written into the build ([web-app.md](web-app.md#error-reporting)).

Neither side sends what the logs would redact, and the logger's redaction does not run on Sentry events, so each side scrubs its own ([`apps/hub/src/platform/error-reporting.ts`](../apps/hub/src/platform/error-reporting.ts), [`apps/web/src/lib/error-reporting.ts`](../apps/web/src/lib/error-reporting.ts)):

- every URL, in the request, the message, the breadcrumbs and the extra data, loses its query and fragment, where password reset tokens and OAuth codes travel;
- the `cookie` and `authorization` headers and every request or response body are dropped, as are console breadcrumbs, which may quote a post or a draft;
- no user, IP address, cookies, local variables or SQL parameters are collected. The Sentry SDK 11 has no `sendDefaultPii`; its `dataCollection` option is set to collect none of these;
- tracing is off (no sample rate), so no request is traced, `/api/auth/*` and `/invite/*` included.

## Back office (`/admin`)

A system admin runs most `system` commands from the web app at `/admin`: workspaces (members, model calls this month, restore), accounts, industries and their sources (the list shows each industry's coverage: its enabled sources by kind, its Facebook groups, the pool posts of the last 7 days, the share of those labelled that the pool found buyers, and its last group search; a priority industry with fewer than 2 kinds of source or 3 groups is marked *Còn mỏng*), the shared pool's feeds, Facebook group discovery, and the system audit log. A workspace's page also shows how it runs: its pool subscription (subscribed or not, the last delivery, its opt-out count), its own sources with the failing ones first (their params, failure count and latest error code; at most 20), its agents with their running jobs, its social accounts by handle with lock, checkpoint strikes and reads today, and its posts and leads of the last 7 days. These come in the same audited `workspace.viewed` read as the rest of the page. The hub serves it under `/api/system/*` (controllers in [`modules/identity/adapters/http/`](../apps/hub/src/modules/identity/adapters/http/), as `hub_system` through [`system-admin.ts`](../apps/hub/src/modules/identity/system-admin.ts) and [`system-admin-reads.ts`](../apps/hub/src/modules/identity/system-admin-reads.ts)).

**Turning it on.** `HUB_SYSTEM_ADMINS` lists the admins' user ids (uuid, comma-separated, at most 20); find one with `system users list`. Unset or empty, the back office is off: every `/api/system/*` route answers 404 and `/admin` is a 404 page. With ids set, the hub checks at start that `SYSTEM_DATABASE_URL` is the `hub_system` role and refuses to start otherwise. Change the list with `docker compose up -d hub` (not `restart`, which keeps the old environment).

**Cloudflare Access.** On a public hub, put a Cloudflare Access application in front of `/admin*` and `/api/system*`, allowing only the operators' emails, and set `HUB_ACCESS_TEAM_DOMAIN` (`<team>.cloudflareaccess.com`) and `HUB_ACCESS_AUD` (the application's AUD tag) before `HUB_SYSTEM_ADMINS`. With both set, the hub checks the `Cf-Access-Jwt-Assertion` signature on every `/api/system/*` request, so a request that reaches the hub's port without passing through Cloudflare gets 404 even with an admin's cookie. Without them the hub logs a warning at start. The web app forwards the header when it calls the hub while rendering `/admin`. Renaming the Zero Trust team changes the issuer: set the new `HUB_ACCESS_TEAM_DOMAIN`, recreate the hub, and sign in to Access again, since a session from before the rename brings no assertion the hub accepts (the log says `system route refused` with `cause: "access"`).

**Who gets what.** Every refusal answers 404: no session, not an admin, no valid Access signature, or a path not in lower case. The hub logs the reason as a warning. Each write also needs:

- a reason of 3 to 400 characters;
- at most 30 writes a minute per admin, then 429.

**Audit.** A write is audited with the actor `web:<userId>` (the CLI's are `cli:<name>`) and its usual action (`workspace.restored`, `industry.updated`, …), plus a `system.write` row with the reason. The audit screen shows the admin's name. Two reads show emails across workspaces and are audited on every request: a workspace's detail (`workspace.viewed`) and the account list (`user.listed`), each with its own `system.write` row. A call that changes nothing in the database, such as syncing an industry's sources, leaves no row.

**What cannot be undone.** Switching a source and editing an industry's profile are undone by the opposite write; a catalog source's switch only from the next posts on. Two are not, from the web or the CLI; only a restore from a backup ([hub-backup-restore.md](hub-backup-restore.md)) brings back the state before them:

- removing an industry source (adding it again makes a new id);
- retiring an industry with a move (the moved workspaces stay on the new industry).

The web marks each of these "Không hoàn tác được" in its confirmation.

**CLI only.** `system check-secrets`, `migrate` and changing `HUB_SYSTEM_ADMINS` itself stay on the server.

**Turning it off in an emergency.** Remove the id from `HUB_SYSTEM_ADMINS` in `.env` and run `docker compose up -d hub`; the next request answers 404. Then sign out that account's sessions (`docker compose exec postgres psql -U postgres -d hub -c "delete from session where user_id = '<id>'"`) and change its password.

**Deploying.** Do not deploy the hub while a retire with a move is running: it runs in one transaction across every workspace on the industry, and a stop rolls it back.

### The signal room (`/admin/signals`)

`/admin` opens on the signal room: what the hub read, classified and turned into leads in the last 24 hours, and what is wrong right now. The web app reads a snapshot from `GET /api/system/signals`, then adds each signal the hub pushes on `GET /api/system/signals/events` (SSE). Both routes are `@SystemScoped()` like the rest of `/api/system/*`, so Cloudflare Access already covers them, and neither is audited: no email or post text crosses them.

**Where each box comes from.** The flow (reads per channel, new posts, classified, considered, leads, hot leads, notified) and the LLM calls per task are counted from the signal log `signal_events` over 24 hours. A hot lead is a lead with a score of at least 0.75 (`SIGNAL_HOT_SCORE`); "notified" counts lead notices sent to a workspace's Telegram, Discord or Zalo. Agents, the sources failing most, workspaces, group discovery and leads by industry are read from their own tables when the snapshot is read, so they change only when the page reads it again: when the stream reconnects (at least every hour), on `resync`, or when a tab hidden for more than a minute comes back.

**Alerts.** The schedule `signals.alert-tick` (every minute, as `hub_system`) works out the open alerts, keeps them in `signal_alerts`, and pushes one signal when an alert opens, changes level or clears. They show only on the screen; none goes to Telegram. The thresholds are named constants in [`signal-alert-rules.ts`](../apps/hub/src/modules/identity/app/signal-alert-rules.ts):

| Alert | Warn | Bad |
|---|---|---|
| Reads of a channel failing, last 60 minutes, at least 10 reads | ≥ 30% | ≥ 60% |
| An agent offline (dropped after 7 days silent) | > 30 minutes | — |
| Model calls of a task failing, last 60 minutes, at least 20 calls | ≥ 10% | ≥ 30% |
| No read at all while there are sources to read | — | 15 minutes |
| The pool is on but the hub has no classify model | — | at once |
| An industry in use has an empty catalog | at once | — |
| A retired industry is still in use | at once | — |

- *Pool đang bật nhưng hub chưa có model phân loại*: `HUB_POOL` is `on` and `HUB_LLM_MODEL_CLASSIFY` is not set. The pool labels nothing, so no workspace gets a catalog post; only own sources bring posts. Set the hub's classify model ([LLM provider](#llm-provider)) and run `docker compose up -d hub`; the alert clears at the next tick.
- *Ngành X: catalog trống, N workspace đang dùng*: an approved industry that live workspaces picked has no enabled catalog source, so those workspaces get posts only from their own sources. Add sources with `system industry-sources add` or switch one back on ([Sources of an industry](#sources-of-an-industry)); `group-discovery request <industry-id>` moves its group search to the front. Workspaces already on it receive the new catalog's posts from then on; the sources their suggestion added stay their own.
- *Ngành X đã ngừng, N workspace vẫn dùng*: an industry was retired without `--move-to`, and only an approved industry's catalog is delivered, so those workspaces get posts only from their own sources. A retired industry cannot be retired again with `--move-to`, so ask each workspace's owner to pick an approved industry in its lead settings. The alert clears when no live workspace uses the industry.

A channel's state on the screen is its read alert, so there is one set of thresholds. Below them sit the latest operator notices: every message the hub sends to the operators' Telegram (new industries, group discovery) is also written to the log as an `ops` signal, even when that Telegram is not configured.

**Keeping the log.** The schedule `signals.prune` (daily at 03:45) deletes signals older than 7 days (`SIGNAL_RETENTION_DAYS`). To look at the log by hand:

```sh
docker compose exec postgres psql -U postgres -d hub -c "select kind, severity, count(*) from signal_events where at > now() - interval '24 hours' group by 1, 2 order by 1, 2"
docker compose exec postgres psql -U postgres -d hub -c "select * from signal_alerts"
```

## Smoke test

`scripts/proxy-smoke.sh` builds the hub and web images and starts the stack with Caddy on `https://localhost:8443` in its own compose project, with throwaway secrets. It checks HTTP/2, the routing split between hub and web app, a server-rendered workspace page through the web image, both event streams through the proxy, the backup service and `/agent-releases/`. It runs both with a Sentry DSN that resolves nowhere and checks that reporting is on. It also checks that neither the hub nor the web app publishes a port and that a forged `X-Forwarded-For` neither reaches the session records nor escapes the sign-in limit. It checks that `/api/public-config` carries the support link it was given and offers no social provider without an OAuth client, and that a signup needs no code and comes back signed in. It never reads `.env`. The comment at the top of the script lists its options. With `SMOKE_DUMP_TO=<file>` it keeps its last dump and the matching KEK, ready for the [restore drill](hub-backup-restore.md#restore-drill).

## Deploying an upgrade

1. **Back up first.** `migrate` also dumps the database before it migrates, but take a dump you control and copy it off the host ([hub-backup-restore.md](hub-backup-restore.md#take-a-backup-now)).
2. **Build the new images** from the release's commit with new tags: set `HUB_IMAGE` and `WEB_IMAGE` in `.env` to tags such as `gomfeed-hub:<commit>`, then `docker compose build hub web`. Write the old tags down: they are the rollback.
3. **Upgrade the hub**, then the agents. A newer agent reports update failures in a field an older hub refuses; the agent drops the field and retries, but the report is lost. Bring the new images up with the same `docker compose ... up --detach --wait` command; Compose runs `migrate` before it starts `hub` (the README covers lock timeouts and multiple hub processes).
4. **Check the behavior**: `curl -s -o /dev/null -w '%{http_code}' https://gomfeed.example.com/healthz` answers 200 and `/api/me` 401; `docker compose ps` shows every service healthy; `docker compose logs --since 10m hub | grep -c '"level":50'` counts no error; and a sign-in in the browser reaches the workspace.
5. **Check the secrets** after any change to the KEK or the database, and after a restore:

   ```sh
   docker compose exec hub node apps/hub/dist/cli.js system check-secrets
   ```

   It decrypts every stored secret with the hub's KEK and prints only counts, plus the workspace of each failure. It never prints a value. It exits 1 if any secret fails. Every read is audited, so pass `--actor <name>` to name who ran it.
6. **Roll out agents** as below, once the hub runs the new version.

To roll back a release without a migration, set `HUB_IMAGE` and `WEB_IMAGE` back to the old tags and run the same `up`. A release whose migration has run cannot go back to the old image, which does not know the new schema: restore the dump taken in step 1 ([hub-backup-restore.md](hub-backup-restore.md#restore-a-hub)), or fix forward.

## Rolling out a new agent version

1. Publish the release files to the release source with [`packaging/agent/publish-release.sh`](../packaging/agent/publish-release.sh), which verifies them first ([deploy/agent-releases/README.md](../deploy/agent-releases/README.md#publish-a-release)); with the self-hosted source, copy them into `HUB_AGENT_RELEASES_DIR` instead ([above](#agent-releases-agent-releases)). The files are `index.json`, `index.json.sig` and the `agent-<version>-<platform>.tar.gz` archives in a `<version>/` folder; the release workflow's `release-source` artifact holds them in that layout ([agent-release-signing.md](agent-release-signing.md#run-the-workflow)).
2. Raise `HUB_MIN_AGENT_VERSION` in `.env` to the new version and recreate the `hub` service (the same `docker compose ... up -d`). From then on, an older agent gets no jobs; it downloads the new version and restarts into it ([agent-install.md](agent-install.md#updates-and-rollback)).

New installs are independent of this: `install.sh`, `install.ps1` and the web app's download links take the newest GitHub Release as soon as it is public ([agent-install.md](agent-install.md#install-from-the-command-line)). The web app's links point at `https://github.com/nknguyengl/gomfeed/releases` unless `GOMFEED_DOWNLOAD_URL` names another release page.

Rollouts only go forward. Lowering `HUB_MIN_AGENT_VERSION` does not downgrade an agent. To undo a bad release, publish a higher version.

## Not verified yet

- The proxy setup has run behind a Cloudflare Tunnel with Caddy's own CA. It has not run with a public certificate from Caddy, nor with two names in `HUB_DOMAIN`.
- Error reporting: a test event from each container has reached Sentry. What Sentry stores for a real request failure has not been checked.
- Mail has run only against a fake transport in the tests. It has not been sent through Resend with a real key, a verified domain and a real inbox.
- Signing in with Google and Facebook has run only against fake providers in the tests (token, profile and Facebook's token check answered in-process). No real Google or Meta app has been used yet, so their consent screens, publishing states and redirect checks have not been seen.
