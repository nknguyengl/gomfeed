# Gomfeed

Gomfeed is a self-hosted hub for small sales teams. It collects posts on a schedule from Facebook, Threads, Reddit, Bluesky, X, Instagram, TikTok, YouTube and forums, labels them with an LLM, finds the posts where someone is looking to buy, and turns those into leads the team can answer, with a drafted reply and a member's approval before anything is posted.

There is no hosted service: you run your own server, with your own model provider and your own accounts.

**Documentation:** [gomfeed.com/en/docs](https://gomfeed.com/en/docs) (English) · [gomfeed.com/docs](https://gomfeed.com/docs) (Tiếng Việt). The same guides are served at `/docs` on every Gomfeed server.

## Responsibility for compliance

Gomfeed collects posts, profile names and comments written by real people. **Whoever runs it is solely responsible for how it is used**: personal-data protection law (for example Vietnam's Law on Personal Data Protection and the EU GDPR), the terms of service of every platform and group it reads, and publishing their own privacy policy and terms of use. The software ships with none, nothing here is legal advice, and its authors accept no liability (sections 7 and 8 of the [license](LICENSE)). Details: [Run your own server](https://gomfeed.com/en/docs/self-host#compliance).

## Documentation

- [Using Gomfeed](https://gomfeed.com/en/docs): sources, leads, replies, the computer app, approvals and accounts.
- [Gomfeed on your computer](https://gomfeed.com/en/docs/desktop): running the whole server in the desktop app on macOS or Windows.
- [Run your own server](https://gomfeed.com/en/docs/self-host): Docker Compose, HTTPS, settings, mail, sign-in, the LLM provider, backups and upgrades.
- [For developers](https://gomfeed.com/en/docs/developers): how the repo fits together, development, the web app, the agent, releases and known gaps.

## Quick start with Docker Compose

```sh
cp .env.example .env    # then fill in every value it asks for, HUB_DOMAIN included
docker compose -f compose.yaml -f compose.proxy.yaml up --detach --wait
```

Then open `https://<your HUB_DOMAIN>/sign-up` in a browser and create the first account.

Every value, the start order, HTTPS options and upgrades: [Quick start](https://gomfeed.com/en/docs/self-host/quick-start).

## Development

Use Node 26 (`.nvmrc`), then `corepack enable && pnpm i`, and run `pnpm test`, `pnpm typecheck` and `pnpm build` from the repo root. Every command: [For developers](https://gomfeed.com/en/docs/developers).

## Support level

- The server runs in Docker. CI runs the workspace tests on macOS, Windows and Linux.
- The agent and the desktop app: macOS and Windows, tested by hand and in CI. Linux runs the agent from source, without a background service.

## License

Gomfeed is licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for the attribution notice that must accompany redistributions.
