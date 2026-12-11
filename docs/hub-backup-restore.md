# Hub backups and restore

How the hub's database is backed up, what a backup does not contain, and how to bring one back. Running and upgrading the hub is in [hub-operations.md](hub-operations.md).

## What is backed up, and what is not

The `backup` service in [`compose.yaml`](../compose.yaml) dumps the database (`pg_dump`, custom format) into the `backups` volume:

- once when it starts, then every `HUB_BACKUP_INTERVAL_SECONDS` (default one day; at least 60);
- after each successful dump, it deletes dumps older than `HUB_BACKUP_KEEP_DAYS` (default 14). A failed dump deletes nothing, so a database that cannot be dumped keeps all its older backups;
- dumps are `hub-<time>.dump`, readable only by their owner. `last-success` records the newest one. The service is unhealthy when the last success is older than two intervals.

`migrate` writes a dump to the same volume before every migration, and the same retention prunes those too.

The service is not a dependency of `hub`, so name it when you start the stack, as the README does: `docker compose up --detach --wait hub backup` (plain `docker compose up -d` starts it too).

**The KEK is not in the backup.** Stored secrets (bot tokens, LLM keys and the like) are encrypted with per-workspace keys, and those keys are wrapped with the hub's KEK (`HUB_KEK` or `HUB_KEK_FILE`). The `backup` service never sees the KEK, so a dump holds only wrapped keys. This is on purpose: a stolen dump alone reveals no secret. The other side: **a dump without its KEK restores everything except the secrets.** Keep the KEK in a separate place from the dumps (a password manager or secret store, not the backup disk), and keep it as long as you keep the dumps.

**Copies off the host.** The volume lives on the same host as the database, and artifacts (the `artifacts` volume or the S3 bucket) are not in the dump either. [`deploy/backup/offsite-backup.sh`](../deploy/backup/offsite-backup.sh) is an optional nightly job that copies the newest dump and the `artifacts` volume, encrypted with `age`, to any S3-compatible bucket `rclone` can reach. A bucket with an object lock or a retention rule keeps each copy even if the host is lost or compromised, and a [Healthchecks.io](https://healthchecks.io)-style ping can alert you when there is no new dump. Setup, and restoring from the bucket: [deploy/backup/README.md](../deploy/backup/README.md).

## Take a backup now

```sh
docker compose exec backup node apps/hub/dist/cli.js backup
docker compose exec backup cat /backups/last-success
docker compose cp backup:/backups/<file from last-success> ./
```

`backup` also accepts `--keep-days N` to prune with another retention, or `--no-prune` to delete no dump at all (only the partial file a killed run left). The desktop app passes `--keep-days 36500`, which every server version accepts and which deletes nothing, and keeps its own count of backups.

## Restore drill

Before you need a restore, prove that your dumps and your KEK work together:

```sh
HUB_KEK_FILE=<file holding the KEK> scripts/hub-restore-drill.sh <dump file>
```

or `HUB_KEK=<base64 KEK>` instead of `HUB_KEK_FILE`; not both. The script restores the dump into a throwaway compose project on `127.0.0.1:3400` with random passwords, runs `migrate` and starts the hub. It then runs `system check-secrets`, which fails if any stored secret does not decrypt with that KEK. It removes the stack afterwards unless `KEEP=1`. It prints how long each step took, so the total is your measured restore time. It never reads `.env`; you pass the KEK you keep apart from the backups. Other options are listed in the comment at the top of [`scripts/hub-restore-drill.sh`](../scripts/hub-restore-drill.sh).

Run it after changing the KEK, and from time to time on a recent dump. [`scripts/proxy-smoke.sh`](../scripts/proxy-smoke.sh) with `SMOKE_DUMP_TO=<file>` produces a dump and its KEK to try it on.

## Restore a hub

The drill script is the tested sequence; a real restore follows the same steps on the real stack.

1. Stop everything that writes: `docker compose stop hub backup`.
2. Restore the dump as the database superuser, from the repository root:

   ```sh
   docker compose exec -T postgres pg_restore --username=postgres --dbname=hub --clean --if-exists --exit-on-error --no-password < <dump file>
   ```

   The roles must exist already, which they do on an existing stack. On a new host, create them first: `docker compose up --detach --wait postgres`, then `docker compose up --no-deps db-init`.
3. Make sure the hub gets the KEK that was in use when the dump was taken.
4. Start the stack: `docker compose up -d`. `migrate` first dumps the restored database, then applies only migrations newer than the dump. A dump from a newer hub than the one you run is refused: `migrate` stops with "the database was migrated by a newer server" and changes nothing. Run that hub version or a newer one.
5. Check that the secrets decrypt:

   ```sh
   docker compose exec hub node apps/hub/dist/cli.js system check-secrets --actor <your name>
   ```

   Each failed workspace is printed. A failure means the KEK does not match the dump: those secrets have to be entered again in the workspace settings.

Agents and members reconnect by themselves. Work done after the dump was taken is lost, including agent enrollments and jobs. A machine that logged in after the dump must log in again with `gomfeed login --force` ([agent-install.md](agent-install.md#set-up)).

## Moving to the desktop app

A hub run with docker compose moves into the desktop app that runs Gomfeed on one computer ([agent-install.md](agent-install.md#gomfeed-on-this-computer-updates-backups-restore)) with the **Move data from a Docker install (advanced)** card of its **Backups** tab:

1. On the Docker host, from the repository root, dump the database:

   ```sh
   docker compose exec -T postgres pg_dump -Fc --username=postgres hub > gomfeed.dump
   ```

2. Copy `gomfeed.dump` and the stack's `.env` to the computer running the app, and the file `HUB_KEK_FILE` names if the `.env` uses one. They hold the whole database and the KEK: move them the way you would move the KEK, and delete the copies when the move is done.
3. In the card, choose the dump and the `.env` (and the key file when the card asks for it), then **Move the data…** and confirm.

The app backs up its own data first, so the move can be undone by restoring that backup. It then restores the dump, runs its migrations and takes from the `.env` the KEK and `BETTER_AUTH_SECRET`, so stored secrets decrypt and sign-ins stay valid; without both, nothing is replaced. The integration keys in the `.env` and `HUB_SYSTEM_ADMINS` replace the app's own; the card lists which settings it takes, by name. A dump from a newer hub than the app runs is refused until the app's server is updated. Artifacts are not in the dump ([above](#what-is-backed-up-and-what-is-not)), and agents logged in to the old hub log in again to the app's address.

## Not verified yet

- The drill has run only on small dumps from test stacks. A restore of a large database has not been timed.
- The restore above has run on a real hub only once; rehearse it on your own stack with the drill.
- What has and has not been checked on the off-site copies is in [deploy/backup/README.md](../deploy/backup/README.md#not-verified-yet).
