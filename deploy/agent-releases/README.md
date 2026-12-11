# Serving agent self-updates

Agents update themselves from a fixed release URL that is baked into every release build: the `AGENT_RELEASE_BASE_URL` variable of the release workflow, or `--release-url` of `build-release-local.sh` ([docs/agent-release-signing.md](../../docs/agent-release-signing.md#release-url)). A build without one never updates itself; its agents upgrade only by installing again.

The release URL must be a plain https static host. GitHub Releases cannot serve it: the agent refuses redirects, which GitHub's download links always answer with, and the index names archives under a `<version>/` folder. The GitHub Release still carries the same files, so the release URL is filled from it. The project's own release URL is `https://releases.gomfeed.com/`, filled automatically whenever a GitHub Release is published ([below](#the-projects-release-host)).

The host only serves files. It does not need to be trusted: an agent installs a version only when `index.json.sig` verifies against the key pinned in its build and the archive matches the hash in the signed index. Whoever controls the host can withhold or roll back an update, but cannot make an agent run anything that was not signed.

A host of your own needs only the self-update files. The project's release host also mirrors each whole GitHub Release, the install archives that `install.sh` and `install.ps1` download, the desktop app and the server payload included ([docs/agent-install.md](../../docs/agent-install.md#install-from-the-command-line)).

## Layout

```text
index.json                                    the newest version, cached 60 s
index.json.sig                                its ed25519 signature, cached 60 s
<version>/agent-<version>-<platform>.tar.gz   one per platform, never changed once published, cached a year
```

Nothing is ever deleted, so an agent that skipped some versions still finds the one the index names. The host should not list its contents: the root and any missing file answer 404.

The URL is permanent once a build carries it: a member's agent keeps asking that exact address until it updates to a build with another one. Use a name you control for as long as agents run, never a temporary address such as a tunnel or a rate-limited preview domain.

## The project's release host

`https://releases.gomfeed.com/` is a Cloudflare R2 bucket. [`.github/workflows/publish-r2.yml`](../../.github/workflows/publish-r2.yml) fills it each time a person publishes a GitHub Release. It checks every asset against the release's `SHA256SUMS.txt` and the index against `index.json.sig` before it uploads anything, and it never deletes.

| Path | What | Cache |
|---|---|---|
| `download/<tag>/<file>` | every asset of the release `<tag>` (`v<version>` or `server-v<version>`) | a year, never replaced |
| `latest/download/<file>` | the newest stable `v*` release's assets; `SHA256SUMS.txt` is uploaded last | 60 s |
| `latest/download/desktop-update.json` | part of the above: the list the installed desktop app checks once a day; it points at the signed update files in `download/v<version>/` ([App updates](../../docs/agent-release-signing.md#app-updates)) | 60 s |
| `index.json`, `index.json.sig`, `<version>/` | the agent's self-update files, uploaded by `publish-release.sh` ([layout](#layout)); only the newest stable `v*` release replaces the index, any other adds its `<version>/` folder (`--archives-only`) | as above |
| `server-releases.json` | the published `server-v*` releases (`tag_name`, `draft`, `prerelease`, `body`, `published_at`), shaped as GitHub's release list; the desktop app's update check reads it | 60 s |

The install scripts, the web app's `/download/*` links and the desktop app read `download/` and `latest/download/` the way they read GitHub Releases; only the base URL differs. `GOMFEED_DOWNLOAD_URL` replaces the host, and `GOMFEED_RELEASES_API` replaces the address of the app's release list.

The workflow runs in the `release` environment, which holds the bucket's key: the secrets `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_ENDPOINT` (`https://<account id>.r2.cloudflarestorage.com`), and the variable `RELEASE_DEST` (`r2:<bucket>`). Give that key object read and write on this bucket only. Only the upload steps see it.

Run it by hand with a tag (**Actions → publish-r2 → Run workflow**) to copy a release again after a failed run, or to copy one whose publishing started no run: a release published by a workflow's own token starts none, and the `release` event reads the workflow file from the tagged commit, so a tag made before `publish-r2.yml` existed starts none either. Running it again is safe: files already there with the same content are skipped, and a different file under a published name is refused. Runs wait for each other, and GitHub keeps only one waiting: when a third release is published meanwhile, the waiting run shows as cancelled, so run that tag again by hand. A version with a suffix (`1.2.0-beta.1`) is never stable here, whether or not its release is marked as a prerelease.

The sections below are for a host of your own, or for repairing the bucket from a machine when Actions cannot run.

## Get the release source

Each release run of the workflow ends with a `release-source` artifact: `index.json`, `index.json.sig` and `<version>/` with one archive per platform. `build-release-local.sh` writes the same folder as `release/`. Either download the artifact:

```sh
gh run download <run id> --name release-source --dir ~/agent-release-<version>
```

or rebuild the folder from the published GitHub Release:

```sh
gh release download v<version> --pattern 'index.json*' --pattern 'agent-*' --dir <dir>
mkdir <dir>/<version> && mv <dir>/agent-* <dir>/<version>/
```

## Option 1: a bucket, with publish-release.sh

[`packaging/agent/publish-release.sh`](../../packaging/agent/publish-release.sh) uploads one release to an S3-compatible bucket, or any other [rclone](https://rclone.org/) remote, that is served publicly at the release URL. Keep this bucket separate from any backup bucket: this one is public, a backup bucket must never be.

### Set up the publishing machine (once)

1. Install `rclone` and Node, and keep a checkout of this repository: the script verifies with `apps/agent/scripts/release-manifest.ts`.
2. Create an access key for the bucket with object read and write rights on that bucket only. Keep it in your own secret store.
3. Give the script its configuration, either as environment variables or in a file passed with `--env-file FILE`, kept outside the repository with mode 600. The script sources it as a shell file. The variables starting with `RCLONE_CONFIG_RELEASES_` define the rclone remote `releases` without a configuration file:

   ```sh
   RELEASE_DEST=releases:<bucket>
   RELEASE_BASE_URL=https://releases.example.com/
   RCLONE_CONFIG_RELEASES_TYPE=s3
   RCLONE_CONFIG_RELEASES_PROVIDER=<provider>
   RCLONE_CONFIG_RELEASES_ACCESS_KEY_ID=<access key id>
   RCLONE_CONFIG_RELEASES_SECRET_ACCESS_KEY=<secret access key>
   RCLONE_CONFIG_RELEASES_ENDPOINT=https://<s3 endpoint>
   RCLONE_CONFIG_RELEASES_NO_CHECK_BUCKET=true
   ```

   The file can read the two key values from your secret store's command-line tool instead of holding them. `NO_CHECK_BUCKET` is needed with a bucket-scoped key, which cannot create or inspect buckets; the script passes `--s3-no-check-bucket` as well. A regular rclone configuration file with a `[releases]` section works through `RCLONE_CONFIG`.

### Publish a release

1. Rehearse:

   ```sh
   packaging/agent/publish-release.sh --dry-run ~/agent-release-<version>
   ```

   It verifies the release against `apps/agent/release/manifest-public-keys.txt` and prints the three uploads without running them. Neither rclone nor the key is needed for a dry run, but `RELEASE_DEST` and `RELEASE_BASE_URL` are. To rehearse with a test run of the workflow, whose index is signed with a throwaway key, pass that run's public key with `--keys FILE`; `--keys` is refused without `--dry-run`.
2. Publish:

   ```sh
   packaging/agent/publish-release.sh ~/agent-release-<version>
   ```

   In order, the script:
   1. verifies the release again and uploads nothing if it fails;
   2. uploads `<version>/` with `rclone copy --immutable` and `Cache-Control: public, max-age=31536000, immutable`. A file that already exists with the same content is skipped, so running the script again is safe; a different file under a published name is refused;
   3. uploads `index.json.sig`, then `index.json`, each with `Cache-Control: public, max-age=60`;
   4. reads `index.json` and one archive back through `RELEASE_BASE_URL`. Right after a release a cache may still hold the previous index for up to a minute; the script says so instead of failing.

   For the few seconds between the two index uploads, an agent sees the new signature beside the old index. It refuses the pair and checks again later, as with any failed check.
3. Agents pick the release up on their next update check, once the hub's `HUB_MIN_AGENT_VERSION` asks for it ([docs/hub-operations.md](../../docs/hub-operations.md#rolling-out-a-new-agent-version)).

Rolling back means publishing a new, higher version. Do not upload an older `index.json`: agents never install a version older than the one they run.

To add the archives of an older release that never reached the bucket, run the script with `--archives-only`: it verifies the release, uploads `<version>/` only and reads one archive back, leaving `index.json` and `index.json.sig` as they are.

Check the host from any machine; an object answers 200 once something is published:

```sh
curl -sI https://releases.example.com/              # 404: no listing
curl -sI https://releases.example.com/index.json    # 200 after the first release
```

`index.json` should come back with `Content-Type: application/json` and `Cache-Control: public, max-age=60`, the archives with `public, max-age=31536000, immutable`.

## Option 2: the hub serves the files

A hub host can serve the same files itself: the Caddy configuration in [`deploy/caddy/Caddyfile`](../caddy/Caddyfile) serves `HUB_AGENT_RELEASES_DIR` at `https://<HUB_DOMAIN>/agent-releases/`, with the same 60-second cache on the index ([docs/hub-operations.md](../../docs/hub-operations.md#agent-releases-agent-releases)). Verify the release source, then copy it there, archives first and the index last:

```sh
node apps/agent/scripts/release-manifest.ts verify --release ~/agent-release-<version>
```

Use `https://<HUB_DOMAIN>/agent-releases/` as the release URL when building. A build's release URL decides which source its agents use, so choose before building.
