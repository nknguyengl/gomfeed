# Connected services and accounts in the desktop app

When the Gomfeed app runs Gomfeed on your computer, its window has two tabs for what a server operator would otherwise set in `.env` or with the hub's commands: **Service keys**, the keys of outside services, under **Advanced** in the sidebar, and **Accounts**, who is an administrator and a new password for someone locked out. The **How to get a key** and **Guide** buttons in the window open the parts of this page.

## How keys are kept

- Keys stay on this computer, in `integrations.json` in the server's data folder ([agent-install.md](agent-install.md#gomfeed-on-this-computer-updates-backups-restore)), kept private like the server's other secrets. The window never shows a saved key again: it says **Set** or **Not set**, and offers **Replace** and **Remove**.
- The database backups do not hold them. After **Delete data…**, or on another computer, a restored backup brings back the accounts and their data but not these keys: enter them again. Only a `.gfbackup` file made with **Settings and security keys** carries them, and restoring it brings them back ([agent-install.md](agent-install.md#gomfeed-on-this-computer-updates-backups-restore)).
- **Save** first has Gomfeed check the new settings, without changing anything. A key in the wrong form is marked under its field and nothing is saved. Settings that pass are saved, and a running Gomfeed restarts with them, which stops it for a few seconds. If it does not start with them, the app puts the settings before back, starts it again and says so; the settings you typed stay in the window, the keys do not.
- Changes wait in the bar at the bottom of the window until **Save and restart** (**Save** while Gomfeed is stopped); **Discard changes** drops them.
- A setting left empty turns its service off, and the rest of Gomfeed goes on without it.
- **Fill in from an old settings file (.env)** reads a `.env` (from a Docker install, for example) and fills the fields with the variables of this page it holds, as unsaved changes: check them, then save. It names the variables it left out, never their values. Nothing is saved or written to a file by the import, and the window never writes keys out to a file.

## YouTube

Reads the comments under YouTube videos, for YouTube sources. Without a key, YouTube sources do not run; the other networks do.

1. Open the [Google Cloud console](https://console.cloud.google.com/) and create a project (or pick one).
2. In **APIs & Services → Library**, find **YouTube Data API v3** and enable it.
3. In **APIs & Services → Credentials**, choose **Create credentials → API key**. Restrict the key to the YouTube Data API v3.
4. Paste the key, which starts with `AIza`, into **Key** under YouTube and save.

Google gives a project 100 searches a day and 10,000 units for other calls; Gomfeed keeps within them ([hub-operations.md](hub-operations.md#forum-boards-and-youtube)). Google's policies ask whoever runs a YouTube source to publish a privacy policy naming the YouTube API Services; Gomfeed ships none, so write your own before you add a YouTube source.

## Mail

Sends the password reset mail of **Forgot password** and the invitations to a workspace, through [Resend](https://resend.com). Without it, Gomfeed sends no mail: an invitation is a link you send yourself, and a forgotten password is reset from the app ([below](#administrators-and-passwords)).

1. Create a Resend account. In **Domains**, add a domain you own (a sub-domain such as `mail.example.com` is enough) and add the DNS records it shows at your DNS provider.
2. Wait until Resend marks the domain **Verified**.
3. In **API Keys**, create a key with **Sending access**. It starts with `re_`.
4. Paste the key into **Key** under Mail, and fill **Sender** with an address on the verified domain, such as `Gomfeed <no-reply@mail.example.com>`. Both are needed: Save marks the one missing.

The mail's links use the address people open Gomfeed at: the public address while [sharing](agent-install.md#gomfeed-on-this-computer-updates-backups-restore) is on, otherwise this computer's own address, which only this computer opens.

## AI for the whole server

Sorts the posts collected, finds and scores leads, drafts comments and suggests an industry when a workspace is created, for every workspace. With **Provider** on **None**, none of this runs.

- **Ollama** runs models on your own computer. Install [Ollama](https://ollama.com), pull a model (`ollama pull <model>`), and set **AI service address** to `http://127.0.0.1:11434`. Ollama needs no key.
- **Anthropic**: create a key in the [Anthropic Console](https://console.anthropic.com/) under **API Keys** and paste it into **Key**. Anthropic takes no address.
- **OpenAI-compatible**: any service that speaks the OpenAI chat completions API, hosted or your own. Set **AI service address** to its base address, usually ending in `/v1`, and **Key** if it needs one.

**Check key** asks the provider with the settings in the window (the saved key when the field is left empty) whether it answers, without saving: a wrong key, an address Gomfeed cannot reach or is not allowed to call, no answer in time, or an error such as an unknown model each get their own sentence.

**Model that sorts posts** is required: every task without a model of its own uses it, so choose a small, cheap model there, since it runs on every post. Each task (finding leads, scoring leads, drafting comments, suggesting an industry) can take a model of its own; left empty, it uses the sorting model. You can give drafting comments and suggesting an industry, which run far less often, a stronger one. Choosing a model: [hub-operations.md](hub-operations.md#llm-provider).

Changing **Provider** to **None** and saving removes every setting of the AI, its key included.

## Reading websites (Firecrawl)

When a workspace is created, Gomfeed can read the business's website to suggest its industry. Without it, people describe their business in words instead of giving a link.

Create an account at [firecrawl.dev](https://firecrawl.dev), copy the API key from the dashboard (it starts with `fc-`) and paste it under Firecrawl. A workspace reads at most 20 links a day.

## Finding groups on Google (Serper)

Gomfeed looks for public Facebook groups of each industry once a week. With a [Serper](https://serper.dev) key, it searches Google's results first; without one, DuckDuckGo's and Bing's pages, which find fewer groups. It sends at most 120 searches a week, one Serper credit each.

Create an account at serper.dev, copy the API key from the dashboard and paste it under Serper.

## Administrators and passwords

The **Accounts** tab lists the accounts signed up on Gomfeed, with their workspaces, while Gomfeed runs. Before the first account exists, open Gomfeed and sign up.

**Administrators** open the system pages at `/admin` in Gomfeed: accounts, workspaces, industries and the server's activity. Tick **Administrator** next to the accounts you trust, at most 20, then **Save and restart** in the bar at the bottom; Gomfeed restarts for a few seconds. Untick one and save to take it away. While [sharing](agent-install.md#gomfeed-on-this-computer-updates-backups-restore) is on, `/admin` is reached through the public address too, protected by the administrator's sign-in only: choose administrators with strong passwords.

**Reset password** is for someone who cannot sign in, with or without mail. It asks first, then opens a page in this computer's browser where you set a new password for that account. The page works once, within 1 hour, and setting the password signs the account out everywhere. Give the new password to its owner, and nobody else. The link is not shown in the window or written to the logs; Gomfeed's audit records that a reset was issued for the account, without the link.
