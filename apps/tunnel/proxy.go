package main

import (
	"context"
	"crypto/tls"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"time"

	"tailscale.com/ipn"
)

type clientIPKey struct{}

// clientIP is the address of whoever opened the connection. A Funnel connection arrives through a
// Tailscale relay, so its peer address is the relay's; the visitor's own address is FunnelConn.Src.
// A connection from the user's own tailnet devices is not a FunnelConn and its peer is the device.
func clientIP(c net.Conn) netip.Addr {
	if tc, ok := c.(*tls.Conn); ok {
		c = tc.NetConn()
	}
	if fc, ok := c.(*ipn.FunnelConn); ok {
		return fc.Src.Addr()
	}
	if c.RemoteAddr() == nil {
		return netip.Addr{}
	}
	if ap, err := netip.ParseAddrPort(c.RemoteAddr().String()); err == nil {
		return ap.Addr().Unmap()
	}
	return netip.Addr{}
}

// spoofable are request headers a visitor could send to pose as another address or host.
var spoofable = []string{"Forwarded", "X-Real-Ip", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"}

// newProxy forwards every request to the web app at target (a loopback host:port). The web app
// and the hub behind it trust X-Forwarded-For from loopback peers, so the proxy sets exactly one
// value, the visitor's address, and drops whatever the visitor sent.
func newProxy(target string, errLog *log.Logger) *httputil.ReverseProxy {
	to := &url.URL{Scheme: "http", Host: target}
	return &httputil.ReverseProxy{
		// Rewrite, unlike Director, never appends the peer address to X-Forwarded-For.
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(to)
			pr.Out.Host = pr.In.Host
			for _, h := range spoofable {
				pr.Out.Header.Del(h)
			}
			if ip, ok := pr.In.Context().Value(clientIPKey{}).(netip.Addr); ok && ip.IsValid() {
				pr.Out.Header.Set("X-Forwarded-For", ip.String())
			}
			pr.Out.Header.Set("X-Forwarded-Proto", "https")
		},
		ErrorLog: errLog,
	}
}

// newHTTPServer serves the proxy. It sets no WriteTimeout: the hub streams server-sent events.
func newHTTPServer(target string, errLog *log.Logger) *http.Server {
	return &http.Server{
		Handler:           newProxy(target, errLog),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          errLog,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, clientIPKey{}, clientIP(c))
		},
	}
}
