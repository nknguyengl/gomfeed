# Signing and releasing the agent

How agent releases are signed, where the key lives, and how to run the release workflow. Installing a release on a member's machine is in [agent-install.md](agent-install.md).

## Why a project key

The macOS binaries and packages get Apple signatures in the release workflow ([below](#apple-signing-for-macos)), and the Windows files have no Authenticode signature yet. Neither is what agents rely on. Every release carries a manifest of its files' SHA-256 hashes, and the index of releases is signed too. Both are signed with the project's ed25519 key. The public half is pinned in the build. The launcher checks a version's whole folder against its manifest before every start. The agent checks the index and every download before it uses them. A file that was changed, added or removed stops that version from running.

**A packaged build with no pinned key refuses to start.** The service's launcher stops at once with exit code 78 and logs `no pinned release key: this build cannot run, see apps/agent/release/manifest-public-keys.txt`. `launcher verify` in the install directory exits 1, and `gomfeed doctor` reports `this build pins no release public key`. There is no mode that runs on file hashes alone. Only the release workflow's test mode pins a key for you, a throwaway one; that is why those builds carry a `-test` suffix.

**The install root is the member's own folder.** gomfeed installs per user, so the install root is as writable by the member's other programs as the update area. Its version is therefore no longer a rollback floor that another process of the same user cannot lower. The signature check of every version before each start still applies, so such a process can make the agent run an older signed release, but nothing unsigned ([agent-install.md](agent-install.md#updates-and-rollback)).

## Create the key

On a trusted machine, offline if you can:

```sh
node apps/agent/scripts/release-manifest.ts keygen --out <file>
```

It writes the private key to `<file>` (PKCS#8 PEM, mode 0600) and refuses to overwrite an existing file. It prints the public key, 64 hex characters, on stdout.

## Where the private key lives

The maintainer keeps the private key in two places only:

- their own secret store (a password manager or an encrypted drive), as the copy to recover from;
- the GitHub Actions secret **`AGENT_MANIFEST_SIGNING_KEY`** of the environment **`release`** in this repository, holding the whole PEM text, for example `gh secret set AGENT_MANIFEST_SIGNING_KEY --env release < <file>`.

Then delete `<file>`. The key is never in the repository, in `.env`, or on a hub. A fork that publishes its own releases makes its own key and pins its public half instead.

The current key was made on 2026-11-28; its public half is the one line in [`manifest-public-keys.txt`](../apps/agent/release/manifest-public-keys.txt).

## Pin the public key

Add the printed public key as a line in [`apps/agent/release/manifest-public-keys.txt`](../apps/agent/release/manifest-public-keys.txt) and commit it. The file's header comment gives the format. Both the agent bundle and the launcher read this file at build time. The launcher build fails on a malformed line or on more than two keys. Release mode needs at least one key here, and the signing secret must match one of them: if it does not, the run fails at verification.

## Rotate the key

The file accepts two keys, so agents in the field never see a release they cannot verify:

1. Create the new key and pin it **next to** the old one.
2. Release a version still signed with the old key, and let it reach every agent (raise `HUB_MIN_AGENT_VERSION` to it). Builds from now on trust both keys.
3. Replace the secret with the new private key and remove the old public key from the file. Releases from now on are signed with the new key.

An agent that never received the version from step 2 cannot verify releases after step 3. It must be installed again (`install.sh` or `install.ps1`).

If the private key leaks, rotate the same way, and treat every release signed after the leak as untrusted.

## Run the workflow

[`.github/workflows/release-agent.yml`](../.github/workflows/release-agent.yml) builds gomfeed for macOS (arm64, x64) and Windows (x64): the signed self-update archives and index, the per-user install archives `gomfeed-<version>-<platform>.tar.gz` (macOS) and `.zip` (Windows), and the desktop app ([below](#the-desktop-app)). It then unpacks each install archive on a runner without admin rights, runs `gomfeed --version`, `launcher verify` and `gomfeed doctor`, and checks that a modified file is refused. The comment at the top of the file is the reference for its modes.

**Test mode**: a manual run from a branch (**Actions → release-agent → Run workflow**). A manual run is always test mode and is refused on a tag ref. It generates a throwaway key for the run and needs no secret or approval. Every artifact name ends in `-test`. It never gets a release URL: in a public repository anyone signed in to GitHub can download the run's throwaway key, so a test build must never be able to update itself. Use it to check the pipeline and to try the archives.

**Release mode**: a pushed tag `v<version>`. The run fails if no key is pinned.

- The version comes from [`apps/agent/package.json`](../apps/agent/package.json). The tag must match it, and it must be higher than every other `v*` tag.
- Signing, the Apple signing jobs and publishing run in the environment **`release`**, which holds `AGENT_MANIFEST_SIGNING_KEY`. Give it the maintainer as required reviewer and allow only protected `v*` tags to deploy to it, so a release run waits for approval.
- The release URL, the address agents fetch their updates from, is the repository variable `AGENT_RELEASE_BASE_URL` ([Release URL](#release-url)). Without it the run warns, and agents from that build update only through a new install.
- The address `gomfeed login` and `gomfeed setup` use when `--url` is not given is the repository variable `GOMFEED_DEFAULT_URL` (for example `https://gomfeed.example.com`), built into the bundle. Without it the member passes `--url` (or sets `GOMFEED_URL`); the Agents page always shows the command with `--url`.
- An `attest` job attests every install archive, update archive, index, the JS bundle, the `launcher` and `gomfeed` binaries and the desktop installers with `actions/attest-build-provenance`, in both modes, and writes `SHA256SUMS.txt`. It is the only job with `id-token` and `attestations` permissions.

**Publishing** creates a **draft** GitHub Release of this repository, tagged `v<version>`, with the install archives, the desktop app, `SHA256SUMS.txt` and the self-update files (`index.json`, `index.json.sig`, `agent-<version>-<platform>.tar.gz`). It runs only in release mode, only after approval in `release`, and is the only job with `contents: write`. Check the draft, then publish it by hand. Publishing starts [`publish-r2.yml`](../.github/workflows/publish-r2.yml), which copies the release to the release host `https://releases.gomfeed.com` ([deploy/agent-releases/README.md](../deploy/agent-releases/README.md#the-projects-release-host)). The install scripts, the web's download buttons and the agents' self-update read it there, so they serve the new version from then on.

### Release URL

Agents cannot update straight from GitHub Releases: the agent fetches with redirects refused, and GitHub's download links redirect; its index also names archives under a `<version>/` folder. The release URL is therefore a plain https static host that serves:

```text
index.json                                    the newest version, cached briefly
index.json.sig                                its ed25519 signature
<version>/agent-<version>-<platform>.tar.gz   one per platform, never changed once published
```

This project's release URL is `https://releases.gomfeed.com/`, the value of `AGENT_RELEASE_BASE_URL`. It is built into the binaries, so every agent from that build asks that exact address for as long as it runs that build: never use a temporary address such as a tunnel. Two ways to serve it are described in [deploy/agent-releases/README.md](../deploy/agent-releases/README.md): an S3-compatible bucket (or any rclone remote) filled by [`packaging/agent/publish-release.sh`](../packaging/agent/publish-release.sh), or the hub itself at `https://<HUB_DOMAIN>/agent-releases/` ([hub-operations.md](hub-operations.md#agent-releases-agent-releases)).

**After publishing the draft**:

1. `publish-r2.yml` publishes the self-update files to the release URL with `publish-release.sh`: it verifies the release, uploads the version folder, then the signature and the index, and never deletes anything. Check that its run is green. For a release URL of your own, or when Actions cannot run, download the `release-source` artifact of the run (`index.json`, `index.json.sig` and the `<version>/` folder) and publish it yourself: with `publish-release.sh` (`--dry-run` first, then for real), or by copying the folder into the hub's `HUB_AGENT_RELEASES_DIR`.
2. Then raise `HUB_MIN_AGENT_VERSION` ([hub-operations.md](hub-operations.md#rolling-out-a-new-agent-version)).

To check a release locally, `node apps/agent/scripts/release-manifest.ts verify` checks a manifest or index against the pinned keys, and `verify --release <folder>` checks a whole release source before it is published; run the script without arguments for its usage.

## Build on a Mac without Actions

When the workflow cannot run, because no hosted runner picks up its jobs or Actions is down, [`packaging/agent/build-release-local.sh`](../packaging/agent/build-release-local.sh) builds the same release on one Mac. It exports a clean copy of one git ref with `git archive`, never the working tree, and then runs the release-mode steps in the workflow's order:

1. the tests;
2. the bundle;
3. the three version trees and launchers, with the Windows launcher cross-built by `cargo xwin`;
4. Apple signing;
5. the manifests and the signed index;
6. the install archives and `SHA256SUMS.txt`;
7. smoke tests for darwin-arm64, and for darwin-x64 under Rosetta. The Windows smoke test needs Windows, so it is skipped.

It publishes nothing. It ends by printing the commands for the GitHub Release and [`publish-release.sh`](../packaging/agent/publish-release.sh).

```sh
packaging/agent/build-release-local.sh --out ~/agent-release-<version> --ref v<version> \
  --release-url https://releases.example.com/ --default-url https://gomfeed.example.com
```

Before the first run, install `cargo install --locked cargo-xwin` and add the targets with `rustup target add aarch64-apple-darwin x86_64-apple-darwin x86_64-pc-windows-msvc`. The manifest signing key is read from `--key FILE` (default `~/.config/gomfeed/release/manifest-signing.pem`), only for the signing steps, and must match the pinned key. Take it out of your secret store for the run and delete the file afterwards. If it does not match, verification fails before anything is packaged. Without `--p12` the macOS binaries are signed with a self-signed certificate, as the workflow does without the Apple secrets. The output folder has:

- `release/`: the `release-source` input of `publish-release.sh`;
- `dist/`;
- `downloads/`: the GitHub Release files with their `SHA256SUMS.txt`.

A local build has no build provenance attestation, so `gh attestation verify` fails for its files. A pushed tag still starts the workflow: cancel that run so it does not race the local release. `--help` lists every option.

## Apple signing for macOS

Apple signatures come on top of the project key, which stays: they let macOS run the binaries under the hardened runtime, while agents keep trusting only the signed manifest. The workflow signs with [`packaging/agent/macos/signing.sh`](../packaging/agent/macos/signing.sh):

1. **`codesign-macos`**, a separate job on a macOS runner, runs after `platform` and before `sign`. It installs no dependency and runs no project code: only the checkout and the script. It signs `node` in each macOS version tree, and the `launcher` and `gomfeed` binaries, with the Developer ID Application certificate, the hardened runtime and a secure timestamp. `node` also gets the two entitlements V8's compiler needs, in [`node-entitlements.plist`](../packaging/agent/macos/node-entitlements.plist): `com.apple.security.cs.allow-jit` and `com.apple.security.cs.allow-unsigned-executable-memory`.
2. **`sign`** takes the signed macOS trees and writes their `manifest.json` again (`release-manifest.ts create`), because signing changed `node`. Only then are the manifests and the index signed with the project key. Signing a binary after its manifest is hashed would make the launcher refuse the version.
3. **`package`** packs the signed binaries and trees into the install archives. They are not notarized: `install.sh` downloads with curl, which sets no quarantine flag, so Gatekeeper does not check them.

Each certificate is imported into a new keychain of the run and deleted at the end of the job, even when the job fails. In **test mode** the binaries are signed with a throwaway self-signed certificate made on the runner, so the signing path is exercised without an Apple account.

**Secrets** for release mode, in the `release` environment next to `AGENT_MANIFEST_SIGNING_KEY`, all optional:

| Secret | Content |
|---|---|
| `MACOS_APP_CERT_P12` | the Developer ID Application certificate and its private key, exported from Keychain Access as `.p12`, base64 encoded (`base64 -i cert.p12 \| pbcopy`) |
| `MACOS_APP_CERT_PASSWORD` | the `.p12` export password |
| `MACOS_SELF_SIGNED_P12` | until a Developer ID exists: the persistent self-signed certificate for the desktop app ([below](#the-desktop-app)), base64 encoded |
| `MACOS_SELF_SIGNED_PASSWORD` | its `.p12` password |

The certificate is created in the Apple Developer account, **Certificates, Identifiers & Profiles**; only the account holder can create Developer ID certificates. The choice is made by `signing.sh release-keychain`, the same way for the engine and the desktop app: the Developer ID when its two secrets are set, otherwise the persistent self-signed certificate, otherwise one made for the run. Without the Developer ID, release mode signs without Apple's timestamp and warns: installs by `curl | sh` and `irm | iex` run, because those downloads carry no quarantine flag, while an archive downloaded in a browser is stopped by Gatekeeper. Adding the secrets switches the next release to the Developer ID.

**Approvals**: `codesign-macos`, `sign`, `desktop-sign-macos` and `publish` run in the `release` environment, so a release run asks for approval once per job. Approve each after checking that the run comes from the expected tag.

## The desktop app

The workflow also builds the Gomfeed app ([`apps/desktop`](../apps/desktop)), for members who never open a terminal. It carries `install.sh` and `install.ps1` and runs them, so it installs the agent from the newest published release. The `desktop-app` job builds it on `macos-15` (universal: arm64 and x86_64) and `windows-latest`, with the release's version whatever `apps/desktop/package.json` says. It first refuses a version below the app's `MIN_ENGINE` ([`engine.rs`](../apps/desktop/src-tauri/src/engine.rs)), the first agent with the `--json` outputs the app reads: the app would call such an engine too old and reinstall it in a loop. `MIN_ENGINE` is 0.1.3 (0.1.2 shipped before the `--json` outputs), so `apps/agent/package.json` must say 0.1.3 or later before any run, test mode included. Each installer is published twice, under a stable name for the web's `releases/latest/download/<name>` links and under a versioned one:

| File | What it is |
|---|---|
| `Gomfeed-universal.dmg`, `Gomfeed-<version>-universal.dmg` | the macOS disk image; the app asks to be moved to Applications |
| `Gomfeed-Setup-x64.exe`, `Gomfeed-Setup-<version>-x64.exe` | the Windows installer, per user (no admin), with the WebView2 bootstrapper for machines that lack WebView2 |
| `Gomfeed-<version>-universal.app.tar.gz` | the signed macOS app alone, the file an installed app updates itself from |
| `*.app.tar.gz.sig`, `Gomfeed-Setup-<version>-x64.exe.sig`, `desktop-update.json` | the app's update signatures and the file that lists them ([App updates](#app-updates)) |

`attest` attests these files and lists them in `SHA256SUMS.txt` with the rest. In test mode only the artifact names end in `-test`, like the archives.

**macOS signing.** `desktop-app` installs dependencies and runs their build scripts, so it holds no secret and builds the app unsigned (`tauri build --no-sign --bundles app`). `desktop-sign-macos` runs in the `release` environment with nothing installed: it takes the identity from `signing.sh release-keychain`, signs the bundled `gomfeed-tunnel` first and then the app bundle as a whole (which signs `gomfeed-desktop` and seals its resources, but leaves any other executable unsigned and the bundle failing `--verify --deep --strict`), makes the disk image with `hdiutil` (the app and an Applications link). Only a Developer ID signs the disk image: Gatekeeper refuses to mount a downloaded image signed by any other identity (a self-signed image never opened in testing, an unsigned one opened at once), and an unsigned image leaves the check to the app inside. Signing only the files inside would leave the bundle unsealed, and macOS would call the app "damaged", with no way to open it. The certificate is imported non-extractable. Use **one persistent self-signed certificate** until a Developer ID exists. macOS identifies the app by its certificate, so a new certificate each run would make every release look like a new app. Login items and keychain prompts would then come back after every update. Make the certificate once, on any Mac, and store it in the `release` environment:

```sh
export P12_PASSWORD="$(openssl rand -hex 24)"
packaging/agent/macos/signing.sh self-signed --out gomfeed-self-signed.p12 --password-env P12_PASSWORD \
  --days 3650 --name Gomfeed
base64 -i gomfeed-self-signed.p12 | gh secret set MACOS_SELF_SIGNED_P12 --env release
printf '%s' "$P12_PASSWORD" | gh secret set MACOS_SELF_SIGNED_PASSWORD --env release
```

Keep `gomfeed-self-signed.p12` and its password in your own secret store, outside the repository. Losing the certificate costs the members one more "Open Anyway". Without the two secrets the job warns and signs with a certificate made for the run.

The smoke step mounts the disk image and checks a few things:

- the disk image is unsigned, or with a Developer ID its signature is valid;
- the app's signature is valid and sealed (`codesign --verify --deep --strict`), and made by the identity the job picked;
- both architectures are present;
- the install script is in the bundle;
- `gomfeed-desktop --version` prints the release version.

It also asks Gatekeeper (`spctl -a -vv`), which may only *reject* the app for lacking an Apple-trusted, notarized signature, never call it invalid or damaged. That rejection is what a member sees on a browser download: macOS blocks the first open, and **System Settings → Privacy & Security → Open Anyway** opens it (the web's download guide shows these steps).

**Notarization later.** With a Developer ID, add a `notarytool submit --wait` of the disk image and `stapler staple` to `desktop-sign-macos`, after the signing step. Then the smoke step's Gatekeeper check must accept the app, and the web guide's unblock steps for macOS can go.

**Windows.** The installer is unsigned until Authenticode ([below](#windows-signing-later)), so SmartScreen warns on every new release: **More info → Run anyway**. The smoke step installs silently (`/S`) into the runner's profile, checks the app, its install script and its version, and uninstalls.

**Release before the web.** The web's download buttons redirect to `latest/download/<name>` on the release host, which `publish-r2.yml` fills from the newest stable `v*` release. Files there are added or replaced, never removed. `build-release-local.sh` builds no app, and its release becomes the latest too (the install scripts read `latest`), so after a local release the buttons keep serving the previous release's app, which the new `SHA256SUMS.txt` no longer lists, until the next workflow release.

### App updates

An installed app checks `latest/download/desktop-update.json` on the release host once a day and installs a newer stable version when the person clicks ([agent-install.md](agent-install.md#update-the-app)). Its update files are signed with the **updater key**, a minisign key separate from the agent's project key, whose public half is `plugins.updater.pubkey` in [`tauri.conf.json`](../apps/desktop/src-tauri/tauri.conf.json). `requireSignedVersion` is on, so the app also refuses a file signed for another version than the one the list announces.

- **Where it lives.** The release owner's Mac keeps the key in `~/.config/gomfeed/release/`: `desktop-updater.key` (the private key, encrypted), `desktop-updater.password` and `desktop-updater.key.pub`, all mode 600 and outside the repository. Keep a copy in your own secret store: an app trusts only this key, so losing it means every installed app has to be installed again by hand once.
- **Secrets.** The `release` environment holds `TAURI_SIGNING_PRIVATE_KEY` (the contents of `desktop-updater.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. Set them from the files, so neither passes through a terminal or the shell history:

  ```sh
  gh secret set TAURI_SIGNING_PRIVATE_KEY --env release < ~/.config/gomfeed/release/desktop-updater.key
  gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release < ~/.config/gomfeed/release/desktop-updater.password
  ```

- **The jobs.** `desktop-sign-macos` packs the signed `Gomfeed.app` into `Gomfeed-<version>-universal.app.tar.gz` with the system `tar` (exactly `Gomfeed.app/` at the top, no AppleDouble files), and its smoke step unpacks it and verifies the signature again. `desktop-updater` installs the app's locked dependencies without their build scripts (`--ignore-scripts`), runs only the pinned Tauri CLI and the manifest script, holds only the two secrets above, signs the archive and the versioned Windows installer with `tauri signer sign --app-version`, writes `desktop-update.json` with [`updater-manifest.ts`](../apps/desktop/scripts/updater-manifest.ts) and checks every signature against the key in `tauri.conf.json`, so a release with a mismatched key or a missing secret fails before anything is published. The list points at `download/v<version>/`, never at `latest/`. Both Mac kinds get the universal archive.
- **Test mode.** `prepare` makes a throwaway updater key, `desktop-app` builds its public half into that run's app (`--config plugins.updater.pubkey`), and `desktop-updater` signs with the private half. A test build therefore refuses every real update, and a real app refuses the test files.
- **Rotate the key.** Generate a new one (`pnpm --dir apps/desktop exec tauri signer generate --write-keys …`), put its public half in `tauri.conf.json`, and release that build signed with the **old** secrets: installed apps trust the old key, update to the build that trusts the new one, and only then do the secrets change to the new key. Skipping that release leaves every installed app unable to update until it is installed again by hand.

## The server payload

The desktop app that runs a whole Gomfeed server downloads it as a separate payload: Node, the hub with its production dependencies, the web server and a trimmed Postgres 18, one archive per target. It is released by [`.github/workflows/release-server.yml`](../.github/workflows/release-server.yml), separately from the agent; the comment at the top of the file is the reference for its jobs.

- **Build.** [`packaging/server/build-server-payload.sh`](../packaging/server/build-server-payload.sh) builds the payload for the machine it runs on, from a `git archive` of `HEAD`. The web build has the hub address `http://127.0.0.1:<port>` built in, with the port from [`packaging/server/hub-port.txt`](../packaging/server/hub-port.txt). Postgres comes from the archive pinned in [`packaging/server/postgres-version.txt`](../packaging/server/postgres-version.txt), checked against its SHA-256. The script keeps only the programs, extensions and libraries the hub uses. The hub's dependencies are pruned to what Node can actually reach from the hub, so optional peers such as `next` (pulled in by `better-auth`) stay out.
- **Layout.** `node/`, `hub/`, `web/`, `postgres/` and `VERSION`. It has no symbolic links and only ASCII paths. The version is `apps/hub/package.json`'s.
- **Signing.** On macOS, every Mach-O file is signed with the hardened runtime by `signing.sh codesign`, with the same certificate choice as the agent ([Apple signing](#apple-signing-for-macos)). A self-signed certificate has no Team ID, so the hardened runtime would refuse every library the payload loads. With one, `node` gets [`self-signed-node-entitlements.plist`](../packaging/server/macos/self-signed-node-entitlements.plist) and the other programs get [`self-signed-entitlements.plist`](../packaging/server/macos/self-signed-entitlements.plist), both with `disable-library-validation`. A Developer ID needs only Node's JIT entitlements. Each archive `server-<version>-<platform>.tar.zst` is listed with its size and SHA-256 in `index.json`, signed with the agent's project key ([Why a project key](#why-a-project-key)). The app checks the index against the pinned key and the archive against the index before unpacking it. The index also holds `minAppVersion`, from [`packaging/server/min-app-version.txt`](../packaging/server/min-app-version.txt): an older app does not install the release and asks for an app update first. Raise it when a server release needs something only a newer app does.
- **Check.** On each target, the smoke job unpacks the archive and runs [`smoke-server-payload.sh`](../packaging/server/smoke-server-payload.sh). The script makes a database cluster, runs `hub prestart` twice, checks the extensions, runs `hub backup` and lists the dump, starts the hub and web, reads a public RSSHub feed, and checks that no secret reached a log. Next, the desktop app built from the same commit installs the signed release and runs it with [`check-desktop-server.sh`](../packaging/server/check-desktop-server.sh). The app starts the server twice, and in the first run it kills the hub and must start it again. The script then kills the app hard while the server runs and checks that Postgres, the hub and the web app end with it. Then [`check-desktop-update.sh`](../packaging/server/check-desktop-update.sh) makes a newer release with a migration and a broken one from the unpacked archive, signed with a throwaway key, and has the app update to each, restore a backup and survive being killed mid-update ([agent-install.md](agent-install.md#gomfeed-on-this-computer-updates-backups-restore)). Last, the job changes one byte and checks that the archive is refused. To run the same check on a Mac, use `build-server-payload.sh --out <dir>`, then `smoke-server-payload.sh --tree <dir>/tree`.
- **Modes.** Like the agent's workflow: a manual run from a branch is test mode, with a throwaway key and certificate and `-test` artifact names; a pushed tag `server-v<version>` is release mode and uses the `release` environment and its secrets. Publishing creates a draft GitHub Release `server-v<version>` with `index.json`, `index.json.sig`, the archives and `SHA256SUMS.txt`. Once a person publishes it, `publish-r2.yml` copies it to `download/server-v<version>/` on the release host and adds it to `server-releases.json` there ([deploy/agent-releases/README.md](../deploy/agent-releases/README.md#the-projects-release-host)).
- **Where the app looks.** The app reads `https://releases.gomfeed.com/server-releases.json` to find the newest version on its channel (`GOMFEED_RELEASES_API` replaces that address), then downloads `index.json`, its signature and the archive from `download/server-v<version>/` (`GOMFEED_DOWNLOAD_URL` replaces the host). It never calls GitHub, so GitHub's limit on unauthenticated API calls does not apply. The list is not signed; each version's `index.json.sig` is what the app trusts.
- **Channels.** A version with a suffix, such as `server-v1.4.0-beta.2`, is published as a GitHub pre-release. The app offers pre-releases only on its **Test** release channel; on **Stable**, the default, it skips them and waits for a plain version. Drafts are never offered. A pre-release is signed and checked like any release, so the channel changes which versions are offered, not how they are trusted. Someone who moves back from **Test** to **Stable** stays on the pre-release until a newer plain version comes out, since versions only go up.

Not verified yet: release mode has not run. The payload is not notarized; notarization waits for a Developer ID, as for the desktop app.

## Windows signing later

Authenticode with `signtool`, with the key in an HSM or a cloud signing service, for the launcher, `gomfeed.exe` and the desktop app's installer. Like Apple signing, it would come on top of the project key. Tauri signs the installer when `bundle.windows.signCommand` is set.

## Not verified yet

The same workflow built and published releases v0.1.0 to v0.1.6 in release mode in the project's earlier agent repository, from v0.1.3 with the desktop app: the `desktop-app` legs on `macos-15` and `windows-latest`, `desktop-sign-macos`, the `macos-15-intel` platform leg and the Windows smoke job all passed there. Still open:

- The workflow has not run in this repository yet. Its first release needs the `release` environment, its secrets and the variables set up first.
- `publish-r2.yml` has copied v0.1.7, server-v0.1.1 and server-v0.1.0 only when run by hand: the workflow in those tags could not start rclone, so their `release` events failed before uploading. The first release copied by its own `release` event is the next one. The `0.1.6/` folder on the release host still holds an agent built on a local machine.
- The `publish` job of `release-server.yml` for server-v0.1.1 was refused with HTTP 403 when creating the draft, twice, with the same `contents: write` as `release-agent.yml`, whose draft was created; that draft was made by hand from the run's `server-downloads` artifact after checking its sums and attestations.
- The persistent self-signed certificate used since 0.1.6 (`CN=Gomfeed`, SHA-1 `96:FD:37:C4:4C:F4:A6:A2:17:AC:08:E5:79:87:8F:A5:2F:E2:DE:6D`, valid to 2036-12-03) must be stored in this repository's `release` environment as `MACOS_SELF_SIGNED_P12` and `MACOS_SELF_SIGNED_PASSWORD`; with another certificate the next app looks new to macOS once. Signing with a real Developer ID certificate waits for an Apple Developer account.
- The Windows files carry no Authenticode signature ([Windows signing later](#windows-signing-later)); the desktop installer has been installed only on a CI runner ([agent-install.md](agent-install.md#not-verified-yet)).
- `build-release-local.sh` does not build the desktop app: a release made with it carries no `Gomfeed-*` files and no `desktop-update.json`, so installed apps keep the version they have until the next workflow release.
- The `desktop-updater` job has not run in either mode yet, and the `release` environment needs the two updater secrets ([App updates](#app-updates)) before the first release that carries it. That release is installed by hand once; the release after it is the first real self-update.
