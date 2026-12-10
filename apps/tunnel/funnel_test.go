package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tailcfg/nodecap"
)

type fakeBackend struct {
	st        *ipnstate.Status
	query     *tailcfg.QueryFeatureResponse
	queryErr  error
	serveErr  error
	queries   int
	logins    int
	served    []string
	statusErr error
}

func (f *fakeBackend) Status(context.Context) (*ipnstate.Status, error) {
	if f.statusErr != nil {
		return nil, f.statusErr
	}
	copy := *f.st
	return &copy, nil
}

func (f *fakeBackend) StartLoginInteractive(context.Context) error {
	f.logins++
	return nil
}

func (f *fakeBackend) QueryFeature(context.Context, string) (*tailcfg.QueryFeatureResponse, error) {
	f.queries++
	return f.query, f.queryErr
}

func (f *fakeBackend) Serve(_ context.Context, domain string) error {
	if f.serveErr != nil {
		return f.serveErr
	}
	f.served = append(f.served, domain)
	return nil
}

func status(state string) *ipnstate.Status {
	return &ipnstate.Status{BackendState: state}
}

func running(caps bool, host string, expiry time.Time) *ipnstate.Status {
	self := &ipnstate.PeerStatus{DNSName: host + "."}
	if caps {
		self.CapMap = tailcfg.NodeCapMap{nodecap.HTTPS: nil, nodecap.Funnel: nil}
	}
	if !expiry.IsZero() {
		self.KeyExpiry = &expiry
	}
	return &ipnstate.Status{BackendState: "Running", Self: self, CertDomains: []string{host}}
}

type harness struct {
	be  *fakeBackend
	m   *machine
	buf *bytes.Buffer
	now time.Time
}

func newHarness(st *ipnstate.Status) *harness {
	h := &harness{be: &fakeBackend{st: st}, buf: &bytes.Buffer{}, now: time.Unix(1_800_000_000, 0)}
	h.m = newMachine(h.be, newEmitter(h.buf), func(string, ...any) {})
	h.m.now = func() time.Time { return h.now }
	return h
}

// events returns the events written since the last call.
func (h *harness) events(t *testing.T) []event {
	t.Helper()
	var out []event
	for _, line := range strings.Split(strings.TrimSpace(h.buf.String()), "\n") {
		if line == "" {
			continue
		}
		var ev event
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			t.Fatalf("bad line %q: %v", line, err)
		}
		out = append(out, ev)
	}
	h.buf.Reset()
	return out
}

func (h *harness) step(t *testing.T) *fatal {
	t.Helper()
	return h.m.step(context.Background())
}

const host = "gomfeed.tail1234.ts.net"

func TestLoginThenServe(t *testing.T) {
	st := status("NeedsLogin")
	st.AuthURL = "https://login.tailscale.com/a/abc"
	h := newHarness(st)
	h.step(t)
	got := h.events(t)
	if len(got) != 1 || got[0].Event != "state" || got[0].State != "NeedsLogin" || got[0].AuthURL != st.AuthURL {
		t.Fatalf("want NeedsLogin with link, got %+v", got)
	}
	h.step(t)
	if got := h.events(t); len(got) != 0 {
		t.Fatalf("an unchanged state is sent once, got %+v", got)
	}

	expiry := time.Date(2027, 6, 8, 0, 0, 0, 0, time.UTC)
	h.be.st = running(true, host, expiry)
	h.step(t)
	got = h.events(t)
	if len(got) != 2 || got[0].State != "Running" || got[0].AuthURL != "" {
		t.Fatalf("want Running then serving, got %+v", got)
	}
	if got[1].Event != "serving" || got[1].Host != host || got[1].KeyExpiry != "2027-06-08T00:00:00Z" || got[1].User != "" {
		t.Fatalf("bad serving %+v", got[1])
	}
	if len(h.be.served) != 1 || h.be.served[0] != host {
		t.Fatalf("serve not called for the cert domain: %v", h.be.served)
	}
	h.step(t)
	if got := h.events(t); len(got) != 0 {
		t.Fatalf("serving is sent once, got %+v", got)
	}
}

func TestNewLoginLinkIsSent(t *testing.T) {
	st := status("NeedsLogin")
	st.AuthURL = "https://login.tailscale.com/a/one"
	h := newHarness(st)
	h.step(t)
	h.events(t)
	h.be.st = status("NeedsLogin")
	h.be.st.AuthURL = "https://login.tailscale.com/a/two"
	h.step(t)
	got := h.events(t)
	if len(got) != 1 || got[0].AuthURL != "https://login.tailscale.com/a/two" {
		t.Fatalf("want the new link, got %+v", got)
	}
}

func TestEnableFunnelAfterApproval(t *testing.T) {
	h := newHarness(running(false, host, time.Time{}))
	h.be.query = &tailcfg.QueryFeatureResponse{URL: "https://login.tailscale.com/f/funnel?node=n1", ShouldWait: true}
	if f := h.step(t); f != nil {
		t.Fatal(f)
	}
	got := h.events(t)
	if len(got) != 2 || got[1].Event != "enable" || got[1].URL != h.be.query.URL {
		t.Fatalf("want enable, got %+v", got)
	}
	h.step(t)
	if h.be.queries != 1 || len(h.events(t)) != 0 {
		t.Fatalf("query once per wait; queries=%d", h.be.queries)
	}
	h.be.st = running(true, host, time.Time{})
	h.step(t)
	got = h.events(t)
	if len(got) != 1 || got[0].Event != "serving" || got[0].KeyExpiry != "" {
		t.Fatalf("want serving after approval, got %+v", got)
	}
}

func TestFunnelAlreadyCompleteWaitsForCaps(t *testing.T) {
	h := newHarness(running(false, host, time.Time{}))
	h.be.query = &tailcfg.QueryFeatureResponse{Complete: true}
	if f := h.step(t); f != nil {
		t.Fatal(f)
	}
	if got := h.events(t); len(got) != 1 {
		t.Fatalf("want only the state, got %+v", got)
	}
	h.be.st = running(true, host, time.Time{})
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].Event != "serving" {
		t.Fatalf("want serving, got %+v", got)
	}
}

func TestFunnelNotAllowed(t *testing.T) {
	h := newHarness(running(false, host, time.Time{}))
	h.be.query = &tailcfg.QueryFeatureResponse{Text: "Ask an admin of your tailnet to turn on Funnel.\n", URL: "https://login.tailscale.com/x"}
	f := h.step(t)
	if f == nil || f.code != codeNotAllowed || f.message != "Ask an admin of your tailnet to turn on Funnel." {
		t.Fatalf("want SHARE_NOT_ALLOWED with the text, got %+v", f)
	}
	for _, ev := range h.events(t) {
		if ev.Event == "enable" {
			t.Fatalf("no enable link when the user cannot wait for it: %+v", ev)
		}
	}
}

func TestFunnelWaitWithoutLinkIsNotAllowed(t *testing.T) {
	h := newHarness(running(false, host, time.Time{}))
	h.be.query = &tailcfg.QueryFeatureResponse{ShouldWait: true}
	if f := h.step(t); f == nil || f.code != codeNotAllowed || f.message == "" {
		t.Fatalf("want SHARE_NOT_ALLOWED, got %+v", f)
	}
}

func TestQueryErrorIsRetried(t *testing.T) {
	h := newHarness(running(false, host, time.Time{}))
	h.be.queryErr = errors.New("control unreachable")
	if f := h.step(t); f != nil {
		t.Fatalf("a failed query is not fatal: %v", f)
	}
	h.be.queryErr = nil
	h.be.query = &tailcfg.QueryFeatureResponse{URL: "https://login.tailscale.com/f/funnel", ShouldWait: true}
	h.step(t)
	if h.be.queries != 2 {
		t.Fatalf("want a second query, got %d", h.be.queries)
	}
}

func TestKeyExpiryThenLoginAgain(t *testing.T) {
	first := time.Date(2027, 6, 8, 0, 0, 0, 0, time.UTC)
	h := newHarness(running(true, host, first))
	h.step(t)
	h.events(t)

	// The key expires: the node goes back to NeedsLogin and tsnet's own link loop has ended.
	h.be.st = status("NeedsLogin")
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].State != "NeedsLogin" || got[0].AuthURL != "" {
		t.Fatalf("want NeedsLogin without a link, got %+v", got)
	}
	h.now = h.now.Add(loginGrace - time.Second)
	h.step(t)
	if h.be.logins != 0 {
		t.Fatal("asked for a link before the grace period")
	}
	h.now = h.now.Add(2 * time.Second)
	h.step(t)
	h.step(t)
	if h.be.logins != 1 {
		t.Fatalf("want one login request, got %d", h.be.logins)
	}
	h.be.st = status("NeedsLogin")
	h.be.st.AuthURL = "https://login.tailscale.com/a/again"
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].AuthURL != h.be.st.AuthURL {
		t.Fatalf("want the new link, got %+v", got)
	}

	second := first.AddDate(0, 6, 0)
	h.be.st = running(true, host, second)
	h.step(t)
	got := h.events(t)
	if len(got) != 2 || got[1].Event != "serving" || got[1].KeyExpiry != second.Format(time.RFC3339) {
		t.Fatalf("want serving again with the new expiry, got %+v", got)
	}
}

func TestFinishedLoginIsNotReplaced(t *testing.T) {
	// tsnet starts without a link, then shows its own.
	h := newHarness(status("NeedsLogin"))
	h.step(t)
	h.now = h.now.Add(loginGrace - time.Second)
	h.be.st.AuthURL = "https://login.tailscale.com/a/abc"
	h.step(t)

	// The person signs in: the link goes away while the node waits for its map.
	h.now = h.now.Add(time.Minute)
	h.be.st = status("NeedsLogin")
	for i := 0; i < 3; i++ {
		h.step(t)
		h.now = h.now.Add(loginGrace)
	}
	if h.be.logins != 0 {
		t.Fatalf("a finished login was replaced by a new one: %d requests", h.be.logins)
	}

	// No map came for long: the link expired unused, so a new one is asked for, once.
	h.now = h.now.Add(linkGoneGrace)
	h.step(t)
	h.step(t)
	if h.be.logins != 1 {
		t.Fatalf("want one login request after the link went away for long, got %d", h.be.logins)
	}
}

func TestStaleLoginLinkIsReplaced(t *testing.T) {
	h := newHarness(status("NeedsLogin"))
	h.be.st.AuthURL = "https://login.tailscale.com/a/old"
	h.step(t)
	h.now = h.now.Add(linkStale - time.Minute)
	h.step(t)
	if h.be.logins != 0 {
		t.Fatalf("a fresh link was replaced: %d requests", h.be.logins)
	}

	// The link is about to expire: a new one is asked for, once, until control sends it.
	h.now = h.now.Add(2 * time.Minute)
	h.step(t)
	h.step(t)
	if h.be.logins != 1 {
		t.Fatalf("want one request for a new link, got %d", h.be.logins)
	}

	// The new link starts its own week.
	h.be.st.AuthURL = "https://login.tailscale.com/a/new"
	h.step(t)
	h.now = h.now.Add(linkStale - time.Minute)
	h.step(t)
	if h.be.logins != 1 {
		t.Fatalf("the new link was replaced early: %d requests", h.be.logins)
	}
}

func TestKeyExpiryChangeResendsServing(t *testing.T) {
	first := time.Date(2027, 6, 8, 0, 0, 0, 0, time.UTC)
	h := newHarness(running(true, host, first))
	h.step(t)
	h.events(t)
	h.be.st = running(true, host, first.AddDate(0, 0, 90))
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].Event != "serving" {
		t.Fatalf("want serving with the new expiry, got %+v", got)
	}
}

func TestLosingFunnelWhileServing(t *testing.T) {
	h := newHarness(running(true, host, time.Time{}))
	h.step(t)
	h.events(t)
	h.be.st = running(false, host, time.Time{})
	h.be.query = &tailcfg.QueryFeatureResponse{URL: "https://login.tailscale.com/f/funnel", ShouldWait: true}
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].Event != "enable" {
		t.Fatalf("want enable when the caps go away, got %+v", got)
	}
	h.be.st = running(true, host, time.Time{})
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].Event != "serving" {
		t.Fatalf("want serving again, got %+v", got)
	}
}

func TestServeErrorIsRetried(t *testing.T) {
	h := newHarness(running(true, host, time.Time{}))
	h.be.serveErr = errors.New("certificate: timeout")
	if f := h.step(t); f != nil {
		t.Fatal(f)
	}
	for _, ev := range h.events(t) {
		if ev.Event == "serving" {
			t.Fatal("no serving before the certificate is ready")
		}
	}
	h.be.serveErr = nil
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].Event != "serving" {
		t.Fatalf("want serving after a retry, got %+v", got)
	}
}

func TestMachineAuthHasNoLink(t *testing.T) {
	st := status("NeedsMachineAuth")
	st.AuthURL = "https://login.tailscale.com/a/stale"
	h := newHarness(st)
	h.step(t)
	got := h.events(t)
	if len(got) != 1 || got[0].State != "NeedsMachineAuth" || got[0].AuthURL != "" {
		t.Fatalf("want NeedsMachineAuth without a link, got %+v", got)
	}
}

func TestStatusErrorSendsNothing(t *testing.T) {
	h := newHarness(status("Running"))
	h.be.statusErr = errors.New("closed")
	if f := h.step(t); f != nil {
		t.Fatal(f)
	}
	if got := h.events(t); len(got) != 0 {
		t.Fatalf("got %+v", got)
	}
}

func TestServingNamesTheAccount(t *testing.T) {
	st := running(true, host, time.Time{})
	st.Self.UserID = 42
	st.User = map[tailcfg.UserID]tailcfg.UserProfile{42: {LoginName: "owner@example.com"}}
	h := newHarness(st)
	h.step(t)
	got := h.events(t)
	if len(got) != 2 || got[1].Event != "serving" || got[1].User != "owner@example.com" {
		t.Fatalf("want serving with the account, got %+v", got)
	}

	next := running(true, host, time.Time{})
	next.Self.UserID = 7
	next.User = map[tailcfg.UserID]tailcfg.UserProfile{7: {LoginName: "other@example.com"}}
	h.be.st = next
	h.step(t)
	if got := h.events(t); len(got) != 1 || got[0].User != "other@example.com" {
		t.Fatalf("want serving again for another account, got %+v", got)
	}
}
