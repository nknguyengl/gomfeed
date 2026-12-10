# gomfeed-tunnel

`gomfeed-tunnel` shares the Gomfeed web app on the internet through Tailscale Funnel. The desktop app ships it next to its own executable and runs it while sharing is on. It is a Tailscale node of its own, built on [`tailscale.com/tsnet`](https://pkg.go.dev/tailscale.com/tsnet), so the computer needs no Tailscale install, no VPN permission and no admin rights.

The user still signs in to Tailscale and, the first time, turns on HTTPS and Funnel for their tailnet on Tailscale's website. The tunnel reports each step and the desktop app opens the links.

## Commands

```text
gomfeed-tunnel serve  --dir DIR --target 127.0.0.1:PORT [--hostname gomfeed]
gomfeed-tunnel logout --dir DIR [--hostname gomfeed]
gomfeed-tunnel version
```

- `serve` keeps the node in `DIR` (keys, certificates) and forwards Funnel traffic on port 443 to `--target`, which must be a loopback address. It runs until stdin closes or, on Unix, until SIGTERM or SIGINT.
- `logout` signs the node out at Tailscale and forgets its keys. Run it only after `serve` has exited, then delete `DIR`.
- `DIR` must never be copied to another computer: two machines with one node key break each other.

The node never uploads logs to Tailscale (`TS_NO_LOGS_NO_SUPPORT`). Logs go to stderr with login links replaced by `[login link]`.

## Events

`serve` writes one JSON object per line on stdout. Readers ignore fields and events they do not know.

| Event | Fields | When |
|---|---|---|
| `hello` | `protocol` (1), `app`, `tailscale` | First line, always |
| `state` | `state`, `authUrl?` | The node's state changed (`NoState`, `NeedsLogin`, `NeedsMachineAuth`, `Starting`, `Running`, `Stopped`). `authUrl` comes with `NeedsLogin` once a login link exists, and the event repeats when the link changes |
| `enable` | `url` | The tailnet has no HTTPS or Funnel yet and this user can turn them on at `url` |
| `serving` | `host`, `keyExpiry?`, `user?` | Funnel listens and the certificate is ready; `user` is the login name of the Tailscale account that owns the node. Sent again after every return to `Running` and whenever the host, key expiry or account changes |
| `error` | `code`, `message` | Cannot go on; the process exits with a non-zero code right after |

Error codes: `SHARE_NOT_ALLOWED` (Funnel is off and this user cannot turn it on, such as a Member of someone else's tailnet; `message` is Tailscale's explanation) and `TUNNEL_FAILED` (anything else).

The tunnel waits as long as it is left running: for a login, for a machine approval, for Funnel to be turned on. The app decides when to give up and closes stdin.

Visitors' addresses: Funnel connections arrive through a Tailscale relay, so the proxy sets exactly one `X-Forwarded-For`, the visitor's address from `ipn.FunnelConn`, and drops any `X-Forwarded-*`, `Forwarded` or `X-Real-IP` the visitor sent. Devices in the user's own tailnet reach the same address too.

## Build and test

Needs the Go version in `go.mod` or later.

```sh
go vet ./... && go test ./...
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=0.0.0" -o gomfeed-tunnel .
```

The desktop app builds it with `apps/desktop/scripts/build-tunnel.sh` (`pnpm --filter desktop tunnel`).

## Try it against a real tailnet

```sh
python3 -m http.server 47990 --bind 127.0.0.1 &
tail -f /dev/null | ./gomfeed-tunnel serve --dir /tmp/tunnel-check --hostname gomfeed-check --target 127.0.0.1:47990
```

Open the `authUrl`, sign in, open the `enable` link if one comes, then open `https://<host>` from a phone off Wi-Fi. A new Funnel name can take several minutes to appear in public DNS. Stop the `tail` to stop the tunnel, then run `logout` with the same `--dir` and remove the machine from the Tailscale admin console.

`THIRD_PARTY_NOTICES` holds the licences of every module built in; it ships with the desktop app.
