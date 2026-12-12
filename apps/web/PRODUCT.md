# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

Desktop web app first (layouts start around 1440px wide and use the width: rails, two-column panels). Phone browsers are a responsive fallback, and they are a real case: members check leads on iPhone Chrome.

Self-hosted, open-source software: the web serves the app (`/` opens `/app`) and the user guides (`/docs`), with no front page, blog, pricing or legal pages. What Gomfeed does and where to download it are on gomfeed.com (`apps/site`, [the site guide](https://gomfeed.com/en/docs/developers/site)); anyone may create an account on a server.

## Users

The primary users are individuals and small household businesses in Vietnam who sell through Facebook, usually on a Windows laptop. Their job is to find people who are asking to buy, or asking for a service, in Facebook groups and feeds (also Threads, X, Reddit, Instagram, Bluesky), and to answer them from their own account before a competitor does.

Teams and enterprises come later. They may then want several members with roles and approval by more than one person. Whoever installs Gomfeed operates the hub as its system admin.

## Product Purpose

Gomfeed collects posts on a schedule from the social sources a workspace follows, labels each post with an LLM, and turns the posts that look like customers of the workspace's industry into leads. The LLM drafts a reply; a member edits and approves it; the reply is posted exactly once from that member's own account, inside a posting budget, and the replies it receives are tracked.

Success means a seller sees real potential customers from their own market quickly, and turns them into conversations without risking their account.

## Positioning

Two claims, in this order:

1. **See customers first, set up later.** A new user pastes a website or Facebook fanpage link (or describes what they sell). The system reads it, works out the industry, suggests sources and shows posts that may be customers. The user never configures an LLM, and installs the agent only when they need to post or read private groups.
2. **The login session never leaves the user's machine.** Private Facebook groups and logged-in feeds are read through the agent in the member's own Chrome profile; the hub never holds a social cookie or password. Replies are posted from the member's real account, after a person approves them, and a reply that may have been posted is never posted again.

## Operating Context

- Vietnamese first, English second. Times show in Asia/Ho_Chi_Minh.
- Onboarding is a desktop setup mode: link or description, industry and sources, run and see leads; then a checklist on the dashboard.
- Daily use: scan collected items, filter by topic, work the lead queue (claim, edit draft, approve or skip), watch outreach and replies.
- Approval can also happen on Telegram or Discord; Zalo only notifies (platform, score, link) and the lead is approved on the web. The web is where leads arrive first.
- The agent runs on the member's machine next to Chrome (macOS and Windows), enrolled with a one-time command.

## Capabilities and Constraints

- Workspaces with members and roles; every action on a page follows the permissions the hub returns.
- Sources and collected items; topics (subject labels) help members read and filter posts.
- One industry per workspace. Industries are never hardcoded: a shared catalog starts empty, the system suggests one from the user's description, site and posts, and the user confirms it.
- Leads, drafts, approval, outreach, reply tracking. Every workspace gets every feature, with no plan or quota.
- The system uses its own cloud LLM key; by default users are never asked for one (an operator can let workspaces add their own with `HUB_WORKSPACE_LLM=on`).
- Undecided: a hosted agent that keeps users' sessions for them, channels other than web/Telegram/Discord/Zalo for leads, a demo before sign-up.

## Brand Commitments

- Name: Gomfeed. Logo files: `public/brand/` (mark, small mark, lockup, dark lockup).
- Voice: short and verb first. Vietnamese is the source text, written in the product voice, never translated word for word from English.

## Evidence on Hand

None yet: no customers, testimonials, usage numbers, case studies, benchmarks or prices. Future work must not invent any of them.

## Product Principles

1. Value before setup: a user sees possible customers before installing anything or entering a key.
2. The user's account is sacred: sessions stay on their machine, and a double post costs more than a missed one.
3. A person approves every reply; the LLM drafts, it never speaks alone.
4. Vietnamese sellers on ordinary laptops are the bar, not power users.
5. One app, one set of controls: every screen uses the app-wide components and sizes; prototypes are only references.

## Accessibility & Inclusion

- Full Vietnamese diacritics everywhere; no text that breaks on long Vietnamese words.
- Inputs keep 16px text on mobile so iOS does not zoom on focus.
