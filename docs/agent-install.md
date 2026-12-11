# Installing the agent on a member's machine

The agent's command is `gomfeed`. It runs on macOS (arm64 and x64) and Windows (x64), installs per user without sudo or administrator rights, and bundles its own Node, the command host (with playwright-core) and the browser commands, so the machine needs only Google Chrome. On Linux there is no package: run the agent from the repo as described in the README's [Agent section](../README.md#agent-appsagent).

Each release is signed with the project's own ed25519 key, and the agent refuses files that do not match it (see [agent-release-signing.md](agent-release-signing.md)). The macOS binaries also carry an Apple signature; the Windows files have no Authenticode signature.

Releases are published on the [Releases page](https://github.com/nknguyengl/gomfeed/releases) of this repository and copied to `https://releases.gomfeed.com` when they are published. Everything below downloads from that release host unless `GOMFEED_DOWNLOAD_URL` names another one with the same layout (`<url>/latest/download/<file>` and `<url>/download/v<version>/<file>`), for example the Releases page of a fork that builds its own signed releases. The examples use `https://gomfeed.example.com` for your hub: replace it with the address you open Gomfeed at.

## Install the app

Members who do not use a terminal install the Gomfeed app. The web app's "Add a computer" page (`/w/<workspace>/agents/enroll`) offers it for the system the browser runs on, explains how to open it the first time, and keeps the command lines below under "Advanced". Its download buttons go to `/download/mac`, `/download/windows` and `/download/checksums`, which redirect to `Gomfeed-universal.dmg`, `Gomfeed-Setup-x64.exe` and `SHA256SUMS.txt` of the latest release (`GOMFEED_DOWNLOAD_URL` in the web server's environment names another release host, as for the scripts). The app can also be downloaded straight from the Releases page.

- **macOS 13 or later** (Apple silicon and Intel, one universal app): drag Gomfeed from the `.dmg` to Applications. Opened from the `.dmg` or from a copy macOS moved aside, it only asks to be dragged to Applications, because its start-at-login entry would point at a path gone after a reboot. The app is signed with the project's own certificate and not notarized, so the first open needs System Settings → Privacy & Security → Open Anyway and an administrator's password (on macOS 14 and older, right-click → Open also works).
- **Windows 10 and 11 (x64)**: the installer puts the app in `%LOCALAPPDATA%\Gomfeed` for this user, without administrator rights, and brings WebView2 when it is missing. It has no Authenticode signature: SmartScreen shows "Windows protected your PC" until the member clicks More info → Run anyway, and Smart App Control, when on, blocks it with no override.

On first open the app asks what the computer is for: running Gomfeed itself, or connecting to a Gomfeed that runs elsewhere. A computer that already has the agent is asked too, since the computer that runs Gomfeed can also read social networks for it: once Gomfeed runs, the window's "Collect on this computer" logs that agent in to it. The answer is kept in `role.json` in the app's settings folder (`~/Library/Application Support/com.gomfeed.desktop/` on macOS, `%APPDATA%\com.gomfeed.desktop\` on Windows), and the app offers no way to change it.

**Run Gomfeed on this computer** downloads the signed server payload of the app's own version ([agent-release-signing.md](agent-release-signing.md#the-server-payload)). A download cut off midway continues where it stopped on the next try. The app then sets up the database and starts the hub and the web app, telling each step in plain words. The first time Gomfeed is up, the browser opens its sign-up page, where you create your account and then your workspace. The window then shows whether the database, the server and the website run, the address on this computer, and how much data Gomfeed keeps there, with buttons to open Gomfeed and the logs. Each error is one sentence and one button: try again, or the logs. The tray shows the server's state and offers Gomfeed, the status window and the logs. Gomfeed runs while the app runs: quitting the app stops it. Two switches under **Storage and startup** on the **Status** tab change this, both on at first: **Open at login** starts the app, and Gomfeed with it, when you log in, and **Keep running when the window closes** leaves Gomfeed running in the menu bar (the system tray on Windows) after the window closes. With the second off, closing the window asks first, then quits the app and stops Gomfeed.

While Gomfeed runs, the window offers to **collect on this computer** too. Set up opens the same setup steps as on a member's computer, with a Back button to the server's window. Its login asks no address: the agent logs in to the Gomfeed on this computer at its loopback address (`http://127.0.0.1:<port>`, the address the window shows), so its traffic never leaves the computer. Sign in there with your own account, as a member would. An agent logged in to any other Gomfeed is logged in again to this one. If the web app ever has to move to another port because its own is taken, the agent's address no longer matches, and the setup window asks for that login again.

**Connect to an existing Gomfeed** shows a setup window that does what `gomfeed setup` does, one step at a time: it installs the agent by running its bundled copy of the install script for its own version (or uses the agent already there), logs this computer in through the browser, opens the agent's Chrome profile for the networks and watches until they are logged in, then runs the checks and starts the background agent. The login step asks for the Gomfeed address your admin gave you, for example `https://gomfeed.tail1234.ts.net`, and shows the address the agent used last. A bare host name gets `https://`. The address must be https, except `http://localhost` and `http://127.0.0.1` for a Gomfeed on the same computer. Before the browser opens, the app checks that a Gomfeed answers there (`/api/public-config`) and otherwise says so. Left empty, the agent uses the address built into its release, if it has one. The app then lives in the menu bar or tray: it shows whether the agent is running, paused or needs a login, and offers the profile's Chrome window, pause and resume, your Gomfeed hub, the setup window again and the logs. Quitting the app leaves the background agent running. The app starts at login.

On macOS the app shows in the Dock only while its window is open, whatever the computer is for; started at login it stays in the menu bar. Cmd+Q (shown as **Close Gomfeed** in the app menu) and Cmd+W do what the window's close button does; the app quits from its menu bar icon's menu. On a computer that runs Gomfeed, the macOS window has no title bar of its own: it moves by the strip above the sidebar or by the page's title.

The app speaks the computer's language: Vietnamese when the system language is Vietnamese, English otherwise. On a computer that runs Gomfeed, **Language** at the foot of the window's sidebar switches between **System**, **Tiếng Việt** and **English** at once, in the window, the menu bar or tray menu and the macOS app menu. The choice is kept with the app's other choices in `prefs.json` in its settings folder (`~/Library/Application Support/com.gomfeed.desktop/` on macOS, `%APPDATA%\com.gomfeed.desktop\` on Windows), and the setup window follows it too. It does not change the language of the Gomfeed web app, which has its own.

The app never replaces the agent's own updates: the agent keeps updating itself ([Updates and rollback](#updates-and-rollback)). Removing the app (drag it to the Trash, or Apps → Installed apps on Windows) leaves the agent; remove the agent as in [Uninstall](#uninstall).

### Update the app

The app updates itself from the first release that carries its updater; a version before that installs the new one by hand once, as a new download. It looks for a newer stable version 10 minutes after it starts and then once a day, at `latest/download/desktop-update.json` on the release host (`GOMFEED_DOWNLOAD_URL` replaces the host, which must be https), and only tells you: nothing is downloaded until you click. Pre-releases are never offered.

- **On a computer that runs Gomfeed**, the **Updates** tab gets an **App** card above the server's: the app's version, when it last looked, **Check for updates**, and a newer version with its date, and its notes when the release has any. The tray gets **Update Gomfeed to <version>**, which opens that tab. **Update and reopen** is off while Gomfeed is starting or busy with an update, a backup or a restore; otherwise it downloads with a progress bar, stops Gomfeed, installs and opens the app again, which starts Gomfeed again. If the install fails, the app keeps the version in use and starts Gomfeed again if it was running. On Windows the app hands over to the installer and exits: if the installer itself fails after that, Gomfeed stays stopped until the app is opened again.
- **On a member's computer**, the foot of the setup window shows one line, **A new Gomfeed is available (<version>)**, with **Update**, and the tray shows the same item; either one downloads, installs and reopens the app. The background agent keeps running throughout.

The app installs only a file signed with the project's updater key for exactly the version announced ([agent-release-signing.md](agent-release-signing.md#app-updates)); anything else is refused and the app keeps running the version it has. On macOS the new app replaces the one in Applications, and macOS asks for an administrator's password only when the app cannot replace itself. On Windows the installer runs with a progress window and no questions, for this user only. Errors read like the rest of the app: a plain sentence, with the code under **Details**. A failed check in the background shows nothing; **Check for updates** says what went wrong.

## Install from the command line

Run the install script, then `gomfeed setup` ([Set up](#set-up)).

```sh
curl -fsSL https://gomfeed.example.com/install.sh | sh    # macOS
```

```powershell
irm https://gomfeed.example.com/install.ps1 | iex         # Windows PowerShell
```

Your hub's web app serves both scripts from [`packaging/install/`](../packaging/install/), and the Agents page shows these commands with your hub's address. Without a hub at hand, download `install.sh` or `install.ps1` from the repository and run it the same way. The comment at the top of each script is the reference for what it does. In short:

- It downloads the archive for this machine and `SHA256SUMS.txt` from the release host (or `GOMFEED_DOWNLOAD_URL`), and refuses an archive whose SHA-256 does not match.
- It unpacks the archive into the install root ([Where things are](#where-things-are)) and puts `gomfeed` on the PATH: a link in `~/.local/bin` on macOS, with a line marked `# Added by Gomfeed installer` in each of `~/.zshrc`, `~/.bash_profile` and `~/.profile` that exists (only `~/.zshrc` when none does) when that folder is not on the PATH yet; the install root itself in the user PATH on Windows. Open a new terminal afterwards.
- Run again, it upgrades in place. A running background agent finishes its current job, stops, and is started again on the new version; if the swap fails, it is started again on the version left in place.

Environment variables the scripts read:

| Variable | Effect |
|---|---|
| `GOMFEED_VERSION` | install this version instead of the latest release |
| `GOMFEED_DOWNLOAD_URL` | where the releases are, default `https://releases.gomfeed.com` |
| `GOMFEED_BIN_DIR` | macOS only: where to link `gomfeed`, default `~/.local/bin` |

For example `curl -fsSL https://gomfeed.example.com/install.sh | GOMFEED_VERSION=<version> sh`, or `curl -fsSL https://gomfeed.example.com/install.sh | GOMFEED_DOWNLOAD_URL=https://github.com/<owner>/<fork>/releases sh` for a fork's releases. A fork's releases must be signed with a key its own builds pin: the archives carry their own launcher, which trusts only the keys built into it.

### Check a download by hand

The scripts check the SHA-256 for you. To check an archive yourself, download it from the [Releases page](https://github.com/nknguyengl/gomfeed/releases) with `SHA256SUMS.txt`. The archives are `gomfeed-<version>-darwin-arm64.tar.gz` (Apple silicon), `gomfeed-<version>-darwin-x64.tar.gz` (Intel) and `gomfeed-<version>-win32-x64.zip`.

- `shasum -a 256 -c SHA256SUMS.txt --ignore-missing` on macOS; on Windows compare `Get-FileHash <file>` with its line in `SHA256SUMS.txt`.
- `gh attestation verify <file> --repo nknguyengl/gomfeed --signer-workflow nknguyengl/gomfeed/.github/workflows/release-agent.yml --source-ref refs/tags/v<version>` proves the file was built by this repository's release workflow from the release tag. Leave out `--signer-workflow` or `--source-ref` and a test build also passes. Releases from before this repository existed carry attestations of the project's earlier agent repository and do not pass this check.

A name ending in `-test` comes from a test run of the release workflow. It trusts only that run's throwaway key, so it never accepts a real release. Use it only to try the install.

## Set up

```sh
gomfeed setup
```

It runs four steps and says what each one did:

1. **Login.** It opens the browser on your hub's approval page. Sign in, pick the workspace and approve this computer; you need the right to manage agents in that workspace. The browser returns a one-time code to the terminal on `127.0.0.1`, which the agent exchanges, with a secret only this run knows (PKCE), for its own credentials. The approval page waits 5 minutes. If no browser opens, the terminal prints the address to open by hand. A machine that is already logged in skips this step; `--force` logs it in again.
2. **Chrome profile.** It opens the Chrome window of the agent's first profile. Log in there to the networks ([Log in once per profile](#log-in-once-per-profile)), then press Enter in the terminal.
3. **Checks.** It runs `gomfeed doctor`. If a check fails, it stops here and starts nothing: fix it and run `gomfeed setup` again.
4. **Daemon.** It starts the background agent ([Background agent](#background-agent)). The first start also turns on its start at login.

Options, shared with `gomfeed login`:

- `--url <url>`: the address you open Gomfeed at. Without it the agent uses `GOMFEED_URL` if set, else the address built into the release.
- `--profile <name>`, repeatable: the agent profiles this machine runs, default `Default`. The agent keeps a separate Chrome profile for each. `setup` opens only the first; run `gomfeed profile open <name>` for the others.
- `--token`: log in with an enrollment token instead of the browser ([below](#machines-without-a-browser)).
- `--force`: replace this machine's current login. The old agent stays listed in the workspace until it is revoked on the Agents page.

`gomfeed login` does only the first step. `gomfeed auth status` shows the login, and `gomfeed auth logout` removes it: it first stops the background agent after its current job and removes its service, and keeps the journal, logs and Chrome profiles.

### Machines without a browser

Browser login works on macOS and Windows. On Linux, or on a machine where nobody can approve in a browser, an admin copies a one-time `enr_` token in the web app: Agents, **Add a computer**, then the **Advanced: a server without a screen (for technical users)** fold and **Create code** (the page calls the token a sign-up code). The token expires after an hour. Then:

```sh
gomfeed login --url <url> --token
```

It asks for the token at a prompt, so the token does not end up in the shell history. `gomfeed setup --token` does the same inside setup.

## Log in once per profile

The agent keeps a separate Chrome profile for each agent profile, in `browsers/<profile>` ([Where things are](#where-things-are)). It never uses your own Chrome profiles, and it adds no extension.

1. Run `gomfeed profile open <name>`. A Chrome window opens on Facebook, with the agent's profile.
2. In that window, log in to each network the profile collects from: Facebook, Instagram, Threads, X, Reddit and TikTok, as needed. TikTok is only read, never posted to: the agent searches a keyword with the account logged in there and reads the comments under the recent videos. Some networks ask for a check (a code or a confirmation) on the first login from a new profile.
3. Close the window or leave it open. A job reuses an open window and leaves it open; otherwise it opens Chrome and closes it when done.
4. With the window open, run `gomfeed doctor`. The `profile <name> login` check lists the networks the profile is logged in to. With the window closed it cannot tell, and says so.

A profile nobody has logged in to yet reports `NEED_LOGIN` for its jobs, and `gomfeed doctor` shows the `gomfeed profile open` hint. A job that reports `BUSY` found another job using the same profile at that moment.

## Background agent

The daemon is a LaunchAgent (`com.gomfeed.agent`) on macOS and a Scheduled Task (`GomfeedAgent`) on Windows, both running as the member. It needs a login first.

- `gomfeed daemon start`, `stop`, `restart`: `stop` and `restart` let the running agent finish its current job first. `start` keeps the start-at-login setting; the very first start turns it on.
- `gomfeed daemon status`: whether it runs, whether it starts at login, the version and where the logs are.
- `gomfeed daemon logs`: the last 100 lines of the service logs; `--lines <n>` for more or fewer, `-f` to follow.
- `gomfeed daemon autostart enable|disable|status`: start at login, or only with `gomfeed daemon start`.
- `gomfeed daemon remove`: stop it and remove the service.
- `gomfeed daemon start --foreground`: run the agent in this terminal instead. This is the only way on Linux, which has no service.

On Windows the daemon refuses to start while `GOMFEED_AGENT_HOME` is set, because the task cannot pass it on.

## Where things are

| | macOS | Windows |
|---|---|---|
| Install root (launcher, `gomfeed`, the installed version) | `~/Library/Application Support/gomfeed-agent/app/` | `%LOCALAPPDATA%\gomfeed-agent\app\` |
| `gomfeed` command | `~/.local/bin/gomfeed`, a link into the install root | the install root, on the user PATH |
| Data: login, journal, logs | `~/Library/Application Support/gomfeed-agent/` | `%APPDATA%\gomfeed-agent\` |
| Downloaded updates and the agent's Chrome profiles | `updates/` and `browsers/` in the data directory | `updates\` and `browsers\` in `%LOCALAPPDATA%\gomfeed-agent\` (not roaming: one version is large) |
| Service logs | `logs/service.out.log` and `logs/service.err.log` in the data directory | same, under `%APPDATA%` |

`GOMFEED_AGENT_HOME` moves the data, updates and the agent's Chrome profiles into one directory ([`apps/agent/src/paths.ts`](../apps/agent/src/paths.ts) owns these rules). It does not move the install root.

## Updates and rollback

**When the agent updates itself.** Only when its version is below the hub's `HUB_MIN_AGENT_VERSION`. The hub sends such an agent no jobs, so nothing is interrupted. The agent then fetches the signed release index from the release URL built into the package (a plain https host, `https://releases.gomfeed.com/` for this project's releases, filled when a release is published, [deploy/agent-releases/README.md](../deploy/agent-releases/README.md)). It downloads the newest version only if that version is at least the hub's minimum, and verifies it completely. Then it exits so the launcher can switch to it. If there is nothing usable yet, it waits and checks again later. The hub admin decides when agents move by raising `HUB_MIN_AGENT_VERSION` ([hub-operations.md](hub-operations.md#rolling-out-a-new-agent-version)).

**Updating now.** `gomfeed update` downloads and verifies the newest release the same way, without waiting for the hub, and restarts a running daemon into it. Running the install script again also upgrades ([Install from the command line](#install-from-the-command-line)).

Self-update is off in a build without a release URL. `gomfeed doctor` then shows `self-update` as a warning, and installing again is the only way to upgrade. A build without a pinned release key does not run at all ([Troubleshooting](#troubleshooting)).

**Versions only go up.** The agent never accepts an older version from the index. The launcher never runs a version older than the one in the install root. A bad release is fixed by publishing a higher version. Lowering `HUB_MIN_AGENT_VERSION` does not bring an agent back down.

**Rollback.** The launcher starts the agent and checks the whole version folder against its signed manifest before every start. If a new version crashes 3 times within 2 minutes of starting, or fails its own integrity check, the launcher marks it bad and goes back to the previous version, or to the install root's version. The agent never downloads a version marked bad again; it waits for a newer one.

To see why a rollback happened:

- `gomfeed doctor`: the `self-update` line shows `rolled back from <a> to <b> at <time> (<reason>)` until the hub has been told, and lists the versions marked bad;
- on the hub, the workspace audit log gets an `agent.update_rolled_back` entry with the failed version and the reason;
- `updates/launcher-state.json` (location in the table above) keeps the last rollback;
- `gomfeed daemon logs`: launcher lines start with `[launcher]`.

**What the signatures protect, and what they do not.** The agent runs as the member, and everything it runs from is in the member's own folders: the install root and the update area. Another program running as the same user can change those files, including the install root's version, so the installed version is no longer a rollback floor such a program cannot lower. It could also change files between the launcher's check and Node loading them. The signature check of the whole version before every start still applies: a changed, added or removed file stops that version. Such a program could already read the agent's credentials and the Chrome profiles, so this adds little risk.

## Gomfeed on this computer: updates, backups, restore

When the desktop app runs Gomfeed itself, everything it keeps is in one data folder: `~/Library/Application Support/com.gomfeed.desktop/server/` on macOS, `C:\ProgramData\GomFeed\<your account's SID>\` on Windows. The Windows folder has a plain path because Postgres and its tools fail on folders with accented letters; it is readable by your account and the system only. The window has six tabs: **Status**, **Accounts**, **Updates**, **Backups**, **Sharing**, and **Service keys** (the keys of outside services) under **Advanced** in the sidebar. Technical parts of the other tabs start folded: on **Status**, **Gomfeed's parts (advanced)** and **Technical details (for support)**, the recent log lines, which are read only while that card is open; on **Backups**, **Move data from a Docker install (advanced)**. An error shows a plain sentence first; **Details** unfolds its code and raw message, and **Copy error details** copies them with the app version, the system and the time, to send to whoever supports you. **Open the error logs** on the **Status** tab and in the tray opens the log folder.

**Updates.** Server releases are tagged `server-v<version>` and carry a signed index, checked like the agent's. The app reads them from the release host `https://releases.gomfeed.com`, never from GitHub ([agent-release-signing.md](agent-release-signing.md#the-server-payload)). The **Updates** tab shows the version in use, **Check for updates**, and a newer version with its notes, shown as plain text. Nothing is installed without you by default: **Download and install** downloads it, then **Restart and update** installs it now, or **When I quit the app** installs it at the next start instead; **Later** hides it until the app is opened again. **Update options** decide what the app does by itself: **Check automatically** (on) looks 10 minutes after the app starts and then once a day; **Download new versions** (off) downloads without installing; **Install when idle** (off) installs a downloaded version while nobody uses Gomfeed. **Update type** is **Stable**, or **Test** for pre-releases ([agent-release-signing.md](agent-release-signing.md#the-server-payload)); changing it looks again at once. **Installed on this computer** lists the versions installed before and when. A release that needs a newer app (`minAppVersion` in its index) is not installed; the tab asks to update the app first, and the app moves to the release it was built for meanwhile if that one is newer than the version in use. An update always dumps the database first, stops Gomfeed, switches to the new version and starts it, which runs its migrations. If any step fails, the app restores the dump, starts the version before again and says so in the window; it does not try that version again on its own. A power cut or a killed app during an update is finished on the next start: the app finds the update half done (`maintenance.json` in the data folder) and puts the version before and its data back. If that file cannot be read, Gomfeed does not start and says so, rather than guess. A server never runs on a database that a newer server migrated: its `prestart` refuses, so a backup taken under a newer version cannot be restored under an older one. Only a Postgres of the same major version is accepted; a release with another major is refused.

**Backups.** The **Backups** tab lists the backups with their kind: **Automatic**, **Before update** (taken by the app before an update or a restore) and **Manual** (**Back up now**). Under **Automatic backup** you choose how often (every day, or one day a week), the time (02:00 at first) and how many automatic backups to keep (14 at first); older automatic ones are deleted, the other kinds never. A backup runs while Gomfeed runs; one missed while the computer was off is taken at the next chance, and a failed one is tried again an hour later. Backups go to `backups/` in the data folder (`hub backup`). **Also copy to** adds a second place, for example an external disk or a synced folder: each backup is also written there as one `.gfbackup` file. The copy is made after the dump, so a folder with accented letters works on Windows too. When the disk has less than 2 GB plus twice the last dump free, the app takes no new backup and no update and shows a warning, so Postgres does not run out of room.

**`.gfbackup` files.** A `.gfbackup` holds the database dump and a description (when, which server version). With **Settings and security keys** ticked, it also holds this server's configuration: the keys of the **Service keys** tab, the encryption key of the stored secrets and the sign-in secret, never the Postgres password. Such a file opens all of Gomfeed's secrets, so protect it. A password encrypts the whole file (age, scrypt). The password is asked when you make the file, by **Back up now** or **Export…** on a backup, and is never stored, so the scheduled copies have none: the folder's copies hold the configuration only when you tick it, unencrypted, and you keep that folder safe. Without a copy folder, **Back up now** takes a plain dump; **Export…** writes any backup as a `.gfbackup` to a folder you pick. A forgotten password cannot be recovered.

**Restore.** **Restore** next to a backup, or **Restore from a file…** for a `.gfbackup` or a `.dump` from elsewhere, asks first (and for the file's password if it has one), then stops Gomfeed, dumps the current data (the dump shows in the list, so a restore can be undone), replaces the database with the backup, runs the migrations of the running version and starts again. A file that holds the configuration replaces this computer's keys too; this computer's own are kept beside the dump taken before, so restoring that dump brings them back. If the restore fails, the data from before is put back. If the restored data holds secrets this computer's key cannot read, the restore is kept and the window says so: enter those keys again, or restore the dump from before.

**Backups and keys.** Stored secrets (bot tokens, API keys) are encrypted with a key kept in `secrets.json` in the data folder. Dumps never hold it, so a stolen dump reveals none of them ([hub-backup-restore.md](hub-backup-restore.md)); only a `.gfbackup` with **Settings and security keys** does. A restore on the same data folder reads them as before. After **Delete data…**, or on another computer, a restored dump brings everything back except those secrets, which you enter again; a `.gfbackup` with the configuration brings them too.

**Delete everything.** **Delete data…**, in the danger zone at the bottom of the **Backups** tab, asks you to type `gomfeed`, then stops Gomfeed and removes the data folder: the database, the backups in it, the logs and the keys. A delete cut half way (the app killed, a file held by another program) is finished by the next start. Backups in the copy folder are kept. The app then asks again whether this computer runs Gomfeed or connects to one.

**Uninstalling the app keeps the data.** Moving the app to the Trash on macOS, or removing it in Windows' Apps settings, leaves the data folder as it is, so installing the app again finds Gomfeed with your accounts. The Windows uninstaller's "Delete the application data" box removes only the app's own settings, not this folder.

**Connected services and accounts.** The **Service keys** tab, under **Advanced**, holds the keys of the services Gomfeed uses (YouTube, mail, the AI for the whole server, Firecrawl and Serper), and **Accounts** chooses the administrators and resets a forgotten password, with no `.env` to edit and no command to type ([desktop-server-integrations.md](desktop-server-integrations.md)).

**Moving from a Docker install.** **Move data from a Docker install (advanced)**, folded at the bottom of the **Backups** tab, takes a Gomfeed that ran with docker compose: the dump of its database, its `.env` and, when that `.env` names a key file (`HUB_KEK_FILE`), that file ([hub-backup-restore.md](hub-backup-restore.md#moving-to-the-desktop-app)). The app backs up its own data first, then replaces the database and takes the old encryption key and sign-in secret, so the stored secrets read and sign-ins stay valid; the `.env`'s service keys and administrators replace this computer's. A dump from a newer server is refused until the app's server is updated.

**On the local network.** **Let other computers on the network in**, on the **Status** tab, is off at first. Turned on, the web app listens on this computer's network address as well, shown beside the switch, and other computers on the same Wi-Fi or wired network open Gomfeed there and sign in as usual; the hub itself stays reachable from this computer only. Turning it on or off restarts the web app. The address is plain `http`, so use it only on a network you trust; for anywhere else, use sharing below.

**Use it from other devices.** **Turn sharing on** in the window gives Gomfeed a public `https://gomfeed.<tailnet>.ts.net` address through [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), so phones and other computers open it without installing anything. This computer needs nothing installed either: Gomfeed carries its own Tailscale connection (`gomfeed-tunnel`, next to the app), which joins your tailnet as a computer of its own named `gomfeed`, apart from any Tailscale app on this computer. You need a Tailscale account; the window walks through each step and opens the page it needs:

1. The first time, sign in to Tailscale in the page that opens in your browser.
2. If your tailnet approves new computers by hand, approve `gomfeed` on [Tailscale's machines page](https://login.tailscale.com/admin/machines); the window has a button for it.
3. If the tailnet does not allow Funnel yet, a tailnet Owner or Admin allows HTTPS and Funnel on a Tailscale page that opens by itself. A tailnet member who is neither cannot, and the window says so.

The app waits up to 15 minutes for these steps. Later starts need none of them. Before you turn sharing on:

- The address is public. Anyone who has it can open the sign-in page and create their own account and workspace, as with any Gomfeed open to sign-ups.
- The address can be found, not only shared: its certificate goes into public certificate logs, which cannot be removed, and scanners read them. In a test, scanners called a new address within two minutes. Turn sharing on only while you need it.
- Each time sharing is turned on or off, Gomfeed restarts its server and everyone signs in again, because sign-ins belong to one address. The agent on this computer keeps working; a new agent login opens its approval page at the public address.
- Sharing stops when the `gomfeed` computer's Tailscale key expires, 180 days after its sign-in unless the tailnet sets another length. The window warns 14 days before; on the machines page, turn key expiry off for `gomfeed`, or sign out and in again.
- Gomfeed sends no logs to Tailscale: its connection runs with Tailscale's logging off.

**The address's name.** The name is `gomfeed` unless your tailnet already has a computer by that name, such as the one an earlier sign-in left behind: then Tailscale names the new one `gomfeed-1`, and the address follows. The window always shows the address in use. To get `gomfeed` back, remove the old computer on the machines page, then **Sign out of Tailscale** in the window and turn sharing on again.

**Signing out.** **Sign out of Tailscale** in the window turns sharing off, logs the `gomfeed` computer out and forgets its sign-in on this computer; the next turning on signs in again, to whichever account you pick. The computer stays on the machines page until you remove it. Sign out before you move Gomfeed's data to another computer (Migration Assistant, a Time Machine restore, a copied folder), so two computers never use the same Tailscale key; sign in again on the new one. Deleting the server's data signs out too.

The address answers only while Gomfeed runs: stopping the server or quitting the app takes it down, and so does the app ending any other way, because the connection ends with it. The next start puts it back. The app checks the connection every minute and starts it again after the computer wakes or changes networks. When that fails twice in a row, the window and the tray say sharing stopped and **Try again** turns it back on. Devices that run Tailscale reach the address over the tailnet instead of the internet. On Windows, the firewall may ask whether `gomfeed-tunnel` may use the network; without it, visitors still reach the address, through Tailscale's relays, which are slower.

Release checks run [`packaging/server/check-desktop-update.sh`](../packaging/server/check-desktop-update.sh) on macOS and Windows: from one release it makes a newer one with a migration and a broken one, then checks an update that keeps every row, a failed update that puts the version and data before back, a restore from a folder with accented letters, and an app killed while the new version migrates.

## Uninstall

- macOS: `curl -fsSL https://gomfeed.example.com/install.sh | sh -s -- --uninstall`.
- Windows: `$env:GOMFEED_UNINSTALL=1; irm https://gomfeed.example.com/install.ps1 | iex`, or download `install.ps1` and run `powershell -ExecutionPolicy Bypass -File install.ps1 -Uninstall`.

The scripts remove the background service (after the current job), the install root and the PATH entry they added. Both keep the login, journal, logs, Chrome profiles and downloaded updates and print where; delete those folders yourself ([Where things are](#where-things-are)) to remove everything.

Revoke the agent on the hub as well (**Agents**), so its accounts are unassigned.

## Commands

`gomfeed --help` lists them with their options ([`apps/agent/src/main.ts`](../apps/agent/src/main.ts)).

| Command | What it is for |
|---|---|
| `gomfeed setup` | log in, log the profile in to the networks, check, start the daemon |
| `gomfeed login`, `gomfeed auth status\|logout` | this machine's login |
| `gomfeed daemon ...` | the background agent, its logs and its start at login |
| `gomfeed profile open <name>` | the profile's Chrome window, to log in to the networks |
| `gomfeed profile status [<name>]` | which networks the profiles' open Chrome windows are logged in to |
| `gomfeed writes on\|off\|status` | posting hub-approved comments from this machine, off by default |
| `gomfeed doctor` | check the hub, the login, Chrome, the profiles' logins and the install |
| `gomfeed status` | this agent's login and state |
| `gomfeed update` | install the newest signed release now |
| `gomfeed --version` | the running version |

A packaged agent's `gomfeed doctor` adds two checks at the top: `install` (which version runs, from where, and whether every file matches the signed manifest) and `self-update` (whether the agent can update itself, versions it skips, and the last rollback).

## Troubleshooting

- The daemon stops right away and its log says `no pinned release key: this build cannot run`: the build was made without a release key. Install a signed build ([agent-release-signing.md](agent-release-signing.md)).
- The launcher starts Node without `NODE_OPTIONS`, `NODE_PATH` and `NODE_REPL_EXTERNAL_MODULE`, because they could load code the manifest does not cover. Setting them has no effect on the daemon. `NODE_EXTRA_CA_CERTS` is kept, for proxies with their own certificate authority.
- `gomfeed` is not found right after installing: open a new terminal, so it reads the PATH the script set.
- Chrome is not in the usual place: set `GOMFEED_CHROME_PATH`.

## Not verified yet

- The Windows install script, launcher and daemon have never run on a real Windows machine. `install.ps1` is checked by PSScriptAnalyzer and its tests run on Windows CI; the release workflow's Windows smoke job runs the archive and the launcher on a runner and passes. Whether SmartScreen or Defender warns about the unsigned files after `irm | iex` is unknown.
- v0.1.3 is the first release that carries the desktop app. Its Windows installer was installed and removed again on a CI runner; beyond that, the app has not run on a clean machine of any kind: the live matrix of the plan that added it (macOS 14, 15 and 26, Windows 10 and 11, Smart App Control, a machine without WebView2) is still to run. Until that run, the web guide shows drawn stand-ins of the unblock screens in `apps/web/public/agents/`; its screenshots replace them under the same file names.
- Nobody has timed a full install and setup on a clean machine.
- The app's own update has not run on a real machine yet: the first release with the updater installs by hand, and the release after it is the first real self-update ([Update the app](#update-the-app)). The Windows path (the installer run with `/P /UPDATE`) has not run outside the plugin's own tests.
- Sharing through `gomfeed-tunnel` has run only on macOS. On Windows it is built and its tests run on CI, but no real Windows machine has turned sharing on, so the firewall prompt and the relay path are expected, not seen.
