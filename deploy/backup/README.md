# Off-site backups (optional)

[`offsite-backup.sh`](offsite-backup.sh) copies the hub's newest database dump and its artifacts off the host every night, encrypted, to any S3-compatible bucket that [rclone](https://rclone.org) can reach: Amazon S3, Cloudflare R2, Backblaze B2, MinIO and the like. With an object lock or a retention rule on the bucket, every copy survives for a set time, even against someone holding the host's credentials. The dumps themselves come from the `backup` service in [`compose.yaml`](../../compose.yaml); what they contain and how to restore one is in [docs/hub-backup-restore.md](../../docs/hub-backup-restore.md).

The hub runs without this job. Set it up when the `backups` volume on the same host is not enough for you.

## What one run does

1. Reads `last-success` from the `<project>_backups` volume and takes the dump it names.
2. Fails (exit 1, a `/fail` ping) when that dump is older than 26 hours, or when it is the dump the previous run uploaded. A `backup` service that stopped dumping turns the check red the next night instead of uploading the same file again.
3. Encrypts the dump and a gzipped tar of the `<project>_artifacts` volume with [`age`](https://age-encryption.org) to a public key. The host can encrypt but cannot decrypt.
4. Uploads both with `rclone copyto --immutable` as `<RCLONE_DEST>/<UTC time>/<dump>.age` and `<RCLONE_DEST>/<UTC time>/artifacts.tar.gz.age`. The script never lists, deletes or overwrites anything.
5. Records the dump in `STATE_DIR/last-uploaded` and pings `HC_PING_URL`.

It reads the volumes through a throwaway `alpine` container, without network access and with the volumes mounted read-only. It does not need the stack to be running.

**The KEK is not in these copies**, just as it is not in the dumps. Keep it in a password manager or secret store, apart from the age private key and the bucket credentials. Losing either key loses what it protects: the age key opens the copies, and the KEK opens the stored secrets inside them.

## Set up the bucket (once)

1. Create a private bucket, written `<bucket>` below.
2. Make the copies undeletable for a while, e.g. 30 days, with the provider's **object lock** or **bucket retention rule**. While it applies, no one can overwrite or delete an object, but new objects can still be written. Without such a rule, a thief with the host's credentials could delete the copies.
3. Add a **lifecycle rule** that deletes objects after a longer period, e.g. 45 days, so storage does not grow without end. Make sure the lock takes precedence over it on your provider.
4. Create **credentials scoped to this bucket only**, allowed to read, write and list objects and nothing else: they must not be able to change the bucket's lock or lifecycle rules.

Note the trade-off: with a lock, you cannot delete a copy early, not even one uploaded by mistake.

On Cloudflare R2, for example: a bucket lock rule (`npx wrangler r2 bucket lock add <bucket> keep-30-days "" --retention-days 30`), a lifecycle rule (`npx wrangler r2 bucket lifecycle add <bucket> expire-45-days "" --expire-days 45`), and an R2 API token with **Object Read & Write** scoped to the bucket. R2 refuses a locked delete with `409 ObjectLockedByBucketPolicy`. See Cloudflare's docs on [bucket locks](https://developers.cloudflare.com/r2/buckets/bucket-locks/), [lifecycles](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) and [API tokens](https://developers.cloudflare.com/r2/api/tokens/).

## Set up the host (once)

1. Install `age`, `rclone` and `curl`, e.g. `apt install age rclone curl` on Debian or Ubuntu. Docker is already there.
2. On **your own machine, not the server**, create the key pair: `age-keygen -o gomfeed-backup.key`. Store the file in a password manager. The public key (`age1...`) printed by `age-keygen` goes to the server; the private key never does.
3. Create the rclone configuration as root, e.g. `/etc/gomfeed/rclone.conf`, mode 600, with a remote for your provider ([rclone's S3 docs](https://rclone.org/s3/) list each one). A generic S3-compatible remote:

   ```ini
   [s3]
   type = s3
   provider = Other
   access_key_id = <access key id>
   secret_access_key = <secret access key>
   endpoint = https://<your provider's S3 endpoint>
   acl = private
   no_check_bucket = true
   ```

   `no_check_bucket = true` is needed with credentials scoped to objects; the script passes `--s3-no-check-bucket` as well. For R2, use `provider = Cloudflare` and `endpoint = https://<account id>.r2.cloudflarestorage.com`; with an old rclone (1.60, as Ubuntu packages it), add `no_head = true` too, since its check after each upload gets `501 Not Implemented` from R2 although the upload itself succeeded.
4. Create a check on [Healthchecks.io](https://healthchecks.io) or your own Healthchecks instance: period 1 day, grace 2 hours, with an integration that reaches you (mail, Telegram, ...) when a ping fails or does not come.
5. Create the environment file `/etc/gomfeed/offsite-backup.env`, mode 600, outside the repository:

   ```sh
   AGE_RECIPIENT=age1...                      # the public key from step 2
   RCLONE_DEST=s3:<bucket>/hub                # remote:bucket/prefix
   HC_PING_URL=https://hc-ping.com/<uuid>     # the check from step 4
   RCLONE_CONFIG=/etc/gomfeed/rclone.conf
   # COMPOSE_PROJECT=social-collector-hub     # when the stack runs under another project name
   # STATE_DIR=/var/lib/gomfeed-offsite-backup
   # MAX_AGE_HOURS=26
   # HELPER_IMAGE=alpine:3.22
   ```

6. Try it, then run it once for real, from the repository's directory on the server:

   ```sh
   sudo deploy/backup/offsite-backup.sh --dry-run
   sudo deploy/backup/offsite-backup.sh
   ```

   `--dry-run` reads both volumes and checks the dump's age and the state file. It does not encrypt, upload, ping or record anything; it prints what it would do instead. It still writes plain copies of the dump and the artifacts to a private temporary directory under the state directory, removed when it ends. `--env-file FILE` reads another environment file.
7. Schedule it after the `backup` service's daily dump, e.g. `/etc/cron.d/gomfeed-offsite-backup`:

   ```cron
   30 3 * * * root <path to the repository>/deploy/backup/offsite-backup.sh >>/var/log/gomfeed-offsite-backup.log 2>&1
   ```

   The `backup` service dumps when it starts and then every `HUB_BACKUP_INTERVAL_SECONDS`, so its times drift with restarts. The 26-hour limit allows for that. If a restart moved the dump to just after the cron time, the next night's run uploads it.

## Failures and what they mean

| Message | Cause |
|---------|-------|
| `newest dump ... is N h old` | The `backup` service has not dumped for a day: `docker compose ps backup`, `docker compose logs backup`. |
| `newest dump ... was already uploaded` | No new dump since the last run. Same cause, or the script ran twice within one interval. |
| `no volume <project>_backups` | `COMPOSE_PROJECT` does not match the stack's project name. |
| `upload of ... failed` | Credentials, endpoint, or the credentials lack access to the bucket. `rclone lsf s3:<bucket>` with the same configuration shows which. |

The state file is written only after both uploads succeed, so a failed run is retried in full the next night under a new prefix.

## Restore from the bucket

On a machine that has the age private key:

```sh
rclone lsf s3:<bucket>/hub/                                 # prefixes, oldest first
rclone copy s3:<bucket>/hub/<time>/ ./restore/
age --decrypt --identity gomfeed-backup.key --output hub.dump ./restore/<dump>.age
age --decrypt --identity gomfeed-backup.key ./restore/artifacts.tar.gz.age | tar -xzf - -C ./artifacts
HUB_KEK_FILE=<file holding the KEK> scripts/hub-restore-drill.sh hub.dump
```

The drill proves that the dump and the KEK work together. A real restore then follows [docs/hub-backup-restore.md](../../docs/hub-backup-restore.md#restore-a-hub); the artifacts go back into the `artifacts` volume, e.g. `docker run --rm -v <project>_artifacts:/dst -v "$PWD/artifacts:/src:ro" alpine:3.22 cp -a /src/. /dst/`.

## Not verified yet

- The script has run against Cloudflare R2 only: an upload, a download and decrypt on another machine with `pg_restore --list` reading the dump, and a refused delete under the bucket lock. Other S3-compatible providers have not been tried.
- That bucket-scoped object credentials cannot change the bucket's rules relies on the provider's docs. It has not been tried.
- A full `scripts/hub-restore-drill.sh` run on a copy from the bucket.
