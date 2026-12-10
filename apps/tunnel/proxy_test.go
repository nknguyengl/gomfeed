package main

import (
	"context"
	"crypto/tls"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"

	"tailscale.com/ipn"
)

type addrConn struct {
	net.Conn
	remote net.Addr
}

func (c addrConn) RemoteAddr() net.Addr { return c.remote }

func TestClientIPOfFunnelConnIsTheVisitor(t *testing.T) {
	relay := &net.TCPAddr{IP: net.ParseIP("100.64.0.9"), Port: 4000}
	fc := &ipn.FunnelConn{Conn: addrConn{remote: relay}, Src: netip.MustParseAddrPort("203.0.113.7:51000")}
	if got := clientIP(tls.Server(fc, &tls.Config{})); got.String() != "203.0.113.7" {
		t.Fatalf("want the visitor, got %v", got)
	}
}

func TestClientIPOfTailnetConnIsThePeer(t *testing.T) {
	peer := &net.TCPAddr{IP: net.ParseIP("100.100.1.2"), Port: 4000}
	if got := clientIP(tls.Server(addrConn{remote: peer}, &tls.Config{})); got.String() != "100.100.1.2" {
		t.Fatalf("want the tailnet peer, got %v", got)
	}
}

// headers sends one request through the proxy as the given visitor and returns what the web
// app received.
func headers(t *testing.T, visitor netip.Addr, set map[string]string) http.Header {
	t.Helper()
	got := make(chan *http.Request, 1)
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r
		io.WriteString(w, "ok")
	}))
	defer web.Close()

	proxy := newProxy(strings.TrimPrefix(web.URL, "http://"), log.New(io.Discard, "", 0))
	req := httptest.NewRequest(http.MethodGet, "https://"+host+"/sign-in", nil)
	for k, v := range set {
		req.Header.Set(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), clientIPKey{}, visitor))
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("proxy status %d", rec.Code)
	}
	r := <-got
	if r.Host != host {
		t.Fatalf("Host must be kept, got %q", r.Host)
	}
	return r.Header
}

func TestProxyReplacesForgedForwardingHeaders(t *testing.T) {
	h := headers(t, netip.MustParseAddr("203.0.113.7"), map[string]string{
		"X-Forwarded-For":   "1.2.3.4",
		"X-Real-IP":         "1.2.3.4",
		"Forwarded":         "for=1.2.3.4",
		"X-Forwarded-Host":  "evil.example",
		"X-Forwarded-Proto": "http",
	})
	if v := h.Values("X-Forwarded-For"); len(v) != 1 || v[0] != "203.0.113.7" {
		t.Fatalf("want exactly the visitor's address, got %q", v)
	}
	if v := h.Get("X-Forwarded-Proto"); v != "https" {
		t.Fatalf("want https, got %q", v)
	}
	for _, k := range []string{"X-Real-Ip", "Forwarded", "X-Forwarded-Host"} {
		if v := h.Get(k); v != "" {
			t.Fatalf("%s must be dropped, got %q", k, v)
		}
	}
}

func TestProxyWithoutAddressSendsNoForwardedFor(t *testing.T) {
	h := headers(t, netip.Addr{}, map[string]string{"X-Forwarded-For": "1.2.3.4"})
	if v := h.Values("X-Forwarded-For"); len(v) != 0 {
		t.Fatalf("got %q", v)
	}
}

func TestCheckTarget(t *testing.T) {
	for _, ok := range []string{"127.0.0.1:3000", "[::1]:8080"} {
		if err := checkTarget(ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "localhost:3000", "10.0.0.2:3000", "127.0.0.1", "127.0.0.1:0", "example.com:443"} {
		if err := checkTarget(bad); err == nil {
			t.Errorf("%q must be refused", bad)
		}
	}
}

func TestRedactLoginLinks(t *testing.T) {
	in := "To start this tsnet server, restart with TS_AUTHKEY set, or go to: https://login.tailscale.com/a/1f2e3d (then wait)"
	got := redact(in)
	if strings.Contains(got, "login.tailscale.com") || !strings.Contains(got, "[login link] (then wait)") {
		t.Fatalf("got %q", got)
	}
}
