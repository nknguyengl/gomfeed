package main

import (
	"encoding/json"
	"io"
	"sync"
)

// protocol is the version of the event stream the desktop app reads. Raise it only for a change
// an older app would misread; new fields and events do not need it, since the app ignores both.
const protocol = 1

// event is one line of the stream on stdout. Unset fields are left out.
type event struct {
	Event     string `json:"event"`
	Protocol  int    `json:"protocol,omitempty"`
	App       string `json:"app,omitempty"`
	Tailscale string `json:"tailscale,omitempty"`
	State     string `json:"state,omitempty"`
	AuthURL   string `json:"authUrl,omitempty"`
	URL       string `json:"url,omitempty"`
	Host      string `json:"host,omitempty"`
	KeyExpiry string `json:"keyExpiry,omitempty"`
	// User is the login name of the Tailscale account that owns the node, sent with `serving`.
	// The app shows it in its window; neither side writes it to a log.
	User    string `json:"user,omitempty"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// Error codes of the `error` event.
const (
	// codeNotAllowed: the tailnet does not allow Funnel and this user cannot turn it on.
	codeNotAllowed = "SHARE_NOT_ALLOWED"
	// codeFailed: anything else that stops the tunnel for good.
	codeFailed = "TUNNEL_FAILED"
)

// emitter writes events as JSON lines, one whole line per write.
type emitter struct {
	mu  sync.Mutex
	out io.Writer
}

func newEmitter(out io.Writer) *emitter { return &emitter{out: out} }

func (e *emitter) emit(ev event) {
	line, err := json.Marshal(ev)
	if err != nil {
		return
	}
	line = append(line, '\n')
	e.mu.Lock()
	defer e.mu.Unlock()
	_, _ = e.out.Write(line)
}

// fatal is an error the tunnel cannot recover from: it is reported as an `error` event and the
// process exits with a non-zero code.
type fatal struct {
	code    string
	message string
}

func (f *fatal) Error() string { return f.code + ": " + f.message }
