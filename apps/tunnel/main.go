// Command gomfeed-tunnel shares the Gomfeed web app on the internet through Tailscale Funnel.
//
// It runs its own Tailscale node with tsnet, so the computer needs no Tailscale install. The
// desktop app starts it and reads one JSON event per line on stdout (see events.go and
// README.md); logs go to stderr. Closing stdin stops it.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"regexp"
	"runtime"
	"runtime/debug"
	"sync"
	"syscall"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

// version is the desktop app's version, set at build time with -X main.version=…
var version = "dev"

const (
	defaultHostname = "gomfeed"
	// pollEvery re-reads the status between bus notifications, so a missed one costs seconds.
	pollEvery = 5 * time.Second
	// certWithin bounds the wait for the first certificate.
	certWithin = 2 * time.Minute
	// logoutWithin bounds the logout call to control.
	logoutWithin = 30 * time.Second
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		os.Exit(runServe(os.Args[2:]))
	case "logout":
		os.Exit(runLogout(os.Args[2:]))
	case "version":
		fmt.Printf("gomfeed-tunnel %s (tailscale.com %s, %s)\n", version, tailscaleVersion(), runtime.Version())
	default:
		usage()
		os.Exit(2)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: gomfeed-tunnel serve --dir DIR --target 127.0.0.1:PORT [--hostname NAME]")
	fmt.Fprintln(os.Stderr, "       gomfeed-tunnel logout --dir DIR [--hostname NAME]")
	fmt.Fprintln(os.Stderr, "       gomfeed-tunnel version")
}

// tailscaleVersion is the version of the tailscale.com module built in.
func tailscaleVersion() string {
	if info, ok := debug.ReadBuildInfo(); ok {
		for _, dep := range info.Deps {
			if dep.Path == "tailscale.com" {
				return dep.Version
			}
		}
	}
	return "unknown"
}

type options struct {
	dir      string
	hostname string
	target   string
}

func parse(name string, args []string, withTarget bool) (options, error) {
	var o options
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.StringVar(&o.dir, "dir", "", "the node's state directory")
	fs.StringVar(&o.hostname, "hostname", defaultHostname, "the node's machine name")
	if withTarget {
		fs.StringVar(&o.target, "target", "", "the web app's loopback address, host:port")
	}
	if err := fs.Parse(args); err != nil {
		return o, err
	}
	if o.dir == "" {
		return o, errors.New("--dir is required")
	}
	if withTarget {
		if err := checkTarget(o.target); err != nil {
			return o, err
		}
	}
	return o, nil
}

// checkTarget allows only a loopback address: the tunnel never forwards anywhere else.
func checkTarget(target string) error {
	ap, err := netip.ParseAddrPort(target)
	if err != nil || !ap.Addr().IsLoopback() || ap.Port() == 0 {
		return fmt.Errorf("--target must be a loopback address with a port, such as 127.0.0.1:3000; got %q", target)
	}
	return nil
}

// loginLink matches Tailscale's login and approval links, which must not reach a log file.
var loginLink = regexp.MustCompile(`https://login\.tailscale\.com/\S*`)

func redact(s string) string { return loginLink.ReplaceAllString(s, "[login link]") }

// stderrLogf logs to stderr with login links removed.
func stderrLogf(format string, args ...any) {
	fmt.Fprintln(os.Stderr, time.Now().Format(time.RFC3339), redact(fmt.Sprintf(format, args...)))
}

// newNode configures the tsnet node. It never uploads logs to Tailscale, and it is persistent:
// its keys live in dir, which must never be copied to another computer.
func newNode(o options) (*tsnet.Server, error) {
	envknob.SetNoLogsNoSupport()
	if err := os.MkdirAll(o.dir, 0o700); err != nil {
		return nil, err
	}
	if runtime.GOOS != "windows" {
		if err := os.Chmod(o.dir, 0o700); err != nil {
			return nil, err
		}
	}
	return &tsnet.Server{
		Dir:      o.dir,
		Hostname: o.hostname,
		UserLogf: stderrLogf,
	}, nil
}

// stopContext is cancelled when stdin closes (how the app stops the tunnel on every system) or,
// on Unix, on SIGTERM or SIGINT.
func stopContext() (context.Context, context.CancelFunc) {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		cancel()
	}()
	return ctx, cancel
}

func runServe(args []string) int {
	o, err := parse("serve", args, true)
	if err != nil {
		stderrLogf("%v", err)
		return 2
	}
	out := newEmitter(os.Stdout)
	out.emit(event{Event: "hello", Protocol: protocol, App: version, Tailscale: tailscaleVersion()})

	ctx, cancel := stopContext()
	defer cancel()

	node, err := newNode(o)
	if err != nil {
		return fail(out, &fatal{code: codeFailed, message: err.Error()})
	}
	defer node.Close()
	lc, err := node.LocalClient()
	if err != nil {
		return fail(out, &fatal{code: codeFailed, message: err.Error()})
	}
	watcher, err := lc.WatchIPNBus(ctx, ipn.NotifyInitialState)
	if err != nil {
		if ctx.Err() != nil {
			return 0
		}
		return fail(out, &fatal{code: codeFailed, message: err.Error()})
	}
	defer watcher.Close()

	be := &tsBackend{node: node, lc: lc, target: o.target, errLog: log.New(stderrWriter{}, "", 0)}
	defer be.close()

	kick := make(chan struct{}, 1)
	busDone := make(chan error, 1)
	go func() {
		for {
			if _, err := watcher.Next(); err != nil {
				busDone <- err
				return
			}
			select {
			case kick <- struct{}{}:
			default:
			}
		}
	}()

	m := newMachine(be, out, stderrLogf)
	tick := time.NewTicker(pollEvery)
	defer tick.Stop()
	for {
		if f := m.step(ctx); f != nil {
			return fail(out, f)
		}
		select {
		case <-ctx.Done():
			return 0
		case err := <-busDone:
			if ctx.Err() != nil {
				return 0
			}
			return fail(out, &fatal{code: codeFailed, message: "lost the node's event bus: " + err.Error()})
		case <-kick:
		case <-tick.C:
		}
	}
}

func fail(out *emitter, f *fatal) int {
	stderrLogf("%v", f)
	out.emit(event{Event: "error", Code: f.code, Message: f.message})
	return 1
}

// runLogout signs the node out at control and forgets its keys. The app runs it only after
// `serve` has exited, then deletes the directory.
func runLogout(args []string) int {
	o, err := parse("logout", args, false)
	if err != nil {
		stderrLogf("%v", err)
		return 2
	}
	node, err := newNode(o)
	if err != nil {
		stderrLogf("%v", err)
		return 1
	}
	defer node.Close()
	lc, err := node.LocalClient()
	if err != nil {
		stderrLogf("%v", err)
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), logoutWithin)
	defer cancel()
	if err := lc.Logout(ctx); err != nil {
		stderrLogf("logout: %v", err)
		return 1
	}
	return 0
}

type stderrWriter struct{}

func (stderrWriter) Write(p []byte) (int, error) {
	stderrLogf("%s", string(p[:len(p)-trailingNewline(p)]))
	return len(p), nil
}

func trailingNewline(p []byte) int {
	if len(p) > 0 && p[len(p)-1] == '\n' {
		return 1
	}
	return 0
}

// tsBackend is the real node behind the state machine.
type tsBackend struct {
	node   *tsnet.Server
	lc     *local.Client
	target string
	errLog *log.Logger

	mu     sync.Mutex
	domain string // the domain Funnel listens for
	srv    *http.Server
	warm   bool // the certificate for domain is ready
}

func (b *tsBackend) Status(ctx context.Context) (*ipnstate.Status, error) {
	return b.lc.StatusWithoutPeers(ctx)
}

func (b *tsBackend) StartLoginInteractive(ctx context.Context) error {
	return b.lc.StartLoginInteractive(ctx)
}

func (b *tsBackend) QueryFeature(ctx context.Context, feature string) (*tailcfg.QueryFeatureResponse, error) {
	return b.lc.QueryFeature(ctx, feature)
}

// Serve opens the Funnel listener once per domain and fetches its certificate before the
// address is shown, so the first visitor does not wait for it. A new domain (the machine was
// renamed) closes the old listener, which also takes its Funnel entry down.
func (b *tsBackend) Serve(ctx context.Context, domain string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.srv != nil && b.domain != domain {
		_ = b.srv.Close()
		b.srv, b.warm = nil, false
	}
	if b.srv == nil {
		ln, err := b.node.ListenFunnel("tcp", ":443")
		if err != nil {
			return err
		}
		srv := newHTTPServer(b.target, b.errLog)
		go func() {
			if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) && !errors.Is(err, net.ErrClosed) {
				stderrLogf("funnel listener: %v", err)
			}
		}()
		b.srv, b.domain = srv, domain
	}
	if !b.warm {
		cctx, cancel := context.WithTimeout(ctx, certWithin)
		defer cancel()
		if _, _, err := b.lc.CertPair(cctx, domain); err != nil {
			return fmt.Errorf("certificate: %w", err)
		}
		b.warm = true
	}
	return nil
}

func (b *tsBackend) close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.srv != nil {
		_ = b.srv.Close()
		b.srv = nil
	}
}
