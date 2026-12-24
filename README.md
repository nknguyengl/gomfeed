<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/web/public/brand/logo-lockup-dark.svg">
  <img alt="Gomfeed" src="apps/web/public/brand/logo-lockup.svg" width="220">
</picture>

**Find customers asking to buy what you sell.**

Gomfeed reads Facebook groups, TikTok, Threads, YouTube, forums and more, scores every post with an
LLM, and drafts a reply to the people who are looking to buy. You approve before anything is
posted. Open source, runs on your own computer or server, no hosted service.

[![CI](https://github.com/nknguyengl/gomfeed/actions/workflows/ci.yml/badge.svg)](https://github.com/nknguyengl/gomfeed/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nknguyengl/gomfeed?style=flat)](https://github.com/nknguyengl/gomfeed/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat)](LICENSE)

[Website](https://gomfeed.com/en/) · [Download](https://gomfeed.com/en/download/) · [Docs](https://gomfeed.com/en/docs) · [Self-hosting](https://gomfeed.com/en/docs/self-host) · [Developers](https://gomfeed.com/en/docs/developers) · [Report a problem](https://github.com/nknguyengl/gomfeed/issues)

**English** · [Tiếng Việt](README.vi.md)

</div>

<p align="center">
  <img src=".github/readme/overview.webp" alt="The Gomfeed overview: a radar of the leads of the last 24 hours, the newest leads with a drafted reply, and what Gomfeed is reading right now" width="100%">
</p>

---

## What is Gomfeed?

People ask to buy things in public every day: "any good water filter around 5 million?" in a
neighbourhood Facebook group, "who can swap my RO cartridges this week?" under a TikTok video.
A small shop finds those posts by scrolling for hours, and usually finds them too late.

Gomfeed does the scrolling. It reads the groups, channels and keywords that fit your industry on a
schedule, has an LLM pick out the posts where someone wants to buy, scores each one with a
one-line reason, and drafts a reply. A teammate claims the lead, edits the draft and approves it.
Only then is the reply posted, from their own account, within the limits you set.

### When to use Gomfeed

Gomfeed fits when:

- **Your customers ask in public**: in Facebook groups, on TikTok, Threads, YouTube, Reddit or
  forums, rather than only through search ads.
- **A small team shares the work**: several people need one list of leads, who took which one, and
  which replies are still waiting.
- **You want to stay in charge**: nothing is posted without a person approving it, and posting
  keeps to the hours and daily limits you set for each account.
- **Your data should stay with you**: posts, leads and settings live in a database on your own
  computer or server. The Gomfeed project receives nothing.

It is probably not what you need when:

- You want a hosted service you sign up for. Gomfeed has none: you run it yourself.
- You want to post at scale without reading what goes out. Gomfeed is built against that.
- Your customers never write about what they need in public places.

---

## Read many networks at once.

- **[Sources](https://gomfeed.com/en/docs/sources) →** Facebook, Threads, Reddit, Bluesky, X,
  Instagram, TikTok, YouTube and forums, in one list.
- **Industry suggestions →** Paste your website or Facebook page; Gomfeed suggests your industry,
  the keywords your customers use, and the groups and channels worth reading.
- **Your accounts stay on your computer →** Sources that need a login are read in the app's own
  Chrome window, signed in once by you. The server never holds a password or a cookie.

## Surface the posts worth answering.

- **[Leads](https://gomfeed.com/en/docs/leads) →** Every post gets a match score in percent and a
  one-line reason, so the best ones come first.
- **Drafted replies →** Each lead comes with a reply drafted by the LLM, ready to edit.
- **Your own LLM →** Ollama on the same computer, Anthropic, or any OpenAI-compatible service. You
  pay that provider for what you use.

## Approve, then post.

- **[Approvals](https://gomfeed.com/en/docs/approvals) →** Claim, edit and approve on the web, or
  from your phone through Telegram or Discord. Zalo tells you when a new lead arrives.
- **Safe posting pace →** Daily comment limits per account, posting hours, and a slow ramp-up for
  new accounts. Post by hand, or let the app post after approval.
- **Posted exactly once →** A comment that may have gone out is never retried; it is checked, or
  a person decides.
- **Replies tracked →** Gomfeed checks your comment for answers and tells you when someone replies.

## Run it your way.

- **[On your computer](https://gomfeed.com/en/docs/desktop) →** The desktop app runs all of
  Gomfeed on a Mac or Windows computer; the team opens it in the browser.
- **[From other devices](https://gomfeed.com/en/docs/desktop/other-devices) →** Open it on the
  local network, or from anywhere through Tailscale.
- **[On your own server](https://gomfeed.com/en/docs/self-host) →** Docker Compose with HTTPS,
  mail, Google or Facebook sign-in, backups and upgrades.
- **Workspaces and roles →** Several businesses on one server, each with its own members, sources
  and leads, kept apart in the database.

---

## Get started

| | Desktop app | Self-host |
| --- | --- | --- |
| What it is | Gomfeed for macOS 13+ or Windows 10/11 that runs the whole server on that computer | The server, web app and database on your own machine, in Docker |
| Where your data lives | A database on that computer | Your server |
| Who opens it | Anyone on your team, in the browser, while that computer is on | Anyone on your team, at your own domain |
| Choose it when | You want to start without renting a server or typing commands | You have a server and know the command line |
| Start here | [Download](https://gomfeed.com/en/download/) · [Guide](https://gomfeed.com/en/docs/desktop) | [Quick start](https://gomfeed.com/en/docs/self-host/quick-start) |

Teammates who read sources with their own accounts install the same app and choose **Connect to
an existing Gomfeed**: [Install the Gomfeed app](https://gomfeed.com/en/docs/computer-agent).

Either way you need an LLM: Ollama on the same computer, an Anthropic key, or any
OpenAI-compatible service ([LLM provider](https://gomfeed.com/en/docs/self-host/ai)).

The app and the install scripts downloaded from gomfeed.com send an anonymous count when they are
installed and removed, nothing else; there is a switch to turn it off, and builds from source and
self-hosted copies send nothing ([Install statistics](https://gomfeed.com/en/docs/desktop#install-statistics)).

<details>
<summary><b>Self-hosting with Docker Compose</b></summary>

<br/>

```sh
cp .env.example .env    # then fill in every value it asks for, HUB_DOMAIN included
docker compose -f compose.yaml -f compose.proxy.yaml up --detach --wait
```

Then open `https://<your HUB_DOMAIN>/sign-up` in a browser and create the first account.

Every value, the start order, HTTPS options and upgrades:
[Quick start](https://gomfeed.com/en/docs/self-host/quick-start).

</details>

### Your first leads in a few minutes

1. **Create an account and a workspace.** Open your Gomfeed address and sign up; the first account
   needs no invite.
2. **Say what you sell.** Paste your website or Facebook page. Gomfeed suggests your industry and
   the keywords your customers write, and your workspace gets some recent posts from that industry
   right away.
3. **Approve a reply.** Open a lead, edit the draft, approve it, and post.

Full walkthrough: [Sign up and set up](https://gomfeed.com/en/docs/getting-started).

---

## Responsibility for compliance

Gomfeed collects posts, profile names and comments written by real people. **Whoever runs it is
solely responsible for how it is used**: personal-data protection law (for example Vietnam's Law
on Personal Data Protection and the EU GDPR), the terms of service of every platform and group it
reads, and publishing their own privacy policy and terms of use. The software ships with none,
nothing here is legal advice, and its authors accept no liability (sections 7 and 8 of the
[license](LICENSE)). Details: [Run your own server](https://gomfeed.com/en/docs/self-host#compliance).

---

## Documentation

| I want to… | Start here |
| --- | --- |
| Get my first leads | [Sign up and set up](https://gomfeed.com/en/docs/getting-started) · [Sources](https://gomfeed.com/en/docs/sources) · [Leads](https://gomfeed.com/en/docs/leads) |
| Approve from my phone | [Approvals](https://gomfeed.com/en/docs/approvals) |
| Read sources with my own accounts | [Install the Gomfeed app](https://gomfeed.com/en/docs/computer-agent) · [Command line](https://gomfeed.com/en/docs/command-line) |
| Run Gomfeed on my computer | [Gomfeed on your computer](https://gomfeed.com/en/docs/desktop) · [Other devices](https://gomfeed.com/en/docs/desktop/other-devices) · [Backups](https://gomfeed.com/en/docs/desktop/backups) |
| Run Gomfeed on my server | [Quick start](https://gomfeed.com/en/docs/self-host/quick-start) · [Settings](https://gomfeed.com/en/docs/self-host/settings) · [Backups](https://gomfeed.com/en/docs/self-host/backups) · [Upgrades](https://gomfeed.com/en/docs/self-host/upgrades) |
| Understand my data and account | [Account and privacy](https://gomfeed.com/en/docs/account-and-privacy) · [FAQ](https://gomfeed.com/en/docs/faq) |
| Change the code | [For developers](https://gomfeed.com/en/docs/developers) · [Architecture](https://gomfeed.com/en/docs/developers/architecture) |

Every guide is in English and [Tiếng Việt](https://gomfeed.com/docs), and is also served at `/docs`
on every Gomfeed server.

---

## Architecture

```
     Browser (team)        Telegram · Discord · Zalo
           │                         │
           ▼                         │
   ┌───────────────┐                 │
   │    Web app    │  /api           │
   │  Next.js 16   │──────┐          │
   └───────────────┘      ▼          ▼
                  ┌──────────────────────────┐     ┌───────────────┐
                  │           Hub            │────>│ PostgreSQL 18 │
                  │  NestJS: schedule, score │     └───────────────┘
                  │  draft, approve, post    │────>┌───────────────┐
                  └────────────┬─────────────┘     │ LLM provider  │
                               │                   └───────────────┘
                               │  jobs: read a feed, post a comment, read replies
                       ┌───────┴────────┐
                       │     Agent      │  on a member's computer
                       └───────┬────────┘
                               │  drives
                ┌──────────────┴───────────────┐
                │  Chrome profile, signed in   │  social sessions never leave this computer
                └──────────────────────────────┘
```

The hub reads public sources itself; the agent reads the ones that need a login and posts the
approved comments. The desktop app (Tauri) packs the hub, the web app and Postgres to run the whole server on one
computer, or only the agent to connect to a server that runs elsewhere.

| Part | Stack |
| --- | --- |
| Hub (`apps/hub`) | NestJS on PostgreSQL, row-level security per workspace |
| Web app (`apps/web`) | Next.js 16 (App Router), with the guides at `/docs` |
| Agent (`apps/agent`, `apps/agent-launcher`) | Node.js with Playwright in a managed Chrome profile; a Rust launcher that checks signed updates |
| Desktop app (`apps/desktop`) | Tauri 2 with React |
| Sharing (`apps/tunnel`) | Go, Tailscale Funnel through `tsnet` |
| Site (`apps/site`) | Static Next.js export on Cloudflare, at gomfeed.com |
| Demo (`apps/demo`) | The web app's screens over made-up data, at gomfeed.com/demo |

How the pieces fit and why: [Architecture](https://gomfeed.com/en/docs/developers/architecture).

---

## Development

**Prerequisites:** Node.js 26 (`.nvmrc`) and pnpm through Corepack. Docker for the database tests
and a local hub, Rust for the launcher and the desktop app, Go for the tunnel.

```sh
corepack enable && pnpm i
pnpm test && pnpm typecheck && pnpm build
```

Every command, the local database and how each app runs:
[For developers](https://gomfeed.com/en/docs/developers).

**Support level.** The server runs in Docker; CI runs the workspace tests on macOS, Windows and
Linux. The agent and the desktop app run on macOS and Windows, tested by hand and in CI. Linux runs
the agent from source, without a background service.

---

## License

Gomfeed is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for the
attribution notice that must accompany redistributions.
