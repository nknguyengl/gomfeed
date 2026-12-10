package main

import (
	"context"
	"strings"
	"time"

	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
)

// backend is the part of the tsnet node the state machine drives; tests replace it.
type backend interface {
	// Status is the node's own status, without peers.
	Status(ctx context.Context) (*ipnstate.Status, error)
	// StartLoginInteractive asks control for a new login link.
	StartLoginInteractive(ctx context.Context) error
	// QueryFeature asks control how to turn a feature on for this node.
	QueryFeature(ctx context.Context, feature string) (*tailcfg.QueryFeatureResponse, error)
	// Serve makes sure Funnel listens on :443 for domain and its certificate is ready.
	// It is called again on every step while the node can serve, so it must be cheap once done.
	Serve(ctx context.Context, domain string) error
}

// loginGrace is how long NeedsLogin may go without a login link before the machine asks for one.
// tsnet asks by itself when it starts; asking again would only replace that link.
const loginGrace = 10 * time.Second

// linkGoneGrace is the same wait once a link was shown and went away. That is how a finished
// login looks until the node's map arrives, and asking then would make a new node key and leave
// the login half done: the node runs, but its profile is never saved.
const linkGoneGrace = 2 * time.Minute

// linkStale is how old a login link may get before the machine asks for a new one. Control
// expires a link after 7 days and hands the same one back while it is younger than 6d23h.
const linkStale = 7*24*time.Hour - 30*time.Minute

// machine turns the node's status into events. It is not safe for concurrent use: one loop calls
// step after every bus notification and on a timer.
type machine struct {
	be   backend
	out  *emitter
	logf func(format string, args ...any)
	now  func() time.Time

	state      string    // last state sent
	authURL    string    // last login link sent
	loginSince time.Time // when NeedsLogin without a link was first seen
	loginAsked bool      // a login link was asked for in this NeedsLogin
	linkSeen   bool      // a login link was shown in this NeedsLogin
	linkFor    string    // the login link being shown
	linkSince  time.Time // when linkFor was first shown, or last asked to be replaced
	awaiting   bool      // Funnel was queried; waiting for its capabilities
	serving    string    // host, key expiry and account last sent in `serving`
}

func newMachine(be backend, out *emitter, logf func(string, ...any)) *machine {
	return &machine{be: be, out: out, logf: logf, now: time.Now}
}

// step reads the node's status once and reports what changed. A non-nil result is fatal.
func (m *machine) step(ctx context.Context) *fatal {
	st, err := m.be.Status(ctx)
	if err != nil {
		if ctx.Err() == nil {
			m.logf("status: %v", err)
		}
		return nil
	}
	state := st.BackendState
	authURL := ""
	if state == ipn.NeedsLogin.String() {
		authURL = st.AuthURL
	}
	if state != m.state || authURL != m.authURL {
		m.state, m.authURL = state, authURL
		m.out.emit(event{Event: "state", State: state, AuthURL: authURL})
	}

	if state != ipn.Running.String() {
		m.awaiting = false
		m.serving = ""
		m.askLoginIfStuck(ctx, state, authURL)
		return nil
	}
	m.loginSince, m.loginAsked, m.linkSeen, m.linkFor = time.Time{}, false, false, ""

	if !canFunnel(st.Self) {
		m.serving = ""
		return m.queryFunnel(ctx)
	}
	m.awaiting = false

	if len(st.CertDomains) == 0 {
		m.logf("waiting for the node's certificate domain")
		return nil
	}
	if err := m.be.Serve(ctx, st.CertDomains[0]); err != nil {
		if ctx.Err() == nil {
			m.logf("serve: %v", err)
		}
		return nil
	}
	host := strings.TrimSuffix(st.Self.DNSName, ".")
	expiry := ""
	if t := st.Self.KeyExpiry; t != nil && !t.IsZero() {
		expiry = t.UTC().Format(time.RFC3339)
	}
	user := ""
	if profile, ok := st.User[st.Self.UserID]; ok {
		user = profile.LoginName
	}
	if now := host + "|" + expiry + "|" + user; now != m.serving {
		m.serving = now
		m.out.emit(event{Event: "serving", Host: host, KeyExpiry: expiry, User: user})
	}
	return nil
}

// askLoginIfStuck asks for a login link when the node needs a login and none came. That happens
// after the node key expires: tsnet asked only once, when it started.
func (m *machine) askLoginIfStuck(ctx context.Context, state, authURL string) {
	if state != ipn.NeedsLogin.String() {
		m.loginSince, m.loginAsked, m.linkSeen, m.linkFor = time.Time{}, false, false, ""
		return
	}
	if authURL != "" {
		// The wait starts again when the link goes away.
		m.loginSince, m.linkSeen = time.Time{}, true
		m.replaceStaleLink(ctx, authURL)
		return
	}
	if m.loginAsked {
		return
	}
	if m.loginSince.IsZero() {
		m.loginSince = m.now()
		return
	}
	grace := loginGrace
	if m.linkSeen {
		grace = linkGoneGrace
	}
	if m.now().Sub(m.loginSince) < grace {
		return
	}
	m.loginAsked = true
	if err := m.be.StartLoginInteractive(ctx); err != nil && ctx.Err() == nil {
		m.logf("asking for a login link: %v", err)
		m.loginAsked = false
	}
}

// replaceStaleLink asks for a new login link once the one shown is about to expire, so a tunnel
// that waits for a sign-in for a week never hands out a dead link.
func (m *machine) replaceStaleLink(ctx context.Context, authURL string) {
	if authURL != m.linkFor {
		m.linkFor, m.linkSince = authURL, m.now()
		return
	}
	if m.now().Sub(m.linkSince) < linkStale {
		return
	}
	m.linkSince = m.now()
	if err := m.be.StartLoginInteractive(ctx); err != nil && ctx.Err() == nil {
		m.logf("asking for a new login link: %v", err)
	}
}

// queryFunnel asks control how to turn Funnel on, once per wait. This is the CLI's
// enableFeatureInteractive, which ListenFunnel does not do.
func (m *machine) queryFunnel(ctx context.Context) *fatal {
	if m.awaiting {
		return nil
	}
	res, err := m.be.QueryFeature(ctx, "funnel")
	if err != nil {
		if ctx.Err() == nil {
			m.logf("asking how to turn on Funnel: %v", err)
		}
		return nil
	}
	m.awaiting = true
	switch {
	case res.Complete:
		// Turned on already; the capabilities follow in the next netmap.
		return nil
	case res.ShouldWait && res.URL != "":
		m.out.emit(event{Event: "enable", URL: res.URL})
		return nil
	default:
		text := strings.TrimSpace(res.Text)
		if text == "" {
			text = "Funnel is not available for this tailnet."
		}
		return &fatal{code: codeNotAllowed, message: text}
	}
}

// canFunnel reports whether the node may use Funnel: HTTPS and the funnel attribute are both on.
func canFunnel(self *ipnstate.PeerStatus) bool {
	return self != nil && self.HasCap(nodecap.HTTPS) && self.HasCap(nodecap.Funnel)
}
